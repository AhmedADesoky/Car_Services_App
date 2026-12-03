# %% [markdown]
# # Face Recognition · Full Pipeline (Kaggle, one notebook) · v1.3
#
# One notebook that does what the seven face notebooks do, end to end, for **worker attendance (1:1 verification)**:
#
# | Step | What happens | Was notebook |
# |---|---|---|
# | 1 | Install packages, settings, GPU check | – |
# | 2 | Download data: aligned training faces (WebFace 112×112), LFW, the CFP-FP / CPLFW / AgeDB-30 / CALFW pair sets, the YuNet face detector | 01 |
# | 3 | Face detection + 5 landmarks (YuNet) and alignment to the 112×112 template | 02 |
# | 4 | Train **MobileFaceNet** (512-d embedding) with the **AdaFace** loss, workshop-style augmentation and an EMA copy of the weights (or load trained weights) | 03 |
# | 5 | **App-mode test** (template of 3–5 photos vs a new photo, millions of stranger pairs, threshold on half the people, measured on the other half), **robustness** per condition, standard benchmarks | 05 |
# | 6 | Enrollment quality gates (one dominant face, size, blur, light, pose) + 3–5 frame template + gate tests | 07 |
# | 7 | Export ONE self-contained ONNX file (flip inside), parity, latency, int8 check, **release checks**, checksums, zip, **download** | 06 |
#
# **What changed in 1.3** (v1.2: LFW 98.8 %, TAR 96.4 % at FAR 0.1 %, spec missed by 1 false accept out of 3 000)
# * **The spec is measured the way the app works**: a template of 3–5 photos vs one new photo, on every LFW photo. The
#   threshold for FAR 0.1 % is set on half of the people (millions of stranger scores, not 3 000) and FAR / FRR are
#   measured on the **other half**, with 95 % confidence intervals.
# * **Flip inside the ONNX graph**: the exported model scores the face and its mirror image, exactly like the evaluation,
#   so the threshold in the model card is valid in the app and on the server (in v1.2 it was not).
# * **Robustness tests**: FRR / FAR for dark, low-res, motion blur, JPEG, colour cast, side light, glasses, cap, mask.
# * **Release checks**: one pass/fail table (spec, robustness, ONNX parity, flip, size, latency, int8, gates) saved in the
#   model card; `release_ready` is true only when every required check passes.
# * **Re-use trained weights**: `FACE_INIT_WEIGHTS` skips training and only tests + exports (≈ 30 min instead of 4–7 h).
# * **Download**: the last cell downloads the zip (Colab), shows a link (Kaggle) and copies it to Google Drive if mounted;
#   `checksums.sha256` lets the backend verify the files.
#
# **What changed in 1.2** (v1.1 full run: LFW 98.6 %, TAR 95.1 % at FAR 0.1 %; still rising at epoch 30)
# * **The spec check matches check-in**: the FAR 0.1 % threshold and the FRR ≤ 3 % check use LFW (photos from the same
#   period, like an enrollment selfie vs. today's check-in), clean + dark/low-res. AgeDB-30 / CALFW (years-to-decades age
#   gaps) and CFP-FP / CPLFW (side poses) are still measured, but **report only**: in v1.1 they set the pooled threshold and
#   gave a misleading FRR of 31 %.
# * **Dominant-face gate**: a frame is accepted when one face is clearly the biggest (coworkers in the background are
#   fine); only two faces of similar size are rejected.
# * `full` trains **40 epochs** (v1.1 was still improving at 30).
# * **Impostor check**: the highest-scoring different-person pairs of every set are printed and saved as an image, to spot
#   mislabelled or duplicate pairs (v1.1: CPLFW TAR 64 % at FAR 1 % but 0.5 % at FAR 0.1 %).
#
# **What changed in 1.1**
# * `full` is the default: every image of every person with 2+ photos.
# * **Workshop augmentation**: cap / sunglasses / mask occlusion, motion blur, JPEG compression, colour casts from workshop
#   lights, sensor noise, more low-resolution frames.
# * **EMA weights** (a moving average of the model): usually a steadier, slightly better final model.
# * **Honest checkpoint choice**: the best epoch is picked on **CFP-FP + CPLFW** (pose sets), never on the test sets.
# * **More tests**: LFW (aligned by our own YuNet, like the app), **AgeDB-30** (age gap) and **CALFW** (age gap, hard
#   negatives).
# * **Resume**: a stopped run continues from the last finished epoch (`runs_face/face_last.pt`).
# * The ONNX export is **one file** (no `.onnx.data` next to it).
#
# Notebook 04 (distillation from a large server teacher) is the next step if this run still misses the spec.
#
# **How to run on Kaggle / Colab**
# 1. Kaggle: *Create → New Notebook → File → Import Notebook* → upload this `.ipynb`. Colab: *File → Upload notebook*.
# 2. GPU on (Kaggle: **GPU T4 x2** or P100, Colab: **L4** or better) and **Internet = On**.
# 3. *Run All*. `full` (40 epochs) takes about 4 h on an L4 and ~7 h on a T4 / P100 (Kaggle allows 12 h; a stopped run
#    resumes). `quick` ≈ 40 min (a check, not a model).
#    **Test + export only** (no training): set `INIT_WEIGHTS` below to the v1.2 `mobilefacenet.pt`, its package folder or
#    its zip (Kaggle: *Add Input → Upload* the zip as a dataset; Colab: upload it or put it on Drive).
# 4. The last cell downloads `face_package_<version>.zip` (Colab) or prints a link (Kaggle; also in the *Output* tab).
#
# **Licence note.** The public WebFace (CASIA-WebFace) images and the evaluation sets are for research only. This notebook is
# for building and measuring the pipeline; before a commercial launch, retrain on a licensed dataset (same notebook,
# change `TRAIN_DATASET`). Station faces are **never** used for training: the apps store only templates (embeddings).

# %%
# ===================================================================== 1. Settings
import os, json as _json
RUN_MODE = os.environ.get("FACE_RUN_MODE", "full")   # "full" | "quick" | "smoke" (tiny CPU test)

TRAIN_DATASET = "yakhyokhuja/webface-112x112"   # aligned 112×112 faces, one folder per person
LFW_DATASET = "jessicali9530/lfw-dataset"       # Labeled Faces in the Wild + official pairs.csv
YUNET_URL = "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
# Standard pair sets, already aligned to 112×112 (InsightFace .bin format), pinned to one revision
VAL_HF_REPO = "gaunernst/face-recognition-eval"
VAL_HF_REVISION = "9921cccf7bc4b317c3021c0eb9d1330d3d732fc0"
SELECT_SETS = ["cfp_fp", "cplfw"]       # pick the best epoch on these (side poses) - never on a test set
TEST_SETS = ["agedb_30", "calfw"]       # age-gap sets: report only (check-in compares with a recent enrollment)
# The spec check and the operating threshold use the app-mode test on every LFW photo (section 8a).

# Optional local folders instead of downloading (same layout as the downloads)
TRAIN_DIR = os.environ.get("FACE_TRAIN_DIR")   # <root>/<person>/<image>.jpg
LFW_DIR = os.environ.get("FACE_LFW_DIR")       # folder that holds pairs.csv and lfw-deepfunneled/
VAL_DIR = os.environ.get("FACE_VAL_DIR")       # folder that holds cfp_fp.bin, cplfw.bin, agedb_30.bin, calfw.bin
RUNS_DIR = os.environ.get("FACE_RUNS_DIR")     # e.g. a mounted Google Drive folder, so a resume survives a new VM

# Trained weights to test + export instead of training: mobilefacenet.pt, a face_package folder or its .zip.
# Empty = train. Kaggle example: "/kaggle/input/face-package-1-2-0-kw/face_package_1.2.0-kw.zip"
INIT_WEIGHTS = os.environ.get("FACE_INIT_WEIGHTS", "")

MODEL_VERSION = "1.3.0-kw"
CFG = {
    "smoke": dict(max_ids=60, max_per_id=20, min_per_id=4, epochs=1, batch=32, lr=0.05, workers=0, eval_pairs=600,
                  emb_dim=512, ema=0.99),
    "quick": dict(max_ids=None, max_per_id=60, min_per_id=10, epochs=8, batch=256, lr=0.1, workers=None, eval_pairs=None,
                  emb_dim=512, ema=0.999),
    "full":  dict(max_ids=None, max_per_id=None, min_per_id=2, epochs=40, batch=256, lr=0.1, workers=None, eval_pairs=None,
                  emb_dim=512, ema=0.9995),
}[RUN_MODE]
CFG.update(_json.loads(os.environ.get("FACE_CFG_OVERRIDES", "{}")))   # e.g. '{"epochs": 12}'
RESUME = os.environ.get("FACE_RESUME", "1") == "1"   # continue from runs_face/face_last.pt when it exists
FAR_TARGET = 1e-3        # spec: FAR 0.1 %
FRR_TARGET = 0.03        # spec: FRR 3 % at that FAR
FAR_TOLERANCE = 1.25     # unseen people: FAR may land a little above the target it was set for (sampling)
APP_TRIALS = 5           # app-mode test: enrollments per person (3-5 random photos each)
# Robustness: highest FRR allowed per condition at the operating threshold (starting points; tighten with real data).
# "mask" is report only: the app asks the worker to lower the mask.
ROBUSTNESS_FRR_MAX = {"dark": 0.08, "low_res": 0.08, "motion_blur": 0.08, "jpeg_q25": 0.05, "colour_cast": 0.05,
                      "side_light": 0.08, "glasses": 0.10, "cap": 0.10, "dark_low_res": 0.12}
SIZE_MB_MAX = 10.0       # spec: face model under 10 MB
LATENCY_MS_MAX = 60.0    # one face, both flips, 1 CPU thread (a mid-range phone core is about this speed)
INT8_FRR_DROP_MAX = 0.01 # int8 model may lose at most 1 point of FRR (report only until the LiteRT build)
print("RUN_MODE:", RUN_MODE, CFG, "| init weights:", INIT_WEIGHTS or "none (train)")

# %%
# ===================================================================== 1b. Install packages (Kaggle / Colab have most of them)
import importlib, subprocess, sys

def ensure(module, package=None):
    try:
        importlib.import_module(module)
    except ImportError:
        print("installing", package or module)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", package or module], check=True)

for module, package in [("cv2", "opencv-python-headless"), ("onnx", "onnx"), ("onnxruntime", "onnxruntime"),
                        ("kagglehub", "kagglehub"), ("huggingface_hub", "huggingface_hub")]:
    ensure(module, package)

# %%
# ===================================================================== 1c. Imports, paths, seed, device
import copy, csv, itertools, json, math, pickle, random, shutil, time, warnings, zipfile, urllib.request
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

