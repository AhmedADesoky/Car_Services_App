# %% [markdown]
# # Plate 07 · One station's own plate reader (Kaggle, GPU)
#
# Fine-tunes the platform line reader on **one station's** confirmed plate photos (phase 9, spec 3.6 / 11.3).
# Only the **line reader** is trained; the plate detector and the layout geometry stay the platform's.
#
# **Inputs** (add them with *Add Input*; keep every dataset **private**):
# 1. the job bundle `plate_job_<id>.zip` downloaded in the Admin Console → *AI training*
#    (`images/`, `labels.csv` with the fixed train/val/test split, `job.json`; plus `base/` when the station already
#    has its own model);
# 2. the platform package the job names in `job.json` → `baseVersion` (e.g. `plate_package_2.1.0-kw.zip`, unzipped).
#
# **Output**: `/kaggle/working/station_package_<version>.zip` → upload it in the Admin Console on the same job.
# The server re-checks the numbers; the station owner then compares and decides ("Use it").
#
# **Privacy**: these are a customer's photos. Do not publish the notebook output, keep datasets private, and
# **delete the bundle dataset and this notebook's output after the upload**. Nothing here leaves Kaggle except the
# package zip you download.

# %%
# ===================================================================== 1. Settings
import os, sys, json, time, random, shutil, hashlib, zipfile, re, urllib.request
from pathlib import Path

INPUT = Path("/kaggle/input") if Path("/kaggle/input").exists() else Path(os.environ.get("STATION_INPUT", "./station_input"))
WORK = Path("/kaggle/working") if Path("/kaggle/working").exists() else Path(os.environ.get("STATION_WORK", "./station_work"))
WORK.mkdir(parents=True, exist_ok=True)

EPOCHS = int(os.environ.get("ST_EPOCHS", 14))
LR = float(os.environ.get("ST_LR", 3e-4))                 # low: adapt to this station's cameras, do not forget Kuwait
FREEZE_BACKBONE_EPOCHS = 2                                # first epochs train only the BiLSTM + head
LINES_PER_TRAIN_PHOTO = int(os.environ.get("ST_LINES", 16))
BATCH = 128
SEED = 7
random.seed(SEED)
print("input:", INPUT, "| work:", WORK)

# %%
# ===================================================================== 1b. Packages
import subprocess
def ensure(module, package=None):
    try:
        __import__(module)
    except ImportError:
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", package or module], check=True)
for m, p in [("onnx", None), ("onnxruntime", None), ("cv2", "opencv-python-headless")]:
    ensure(m, p)

import cv2, numpy as np, pandas as pd, torch, torch.nn as nn, torchvision, onnx, onnxruntime as ort
from torch.utils.data import Dataset, DataLoader
torch.manual_seed(SEED); np.random.seed(SEED)
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
print("device:", DEVICE, torch.__version__)

# %%
# ===================================================================== 2. The SAME reading code as the server
# Written out from the repository (Common_Utils + Inference_Service) when this notebook was built, so the numbers
# below are exactly what the Inference Service will produce.
LIB = WORK / "lib"
LIB.mkdir(exist_ok=True)
LIB_FILES = {}  # @@INLINE_LIB
for name, text in LIB_FILES.items():
    (LIB / name).write_text(text, encoding="utf-8")
sys.path.insert(0, str(LIB))
import Kuwait_Plate_Layout as Layout
import Plate_Normalizer as Normalizer
from Plate_Reader import Plate_Reader
print("library:", sorted(LIB_FILES))

# %%
# ===================================================================== 3. The bundle + the base package
def find_one(pattern):
    hits = sorted(INPUT.rglob(pattern))
    return hits[0] if hits else None

for z in INPUT.rglob("plate_job_*.zip"):                  # zip uploaded as-is -> unpack once
    target = WORK / "bundle"
    if not (target / "job.json").exists():
        with zipfile.ZipFile(z) as f:
            for member in f.namelist():
                if member.startswith("/") or ".." in member:
                    raise ValueError("unsafe path in bundle")
            f.extractall(target)
JOB_JSON = (WORK / "bundle" / "job.json") if (WORK / "bundle" / "job.json").exists() else find_one("job.json")
assert JOB_JSON, "add the job bundle (plate_job_<id>.zip) as an input"
BUNDLE = JOB_JSON.parent
JOB = json.loads(JOB_JSON.read_text(encoding="utf-8"))
assert JOB.get("format") == "garageos-plate-bundle-1" and JOB.get("kind") == "plate", "not a plate training bundle"
TENANT_ID, JOB_ID, BASE_VERSION = JOB["tenantId"], JOB["jobId"], JOB["baseVersion"]

PLATFORM_DIR = None
for card in INPUT.rglob("model_card.json"):
    d = card.parent
    if (d / "plate_detector.onnx").exists() and (d / "plate_line_reader.onnx").exists():
        PLATFORM_DIR = d
        break
assert PLATFORM_DIR, "add the platform plate package (plate_package_<version>) as an input"
PLATFORM_VERSION = json.loads((PLATFORM_DIR / "model_card.json").read_text(encoding="utf-8")).get("version")
# the weights we start from: the station's current model (bundle base/) or the platform reader
BASE_DIR = BUNDLE / "base" if (BUNDLE / "base" / "plate_line_reader.pt").exists() else PLATFORM_DIR
if BASE_DIR == PLATFORM_DIR:
    assert PLATFORM_VERSION == BASE_VERSION, f"the job starts from {BASE_VERSION}; attach that platform package (got {PLATFORM_VERSION})"
assert (BASE_DIR / "plate_line_reader.pt").exists(), "base weights plate_line_reader.pt not found"

NEW_VERSION = f"{BASE_VERSION.split('.s')[0]}.s{JOB_ID.replace('-', '')[:8]}"[:40]
assert re.fullmatch(r"[0-9A-Za-z.\-]{1,40}", NEW_VERSION)

labels = pd.read_csv(BUNDLE / "labels.csv", dtype=str)
labels["path"] = labels["file"].map(lambda f: str(BUNDLE / f))
labels = labels[labels["path"].map(lambda p: Path(p).exists())]
print(f"station job {JOB_ID[:8]} | base {BASE_VERSION} (weights from {'station' if BASE_DIR != PLATFORM_DIR else 'platform'}) -> new {NEW_VERSION}")
print(labels["split"].value_counts().to_dict())

# %%
# ===================================================================== 4. Corners from the platform detector, lines
platform = Plate_Reader(PLATFORM_DIR)
base_reader = platform if BASE_DIR == PLATFORM_DIR else None

def noisy(quad, amount):
    q = np.float32(quad)
    w, h = np.ptp(q[:, 0]), np.ptp(q[:, 1])
    return q + np.random.uniform(-amount, amount, (4, 2)).astype(np.float32) * [w, h]

def light(img):
    a, b = random.uniform(0.6, 1.35), random.uniform(-30, 30)
    out = np.clip(img.astype(np.float32) * a + b, 0, 255).astype(np.uint8)
    if random.random() < 0.3:
        k = random.choice([3, 5]); out = cv2.GaussianBlur(out, (k, k), 0)
    return out

rows, no_plate = [], 0
for r in labels.itertuples():
    img = cv2.imread(r.path)
    if img is None:
        continue
    quad, conf = platform.detect(img)
    if quad is None:
        no_plate += 1
        continue
    lay = Layout.layout_of_quad(quad)
    if r.split == "train":
        for _ in range(LINES_PER_TRAIN_PHOTO):
            src = light(img) if random.random() < 0.6 else img
            rows.append({"line": Layout.plate_line(Layout.warp_plate(src, noisy(quad, 0.03), lay), lay), "text": r.plate_key, "split": "train"})
    else:
        rows.append({"line": Layout.plate_line(Layout.warp_plate(img, quad, lay), lay), "text": r.plate_key, "split": r.split})