assert hasattr(cv2, "FaceDetectorYN"), "OpenCV >= 4.8 is needed for the YuNet face detector"
# With mixed precision the gradient scaler skips the very first optimizer step while it calibrates; PyTorch then warns
# that the scheduler stepped first. It costs one step out of tens of thousands.
warnings.filterwarnings("ignore", message="Detected call of `lr_scheduler.step\\(\\)` before `optimizer.step\\(\\)`")

ON_KAGGLE = Path("/kaggle/working").exists()
WORK = Path("/kaggle/working") if ON_KAGGLE else Path.cwd() / "Kaggle_Work_Face"
DATA = WORK / "data"
RUNS = Path(RUNS_DIR) if RUNS_DIR else WORK / "runs_face"
PKG = WORK / f"face_package_{MODEL_VERSION}"
for d in (DATA, RUNS, PKG):
    d.mkdir(parents=True, exist_ok=True)

SEED = 42
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
WORKERS = CFG["workers"] if CFG["workers"] is not None else min(8, os.cpu_count() or 2)
print("Work dir:", WORK, "| device:", DEVICE, torch.cuda.get_device_name(0) if DEVICE == "cuda" else "", "| workers:", WORKERS)

# %% [markdown]
# ## 2. Download the data
# * **Training**: WebFace 112×112, already aligned, one folder per person.
# * **LFW** (deep-funneled) and its official 6 000 pairs: aligned here by **our own YuNet + template**, exactly like the app.
# * **CFP-FP, CPLFW** (side poses) choose the best epoch; **AgeDB-30, CALFW** (age gaps) are test sets. Each has 6 000–7 000
#   pairs in 10 folds, already aligned (InsightFace `.bin`).
# * **Detector**: YuNet (OpenCV Zoo, MIT licence), 230 KB, gives the face box and 5 landmarks.
#
# The `.bin` files are Python pickles. They are read with a **restricted unpickler** that only allows the three numpy
# names such a file needs, so a tampered file cannot run code.

# %%
# ===================================================================== 2. Download
import kagglehub
from huggingface_hub import hf_hub_download