lines = pd.DataFrame(rows)
print(f"lines: {lines.groupby('split').size().to_dict()} | photos without a detected plate: {no_plate}")
assert (lines.split == "train").any() and (lines.split == "val").any(), "too few usable photos"

# %%
# ===================================================================== 5. Platform regression set (public Kuwaiti photos)
# The 50 public photos of Roboflow "Kuwait Plates" (SAMIs Workspace, CC BY 4.0) - never trained on here.
KUWAIT_PUBLIC = "https://source.roboflow.com/LkZlHSMj1DVYmgBLhAcyl36gXin2/{}/original.jpg"
KUWAIT_PUBLIC_IDS = """
YCOs3zFu4qXDnuELx9YV 10-55768 Own5KxNVTyYIsfgcpJBN 1-14728 jGhafGjTq7uHEeScbhRG 1-15925 6oFQEyo8U0RX6oNaUjns 10-58892
CzdeCVfG2x0zHIhlWIbo 10-14996 JXu0B6bftg1mnVUQeZ6y 1-53844 MGBlKBkGAjZQhtGFCJqy 1-43985 OEIASkbNNGSc5fm8H2oM 1-22515
yQjHJAjqXTmQuJiWHaI3 10-12191 9VlElAJiVIeIMRSQJrTY 10-61938 KPiwIDrulfdYXBW8TqL0 10-44191 QfzLWo7bT98d9JEbI1wz 10-49473
RwMsXkm1jF97MDD6Veai 10-35392 Vr5DIrHv8C8q89LN0h4y 10-58762 WGKvtyqAnxH209uc1bjo 10-32842 cZAfeWwBIFskYNe8xqai 10-4466
N5OB0MWt5XvWrUQFq8l5 11-32459 NjZSk15e9SFoux8YHVb6 10-99903 XLKpDwnnA8beawzDwLcT 10-82603 Z5XeWYcL1fcssVUHFHZZ 10-91769
jObXqnArEsZSDfF54S0s 12-20735 pCQMANtofqytwWwSsjTO 10-86407 qSl8CgYhtLf8Lfzxmuht 10-81212 u928F0fPkCYPStbRQirY 10-81555
wVu7AfXwv0kHTY14tSoi 10-85433 DwSXDK88Ljlx2CSrR8DQ 11-63865 H3FZTMD5SIGVT9EOHLMT 11-41348 a49ca0w4fEBQtGG5mPfi 13-54818
crBcKfKHPoI6aXxAQLeG 11-36932 fEKJybdgHtSkcdQb0cJj 11-39076 j2n00FytYtpA1MjEf9x7 11-56275 2is8bef4KhClZCrSk9lq 11-74611
9BgZWHpGAz7Sai5SxQ56 11-54865 G5F7sr2sFAwrSrgZcPm3 12-20610 SIJNWBy0M1pZjLTZr6bo 11-96648 5BwlM7CJXGDpdMhcFpvM 12-42174
71oJfnnXacHJqaQYzRGo 12-3936 Dei1ksm2hczof7LPNTye 14-24611 DoB7R1lDvmybolIS2Qiv 12-20862 ZFKaK6j6ZgfdEGOW19O3 12-55777
orA2Y7bSOGPwurn4E7cX 12-83471 usI5TwWPxPKie1wnHWB6 12-62494 LHbLUjNcECmCvtSPNhtv 13-15808 LQbxq2Md1LrnukohSrjw 20-59143
OlerWYdJHn61MJFhAqql 13-35869 TLvMHdg2tRYsyD6ckQjZ 13-24937 U5ONar4HBjunXFI6qBNw 13-25292 Z7BYbdGKrMf0yXwbifEI 12-8972
tD8Y7uyfkcGX6yFJCLGv 13-46705 N6C2GylADMB3EHnUbmEK 13-38422
""".split()
PUBLIC_DIR = WORK / "kuwait_public"
PUBLIC_DIR.mkdir(exist_ok=True)
public = []
for image_id, key in zip(KUWAIT_PUBLIC_IDS[::2], KUWAIT_PUBLIC_IDS[1::2]):
    target = PUBLIC_DIR / f"{key}.jpg"
    try:
        if not target.exists() or target.stat().st_size < 1000:
            urllib.request.urlretrieve(KUWAIT_PUBLIC.format(image_id), target)
        if cv2.imread(str(target)) is not None:
            public.append((str(target), key))
    except Exception as error:
        print("could not fetch", key, "-", type(error).__name__)
print("platform regression photos:", len(public))
assert len(public) >= 30, "the platform regression set is required (turn Internet on in the notebook settings)"

# %%
# ===================================================================== 6. CRNN (same architecture as the platform reader)
VOCAB = json.loads((BASE_DIR / "vocab.json").read_text(encoding="utf-8"))["vocab"] if (BASE_DIR / "vocab.json").exists() \
    else json.loads((PLATFORM_DIR / "vocab.json").read_text(encoding="utf-8"))["vocab"]
BLANK, CHAR_TO_ID = 0, {c: i for i, c in enumerate(VOCAB)}

class CRNN(nn.Module):
    def __init__(self, num_classes=len(VOCAB)):
        super().__init__()
        mb = torchvision.models.mobilenet_v3_small(weights=None).features
        mb[0][0] = nn.Conv2d(1, 16, 3, stride=(2, 1), padding=1, bias=False)
        self.backbone = mb[:9]
        self.drop = nn.Dropout(0.2)
        self.rnn = nn.LSTM(48, 128, num_layers=2, bidirectional=True, batch_first=True, dropout=0.25)
        self.head = nn.Linear(256, num_classes)
    def forward(self, x):
        f = self.backbone(x).mean(dim=2).permute(0, 2, 1)
        out, _ = self.rnn(self.drop(f))
        return self.head(self.drop(out)).log_softmax(-1)

class Lines(Dataset):
    def __init__(self, frame, train):
        self.df, self.train = frame.reset_index(drop=True), train
    def __len__(self):
        return len(self.df)
    def __getitem__(self, i):
        img, text = self.df.line[i], self.df.text[i]
        if self.train and random.random() < 0.5:
            m = cv2.getRotationMatrix2D((Layout.LINE_W / 2, Layout.LINE_H / 2), random.uniform(-2.5, 2.5), random.uniform(0.92, 1.05))
            m[:, 2] += (random.uniform(-5, 5), random.uniform(-2, 2))
            img = cv2.warpAffine(img, m, (Layout.LINE_W, Layout.LINE_H), borderMode=cv2.BORDER_REPLICATE)
        x = torch.from_numpy(img).float().div(255).sub(0.5).div(0.5).unsqueeze(0)
        return x, torch.tensor([CHAR_TO_ID[c] for c in text], dtype=torch.long)

def collate(batch):
    xs, ys = zip(*batch)
    return torch.stack(xs), torch.cat(ys), torch.tensor([len(y) for y in ys])

def decode(log_probs):
    out = []
    for seq in log_probs.argmax(-1).cpu().numpy():
        chars, prev = [], BLANK
        for c in seq:
            if c != prev and c != BLANK:
                chars.append(VOCAB[c])
            prev = c
        out.append("".join(chars))
    return out

def line_exact(model, frame):
    if len(frame) == 0:
        return None
    model.eval(); right = 0
    with torch.no_grad():
        for x, y, n in DataLoader(Lines(frame, False), batch_size=256, collate_fn=collate):
            truth = ["".join(VOCAB[i] for i in seg.tolist()) for seg in torch.split(y, n.tolist())]
            right += sum(a == b for a, b in zip(decode(model(x.to(DEVICE))), truth))
    return right / len(frame)