def find_identity_root(root, min_dirs=2):
    """Folder whose sub-folders are people (each holding images). Works for nested Kaggle layouts."""
    root = Path(root)
    best, best_n = None, 0
    folders = itertools.chain([root], (p for p in root.rglob("*") if p.is_dir()))   # lazy: never list a 500k-file tree
    for folder in folders:
        try:
            subs = [s for s in folder.iterdir() if s.is_dir()]
        except OSError:
            continue
        if len(subs) < min_dirs:
            continue
        sample = subs[:20]
        with_images = sum(1 for s in sample if any(f.suffix.lower() in (".jpg", ".jpeg", ".png") for f in list(s.iterdir())[:5]))
        if with_images >= max(1, len(sample) // 2) and len(subs) > best_n:
            best, best_n = folder, len(subs)
        if best_n > 1000:          # big enough: stop walking a 500k-file tree
            break
    if best is None:
        raise FileNotFoundError(f"no identity folders under {root}")
    return best

train_root = find_identity_root(TRAIN_DIR or kagglehub.dataset_download(TRAIN_DATASET))
lfw_base = Path(LFW_DIR or kagglehub.dataset_download(LFW_DATASET))
pairs_csv = next(lfw_base.rglob("pairs.csv"))
lfw_images = find_identity_root(next(p for p in lfw_base.rglob("lfw-deepfunneled") if p.is_dir()))
print("training faces:", train_root)
print("LFW images:", lfw_images, "| pairs:", pairs_csv)

def pair_set_file(name):
    """<name>.bin from FACE_VAL_DIR, else from the pinned Hugging Face revision; None when it cannot be had."""
    if VAL_DIR and (Path(VAL_DIR) / f"{name}.bin").exists():
        return Path(VAL_DIR) / f"{name}.bin"
    try:
        return Path(hf_hub_download(VAL_HF_REPO, f"{name}.bin", repo_type="dataset", revision=VAL_HF_REVISION,
                                    local_dir=str(DATA / "pair_sets")))
    except Exception as error:          # no internet / repo gone: the run still works, with fewer tests
        print(f"could not get {name}.bin: {error}")
        return None

pair_set_files = {name: pair_set_file(name) for name in SELECT_SETS + TEST_SETS}
print("pair sets:", {k: (v.name if v else None) for k, v in pair_set_files.items()})

yunet_path = DATA / "face_detection_yunet_2023mar.onnx"
if not yunet_path.exists() or yunet_path.stat().st_size < 100_000:
    urllib.request.urlretrieve(YUNET_URL, yunet_path)
assert yunet_path.stat().st_size > 100_000, "YuNet download failed (got a Git LFS pointer?)"
print("YuNet:", yunet_path, yunet_path.stat().st_size // 1024, "KB")

# %% [markdown]
# ## 3. Detection, landmarks and alignment
# YuNet returns the face box, a score and 5 landmarks (2 eyes, nose tip, 2 mouth corners). A similarity transform maps the
# landmarks onto the standard 112×112 template, so every face reaches the model at the same position and scale.
# The template is **measured on the training images** so test-time alignment matches training exactly; it is saved in
# the model card and the apps must use the same numbers.

# %%
# ===================================================================== 3. YuNet + alignment
ARCFACE_TEMPLATE = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
                             [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)

_detector = cv2.FaceDetectorYN.create(str(yunet_path), "", (320, 320), 0.6, 0.3, 50)

def detect_faces(bgr):
    """-> list of dicts {box:(x,y,w,h), score, landmarks: 5x2 (image-left eye, image-right eye, nose, left mouth, right mouth)}"""
    h, w = bgr.shape[:2]
    _detector.setInputSize((w, h))
    _, faces = _detector.detect(bgr)
    out = []
    if faces is None:
        return out
    for f in faces:
        lm = f[4:14].reshape(5, 2).astype(np.float32)
        eyes = lm[:2][np.argsort(lm[:2, 0])]          # sort by x so the order never depends on the detector's naming
        mouth = lm[3:5][np.argsort(lm[3:5, 0])]
        out.append(dict(box=tuple(float(v) for v in f[:4]), score=float(f[14]), landmarks=np.vstack([eyes, lm[2:3], mouth])))
    return sorted(out, key=lambda d: d["box"][2] * d["box"][3], reverse=True)

def align(bgr, landmarks, template=None, size=112):
    template = ARCFACE_TEMPLATE if template is None else template
    matrix, _ = cv2.estimateAffinePartial2D(landmarks.astype(np.float32), template, method=cv2.LMEDS)
    if matrix is None:
        return None
    return cv2.warpAffine(bgr, matrix, (size, size), borderMode=cv2.BORDER_REPLICATE)

def detect_on_crop(bgr, pad=56):
    """Training crops are tight (the face fills the image): pad before detection, then shift landmarks back."""
    padded = cv2.copyMakeBorder(bgr, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(0, 0, 0))
    faces = detect_faces(padded)
    if not faces:
        return None
    return faces[0]["landmarks"] - pad

# Measure where the landmarks sit in the training images -> the template used everywhere else
all_ids = sorted(p for p in train_root.iterdir() if p.is_dir())
probe = []
for person in random.sample(all_ids, min(150, len(all_ids))):
    files = sorted(person.glob("*.jpg"))[:2]
    for f in files:
        img = cv2.imread(str(f))
        if img is not None and img.shape[:2] == (112, 112):
            lm = detect_on_crop(img)
            if lm is not None:
                probe.append(lm)
measured = np.mean(probe, axis=0).astype(np.float32) if probe else None
if measured is not None and len(probe) >= 20:
    shift = float(np.abs(measured - ARCFACE_TEMPLATE).mean())
    print(f"landmarks found on {len(probe)} training crops; mean distance to the standard template: {shift:.2f} px")
    TEMPLATE = measured if shift > 1.5 else ARCFACE_TEMPLATE
else:
    print("could not measure the training template, using the standard one")
    TEMPLATE = ARCFACE_TEMPLATE
print("alignment template:\n", np.round(TEMPLATE, 2))

def face_crop(bgr):
    """Full image -> aligned 112×112 face (largest face), or a centre crop when no face is found."""
    faces = detect_faces(bgr)
    if faces:
        aligned = align(bgr, faces[0]["landmarks"], TEMPLATE)
        if aligned is not None:
            return aligned, True
    h, w = bgr.shape[:2]
    s = int(min(h, w) * 0.5)
    y0, x0 = (h - s) // 2 + int(s * 0.06), (w - s) // 2
    return cv2.resize(bgr[y0:y0 + s, x0:x0 + s], (112, 112), interpolation=cv2.INTER_AREA), False

# %% [markdown]
# ## 4. Training set and workshop augmentation
# One class per person. People with too few photos are skipped (they do not help a margin loss); `quick` also caps very
# large folders. `smoke` keeps a tiny subset so the whole notebook runs on a CPU.
#
# Augmentation copies what a station phone really sees, each with a small probability so most images stay clean:
#
# | Effect | Station reason |
# |---|---|
# | flip, small shift / zoom | a slightly different detection |
# | cap brim, sunglasses, mask (dark / coloured band) | workers wear caps, safety glasses, masks |
# | low resolution, motion blur | phone held at arm's length, worker still walking |
# | brightness, colour cast (sodium orange, cold fluorescent) | dim bays, workshop lamps, sun at the door |
# | sensor noise, JPEG compression | cheap front cameras, compressed frames |
# | grey | IR / night mode on some phones |

# %%
# ===================================================================== 4. Training list + data loader
samples, class_names = [], []
for person in all_ids:
    files = sorted(f for f in person.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png"))
    if len(files) < CFG["min_per_id"]:
        continue
    if CFG["max_per_id"]:
        random.Random(len(class_names)).shuffle(files)
        files = files[:CFG["max_per_id"]]
    label = len(class_names)
    class_names.append(person.name)
    samples += [(str(f), label) for f in files]
    if CFG["max_ids"] and len(class_names) >= CFG["max_ids"]:
        break
NUM_CLASSES = len(class_names)
print(f"training: {len(samples)} images of {NUM_CLASSES} people")

MEAN, STD = 127.5, 127.5      # the model sees (pixel - 127.5) / 127.5, RGB
EYE_Y, MOUTH_Y = int(TEMPLATE[:2, 1].mean()), int(TEMPLATE[3:, 1].mean())   # where eyes / mouth sit in the 112 crop

def occlude(rgb, rng, kind=None):
    """One accessory: cap brim (top, kind 0), sunglasses (eye band, 1) or a mask (lower face, 2)."""
    rgb = rgb.copy()
    kind = rng.integers(3) if kind is None else kind
    colour = rng.integers(0, 256, size=3) if rng.random() < 0.5 else np.full(3, rng.integers(0, 60))
    if kind == 0:                                   # cap brim: dark band from the top
        rgb[:int(rng.integers(EYE_Y - 30, EYE_Y - 10)), :] = (rgb[:1, :] * 0 + colour * 0.3).astype(np.uint8)
    elif kind == 1:                                 # sunglasses / safety glasses
        half = int(rng.integers(6, 11))
        x0, x1 = int(rng.integers(18, 30)), int(rng.integers(82, 94))
        rgb[EYE_Y - half:EYE_Y + half, x0:x1] = (rgb[EYE_Y - half:EYE_Y + half, x0:x1] * 0.25 + colour * 0.5).clip(0, 255).astype(np.uint8)
    else:                                           # mask from just under the nose
        rgb[int(rng.integers(MOUTH_Y - 22, MOUTH_Y - 12)):, int(rng.integers(8, 22)):int(rng.integers(90, 104))] = colour
    return rgb

def motion_blur(rgb, rng):
    k = int(rng.choice([3, 5, 7, 9]))
    kernel = np.zeros((k, k), np.float32)
    kernel[k // 2, :] = 1.0 / k
    rot = cv2.getRotationMatrix2D((k / 2 - 0.5, k / 2 - 0.5), float(rng.uniform(0, 180)), 1.0)
    kernel = cv2.warpAffine(kernel, rot, (k, k))
    return cv2.filter2D(rgb, -1, kernel / max(kernel.sum(), 1e-6))

def augment(rgb, rng):
    rgb = np.ascontiguousarray(rgb)
    if rng.random() < 0.5:
        rgb = np.ascontiguousarray(rgb[:, ::-1])
    if rng.random() < 0.5:     # small shift / zoom, like a slightly different detection
        s = rng.uniform(0.92, 1.08); tx, ty = rng.uniform(-4, 4, size=2)
        m = np.array([[s, 0, (1 - s) * 56 + tx], [0, s, (1 - s) * 56 + ty]], np.float32)
        rgb = cv2.warpAffine(rgb, m, (112, 112), borderMode=cv2.BORDER_REPLICATE)
    if rng.random() < 0.12:    # cap / glasses / mask
        rgb = occlude(rgb, rng)
    if rng.random() < 0.25:    # phone at a distance / cheap camera
        r = int(rng.integers(20, 64))
        rgb = cv2.resize(cv2.resize(rgb, (r, r), interpolation=cv2.INTER_AREA), (112, 112))
    elif rng.random() < 0.1:   # still walking
        rgb = motion_blur(rgb, rng)
    if rng.random() < 0.5:     # light: dim workshop, bright sun
        alpha, beta = rng.uniform(0.5, 1.3), rng.uniform(-35, 30)
        rgb = np.clip(rgb.astype(np.float32) * alpha + beta, 0, 255).astype(np.uint8)
    if rng.random() < 0.2:     # colour cast: sodium lamp (warm) or fluorescent tube (cold)
        gains = np.array([1.15, 1.0, 0.8]) if rng.random() < 0.5 else np.array([0.9, 1.05, 1.15])
        rgb = np.clip(rgb.astype(np.float32) * (gains * rng.uniform(0.9, 1.1, size=3)), 0, 255).astype(np.uint8)
    if rng.random() < 0.15:    # sensor noise
        rgb = np.clip(rgb.astype(np.float32) + rng.normal(0, rng.uniform(3, 10), rgb.shape), 0, 255).astype(np.uint8)
    if rng.random() < 0.25:    # JPEG compression of the camera frame
        ok, buf = cv2.imencode(".jpg", rgb, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(30, 90))])
        if ok:
            rgb = cv2.imdecode(buf, cv2.IMREAD_UNCHANGED)
    if rng.random() < 0.1:
        g = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        rgb = np.stack([g] * 3, axis=-1)
    return np.ascontiguousarray(rgb)

def to_tensor(rgb):
    return torch.from_numpy(((rgb.astype(np.float32) - MEAN) / STD).transpose(2, 0, 1).copy())

class Face_Dataset(torch.utils.data.Dataset):
    def __init__(self, items, train=True):
        self.items, self.train = items, train
    def __len__(self):
        return len(self.items)
    def __getitem__(self, i):
        path, label = self.items[i]
        bgr = cv2.imread(path)
        if bgr is None:
            bgr = np.zeros((112, 112, 3), np.uint8)
        if bgr.shape[:2] != (112, 112):
            bgr = cv2.resize(bgr, (112, 112), interpolation=cv2.INTER_AREA)
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        if self.train:
            rgb = augment(rgb, np.random.default_rng((i * 7919 + int(time.time() * 1000)) % (2 ** 32)))
        return to_tensor(rgb), label

loader = torch.utils.data.DataLoader(Face_Dataset(samples), batch_size=CFG["batch"], shuffle=True, drop_last=True,
                                     num_workers=WORKERS, pin_memory=DEVICE == "cuda", persistent_workers=WORKERS > 0)
print("batches per epoch:", len(loader))

# A look at the augmentation (saved in the package)
_rng = np.random.default_rng(0)
_demo = [cv2.cvtColor(cv2.imread(samples[k][0]), cv2.COLOR_BGR2RGB) for k in range(0, min(len(samples), 400), 50)][:8]
_grid = np.vstack([np.hstack([augment(im, _rng) for im in _demo]) for _ in range(3)])
cv2.imwrite(str(PKG / "augmentation_examples.jpg"), cv2.cvtColor(_grid, cv2.COLOR_RGB2BGR))

# %% [markdown]
# ## 5. Model: MobileFaceNet + AdaFace
# * **MobileFaceNet** (≈1 M parameters, ≈4 MB): depth-wise blocks and a global depth-wise (GDC) head → 512-d embedding.
# * **AdaFace** margin loss: it uses the feature norm as an image-quality signal, so blurry or dark faces get a softer
#   margin. That is what makes it hold up on low-light phone frames at the station.

# %%
# ===================================================================== 5. Model + loss
class Conv_Bn(nn.Sequential):
    def __init__(self, c_in, c_out, k=1, s=1, p=0, groups=1, act=True):
        layers = [nn.Conv2d(c_in, c_out, k, s, p, groups=groups, bias=False), nn.BatchNorm2d(c_out)]
        if act:
            layers.append(nn.PReLU(c_out))
        super().__init__(*layers)

class Depth_Wise(nn.Module):
    def __init__(self, c_in, c_out, s=1, groups=1, residual=False):
        super().__init__()
        self.block = nn.Sequential(Conv_Bn(c_in, groups), Conv_Bn(groups, groups, 3, s, 1, groups=groups),
                                   Conv_Bn(groups, c_out, act=False))
        self.residual = residual
    def forward(self, x):
        y = self.block(x)
        return x + y if self.residual else y

class Mobile_Face_Net(nn.Module):
    def __init__(self, emb_dim=512):
        super().__init__()
        def stage(c, n, groups):
            return nn.Sequential(*[Depth_Wise(c, c, 1, groups, residual=True) for _ in range(n)])
        self.body = nn.Sequential(
            Conv_Bn(3, 64, 3, 2, 1),                       # 56
            Conv_Bn(64, 64, 3, 1, 1, groups=64),
            Depth_Wise(64, 64, 2, 128), stage(64, 4, 128),  # 28
            Depth_Wise(64, 128, 2, 256), stage(128, 6, 256),  # 14
            Depth_Wise(128, 128, 2, 512), stage(128, 2, 256),  # 7
            Conv_Bn(128, 512),
            Conv_Bn(512, 512, 7, 1, 0, groups=512, act=False),  # GDC: 7x7 -> 1x1
        )
        self.head = nn.Sequential(nn.Flatten(), nn.Linear(512, emb_dim, bias=False), nn.BatchNorm1d(emb_dim))
        for m in self.modules():
            if isinstance(m, nn.Conv2d):
                nn.init.kaiming_normal_(m.weight, mode="fan_out")
    def forward(self, x):            # raw features: their norm is the quality signal AdaFace uses
        return self.head(self.body(x))

class Ada_Face(nn.Module):
    def __init__(self, emb_dim, classes, m=0.4, h=0.333, s=64.0, t_alpha=0.01):
        super().__init__()
        self.kernel = nn.Parameter(torch.randn(emb_dim, classes) * 0.01)
        self.m, self.h, self.s, self.t_alpha, self.eps = m, h, s, t_alpha, 1e-3
        self.register_buffer("batch_mean", torch.ones(1) * 20)
        self.register_buffer("batch_std", torch.ones(1) * 100)
    def forward(self, features, labels):
        features = features.float()
        norms = features.norm(dim=1, keepdim=True).clamp_min(1e-6)
        cosine = (features / norms) @ F.normalize(self.kernel, dim=0)
        cosine = cosine.clamp(-1 + self.eps, 1 - self.eps)
        safe = norms.clamp(0.001, 100).detach()
        with torch.no_grad():
            self.batch_mean.mul_(1 - self.t_alpha).add_(self.t_alpha * safe.mean())
            self.batch_std.mul_(1 - self.t_alpha).add_(self.t_alpha * safe.std().nan_to_num(1.0))
        scaler = ((safe - self.batch_mean) / (self.batch_std + self.eps) * self.h).clamp(-1, 1)
        one_hot = torch.zeros_like(cosine).scatter_(1, labels.view(-1, 1), 1.0)
        theta = cosine.acos()
        theta = (theta + one_hot * (-self.m * scaler)).clamp(self.eps, math.pi - self.eps)
        cosine = theta.cos() - one_hot * (self.m + self.m * scaler)
        return F.cross_entropy(cosine * self.s, labels)

model = Mobile_Face_Net(CFG["emb_dim"]).to(DEVICE)
head = Ada_Face(CFG["emb_dim"], NUM_CLASSES).to(DEVICE)
print(f"MobileFaceNet parameters: {sum(p.numel() for p in model.parameters()) / 1e6:.2f} M")

# %% [markdown]
# ## 6. Pair sets and metrics
# Every set is a list of aligned 112×112 RGB faces plus pairs (a, b, same person?). Embeddings use a horizontal flip
# (embedding = normalised sum of both). 10-fold accuracy: the threshold is chosen on 9 folds and scored on the 10th.
# * **LFW**: detected and aligned with **the same YuNet + template** the apps use.
# * **CFP-FP, CPLFW, AgeDB-30, CALFW**: the standard aligned `.bin` files (consecutive images form a pair).

# %%
# ===================================================================== 6. Pair sets + metrics
def read_lfw_pairs(path):
    pairs = []
    with open(path, newline="", encoding="utf-8") as fh:
        for row in csv.reader(fh):
            row = [c.strip() for c in row if c.strip()]
            if len(row) == 3 and row[1].isdigit():
                pairs.append((row[0], int(row[1]), row[0], int(row[2]), 1))
            elif len(row) == 4 and row[1].isdigit():
                pairs.append((row[0], int(row[1]), row[2], int(row[3]), 0))
    return pairs

lfw_pairs = read_lfw_pairs(pairs_csv)
print("LFW pairs:", len(lfw_pairs), "| same:", sum(p[4] for p in lfw_pairs))
if CFG["eval_pairs"]:
    keep = CFG["eval_pairs"] // 2
    lfw_pairs = [p for p in lfw_pairs if p[4] == 1][:keep] + [p for p in lfw_pairs if p[4] == 0][:keep]

def lfw_file(name, number):
    return lfw_images / name / f"{name}_{number:04d}.jpg"

lfw_keys = sorted({(p[0], p[1]) for p in lfw_pairs} | {(p[2], p[3]) for p in lfw_pairs})
lfw_faces, found = {}, 0
for name, number in lfw_keys:
    img = cv2.imread(str(lfw_file(name, number)))
    if img is None:
        continue
    crop, ok = face_crop(img)
    lfw_faces[(name, number)] = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
    found += ok
lfw_pairs = [p for p in lfw_pairs if (p[0], p[1]) in lfw_faces and (p[2], p[3]) in lfw_faces]
print(f"LFW images: {len(lfw_faces)} (face found on {found}) | usable pairs: {len(lfw_pairs)}")
_lfw_keys = list(lfw_faces)
_lfw_index = {k: i for i, k in enumerate(_lfw_keys)}
LFW_SET = dict(name="lfw", images=[lfw_faces[k] for k in _lfw_keys],
               a=np.array([_lfw_index[(p[0], p[1])] for p in lfw_pairs]), b=np.array([_lfw_index[(p[2], p[3])] for p in lfw_pairs]),
               labels=np.array([p[4] for p in lfw_pairs]), contiguous=len(lfw_pairs) == 6000)   # official folds are contiguous

class Safe_Unpickler(pickle.Unpickler):
    """Reads InsightFace .bin files; refuses every global except the numpy array pieces they are made of."""
    ALLOWED = {("numpy.core.multiarray", "_reconstruct"), ("numpy._core.multiarray", "_reconstruct"),
               ("numpy", "ndarray"), ("numpy", "dtype")}
    def find_class(self, module, name):
        if (module, name) not in self.ALLOWED:
            raise pickle.UnpicklingError(f"refused {module}.{name} in a pair-set file")
        try:
            from numpy._core import multiarray as _ma
        except ImportError:
            from numpy.core import multiarray as _ma
        return {"_reconstruct": _ma._reconstruct, "ndarray": np.ndarray, "dtype": np.dtype}[name]

def load_pair_set(name, path, limit=None):
    with open(path, "rb") as fh, warnings.catch_warnings():
        warnings.simplefilter("ignore")
        bins, issame = Safe_Unpickler(fh, encoding="bytes").load()
    same = [int(bool(x)) for x in issame]
    keep = list(range(len(same)))
    if limit and limit < len(same):        # smoke runs: a balanced subset (the files list a fold's same-person pairs first)
        keep = [k for k in keep if same[k]][:limit // 2] + [k for k in keep if not same[k]][:limit // 2]
    images = []
    for k in keep:
        for raw in (bins[2 * k], bins[2 * k + 1]):
            raw = raw.tobytes() if isinstance(raw, np.ndarray) else bytes(raw)
            bgr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
            if bgr.shape[:2] != (112, 112):
                bgr = cv2.resize(bgr, (112, 112), interpolation=cv2.INTER_AREA)
            images.append(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    a = np.arange(0, 2 * len(keep), 2)
    labels = np.array([same[k] for k in keep])
    return dict(name=name, images=images, a=a, b=a + 1, labels=labels, contiguous=len(keep) == len(same))

def load_sets(names):
    out = {}
    for name in names:
        if pair_set_files.get(name):
            out[name] = load_pair_set(name, pair_set_files[name], CFG["eval_pairs"])
            print(f"{name}: {len(out[name]['labels'])} pairs ({int(out[name]['labels'].sum())} same person)")
    return out

select_sets = load_sets(SELECT_SETS)
if not select_sets:
    print("WARNING: no selection set could be loaded - the best epoch is picked on LFW, so LFW numbers are optimistic")

def degrade(rgb, rng):
    """Low light + noise + low resolution: a dim workshop and a cheap front camera."""
    x = (rgb.astype(np.float32) / 255.0) ** 2.0 * 0.55 * 255
    x = x + rng.normal(0, 6, x.shape)
    x = np.clip(x, 0, 255).astype(np.uint8)
    return cv2.resize(cv2.resize(x, (40, 40), interpolation=cv2.INTER_AREA), (112, 112))

@torch.no_grad()
def embed(net, images, batch=256, flip=True, device=None):
    """RGB 112×112 uint8 images -> L2-normalised embeddings (flip TTA = face + mirror image, like the exported ONNX)."""
    net.eval()
    device = device or DEVICE
    out = []
    for i in range(0, len(images), batch):
        x = torch.stack([to_tensor(im) for im in images[i:i + batch]]).to(device)
        f = net(x) + net(torch.flip(x, dims=[3])) if flip else net(x)
        out.append(F.normalize(f.float(), dim=1).cpu())
    return torch.cat(out).numpy()

def pair_scores(net, ps, degraded=False):
    emb = embed(net, ps["images"])
    emb_b = embed(net, [degrade(im, np.random.default_rng(i)) for i, im in enumerate(ps["images"])]) if degraded else emb
    return (emb[ps["a"]] * emb_b[ps["b"]]).sum(axis=1), ps["labels"]

def best_threshold(scores, labels):
    candidates = np.unique(np.round(scores, 4))
    accs = [((scores >= t) == labels).mean() for t in candidates]
    return float(candidates[int(np.argmax(accs))])

def ten_fold_accuracy(scores, labels, contiguous=True, folds=10):
    n = len(scores); size = n // folds
    order = np.arange(n) if contiguous else np.random.default_rng(0).permutation(n)
    accs, thresholds = [], []
    for k in range(folds):
        test = order[k * size:(k + 1) * size]
        train = np.setdiff1d(order, test)
        t = best_threshold(scores[train], labels[train])
        accs.append(((scores[test] >= t) == labels[test]).mean()); thresholds.append(t)
    return float(np.mean(accs)), float(np.std(accs)), float(np.mean(thresholds))

def roc(scores, labels):
    order = np.argsort(-scores)
    s, l = scores[order], labels[order]
    tar = np.cumsum(l) / max(1, l.sum())
    far = np.cumsum(1 - l) / max(1, (1 - l).sum())
    return far, tar, s

def tar_at_far(scores, labels, far_target):
    neg = np.sort(scores[labels == 0])[::-1]
    k = int(math.floor(far_target * len(neg)))
    threshold = float(neg[k]) + 1e-6 if k < len(neg) else float(neg[-1])
    return float((scores[labels == 1] >= threshold).mean()), threshold

def auc(scores, labels):
    far, tar, _ = roc(scores, labels)
    x, y = np.concatenate([[0], far]), np.concatenate([[0], tar])
    return float(np.sum((x[1:] - x[:-1]) * (y[1:] + y[:-1]) / 2))

def set_accuracy(net, ps):
    s, l = pair_scores(net, ps)
    return ten_fold_accuracy(s, l, ps["contiguous"])[0]

def selection_score(net):
    """Mean 10-fold accuracy on the selection sets (LFW only if none could be loaded)."""
    sets = list(select_sets.values()) or [LFW_SET]
    return float(np.mean([set_accuracy(net, ps) for ps in sets]))

# %% [markdown]
# ## 7. Train
# SGD with momentum, warm-up then cosine decay, mixed precision on GPU. After every step an **EMA copy** of the weights
# is updated. After every epoch both the model and its EMA copy are scored on the selection sets (CFP-FP + CPLFW) and the
# best of all is kept. LFW is printed for information only. The state is saved after every epoch, so a stopped run
# continues where it was (`FACE_RESUME=0` starts over).

# %%
# ===================================================================== 7. Training loop
params = [{"params": model.parameters(), "weight_decay": 5e-4}, {"params": head.parameters(), "weight_decay": 5e-4}]
optimizer = torch.optim.SGD(params, lr=CFG["lr"], momentum=0.9, nesterov=True)
total_steps = CFG["epochs"] * len(loader)
warmup = min(len(loader), max(1, total_steps // 10))
scheduler = torch.optim.lr_scheduler.LambdaLR(
    optimizer, lambda step: (step + 1) / warmup if step < warmup
    else 0.5 * (1 + math.cos(math.pi * (step - warmup) / max(1, total_steps - warmup))) * 0.999 + 0.001)
use_amp = DEVICE == "cuda"
scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

ema = copy.deepcopy(model).eval()
for p in ema.parameters():
    p.requires_grad_(False)
ema_params, model_params = list(ema.parameters()), list(model.parameters())
ema_float_buffers = [(be, bm) for be, bm in zip(ema.buffers(), model.buffers()) if be.dtype.is_floating_point]
ema_other_buffers = [(be, bm) for be, bm in zip(ema.buffers(), model.buffers()) if not be.dtype.is_floating_point]

@torch.no_grad()
def ema_update(step_number):
    decay = min(CFG["ema"], (1 + step_number) / (10 + step_number))   # short warm-up: early EMA follows the model
    torch._foreach_lerp_(ema_params, [p.detach() for p in model_params], 1 - decay)
    for be, bm in ema_float_buffers:
        be.lerp_(bm, 1 - decay)
    for be, bm in ema_other_buffers:
        be.copy_(bm)

best_score, best_source, history, start_epoch, global_step = -1.0, None, [], 0, 0
best_path, last_path = RUNS / "mobilefacenet_best.pt", RUNS / "face_last.pt"

def resolve_weights(path):
    """mobilefacenet.pt, a folder that contains it (e.g. an unzipped package) or a package .zip -> path of the .pt"""
    p = Path(path)
    if p.suffix == ".zip":
        out = DATA / "init_weights"
        out.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(p) as z:
            member = next(n for n in z.namelist() if n.endswith("mobilefacenet.pt"))
            (out / "mobilefacenet.pt").write_bytes(z.read(member))
        return out / "mobilefacenet.pt"
    return next(p.rglob("mobilefacenet.pt")) if p.is_dir() else p

if INIT_WEIGHTS:                       # test + export trained weights, no training
    init_path = resolve_weights(INIT_WEIGHTS)
    model.load_state_dict(torch.load(init_path, map_location=DEVICE, weights_only=True))   # weights only: no code runs
    torch.save(model.state_dict(), best_path)
    best_score, best_source, start_epoch = selection_score(model), f"loaded {init_path.name} (not trained in this run)", CFG["epochs"]
    print(f"loaded {init_path}: selection accuracy {best_score:.4f}; training is skipped")
elif RESUME and last_path.exists():
    state = torch.load(last_path, map_location=DEVICE, weights_only=False)
    if state.get("version") == MODEL_VERSION and state.get("cfg") == CFG and state.get("classes") == NUM_CLASSES:
        model.load_state_dict(state["model"]); head.load_state_dict(state["head"]); ema.load_state_dict(state["ema"])
        optimizer.load_state_dict(state["optimizer"]); scheduler.load_state_dict(state["scheduler"]); scaler.load_state_dict(state["scaler"])
        best_score, best_source, history = state["best_score"], state["best_source"], state["history"]
        start_epoch, global_step = state["epoch"], state["global_step"]
        print(f"resumed after epoch {start_epoch} (best selection score so far {best_score:.4f}, {best_source})")
    else:
        print("found a saved run with other settings: starting over")

for epoch in range(start_epoch, CFG["epochs"]):
    model.train(); head.train()
    started, running, seen = time.time(), 0.0, 0
    for step, (x, y) in enumerate(loader):
        x, y = x.to(DEVICE, non_blocking=True), y.to(DEVICE, non_blocking=True)
        with torch.autocast(device_type="cuda" if use_amp else "cpu", enabled=use_amp):
            features = model(x)
        loss = head(features, y)
        optimizer.zero_grad(set_to_none=True)
        scaler.scale(loss).backward()
        scaler.unscale_(optimizer)
        nn.utils.clip_grad_norm_(model.parameters(), 5.0)
        scaler.step(optimizer); scaler.update(); scheduler.step()
        global_step += 1
        ema_update(global_step)
        running += loss.item() * len(y); seen += len(y)
        if step % 500 == 0:
            print(f"  epoch {epoch + 1} step {step}/{len(loader)} loss {running / max(seen, 1):.3f} lr {scheduler.get_last_lr()[0]:.4f}")
    scores_now = {"model": selection_score(model), "ema": selection_score(ema)}
    lfw_now = set_accuracy(ema if scores_now["ema"] >= scores_now["model"] else model, LFW_SET)
    history.append(dict(epoch=epoch + 1, loss=running / max(seen, 1), select_model=scores_now["model"], select_ema=scores_now["ema"],
                        lfw_acc=lfw_now, minutes=(time.time() - started) / 60))
    print(f"epoch {epoch + 1}/{CFG['epochs']}  loss {history[-1]['loss']:.3f}  selection acc model {scores_now['model']:.4f} "
          f"ema {scores_now['ema']:.4f}  (LFW {lfw_now:.4f})  ({history[-1]['minutes']:.1f} min)")
    for source, value in scores_now.items():
        if value > best_score:
            best_score, best_source = value, f"{source} epoch {epoch + 1}"
            torch.save((ema if source == "ema" else model).state_dict(), best_path)
    torch.save(dict(version=MODEL_VERSION, cfg=CFG, classes=NUM_CLASSES, model=model.state_dict(), head=head.state_dict(),
                    ema=ema.state_dict(), optimizer=optimizer.state_dict(), scheduler=scheduler.state_dict(), scaler=scaler.state_dict(),
                    best_score=best_score, best_source=best_source, history=history, epoch=epoch + 1, global_step=global_step), last_path)
model.load_state_dict(torch.load(best_path, map_location=DEVICE))
print(f"best selection accuracy: {best_score:.4f} ({best_source})")

# %% [markdown]
# ## 8a. App-mode test (the production spec) and robustness
# This is how check-in really works, so the spec is measured this way:
# * **Template vs one new photo**: for every LFW person with 4+ photos, a template is the normalised mean of 3–5 random
#   photos and the check-in is one *other* photo (5 trials per person). Every LFW photo with a detected face is used
#   (≈ 13 000), not only the 7 700 in the official pairs.
# * **Stranger scores**: every template against every photo of every other person: millions of scores, so FAR 0.1 % is
#   measured on thousands of false accepts instead of 3.
# * **No peeking**: the people are split in two halves. The threshold for FAR 0.1 % is set on half **A** and FAR / FRR are
#   measured on half **B** (people the threshold never saw), with 95 % confidence intervals (Wilson).
# * **Robustness**: the check-in photos of half B are made dark, low-res, blurred, compressed, colour-cast, side-lit or
#   partly covered (glasses, cap brim, mask); the enrollment stays clean, like a worker enrolled once at the office.
#   FRR and FAR at the operating threshold are reported per condition against `ROBUSTNESS_FRR_MAX`.
# * **Flip**: scores use the face + its mirror image, exactly like the exported ONNX. A single-pass score is shown for
#   comparison.

# %%
# ===================================================================== 8a. App-mode test + robustness
BINS = np.linspace(-1, 1, 20001)                       # score histogram with 1e-4 resolution

def wilson(k, n, z=1.96):
    """95 % confidence interval of a rate k / n."""
    if n == 0:
        return (0.0, 1.0)
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (round(max(0.0, c - m), 5), round(min(1.0, c + m), 5))

def stranger_hist(T, T_pid, P, P_pid, block=512):
    """Histogram of every template-vs-photo score between different people."""
    h = np.zeros(len(BINS) - 1, np.int64)
    for i in range(0, len(T), block):
        S = T[i:i + block] @ P.T
        s = S[T_pid[i:i + block, None] != P_pid[None, :]]
        h += np.bincount(np.clip(((s + 1) * 10000).astype(np.int64), 0, len(h) - 1), minlength=len(h))
    return h

def threshold_for(h, far):
    """Lowest threshold whose stranger acceptance rate is <= far."""
    tail = np.cumsum(h[::-1])[::-1] / max(1, h.sum())  # P(score >= BINS[i])
    return float(BINS[int(np.argmax(tail <= far))])

def far_of(h, t):
    return float(h[BINS[:-1] >= t - 1e-9].sum() / max(1, h.sum()))

# Every LFW photo with a detected face, aligned exactly like the app
app_faces, app_pid, app_names = [], [], []
for person in sorted(p for p in lfw_images.iterdir() if p.is_dir()):
    for f in sorted(person.glob("*.jpg")):
        bgr = cv2.imread(str(f))
        if bgr is None:
            continue
        crop, ok = face_crop(bgr)
        if ok:                                         # no face -> the app asks again; not a verification attempt
            if not app_names or app_names[-1] != person.name:
                app_names.append(person.name)
            app_faces.append(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)); app_pid.append(len(app_names) - 1)
app_pid = np.array(app_pid)
photos_of = {}
for i, p in enumerate(app_pid):
    photos_of.setdefault(int(p), []).append(i)
print(f"app-mode test: {len(app_faces)} photos of {len(photos_of)} people, "
      f"{sum(len(v) >= 4 for v in photos_of.values())} people with 4+ photos")

_ids = np.array(sorted(photos_of)); np.random.default_rng(7).shuffle(_ids)
half_a, half_b = set(_ids[: len(_ids) // 2].tolist()), set(_ids[len(_ids) // 2:].tolist())
if min(sum(len(photos_of[p]) >= 4 for p in h) for h in (half_a, half_b)) < 2:
    print("WARNING: too few people with 4+ photos to split (smoke data?) - both halves use everyone")
    half_a = half_b = set(_ids.tolist())
idx_a = np.array(sorted(i for p in half_a for i in photos_of[p]))
idx_b = np.array(sorted(i for p in half_b for i in photos_of[p]))

def make_templates(E, people, rng):
    """APP_TRIALS x per person: (template of 3-5 photos, the probe photo index)."""
    T, T_pid, probes = [], [], []
    for p in sorted(people):
        v = photos_of[p]
        if len(v) < 4:
            continue
        for _ in range(APP_TRIALS):
            probe = int(rng.choice(v)); rest = [i for i in v if i != probe]
            enrolled = rng.choice(rest, min(int(rng.choice([3, 4, 5])), len(rest)), replace=False)
            t = E[enrolled].mean(axis=0)
            T.append(t / np.linalg.norm(t)); T_pid.append(p); probes.append(probe)
    return np.array(T, np.float32), np.array(T_pid), np.array(probes)

def app_mode(E):
    """Templates of both halves; threshold for FAR 0.1 % (and 0.01 %) from the strangers of half A."""
    TA, pa, _ = make_templates(E, half_a, np.random.default_rng(10))
    TB, pb, probe_b = make_templates(E, half_b, np.random.default_rng(11))
    h_a = stranger_hist(TA, pa, E[idx_a], app_pid[idx_a])
    return dict(t=threshold_for(h_a, FAR_TARGET), t_1e4=threshold_for(h_a, 1e-4), h_a=h_a, TB=TB, pb=pb, probe_b=probe_b)

def measure(run, E_probe, t):
    """FAR / FRR on half B at threshold t, with the check-in photos taken from E_probe."""
    genuine = (run["TB"] * E_probe[run["probe_b"]]).sum(axis=1)
    h_b = stranger_hist(run["TB"], run["pb"], E_probe[idx_b], app_pid[idx_b])
    rejects = int((genuine < t).sum())
    return dict(checkins=len(genuine), stranger_scores=int(h_b.sum()), frr=round(rejects / max(1, len(genuine)), 4),
                frr_95ci=wilson(rejects, len(genuine)), far=round(far_of(h_b, t), 5),
                false_accepts=int(h_b[BINS[:-1] >= t - 1e-9].sum()))

app_started = time.time()
E_app = embed(model, app_faces)                               # face + mirror, like the ONNX
run = app_mode(E_app)
THRESHOLD, THRESHOLD_1E4 = run["t"], run["t_1e4"]
app_clean = measure(run, E_app, THRESHOLD)
app_clean_1e4 = measure(run, E_app, THRESHOLD_1E4)
E_single = embed(model, app_faces, flip=False)                # one pass, for comparison only
run_single = app_mode(E_single)
app_single = measure(run_single, E_single, run_single["t"])
print(f"operating threshold {THRESHOLD:.4f} (FAR 0.1 % on {int(run['h_a'].sum()):,} stranger scores of half A)")
print(f"half B, clean: FRR {app_clean['frr']:.4f} {app_clean['frr_95ci']}, FAR {app_clean['far']:.5f} "
      f"({app_clean['false_accepts']:,} of {app_clean['stranger_scores']:,}), {app_clean['checkins']} check-ins")
print(f"stricter option FAR 0.01 % (threshold {THRESHOLD_1E4:.4f}): FRR {app_clean_1e4['frr']:.4f}, FAR {app_clean_1e4['far']:.5f}")
print(f"single pass (no flip): FRR {app_single['frr']:.4f} at its own threshold {run_single['t']:.4f}")
del E_single, run_single

# Robustness: degrade the check-in photos of half B, keep the enrollment clean
def _dark(rgb, r):
    return np.clip((rgb.astype(np.float32) / 255.0) ** 2.0 * 0.55 * 255 + r.normal(0, 6, rgb.shape), 0, 255).astype(np.uint8)
def _low_res(rgb, r):
    return cv2.resize(cv2.resize(rgb, (32, 32), interpolation=cv2.INTER_AREA), (112, 112))
def _jpeg(rgb, r):
    return cv2.imdecode(cv2.imencode(".jpg", rgb, [cv2.IMWRITE_JPEG_QUALITY, 25])[1], cv2.IMREAD_UNCHANGED)
def _colour_cast(rgb, r):                              # warm sodium lamp
    return np.clip(rgb.astype(np.float32) * np.array([1.2, 1.0, 0.7]), 0, 255).astype(np.uint8)
def _side_light(rgb, r):                               # one side of the face in shadow
    ramp = np.linspace(0.25, 1.0, 112, dtype=np.float32)
    ramp = ramp if r.random() < 0.5 else ramp[::-1]
    return np.clip(rgb.astype(np.float32) * ramp[None, :, None], 0, 255).astype(np.uint8)

CONDITIONS = {
    "dark": _dark, "low_res": _low_res, "motion_blur": motion_blur, "jpeg_q25": _jpeg, "colour_cast": _colour_cast,
    "side_light": _side_light, "glasses": lambda im, r: occlude(im, r, 1), "cap": lambda im, r: occlude(im, r, 0),
    "mask": lambda im, r: occlude(im, r, 2), "dark_low_res": degrade,
}
robustness = {"clean": dict(app_clean, frr_max=FRR_TARGET)}
E_cond = E_app.copy()
for name, fn in CONDITIONS.items():
    E_cond[idx_b] = embed(model, [fn(app_faces[i], np.random.default_rng(int(i))) for i in idx_b])
    robustness[name] = dict(measure(run, E_cond, THRESHOLD), frr_max=ROBUSTNESS_FRR_MAX.get(name))
del E_cond
print(f"{'condition':13} {'FRR':>7} {'95% CI':>19} {'FAR':>8} {'max FRR':>8}")
for name, r in robustness.items():
    limit = f"{r['frr_max']:.2f}" if r["frr_max"] is not None else "report"
    flag = "" if r["frr_max"] is None or r["frr"] <= r["frr_max"] else "  <-- over"
    print(f"{name:13} {r['frr']:7.4f} {str(r['frr_95ci']):>19} {r['far']:8.5f} {limit:>8}{flag}")

APP_SPEC_MET = app_clean["frr"] <= FRR_TARGET and app_clean["far"] <= FAR_TARGET * FAR_TOLERANCE
print(f"app-mode spec (FRR <= {FRR_TARGET} at FAR {FAR_TARGET}): {'MET' if APP_SPEC_MET else 'NOT met'} "
      f"[{time.time() - app_started:.0f}s]")
_demo = app_faces[int(idx_b[0])]                               # one face in every condition, for the report
cv2.imwrite(str(PKG / "robustness_examples.jpg"), cv2.cvtColor(np.hstack(
    [_demo] + [fn(_demo, np.random.default_rng(3)) for fn in CONDITIONS.values()]), cv2.COLOR_RGB2BGR))

# %% [markdown]
# ## 8b. Standard benchmarks (report only)
# Photo-vs-photo pairs, the way papers report face models, at the **operating threshold from 8a** (a template is steadier
# than one photo, so photo-vs-photo FRR is higher than app-mode FRR at the same threshold).
# * **LFW** official pairs (aligned by our own YuNet), clean and with one side dark / noisy / low-res.
# * AgeDB-30 / CALFW (age gaps of years to decades; CALFW's impostors are look-alikes) and CFP-FP / CPLFW
#   (side poses; they also chose the epoch). Their FRR at the operating threshold is far higher by design: a worker is
#   re-enrolled long before such gaps, and check-in asks for a frontal face.
# * **Impostor check**: the highest-scoring different-person pairs of every set (`top_impostors.jpg`). Pairs that are
#   clearly the same person or the same photo mean the set's labels are wrong, not the model. (v1.2 found near-black and
#   cut-off images in CPLFW scoring 0.9–0.98: its TAR at FAR 0.1 % is not meaningful; its accuracy is.)

# %%
# ===================================================================== 8b. Standard benchmarks
test_sets = {"lfw": LFW_SET, **load_sets(TEST_SETS)}
results = {name: pair_scores(model, ps) for name, ps in {**test_sets, **select_sets}.items()}
lfw_s, lfw_l = results["lfw"]
d_scores, d_labels = pair_scores(model, LFW_SET, degraded=True)

# THRESHOLD comes from the app-mode test (8a); here it is only applied to photo-vs-photo pairs
spec_far = float((lfw_s[lfw_l == 0] >= THRESHOLD).mean())
spec_frr = float((lfw_s[lfw_l == 1] < THRESHOLD).mean())
d_far = float((d_scores[d_labels == 0] >= THRESHOLD).mean())
d_frr = float((d_scores[d_labels == 1] < THRESHOLD).mean())
d_acc_mean, _, _ = ten_fold_accuracy(d_scores, d_labels, LFW_SET["contiguous"])

def set_use(name):
    return "lfw (pairs)" if name == "lfw" else ("age gap (report)" if name in test_sets else "pose (selection)")

per_set = {}
for name, (s, l) in results.items():
    ps = test_sets.get(name) or select_sets[name]
    acc, std, _ = ten_fold_accuracy(s, l, ps["contiguous"])
    per_set[name] = {
        "use": set_use(name),
        "pairs": int(len(l)), "accuracy_10fold": round(acc, 4), "accuracy_std": round(std, 4), "roc_auc": round(auc(s, l), 4),
        "tar_at_far_1e-2": round(tar_at_far(s, l, 1e-2)[0], 4), "tar_at_far_1e-3": round(tar_at_far(s, l, 1e-3)[0], 4),
        "far_at_operating": round(float((s[l == 0] >= THRESHOLD).mean()), 4),
        "frr_at_operating": round(float((s[l == 1] < THRESHOLD).mean()), 4),
    }

acc_mean, acc_std, acc_threshold = ten_fold_accuracy(lfw_s, lfw_l, LFW_SET["contiguous"])
metrics = {
    "operating_threshold": round(THRESHOLD, 4), "threshold_far_1e-4": round(THRESHOLD_1E4, 4),
    "threshold_stranger_scores": int(run["h_a"].sum()),
    "app_mode": {"method": "template of 3-5 photos vs 1 other photo; threshold on half A of the LFW people, measured on half B",
                 "clean": app_clean, "at_far_1e-4": app_clean_1e4, "single_pass_no_flip": app_single,
                 "photos": len(app_faces), "people": len(photos_of)},
    "robustness": robustness,
    "operating_far": app_clean["far"], "operating_frr": app_clean["frr"],
    "meets_spec_frr_3pct_at_far_0.1pct": bool(APP_SPEC_MET),
    "lfw_pairs_far_at_operating": round(spec_far, 4), "lfw_pairs_frr_at_operating": round(spec_frr, 4),
    "lfw_tar_at_far_1e-3": per_set["lfw"]["tar_at_far_1e-3"],
    "lfw_10fold_accuracy": round(acc_mean, 4), "lfw_10fold_std": round(acc_std, 4), "best_accuracy_threshold": round(acc_threshold, 4),
    "degraded_10fold_accuracy": round(d_acc_mean, 4), "degraded_frr_at_operating": round(d_frr, 4),
    "degraded_far_at_operating": round(d_far, 4),
    "per_set": per_set, "epoch_selection": {"sets": list(select_sets) or ["lfw"], "best": best_source},
    "train_people": NUM_CLASSES, "train_images": len(samples), "run_mode": RUN_MODE,
}
print(f"{'set':10} {'use':18} {'acc':>7} {'TAR@1e-2':>9} {'TAR@1e-3':>9} {'FAR@op':>7} {'FRR@op':>7}")
for name, r in per_set.items():
    print(f"{name:10} {r['use']:18} {r['accuracy_10fold']:7.4f} {r['tar_at_far_1e-2']:9.4f} {r['tar_at_far_1e-3']:9.4f} "
          f"{r['far_at_operating']:7.4f} {r['frr_at_operating']:7.4f}")
print(f"operating threshold {THRESHOLD:.4f} (from the app-mode test): LFW photo pairs FAR {spec_far:.4f}, FRR {spec_frr:.4f}")
print(f"LFW dark + low-res: accuracy {d_acc_mean:.4f}, FRR {d_frr:.4f}, FAR {d_far:.4f} at the operating threshold")

# Impostor check: the highest-scoring different-person pairs of every set
TOP_K = 5
top_impostors = {}
for name, (s, l) in results.items():
    ps = test_sets.get(name) or select_sets[name]
    neg = np.where(l == 0)[0]
    top = neg[np.argsort(-s[neg])[:TOP_K]]
    top_impostors[name] = [dict(pair=int(k), score=round(float(s[k]), 4)) for k in top]
    print(f"top impostors {name:9}", " ".join(f"#{t['pair']}:{t['score']:.3f}" for t in top_impostors[name]))
metrics["top_impostor_scores"] = top_impostors
_tile = 96
sheet = np.full((len(results) * _tile, TOP_K * (2 * _tile + 12), 3), 255, np.uint8)
for row, name in enumerate(results):
    ps = test_sets.get(name) or select_sets[name]
    for col, t in enumerate(top_impostors[name]):
        x0 = col * (2 * _tile + 12)
        for side, idx in enumerate((ps["a"][t["pair"]], ps["b"][t["pair"]])):
            face = cv2.resize(cv2.cvtColor(ps["images"][idx], cv2.COLOR_RGB2BGR), (_tile, _tile))
            sheet[row * _tile:(row + 1) * _tile, x0 + side * _tile:x0 + (side + 1) * _tile] = face
        cv2.putText(sheet, f"{name} {t['score']:.2f}", (x0 + 2, row * _tile + 12), cv2.FONT_HERSHEY_SIMPLEX, 0.38,
                    (0, 0, 255), 1, cv2.LINE_AA)
cv2.imwrite(str(PKG / "top_impostors.jpg"), sheet)
print("saved top_impostors.jpg: if a pair is clearly the same person or the same photo, that set has a label error")

fig, ax = plt.subplots(1, 2, figsize=(12, 4))
for name, (s, l) in results.items():
    f_, t_, _ = roc(s, l)
    ax[0].semilogx(np.maximum(f_, 1e-4), t_, label=f"{name} ({set_use(name)})")
dfar, dtar, _ = roc(d_scores, d_labels)
ax[0].semilogx(np.maximum(dfar, 1e-4), dtar, "--", label="lfw dark + low-res")
ax[0].axvline(FAR_TARGET, ls=":", c="gray"); ax[0].set_xlabel("FAR"); ax[0].set_ylabel("TAR"); ax[0].legend(fontsize=8); ax[0].set_title("ROC")
_bins = np.linspace(-1, 1, 101)       # cosine range: fixed bins never fail, even for a barely trained smoke model
ax[1].hist(lfw_s[lfw_l == 1], _bins, alpha=0.6, label="same person"); ax[1].hist(lfw_s[lfw_l == 0], _bins, alpha=0.6, label="different")
ax[1].axvline(THRESHOLD, c="k", ls="--", label="threshold FAR 0.1%"); ax[1].legend(); ax[1].set_title("cosine similarity (LFW photo pairs)")
plt.tight_layout(); plt.savefig(PKG / "face_roc.png", dpi=110); plt.close()
del results, test_sets      # free the pair-set images before export

# %% [markdown]
# ## 9. Enrollment quality gates and the template
# A worker is enrolled from 3–5 good frames. The biggest face is the worker; smaller faces in the background (under half
# its width) are ignored, two faces of similar size are rejected. Each frame must pass every gate; the template is the normalised mean of the
# frame embeddings. These are the same checks the Android app runs before it sends an enrollment.

# %%
# ===================================================================== 9. Quality gates + enrollment
GATES = dict(min_score=0.85, min_eye_px=80, max_yaw=0.35, max_roll_deg=15, min_sharpness=60.0, min_light=50, max_light=210,
             max_other_face_ratio=0.5)   # background faces must be under half the width of the main face

def face_quality(bgr):
    faces = [f for f in detect_faces(bgr) if f["score"] >= 0.6]       # biggest face first
    report = dict(faces=len(faces), ok=False, reasons=[])
    if not faces:
        report["reasons"].append("no face")
        return report, None
    # Dominant-face rule: coworkers walking behind are fine, two faces of similar size are not (who is checking in?)
    if len(faces) > 1 and faces[1]["box"][2] > GATES["max_other_face_ratio"] * faces[0]["box"][2]:
        report["reasons"].append("only one person in front of the camera")
        return report, None
    face = faces[0]
    lm = face["landmarks"]
    eye_vec = lm[1] - lm[0]
    eye_px = float(np.linalg.norm(eye_vec))
    roll = float(np.degrees(np.arctan2(eye_vec[1], eye_vec[0])))
    yaw = float((lm[2, 0] - (lm[0, 0] + lm[1, 0]) / 2) / max(eye_px, 1e-6))   # nose offset / eye distance
    aligned = align(bgr, lm, TEMPLATE)
    gray = cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY)
    sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    light = float(gray.mean())
    report.update(score=round(face["score"], 3), eye_px=round(eye_px, 1), yaw=round(yaw, 3), roll_deg=round(roll, 1),
                  sharpness=round(sharp, 1), light=round(light, 1))
    g = GATES
    if face["score"] < g["min_score"]: report["reasons"].append("face not clear")
    if eye_px < g["min_eye_px"]: report["reasons"].append("move closer")
    if abs(yaw) > g["max_yaw"]: report["reasons"].append("look straight at the camera")
    if abs(roll) > g["max_roll_deg"]: report["reasons"].append("keep your head level")
    if sharp < g["min_sharpness"]: report["reasons"].append("hold still (blurry)")
    if not g["min_light"] <= light <= g["max_light"]: report["reasons"].append("too dark" if light < g["min_light"] else "too bright")
    report["ok"] = not report["reasons"]
    return report, aligned

def enroll(frames):
    """3–5 BGR camera frames -> (template 512-d or None, per-frame reports)."""
    reports, good = [], []
    for frame in frames:
        rep, aligned = face_quality(frame)
        reports.append(rep)
        if rep["ok"]:
            good.append(cv2.cvtColor(aligned, cv2.COLOR_BGR2RGB))
    if len(good) < 3:
        return None, reports
    template = embed(model, good).mean(axis=0)
    return template / np.linalg.norm(template), reports

def verify(template, frame):
    rep, aligned = face_quality(frame)
    if aligned is None:
        return dict(match=False, reason=rep["reasons"])
    score = float(embed(model, [cv2.cvtColor(aligned, cv2.COLOR_BGR2RGB)])[0] @ template)
    return dict(match=score >= THRESHOLD, score=round(score, 4), quality=rep)

# Demo: LFW photos are 250×250, so scale them ×3 to look like a 720p front-camera frame.
# Enrollment gets up to 5 frames (like the app); the 6th photo is the check-in.
people = {}
for name, number in lfw_faces:
    people.setdefault(name, []).append(number)
person = max(sorted(people), key=lambda n: len(people[n]), default=None)       # the person with the most photos
if person and len(people[person]) >= 4:
    frames = [cv2.resize(cv2.imread(str(lfw_file(person, k))), None, fx=3, fy=3) for k in sorted(people[person])[:6]]
    template, reports = enroll(frames[:-1])
    print(f"demo person: {person} ({len(frames) - 1} enrollment frames + 1 check-in)")
    for r in reports:
        print("enrollment frame:", "OK" if r["ok"] else r["reasons"], {k: r.get(k) for k in ("eye_px", "yaw", "sharpness", "light")})
    if template is not None:
        print("verify same person:", verify(template, frames[-1]))
        other = next(n for n in people if n != person)
        print("verify other person:", verify(template, cv2.resize(cv2.imread(str(lfw_file(other, people[other][0]))), None, fx=3, fy=3)))
    else:
        print("fewer than 3 of 5 frames passed the gates for this demo person (the app would ask for more frames)")
    small = cv2.imread(str(lfw_file(person, sorted(people[person])[0])))
    print("same photo without scaling (too far away):", face_quality(small)[0]["reasons"])

# Gate tests: each gate must react to the problem it is for (saved in the release checks)
gate_tests = {}
_ok_frames = [f for f in globals().get("frames", []) if face_quality(f)[0]["ok"]]   # demo frames (x3 LFW photos)
_others = [n for n in sorted(people) if n != person]
if _ok_frames and _others:
    base = _ok_frames[0]
    other = cv2.resize(cv2.imread(str(lfw_file(_others[0], people[_others[0]][0]))), base.shape[1::-1])
    h, w = base.shape[:2]
    behind = np.full((h, 2 * w, 3), 90, np.uint8); behind[:, :w] = base
    behind[h // 12:h // 12 + h // 3, int(w * 1.5):int(w * 1.5) + w // 3] = cv2.resize(other, (w // 3, h // 3))
    reasons = lambda img: face_quality(img)[0]["reasons"]
    gate_tests = {
        "good frame accepted": reasons(base) == [],
        "small background face ignored": "only one person in front of the camera" not in reasons(behind),
        "two similar faces rejected": "only one person in front of the camera" in reasons(np.hstack([base, other])),
        "far away -> move closer": "move closer" in reasons(cv2.resize(base, None, fx=1 / 3, fy=1 / 3)),
        "dark frame rejected": not face_quality((base * 0.12).astype(np.uint8))[0]["ok"],
        "blurred frame rejected": not face_quality(cv2.GaussianBlur(base, (0, 0), 9))[0]["ok"],
        "empty frame -> no face": reasons(np.full_like(base, 128)) == ["no face"],
    }
    for test_name, passed in gate_tests.items():
        print(f"gate test: {test_name:32} {'PASS' if passed else 'FAIL'}")
else:
    print("gate tests skipped: no demo frame passed the gates")

# %% [markdown]
# ## 10. Export, release checks and package
# * The ONNX file takes **RGB, 0–255, N×3×112×112, float32** (aligned with the template in the model card) and returns
#   the **L2-normalised 512-d embedding** of the face **plus its mirror image** (flip inside the graph). So the app and the
#   server get exactly the scores the threshold was set on, and cannot forget a step.
# * **One self-contained file** (newer PyTorch exporters put the weights in a separate `.onnx.data`, which the apps would
#   not find), checked with ONNX Runtime against PyTorch on real faces.
# * **Latency** on one CPU thread, **int8** version (static quantisation, calibrated on LFW faces) with its own app-mode
#   FRR, so the phone build knows what to expect.
# * **Release checks**: every requirement in one pass/fail table; `release_ready` in the model card is true only when all
#   required checks pass. `checksums.sha256` lets the backend verify the files after upload.

# %%
# ===================================================================== 10. ONNX export, checks, package
import hashlib
import onnx, onnxruntime as ort

class Face_Embedder(nn.Module):
    """RGB 0-255 aligned faces -> normalised embedding of face + mirror image (the same as embed() above)."""
    def __init__(self, net):
        super().__init__()
        self.net = net
    def forward(self, rgb_0_255):
        x = (rgb_0_255 - MEAN) / STD
        return F.normalize(self.net(x) + self.net(torch.flip(x, dims=[3])), dim=1)

export_model = Face_Embedder(model).eval().cpu()
dummy = torch.rand(2, 3, 112, 112) * 255
onnx_path = PKG / "face_embedder.onnx"
export_args = dict(input_names=["faces_rgb"], output_names=["embeddings"],
                   dynamic_axes={"faces_rgb": {0: "batch"}, "embeddings": {0: "batch"}}, opset_version=17)
try:                                   # the classic exporter keeps opset 17 and needs no onnxscript
    torch.onnx.export(export_model, dummy, str(onnx_path), dynamo=False, **export_args)
except TypeError:                      # older PyTorch without the dynamo switch: classic is the default there
    torch.onnx.export(export_model, dummy, str(onnx_path), **export_args)
_embedder = onnx.load(str(onnx_path))                     # loads external data too, if the exporter wrote any
onnx.save_model(_embedder, str(onnx_path), save_as_external_data=False)
for _extra in PKG.glob("face_embedder.onnx.data"):
    _extra.unlink()
onnx.checker.check_model(onnx.load(str(onnx_path)))
model.to(DEVICE)

def ort_embed(sess, images, batch=64):
    out = []
    for i in range(0, len(images), batch):
        x = np.stack(images[i:i + batch]).astype(np.float32).transpose(0, 3, 1, 2)
        out.append(sess.run(None, {"faces_rgb": np.ascontiguousarray(x)})[0])
    return np.concatenate(out)

session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
_check = [app_faces[int(i)] for i in np.linspace(0, len(app_faces) - 1, min(256, len(app_faces))).astype(int)]
e_onnx = ort_embed(session, _check)
# 1) Export exactness: ONNX vs the same weights in PyTorch on the CPU, fp32 (no GPU TF32 / cuDNN rounding)
diff = float(np.abs(e_onnx - embed(model.cpu(), _check, device="cpu")).max())
model.to(DEVICE)
# 2) Decisions: every pair score from the ONNX vs the scores the tests above used (GPU). GPU maths rounds differently
#    (~1e-4 per value), which is harmless; what matters is that no score moves enough to change a decision.
e_eval = embed(model, _check)
score_diff = float(np.abs(e_onnx @ e_onnx.T - e_eval @ e_eval.T).max())
flip_diff = float(np.abs(e_onnx - ort_embed(session, [np.ascontiguousarray(im[:, ::-1]) for im in _check])).max())
norm_err = float(np.abs(np.linalg.norm(e_onnx, axis=1) - 1).max())
print(f"ONNX vs PyTorch (CPU fp32): max diff {diff:.2e} | scores vs the evaluated model: max diff {score_diff:.2e} | "
      f"mirror-image invariance {flip_diff:.2e} | "
      f"norm error {norm_err:.2e} | opset {onnx.load(str(onnx_path)).opset_import[0].version}")

# Latency: one face, one CPU thread (closest to one phone core)
_opts = ort.SessionOptions(); _opts.intra_op_num_threads = 1; _opts.inter_op_num_threads = 1
_single = ort.InferenceSession(str(onnx_path), _opts, providers=["CPUExecutionProvider"])
_one = np.ascontiguousarray(np.stack(_check[:1]).astype(np.float32).transpose(0, 3, 1, 2))
for _ in range(5):
    _single.run(None, {"faces_rgb": _one})
_times = []
for _ in range(30):
    _t = time.perf_counter(); _single.run(None, {"faces_rgb": _one}); _times.append((time.perf_counter() - _t) * 1000)
latency_ms = float(np.median(_times))
size_mb = onnx_path.stat().st_size / 1e6
print(f"latency (1 face, 1 thread): {latency_ms:.1f} ms | size {size_mb:.2f} MB")

# int8: static quantisation calibrated on LFW faces, then the same app-mode test
int8_report = {"status": "not run"}
try:
    from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static

    class Face_Calibration(CalibrationDataReader):
        def __init__(self, faces):
            self.batches = iter([{"faces_rgb": np.ascontiguousarray(np.stack([f]).astype(np.float32).transpose(0, 3, 1, 2))}
                                 for f in faces])
        def get_next(self):
            return next(self.batches, None)

    int8_path = PKG / "face_embedder_int8.onnx"
    _calib = [app_faces[int(i)] for i in np.random.default_rng(5).choice(len(app_faces), min(200, len(app_faces)), replace=False)]
    import logging
    _level = logging.getLogger().level
    logging.getLogger().setLevel(logging.ERROR)        # the quantiser logs one harmless line per conv bias
    try:
        quantize_static(str(onnx_path), str(int8_path), Face_Calibration(_calib), quant_format=QuantFormat.QDQ,
                        per_channel=True, activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
    finally:
        logging.getLogger().setLevel(_level)
    E_int8 = ort_embed(ort.InferenceSession(str(int8_path), providers=["CPUExecutionProvider"]), app_faces)
    run_int8 = app_mode(E_int8)
    int8_clean = measure(run_int8, E_int8, run_int8["t"])
    int8_report = dict(status="ok", file=int8_path.name, size_mb=round(int8_path.stat().st_size / 1e6, 2),
                       threshold_far_0_1pct=round(run_int8["t"], 4), frr=int8_clean["frr"], far=int8_clean["far"],
                       frr_drop=round(int8_clean["frr"] - app_clean["frr"], 4))
    del E_int8, run_int8
except Exception as error:             # quantisation tooling differs between versions: report, never break the run
    int8_report = {"status": f"failed: {type(error).__name__}: {error}"}
print("int8:", int8_report)

# Release checks: (name, value, target text, passed, required)
def check(name, value, target, passed, required=True):
    return dict(name=name, value=value, target=target, passed=bool(passed), required=required)

release_checks = [
    check("app-mode FRR, clean (half B)", app_clean["frr"], f"<= {FRR_TARGET}", app_clean["frr"] <= FRR_TARGET),
    check("app-mode FAR, clean (unseen people)", app_clean["far"], f"<= {FAR_TARGET * FAR_TOLERANCE:.5f}",
          app_clean["far"] <= FAR_TARGET * FAR_TOLERANCE),
    check("app-mode FRR, 95 % upper bound", app_clean["frr_95ci"][1], f"<= {FRR_TARGET * 1.5:.3f}",
          app_clean["frr_95ci"][1] <= FRR_TARGET * 1.5, required=False),
]
for name, r in robustness.items():
    if name != "clean":
        limit = r["frr_max"]
        release_checks.append(check(f"robustness FRR: {name}", r["frr"], f"<= {limit}" if limit is not None else "report",
                                    limit is None or r["frr"] <= limit, required=limit is not None))
release_checks += [
    check("ONNX matches PyTorch (CPU fp32)", round(diff, 7), "< 1e-4", diff < 1e-4),
    check("ONNX scores match the evaluated scores", round(score_diff, 6), "< 1e-3", score_diff < 1e-3),
    check("mirror image gives the same embedding", round(flip_diff, 7), "< 1e-4", flip_diff < 1e-4),
    check("embeddings are unit length", round(norm_err, 7), "< 1e-4", norm_err < 1e-4),
    check("model size (MB)", round(size_mb, 2), f"<= {SIZE_MB_MAX}", size_mb <= SIZE_MB_MAX),
    check("latency, 1 face, 1 CPU thread (ms)", round(latency_ms, 1), f"<= {LATENCY_MS_MAX}", latency_ms <= LATENCY_MS_MAX),
    check("int8 FRR drop", int8_report.get("frr_drop"), f"<= {INT8_FRR_DROP_MAX}",
          int8_report.get("frr_drop") is not None and int8_report["frr_drop"] <= INT8_FRR_DROP_MAX, required=False),
]
release_checks += [check(f"gate: {n}", p, "pass", p) for n, p in gate_tests.items()]
if not gate_tests:
    release_checks.append(check("gate tests ran", False, "pass", False))
release_ready = all(c["passed"] for c in release_checks if c["required"])
print(f"\n{'release check':44} {'value':>10}  {'target':>12}  result")
for c in release_checks:
    result = "PASS" if c["passed"] else ("FAIL" if c["required"] else "warn")
    print(f"{c['name']:44} {str(c['value']):>10}  {c['target']:>12}  {result}")
print(f"\nRELEASE READY: {release_ready}"
      + ("" if release_ready else " (see the FAIL lines; required checks only)"))

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

torch.save(model.state_dict(), PKG / "mobilefacenet.pt")
shutil.copy2(yunet_path, PKG / "face_detector_yunet.onnx")
model_card = {
    "name": "face_embedder", "version": MODEL_VERSION, "created": time.strftime("%Y-%m-%d %H:%M"),
    "architecture": "MobileFaceNet (GDC) + AdaFace loss", "embedding_dim": CFG["emb_dim"],
    "input": {"name": "faces_rgb", "shape": "N x 3 x 112 x 112", "dtype": "float32", "range": "0-255 RGB",
              "alignment": "similarity transform of 5 YuNet landmarks onto alignment_template (image-left eye first)"},
    "output": {"name": "embeddings", "normalised": True, "compare_with": "cosine (dot product)",
               "flip": "inside the graph (face + mirror image): do not flip again"},
    "alignment_template": np.round(TEMPLATE, 4).tolist(),
    "detector": {"file": "face_detector_yunet.onnx", "source": YUNET_URL, "licence": "MIT", "score_threshold": 0.6},
    "decision": {"threshold_far_0.1pct": round(THRESHOLD, 4), "threshold_far_0.01pct": round(THRESHOLD_1E4, 4),
                 "use": "1:1 verification against the worker's template (normalised mean of 3-5 enrollment frames)",
                 "threshold_set_on": "app mode on LFW: templates of 3-5 photos vs 1 other photo, stranger scores of half "
                                     "of the people; FAR/FRR measured on the other half",
                 "per_station_threshold": "tune from real check-ins; never below threshold_far_0.1pct"},
    "quality_gates": GATES, "enrollment": "3-5 frames that pass every gate; template = normalised mean",
    "training": {"config": CFG, "ema": True, "augmentation": "flip, shift/zoom, cap/glasses/mask occlusion, low-res, motion blur, "
                 "brightness, colour cast, noise, JPEG, grey", "best_checkpoint": best_source},
    "training_data": TRAIN_DATASET + " (research licence: retrain on licensed data before commercial launch)",
    "test_data": {"app_mode": "every LFW photo with a detected face", "lfw": "official pairs, aligned by YuNet here",
                  "pair_sets": f"{VAL_HF_REPO}@{VAL_HF_REVISION[:12]}",
                  "selection": list(select_sets), "test": ["lfw"] + [n for n in TEST_SETS if pair_set_files.get(n)]},
    "metrics": metrics, "history": history,
    "onnx_parity_max_diff": diff, "onnx_score_max_diff": score_diff, "flip_invariance_max_diff": flip_diff, "size_mb": round(size_mb, 2),
    "latency_ms_1_thread": round(latency_ms, 1), "int8": int8_report,
    "release_checks": release_checks, "release_ready": release_ready,
    "files_sha256": {f.name: sha256(f) for f in sorted(PKG.iterdir()) if f.suffix in (".onnx", ".pt")},
}
(PKG / "model_card.json").write_text(json.dumps(model_card, indent=1, ensure_ascii=False), encoding="utf-8")
(PKG / "checksums.sha256").write_text(
    "".join(f"{sha256(f)}  {f.name}\n" for f in sorted(PKG.iterdir()) if f.name != "checksums.sha256"), encoding="utf-8")
zip_path = WORK / f"face_package_{MODEL_VERSION}.zip"
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(PKG.iterdir()):
        z.write(f, f.name)
print("package:", zip_path, f"{zip_path.stat().st_size / 1e6:.1f} MB | sha256 {sha256(zip_path)}")
print(sorted(f.name for f in PKG.iterdir()))

# %% [markdown]
# ## 11. Download the model
# * **Colab**: the zip downloads to your computer; if Google Drive is mounted it is also copied to
#   `MyDrive/GarageOS_Models/` (survives the session).
# * **Kaggle**: click the link below (interactive session), or *Save Version* and download from the *Output* tab.
# * **Local run**: the path is printed.
# Check the download: the file's SHA-256 must match the one printed above, and `checksums.sha256` inside the zip covers
# every file. `Face_Package_Test.py` in the repo runs every package test again on your computer.

# %%
# ===================================================================== 11. Download
def download_package(path):
    try:
        from google.colab import files as colab_files        # only exists on Colab
    except ImportError:
        colab_files = None
    if colab_files is not None:
        drive = Path("/content/drive/MyDrive")
        if drive.exists():
            target = drive / "GarageOS_Models"
            target.mkdir(exist_ok=True)
            shutil.copy2(path, target / path.name)
            print("copied to Google Drive:", target / path.name)
        colab_files.download(str(path))
        return "colab"
    if ON_KAGGLE:
        from IPython.display import FileLink, display
        display(FileLink(path.name))                          # the working directory is /kaggle/working
        print("Kaggle: click the link above, or Save Version and download it from the Output tab")
        return "kaggle"
    print("local file:", path.resolve())
    return "local"

download_package(zip_path)

# %% [markdown]
# ## Done
# * `face_embedder.onnx` (one file, flip inside) + `face_detector_yunet.onnx` → `Inference_Service` and the Android app
#   (convert to LiteRT with `onnx2tf` for the phone, and measure the int8 model again on the device).
# * `model_card.json` holds the alignment template, the thresholds for FAR 0.1 % / 0.01 %, the quality gates, every metric
#   and the release checks. Upload only a package with `"release_ready": true` as a **base face model** version; stations
#   only tune their threshold upward from real check-ins.
# * Next steps to production: a consented in-house test set from real stations, distillation from a large teacher
#   (notebook 04) and a licensed training set.