model = CRNN().to(DEVICE)
model.load_state_dict(torch.load(BASE_DIR / "plate_line_reader.pt", map_location=DEVICE))
train_df, val_df = lines[lines.split == "train"], lines[lines.split == "val"]
print("base model, station val line exact:", line_exact(model, val_df))

# %%
# ===================================================================== 7. Fine-tune (best epoch = station VAL photos)
ctc = nn.CTCLoss(blank=BLANK, zero_infinity=True)
optim = torch.optim.AdamW(model.parameters(), lr=LR, weight_decay=1e-3)
train_dl = DataLoader(Lines(train_df, True), batch_size=BATCH, shuffle=True, collate_fn=collate, drop_last=len(train_df) > BATCH)
sched = torch.optim.lr_scheduler.CosineAnnealingLR(optim, T_max=EPOCHS * max(1, len(train_dl)))
BEST = WORK / "station_reader_best.pt"
best, history = line_exact(model, val_df), []
torch.save(model.state_dict(), BEST)                          # the base itself is the score to beat
for epoch in range(EPOCHS):
    for p in model.backbone.parameters():
        p.requires_grad = epoch >= FREEZE_BACKBONE_EPOCHS
    model.train(); total, n = 0.0, 0
    for x, y, lengths in train_dl:
        log_probs = model(x.to(DEVICE))
        loss = ctc(log_probs.permute(1, 0, 2), y, torch.full((x.size(0),), log_probs.size(1), dtype=torch.long), lengths)
        optim.zero_grad(set_to_none=True); loss.backward(); nn.utils.clip_grad_norm_(model.parameters(), 5.0)
        optim.step(); sched.step()
        total += float(loss) * len(lengths); n += len(lengths)
    acc = line_exact(model, val_df)
    history.append({"epoch": epoch + 1, "loss": total / max(n, 1), "val_exact": acc})
    mark = ""
    if acc > best:
        best, mark = acc, "  <- best"
        torch.save(model.state_dict(), BEST)
    print(f"epoch {epoch + 1:02d}  loss {total / max(n, 1):.4f}  station val {acc:.4f}{mark}")
model.load_state_dict(torch.load(BEST, map_location=DEVICE))

# %%
# ===================================================================== 8. Export (ONE self-contained ONNX) + package
PKG = WORK / f"station_package_{NEW_VERSION}"
shutil.rmtree(PKG, ignore_errors=True); PKG.mkdir()
model.eval().cpu()
dummy = torch.randn(2, 1, Layout.LINE_H, Layout.LINE_W)
torch.onnx.export(model, dummy, str(PKG / "plate_line_reader.onnx"), input_names=["lines"], output_names=["log_probs"],
                  dynamic_axes={"lines": {0: "batch"}, "log_probs": {0: "batch"}}, opset_version=17)
onnx.save_model(onnx.load(str(PKG / "plate_line_reader.onnx")), str(PKG / "plate_line_reader.onnx"), save_as_external_data=False)
for extra in PKG.glob("*.onnx.data"):
    extra.unlink()
onnx.checker.check_model(onnx.load(str(PKG / "plate_line_reader.onnx")))
sess = ort.InferenceSession(str(PKG / "plate_line_reader.onnx"), providers=["CPUExecutionProvider"])
with torch.no_grad():
    diff = float(np.abs(sess.run(None, {"lines": dummy.numpy()})[0] - model(dummy).numpy()).max())
assert diff < 1e-3, f"ONNX differs from PyTorch ({diff})"
torch.save(model.state_dict(), PKG / "plate_line_reader.pt")          # base weights for this station's NEXT fine-tune
(PKG / "vocab.json").write_text(json.dumps({"blank": 0, "vocab": VOCAB}, indent=1), encoding="utf-8")
(PKG / "model_card.json").write_text(json.dumps({"kind": "plate", "version": NEW_VERSION, "tenantId": TENANT_ID, "jobId": JOB_ID,
    "baseVersion": BASE_VERSION, "platformVersion": PLATFORM_VERSION, "trained": "line reader only (detector + layout: platform)",
    "created": time.strftime("%Y-%m-%d %H:%M"), "epochs": EPOCHS, "lr": LR}, indent=1), encoding="utf-8")
model.to(DEVICE)

# %%
# ===================================================================== 9. End-to-end scores: base vs new, exactly as the server reads
new_reader = Plate_Reader(PKG, shared_detector=platform)
if base_reader is None:                       # the station's current model: its ONNX was not in the bundle -> export it
    base_pkg = WORK / "base_package"
    shutil.rmtree(base_pkg, ignore_errors=True); base_pkg.mkdir()
    old = CRNN(); old.load_state_dict(torch.load(BASE_DIR / "plate_line_reader.pt", map_location="cpu")); old.eval()
    torch.onnx.export(old, dummy, str(base_pkg / "plate_line_reader.onnx"), input_names=["lines"], output_names=["log_probs"],
                      dynamic_axes={"lines": {0: "batch"}, "log_probs": {0: "batch"}}, opset_version=17)
    onnx.save_model(onnx.load(str(base_pkg / "plate_line_reader.onnx")), str(base_pkg / "plate_line_reader.onnx"), save_as_external_data=False)
    shutil.copy2(PKG / "vocab.json", base_pkg / "vocab.json")
    base_reader = Plate_Reader(base_pkg, shared_detector=platform)

def exact(reader, items):
    right = 0
    for path, key in items:
        img = cv2.imread(path)
        res = reader.read(img) if img is not None else None
        right += bool(res and res.plate_key == key)
    return right / max(len(items), 1)

station_test = [(r.path, r.plate_key) for r in labels[labels.split == "test"].itertuples()]
station_val = [(r.path, r.plate_key) for r in labels[labels.split == "val"].itertuples()]
metrics = {
    "station_test": {"n": len(station_test), "base_exact": exact(base_reader, station_test), "new_exact": exact(new_reader, station_test)},
    "station_val": {"n": len(station_val), "base_exact": exact(base_reader, station_val), "new_exact": exact(new_reader, station_val)},
    "platform_test": {"n": len(public), "base_exact": exact(base_reader, public), "new_exact": exact(new_reader, public)},
    "train_samples": int((labels.split == "train").sum()), "epochs": EPOCHS, "history": history,
    "photos_without_plate": no_plate,
}
(PKG / "metrics.json").write_text(json.dumps(metrics, indent=1), encoding="utf-8")
print(json.dumps({k: v for k, v in metrics.items() if k != "history"}, indent=1))

# same rule the server applies (Backend/src/Common/Ai/Model_Rules.ts) - shown here only as a preview
st, pf = metrics["station_test"], metrics["platform_test"]
ok = st["n"] >= 20 and st["new_exact"] > st["base_exact"] and pf["new_exact"] >= pf["base_exact"] - 0.005
print("\nPREVIEW:", "eligible - the owner will be offered 'Use it'" if ok else "NOT eligible - the station keeps its current model")

# %%
# ===================================================================== 10. The package zip to upload
ZIP = WORK / f"station_package_{NEW_VERSION}.zip"
with zipfile.ZipFile(ZIP, "w", zipfile.ZIP_DEFLATED) as z:
    for f in ["plate_line_reader.onnx", "plate_line_reader.pt", "vocab.json", "model_card.json", "metrics.json"]:
        z.write(PKG / f, f)
print(f"{ZIP.name}: {ZIP.stat().st_size / 1e6:.1f} MB -> Admin Console > AI training > job {JOB_ID[:8]} > Upload package")
# the station's photos are no longer needed here
shutil.rmtree(WORK / "bundle", ignore_errors=True)
print("Now delete the bundle dataset from Kaggle (Datasets > the bundle > Settings > Delete).")
