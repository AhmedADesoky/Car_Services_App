# %% [markdown]
# # Kuwaiti Plate Recognition · Full Pipeline v2 (Kaggle, one notebook)
#
# **What changed in v2, and why.** v1 drew plates with an Arabic-Indic digit row above an English digit row. Real
# Kuwaiti plates do not look like that, so v1 scored well on its own synthetic test set and failed on real cars.
# v2 is rebuilt around the **two real layouts**, both printed with English digits only:
#
# | Layout | Looks like | Read as |
# |---|---|---|
# | **long** (≈ 4.6 : 1) | box "دولة الكويت / KUWAIT" on the left, then `10-14996` | `10-14996` |
# | **standard** (≈ 1.8 : 1) | vertical K-U-W-A-I-T strip; top row: code + "دولة الكويت"; bottom row: the number | `1-43985` |
#
# It also trains on **real photos with large variety** instead of mostly synthetic scenes:
#
# | Data (Kaggle) | Real images | Used for |
# |---|---|---|
# | `dasew1/ccpd2019-30` (CCPD, MIT) | parking / street photos with the **exact 4 plate corners**, tilted, rotated, blurred, night | detector at any pose |
# | `falahalhammadi/anpr-uae-plates` (Roboflow "aue car", CC BY 4.0) | Gulf streets and cameras (UAE) | detector on Gulf scenes |
# | `andrewmvd/car-plate-detection` | mixed car photos | detector variety |
# | **your Kuwaiti photos** (`KUWAIT_REAL_DIR`) | real Kuwaiti plates | real test set (and training when corners are labelled) |
#
# A Kuwaiti plate is rendered and **warped exactly over the real plate** in each real photo (perspective kept, lighting
# matched), so labels are exact while the scene, camera, blur and pose are real.
#
# | Step | What happens |
# |---|---|
# | 1 | Install packages, settings, GPU check |
# | 2 | Download fonts + the real datasets above |
# | 3 | Render the two real Kuwaiti layouts |
# | 4 | Build the detector set (single class `plate`, box + 4 corners) from real photos + a few synthetic scenes |
# | 5 | Train **YOLO11-pose** with strong rotation / perspective / light augmentation, early stopping on **real-photo** validation |
# | 6 | Train a **layout-free line reader** (CRNN-CTC): the plate is warped, folded into one text line, read as `code-number` |
# | 7 | End-to-end evaluation on held-out real photos and on **real Kuwaiti photos** |
# | 8 | Export ONNX (+ optional TFLite), parity check, model card, one zip |
#
# **How to run on Kaggle**
# 1. *Create → New Notebook → File → Import Notebook* → upload this `.ipynb`.
# 2. Right panel → *Session options*: **Accelerator = GPU T4** (or P100), **Internet = On**.
# 3. Faster: *Add Input* → add the three Kaggle datasets above (they are then mounted, not downloaded).
# 4. Recommended: upload your Kuwaiti photos as a private Kaggle dataset and set `KUWAIT_REAL_DIR`
#    (see section 2c for the layout). Without them, the notebook still runs but cannot report a real Kuwaiti score.
# 5. *Run All*. `quick` ≈ 2–3 h on a T4; `full` ≈ 8–10 h (Kaggle allows 12 h).
#
# **Re-running after a fix (v2.1)** — the detector is re-used, only the reader is trained again (~20–30 min):
# * same session (the folder `Kaggle_Work` still has `runs/plate_detector/weights/best.pt`): just *Run All* again;
#   downloads, scene building and detector training are skipped automatically (`RESUME = "auto"`).
# * new session: upload your `best.pt` (or `plate_detector.pt` from the package zip), set `DETECTOR_WEIGHTS` to its
#   path in the settings cell, then *Run All*. The scenes are rebuilt (dataset download again) but the 4-hour
#   detector training is skipped.
# * `RESUME = "off"` forces a full run.
#
# **v2.1 fixes** (from the first real Kuwaiti test, 72 %): the long-plate label is ~31 % of the width (was drawn at
# 19 %, so the reader read the label edge as a digit); a reading without the `code-number` shape can no longer win
# the layout choice; a 3-digit code drops the label digit; more narrow plate-like fonts; scenes are re-painted with
# the current plate design before the reader is trained (no new detector needed).

# %%
# ===================================================================== 1. Settings
import os, json as _json
RUN_MODE = os.environ.get("PLATE_RUN_MODE", "quick")   # "quick" | "full" | "smoke" (tiny CPU test)

# Your real Kuwaiti photos (strongly recommended), e.g. "/kaggle/input/kuwait-plates". See section 2c.
KUWAIT_REAL_DIR = os.environ.get("KUWAIT_REAL_DIR")

CCPD_DATASET = "dasew1/ccpd2019-30"
UAE_DATASET = "falahalhammadi/anpr-uae-plates"
CARS_DATASET = "andrewmvd/car-plate-detection"
# Optional local copies instead of downloading (same layout as the Kaggle datasets)
LOCAL_DIRS = {"ccpd": os.environ.get("PLATE_CCPD_DIR"), "uae": os.environ.get("PLATE_UAE_DIR"), "cars": os.environ.get("PLATE_CARS_DIR")}

MODEL_VERSION = "2.2.0-kw"
CFG = {
    "smoke": dict(plates=400, ccpd=40, uae=30, cars=30, synth=20, det_model="yolo11n-pose.pt", det_epochs=2, det_imgsz=320,
                  det_batch=8, rec_epochs=3, rec_batch=64, eval_images=20, export_tflite=False),
    "quick": dict(plates=40000, ccpd=8000, uae=5000, cars=1200, synth=800, det_model="yolo11n-pose.pt", det_epochs=60,
                  det_imgsz=640, det_batch=32, rec_epochs=20, rec_batch=256, eval_images=400, export_tflite=False),
    "full":  dict(plates=150000, ccpd=30000, uae=15000, cars=2400, synth=3000, det_model="yolo11n-pose.pt", det_epochs=150,
                  det_imgsz=640, det_batch=32, rec_epochs=30, rec_batch=512, eval_images=2000, export_tflite=True),
}[RUN_MODE]
CFG.update(_json.loads(os.environ.get("PLATE_CFG_OVERRIDES", "{}")))   # e.g. '{"det_epochs": 80}'
# det_model: "yolo11n-pose.pt" for the phone. For a stronger server-side detector use "yolo11s-pose.pt".

# RESUME: "auto" re-uses a detector that is already trained in this session (runs/plate_detector/weights/best.pt
# + data/detection/index.csv): no dataset download, no scene generation, no detector training - only the line
# reader, the evaluation and the export run again (~20-30 min instead of ~5 h). "off" = always run everything.
RESUME = os.environ.get("PLATE_RESUME", "auto")
# Real Kuwaiti photos are split train / val / test in percent (by file hash, so a photo never moves between runs):
#   train -> real Kuwaiti reader lines (many noisy crops each), val -> picks the BEST reader epoch, test -> the score.
# v2.1 picked its epoch on synthetic lines and scored 66 % on real plates; the real score decides now.
KUWAIT_READER_SPLIT = tuple(int(x) for x in os.environ.get("KUWAIT_READER_SPLIT", "40/20/40").split("/"))
# After a Colab / Kaggle reset the working folder is empty: upload your trained detector (best.pt, or
# plate_detector.pt from the package zip) and put its path here to skip the 4-hour detector training.
DETECTOR_WEIGHTS = os.environ.get("PLATE_DETECTOR_WEIGHTS")   # e.g. "/content/best.pt"
print("RUN_MODE:", RUN_MODE, CFG)

# %%
# ===================================================================== 1b. Install packages (Kaggle has most of them)
import importlib, subprocess, sys

def ensure(module, package=None):
    try:
        importlib.import_module(module)
    except ImportError:
        print("installing", package or module)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", package or module], check=True)

for module, package in [("cv2", "opencv-python-headless"), ("ultralytics", "ultralytics"), ("onnx", "onnx"),
                        ("onnxruntime", "onnxruntime"), ("arabic_reshaper", "arabic-reshaper"), ("bidi", "python-bidi"),
                        ("kagglehub", "kagglehub"), ("fontTools", "fonttools")]:
    ensure(module, package)

# %%
# ===================================================================== 1c. Imports, paths, seed, device
import json, math, random, re, shutil, time, zipfile, glob, hashlib
import xml.etree.ElementTree as ET
from pathlib import Path

import cv2
import numpy as np
import pandas as pd
import torch
import torch.nn as nn
import torchvision
from PIL import Image, ImageDraw, ImageFont, features as pil_features
import matplotlib
if not hasattr(sys, "ps1") and "ipykernel" not in sys.modules:
    matplotlib.use("Agg")
import matplotlib.pyplot as plt

ON_KAGGLE = Path("/kaggle/working").exists()
WORK = Path("/kaggle/working") if ON_KAGGLE else Path.cwd() / "Kaggle_Work"
DATA = WORK / "data"
RUNS = WORK / "runs"
PKG = WORK / f"plate_package_{MODEL_VERSION}"
for d in (DATA, RUNS, PKG):
    d.mkdir(parents=True, exist_ok=True)

SEED = 42
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
WORKERS = 2 if ON_KAGGLE else 0
print("Work dir:", WORK, "| device:", DEVICE, torch.cuda.get_device_name(0) if DEVICE == "cuda" else "")

def show(fig_name):
    """Save every figure to the package (and show it inside a notebook)."""
    plt.savefig(PKG / fig_name, dpi=100, bbox_inches="tight")
    if "ipykernel" in sys.modules:
        plt.show()
    plt.close()

# %% [markdown]
# ## Plate rules and the two layouts
# * Key format: **code** (1–2 digits) `-` **number** (1–5 digits), e.g. `10-14996`.
# * The detector finds 4 corners (TL, TR, BR, BL). The corner shape tells the layout (long plates are > 3 : 1).
# * The plate is warped to its canonical size and **folded into one text line**: a long plate is already one line;
#   a standard plate becomes `[top row] | [bottom row]` with a fixed separator bar. One reader handles both and outputs
#   `code-number`. (Same code as `Common_Utils/Kuwait_Plate_Layout.py`.)

# %%
# ===================================================================== 2. Plate rules + layouts + line builder
LATIN_DIGITS = "0123456789"
ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩"
EASTERN_DIGITS = "۰۱۲۳۴۵۶۷۸۹"

def to_western_digits(text):
    table = {ord(a): str(i) for i, a in enumerate(ARABIC_INDIC_DIGITS)}
    table.update({ord(a): str(i) for i, a in enumerate(EASTERN_DIGITS)})
    return text.translate(table)

def is_valid(code, number):
    return (re.fullmatch(r"\d{1,2}", code or "") is not None and 1 <= int(code) <= 99
            and re.fullmatch(r"\d{1,5}", number or "") is not None and int(number) > 0)

def parse_plate(text, ordered=False):
    """Any typed / read text -> (code, number) or None. ordered=True: the first group is the code (reader output)."""
    groups = re.findall(r"\d+", to_western_digits(text or ""))
    if len(groups) == 2:
        a, b = groups
        code, number = (a, b) if ordered or len(a) <= len(b) else (b, a)
    elif len(groups) == 1 and len(groups[0]) > 5:
        code, number = groups[0][:-5], groups[0][-5:]
    else:
        return None
    code = code.lstrip("0") or "0"
    return (code, number) if is_valid(code, number) else None

def normalize(text):
    p = parse_plate(text)
    return f"{p[0]}-{p[1]}" if p else ""

assert normalize("12 34567") == normalize("١٢ ٣٤٥٦٧") == normalize("34567/12") == "12-34567"
assert parse_plate("10-12191", ordered=True) == ("10", "12191")

LINE_RE = re.compile(r"^(\d{1,3})-(\d{1,5})$")

def parse_reader(text):
    """Reader output -> (code, number, penalty) or None. The reader ALWAYS prints the dash (printed on long plates,
    the separator bar on standard ones): a read without it is a wrong layout, never a plate. A 3-digit code means the
    edge of the KUWAIT label was read as a digit: the first digit is dropped, with a confidence penalty."""
    m = LINE_RE.match(text or "")
    if not m:
        return None
    code, number = m.group(1), m.group(2)
    penalty = 1.0
    if len(code) == 3:
        code, penalty = code[1:], 0.8
    code = code.lstrip("0") or "0"
    return (code, number, penalty) if is_valid(code, number) else None

assert parse_reader("510-55768")[:2] == ("10", "55768") and parse_reader("664660") is None and parse_reader("1-43985")[:2] == ("1", "43985")

LAYOUTS = {   # canonical size (w, h) and the text regions as fractions (x0, y0, x1, y1)
    "long":     {"size": (520, 112), "text": (0.30, 0.05, 0.99, 0.95)},     # label "دولة الكويت / KUWAIT" = first ~31-33 %
    "standard": {"size": (300, 170), "top": (0.115, 0.03, 0.99, 0.46), "bottom": (0.115, 0.42, 0.99, 0.98)},
}
LONG_MIN_RATIO = 3.0           # corner box wider than 3:1 -> long plate
LINE_H, LINE_W, SEP_W = 32, 256, 12

def quad_ratio(quad):
    q = np.asarray(quad, np.float32)
    w = (np.linalg.norm(q[1] - q[0]) + np.linalg.norm(q[2] - q[3])) / 2
    h = (np.linalg.norm(q[3] - q[0]) + np.linalg.norm(q[2] - q[1])) / 2
    return float(w / max(h, 1e-6))

def layout_of_quad(quad):
    return "long" if quad_ratio(quad) >= LONG_MIN_RATIO else "standard"

def warp_plate(image, corners, layout):
    w, h = LAYOUTS[layout]["size"]
    src = np.array(corners, dtype=np.float32)
    dst = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
    return cv2.warpPerspective(image, cv2.getPerspectiveTransform(src, dst), (w, h), flags=cv2.INTER_LINEAR,
                               borderMode=cv2.BORDER_REPLICATE)

def _crop(gray, box):
    h, w = gray.shape[:2]
    x0, y0, x1, y1 = box
    return gray[int(y0 * h):max(int(y1 * h), int(y0 * h) + 2), int(x0 * w):max(int(x1 * w), int(x0 * w) + 2)]

def _to_height(gray, height=LINE_H):
    h, w = gray.shape[:2]
    return cv2.resize(gray, (max(1, int(round(w * height / max(h, 1)))), height), interpolation=cv2.INTER_AREA)

def plate_line(plate, layout):
    """Warped plate (BGR or gray) -> one gray text line LINE_H x LINE_W. Same function in training, evaluation and apps."""
    g = plate if plate.ndim == 2 else cv2.cvtColor(plate, cv2.COLOR_BGR2GRAY)
    bg, ink = int(np.median(g)), int(np.percentile(g, 3))
    if layout == "long":
        parts = [_to_height(_crop(g, LAYOUTS["long"]["text"]))]
    else:
        sep = np.full((LINE_H, SEP_W), bg, np.uint8)
        sep[4:-4, SEP_W // 2 - 1:SEP_W // 2 + 1] = ink            # fixed separator bar between the two rows
        parts = [_to_height(_crop(g, LAYOUTS["standard"]["top"])), sep, _to_height(_crop(g, LAYOUTS["standard"]["bottom"]))]
    line = np.hstack(parts)
    if line.shape[1] > LINE_W:
        line = cv2.resize(line, (LINE_W, LINE_H), interpolation=cv2.INTER_AREA)
    out = np.full((LINE_H, LINE_W), bg, np.uint8)
    out[:, :line.shape[1]] = line
    return out

def fit_quad(quad, layout, pad=1.06):
    """Grow a plate quad (TL TR BR BL) to the layout's aspect ratio, perspective kept, so it fully covers the original."""
    q = np.asarray(quad, np.float32)
    w, h = LAYOUTS[layout]["size"]
    ratio, target = quad_ratio(q), w / h
    sx, sy = (target / ratio, 1.0) if ratio < target else (1.0, ratio / target)
    sx, sy = sx * pad, sy * pad
    unit = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])
    m = cv2.getPerspectiveTransform(unit, q)
    grown = np.float32([[0.5 - sx / 2, 0.5 - sy / 2], [0.5 + sx / 2, 0.5 - sy / 2], [0.5 + sx / 2, 0.5 + sy / 2], [0.5 - sx / 2, 0.5 + sy / 2]])
    return cv2.perspectiveTransform(grown[None], m)[0]

print("rules + layouts ready")

# %% [markdown]
# ## 2. Download data
# * **Fonts** (SIL Open Font License, Google Fonts): condensed bold sans fonts close to the plate digits, and Arabic fonts
#   for "دولة الكويت". Text is also squeezed horizontally at random, like the narrow plate digits.
# * **Real photos** (see the table at the top). Each source is optional: a missing one is skipped with a message.

# %%
# ===================================================================== 2a. Fonts
import urllib.request
from fontTools.ttLib import TTFont

FONT_DIR = DATA / "fonts"
FONT_DIR.mkdir(parents=True, exist_ok=True)
GF = "https://github.com/google/fonts/raw/main/ofl/"
FONT_URLS = {
    # wider sign / plate style digits (flagged "1" like real Kuwaiti plates) - v2.1 had condensed fonts only
    "Overpass.ttf": GF + "overpass/Overpass%5Bwght%5D.ttf",
    "Roboto.ttf": GF + "roboto/Roboto%5Bwdth%2Cwght%5D.ttf",
    "NotoSans.ttf": GF + "notosans/NotoSans%5Bwdth%2Cwght%5D.ttf",
    "BarlowSemiCondensed-SemiBold.ttf": GF + "barlowsemicondensed/BarlowSemiCondensed-SemiBold.ttf",
    "Barlow-SemiBold.ttf": GF + "barlow/Barlow-SemiBold.ttf",
    # condensed
    "Oswald.ttf": GF + "oswald/Oswald%5Bwght%5D.ttf",
    "BarlowCondensed-SemiBold.ttf": GF + "barlowcondensed/BarlowCondensed-SemiBold.ttf",
    "BarlowCondensed-Bold.ttf": GF + "barlowcondensed/BarlowCondensed-Bold.ttf",
    "ArchivoNarrow.ttf": GF + "archivonarrow/ArchivoNarrow%5Bwght%5D.ttf",
    "PTSansNarrow-Bold.ttf": GF + "ptsansnarrow/PT_Sans-Narrow-Web-Bold.ttf",
    "RobotoCondensed.ttf": GF + "robotocondensed/RobotoCondensed%5Bwght%5D.ttf",
    "FjallaOne.ttf": GF + "fjallaone/FjallaOne-Regular.ttf",
    "SairaCondensed-SemiBold.ttf": GF + "sairacondensed/SairaCondensed-SemiBold.ttf",
    "Teko.ttf": GF + "teko/Teko%5Bwght%5D.ttf",
    "BarlowCondensed-Medium.ttf": GF + "barlowcondensed/BarlowCondensed-Medium.ttf",
    "PathwayGothicOne.ttf": GF + "pathwaygothicone/PathwayGothicOne-Regular.ttf",
    "NotoKufiArabic.ttf": GF + "notokufiarabic/NotoKufiArabic%5Bwght%5D.ttf",
    "NotoNaskhArabic.ttf": GF + "notonaskharabic/NotoNaskhArabic%5Bwght%5D.ttf",
    "Cairo.ttf": GF + "cairo/Cairo%5Bslnt%2Cwght%5D.ttf",
}
for name, url in FONT_URLS.items():
    target = FONT_DIR / name
    if target.exists() and target.stat().st_size > 10_000:
        continue
    try:
        urllib.request.urlretrieve(url, target)
    except Exception as error:
        print("could not download", name, "-", error)

def font_covers(path, chars):
    try:
        cmap = TTFont(str(path), fontNumber=0, lazy=True).getBestCmap() or {}
        return all(ord(c) in cmap for c in chars)
    except Exception:
        return False

SYSTEM_OK = re.compile(r"^(DejaVuSansCondensed-Bold|LiberationSansNarrow-Bold|arialnb|ARIALNB|DejaVuSans-Bold|NotoSansArabic-(Regular|Bold)|arial|arialbd)\.ttf$", re.I)
system = [Path(p) for p in glob.glob("/usr/share/fonts/**/*.ttf", recursive=True) + glob.glob("C:/Windows/Fonts/*.ttf")]
candidates = sorted(FONT_DIR.glob("*.ttf")) + sorted(p for p in system if SYSTEM_OK.match(p.name))
try:
    import arabic_reshaper
    from bidi.algorithm import get_display
    def shape_ar(text):   # correct Arabic letter joining when Pillow has no RAQM
        return text if pil_features.check("raqm") else get_display(arabic_reshaper.reshape(text))
except Exception:
    def shape_ar(text):
        return text

LATIN_FONTS = [p for p in candidates if font_covers(p, "0123456789-KUWAIT") and "Arabic" not in p.name and "Cairo" not in p.name][:20]
WIDE_FONT_NAMES = {"Overpass.ttf", "Roboto.ttf", "NotoSans.ttf", "BarlowSemiCondensed-SemiBold.ttf", "Barlow-SemiBold.ttf",
                   "DejaVuSans-Bold.ttf", "arialbd.ttf", "arial.ttf"}
WIDE_FONTS = [p for p in LATIN_FONTS if p.name in WIDE_FONT_NAMES]
def pick_latin_font():
    """Half the plates use wide sign-style digits (real plates), half condensed ones (variety)."""
    return random.choice(WIDE_FONTS) if WIDE_FONTS and random.random() < 0.5 else random.choice(LATIN_FONTS)
# the font must hold the exact glyphs we draw (joined presentation forms when Pillow has no RAQM), or boxes appear
ARABIC_FONTS = [p for p in candidates if font_covers(p, shape_ar("دولة الكويت").replace(" ", ""))][:4]
assert LATIN_FONTS and ARABIC_FONTS, "Fonts missing: turn Internet ON in the Kaggle session options."
print("Latin fonts :", [p.name for p in LATIN_FONTS], "| wide:", [p.name for p in WIDE_FONTS])
print("Arabic fonts:", [p.name for p in ARABIC_FONTS])

# %%
# ===================================================================== 2b. Real photo datasets (all optional)
import kagglehub

def dataset_dir(key, handle):
    """Local override -> attached Kaggle input -> kagglehub download. None when unavailable."""
    if LOCAL_DIRS.get(key):
        return Path(LOCAL_DIRS[key])
    attached = Path("/kaggle/input") / handle.split("/")[1]
    if attached.exists():
        return attached
    try:
        return Path(kagglehub.dataset_download(handle))
    except Exception as error:
        print(f"{handle} not available ({error}); skipped")
        return None

IMAGE_EXT = (".jpg", ".jpeg", ".png", ".bmp")

def load_ccpd(root):
    """CCPD encodes the 4 corners in the file name: area-tilt-bbox-BR_BL_TL_TR-chars-brightness-blur."""
    items = []
    for f in root.rglob("*.jpg"):
        parts = f.stem.split("-")
        if len(parts) < 7:
            continue
        try:
            pts = [tuple(float(v) for v in re.split(r"[&+]", p)) for p in parts[3].split("_")]
            if len(pts) != 4:
                continue
            br, bl, tl, tr = pts
            items.append({"path": str(f), "quads": [[tl, tr, br, bl]], "kind": "corners"})
        except ValueError:
            continue
    return items

def load_yolo_boxes(root, wanted="plate"):
    """Roboflow YOLO export: data.yaml + */labels/*.txt; keeps the boxes of class `wanted`, one copy per source image."""
    yaml_file = next(root.rglob("data.yaml"), None)
    if yaml_file is None:
        return []
    text = yaml_file.read_text(encoding="utf-8", errors="ignore")
    names = re.search(r"names:\s*\[(.*?)\]", text, re.S)
    names = [n.strip().strip("'\"") for n in names.group(1).split(",")] if names else []
    if wanted not in names:
        return []
    cls = names.index(wanted)
    items, seen = [], set()
    for lbl in root.rglob("*.txt"):
        if lbl.parent.name != "labels":
            continue
        base = lbl.stem.split(".rf.")[0]
        if base in seen:                                 # Roboflow stores 3 augmented copies of each photo
            continue
        img = next((lbl.parent.parent / "images" / (lbl.stem + e) for e in IMAGE_EXT
                    if (lbl.parent.parent / "images" / (lbl.stem + e)).exists()), None)
        if img is None:
            continue
        boxes = []
        for line in lbl.read_text().split("\n"):
            v = line.split()
            if len(v) == 5 and int(float(v[0])) == cls:
                cx, cy, w, h = map(float, v[1:])
                boxes.append((cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2))
        if boxes:
            seen.add(base)
            items.append({"path": str(img), "boxes_norm": boxes, "kind": "boxes"})
    return items

def load_voc(root):
    items = []
    for xml_file in sorted(root.rglob("*.xml")):
        r = ET.parse(xml_file).getroot()
        name = r.findtext("filename")
        img = next(root.rglob(name), None) if name else None
        boxes = [tuple(int(float(o.find("bndbox").findtext(k))) for k in ("xmin", "ymin", "xmax", "ymax")) for o in r.iter("object")]
        if img and boxes:
            items.append({"path": str(img), "boxes_px": boxes, "kind": "boxes"})
    return items

DET_BEST = RUNS / "plate_detector" / "weights" / "best.pt"
if DETECTOR_WEIGHTS and Path(DETECTOR_WEIGHTS).exists() and not DET_BEST.exists():
    DET_BEST.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(DETECTOR_WEIGHTS, DET_BEST)
SKIP_DETECTOR_TRAINING = RESUME != "off" and DET_BEST.exists()                       # detector already trained
REUSE_SCENES = RESUME != "off" and (DATA / "detection" / "index.csv").exists()     # its photos are still on disk
print("detector training:", "SKIPPED (re-using " + str(DET_BEST) + ")" if SKIP_DETECTOR_TRAINING else "will run",
      "| scenes:", "re-used" if REUSE_SCENES else "will be built")
SOURCES = {}
for key, handle, loader in ([] if REUSE_SCENES else  [("ccpd", CCPD_DATASET, load_ccpd), ("uae", UAE_DATASET, load_yolo_boxes), ("cars", CARS_DATASET, load_voc)]):
    root = dataset_dir(key, handle)
    SOURCES[key] = loader(root) if root else []
    random.Random(SEED).shuffle(SOURCES[key])
    print(f"{key:5s}: {len(SOURCES[key])} real photos with plates")
if REUSE_SCENES:
    print("RESUME: the scenes of the previous run are re-used - no dataset download needed.")
assert REUSE_SCENES or any(SOURCES.values()), "No real photo dataset available: turn Internet ON or attach the datasets (Add Input)."

# %% [markdown]
# ### 2c. Your real Kuwaiti photos (`KUWAIT_REAL_DIR`)
# ```
# KUWAIT_REAL_DIR/
#   images/  B10-12191.jpg, IMG_0042.jpg, ...      the plate key may be in the file name (code-number)
#   index.csv          optional: image,key         (when names do not hold the key)
#   labels/  *.txt     optional: YOLO-pose lines "0 cx cy w h x1 y1 2 x2 y2 2 x3 y3 2 x4 y4 2" (corners TL TR BR BL)
# ```
# Every photo is split by `KUWAIT_READER_SPLIT` (default 40 % train / 20 % val / 40 % test, by file hash):
# * **train**: real Kuwaiti reader lines (and detector scenes when the corners are labelled);
# * **val**: chooses the best reader epoch (real plates decide, not synthetic lines);
# * **test**: the real Kuwaiti score - never trained on, never used to choose. Photos without corner labels get their
#   corners from the trained detector. A Roboflow YOLO export works as is.

# %%
# ===================================================================== 2c. Real Kuwaiti photos
# When KUWAIT_REAL_DIR is not set, the 50 public photos of Roboflow "Kuwait Plates" (by SAMIs Workspace, CC BY 4.0,
# https://universe.roboflow.com/sami-saad/kuwait-plates-e53th) are downloaded as the real TEST set. The project has
# no exportable version, so each photo is fetched by its public image id; the plate key comes from its file name.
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
if not KUWAIT_REAL_DIR:
    public_dir = DATA / "kuwait_public" / "images"
    public_dir.mkdir(parents=True, exist_ok=True)
    got = 0
    for image_id, key in zip(KUWAIT_PUBLIC_IDS[::2], KUWAIT_PUBLIC_IDS[1::2]):
        target = public_dir / f"{key}.jpg"
        try:
            if not target.exists() or target.stat().st_size < 1000:
                urllib.request.urlretrieve(KUWAIT_PUBLIC.format(image_id), target)
            got += cv2.imread(str(target)) is not None
        except Exception as error:
            print("could not fetch", key, "-", error)
    print(f"public Kuwaiti test photos downloaded: {got}/{len(KUWAIT_PUBLIC_IDS) // 2}")
    if got:
        KUWAIT_REAL_DIR = str(public_dir.parent)

KUWAIT_REAL = []    # dicts: path, key, quads (list or None)
if KUWAIT_REAL_DIR and Path(KUWAIT_REAL_DIR).exists():
    kroot = Path(KUWAIT_REAL_DIR)
    index = {}
    if (kroot / "index.csv").exists():
        for _, r in pd.read_csv(kroot / "index.csv").iterrows():
            index[Path(str(r["image"])).name] = normalize(str(r["key"]))
    for img in sorted(p for p in kroot.rglob("*") if p.suffix.lower() in IMAGE_EXT):
        key = index.get(img.name) or (lambda m: normalize(f"{m.group(1)}-{m.group(2)}") if m else "")(
            re.search(r"(?<!\d)(\d{1,2})-(\d{1,5})(?!\d)", img.stem))
        if not key:
            continue
        quads = None
        lbl = img.parent.parent / "labels" / (img.stem + ".txt")
        if lbl.exists():
            im = cv2.imread(str(img)); H, W = im.shape[:2]
            quads = []
            for line in lbl.read_text().split("\n"):
                v = [float(x) for x in line.split()]
                if len(v) >= 17:
                    quads.append([[v[5 + 3 * k] * W, v[6 + 3 * k] * H] for k in range(4)])
            quads = quads or None
        KUWAIT_REAL.append({"path": str(img), "key": key, "quads": quads})
labelled = [r for r in KUWAIT_REAL if r["quads"]]
def kuwait_split(path):
    h = int(hashlib.md5(Path(path).name.encode()).hexdigest(), 16) % 100
    a, b = KUWAIT_READER_SPLIT[0], KUWAIT_READER_SPLIT[1]
    return "train" if h < a else "val" if h < a + b else "test"
for r in KUWAIT_REAL:
    r["split"] = kuwait_split(r["path"])
print(f"real Kuwaiti photos: {len(KUWAIT_REAL)} ({len(labelled)} with corner labels) | "
      + " / ".join(f"{s} {sum(r['split'] == s for r in KUWAIT_REAL)}" for s in ("train", "val", "test")))

# %% [markdown]
# ## 3. Render the real Kuwaiti layouts
# Private plates: black text on white. Font, weight, horizontal squeeze, position, margins, border and plate tint all vary,
# so the reader learns the *digits*, not one font. Other plate types (taxi, transport, government…) should be added here
# once real photos of them are collected.

# %%
# ===================================================================== 3. Renderer + augmentations
_font_cache = {}
def load_font(path, size):
    key = (str(path), size)
    if key not in _font_cache:
        font = ImageFont.truetype(str(path), size)
        try:
            font.set_variation_by_name(random.choice(["Bold", "SemiBold", "Bold"]))
        except Exception:
            pass
        _font_cache[key] = font
    return _font_cache[key]

def text_mask(text, font_path):
    font = load_font(font_path, 120)
    l, t, r, b = font.getbbox(text)
    img = Image.new("L", (r - l + 8, b - t + 8), 0)
    ImageDraw.Draw(img).text((4 - l, 4 - t), text, font=font, fill=255)
    arr = np.array(img)
    ys, xs = np.where(arr > 0)
    return arr[ys.min():ys.max() + 1, xs.min():xs.max() + 1] if len(xs) else arr

def draw_text(canvas, box, text, font_path, ink, fill=(0.8, 0.94), squeeze=(0.72, 1.08), align="center"):
    """Draw text into box (pixels) with random height fill and horizontal squeeze (narrow plate digits)."""
    x0, y0, x1, y1 = [int(v) for v in box]
    bw, bh = max(2, x1 - x0), max(2, y1 - y0)
    m = text_mask(text, font_path)
    th = int(bh * random.uniform(*fill))
    tw = int(m.shape[1] * th / max(m.shape[0], 1) * random.uniform(*squeeze))
    if tw > bw * 0.97:
        tw = int(bw * 0.97)
        th = min(th, int(tw * m.shape[0] / max(m.shape[1], 1) / 0.55))
    m = cv2.resize(m, (max(1, tw), max(1, th)), interpolation=cv2.INTER_AREA).astype(np.float32)[..., None] / 255
    ox = x0 + (bw - tw) // 2 if align == "center" else x0 + int(bw * 0.04)
    oy = y0 + (bh - th) // 2 + random.randint(-max(1, bh // 30), max(1, bh // 30))
    ox, oy = max(0, ox), max(0, oy)
    region = canvas[oy:oy + m.shape[0], ox:ox + m.shape[1]]
    m = m[:region.shape[0], :region.shape[1]]
    canvas[oy:oy + m.shape[0], ox:ox + m.shape[1]] = (region * (1 - m) + np.array(ink, np.float32) * m).astype(np.uint8)

def random_plate_text():
    code = str(random.choices(range(1, 100), weights=[6 if c <= 20 else 1 for c in range(1, 100)])[0])
    r = random.random()
    number = str(random.randint(10000, 99999)) if r < 0.75 else str(random.randint(1000, 9999)) if r < 0.93 else str(random.randint(1, 999))
    return code, number

def render_plate(code, number, layout):
    """Real Kuwaiti layout as an RGB uint8 array of the layout's canonical size."""
    w, h = LAYOUTS[layout]["size"]
    tone = random.randint(228, 252)
    bg = np.array([tone - random.randint(0, 8), tone - random.randint(0, 6), tone], np.int32).clip(0, 255)
    ink = (random.randint(5, 40),) * 3
    img = np.zeros((h, w, 3), np.uint8); img[:] = bg
    latin, arabic = pick_latin_font(), random.choice(ARABIC_FONTS)
    border = random.randint(2, 5)
    if layout == "long":
        # measured on real plates: the label takes ~28-34 % of the width, then a small mark, then "code-number"
        bx1 = int(w * random.uniform(0.27, 0.33))
        if random.random() < 0.25:
            cv2.rectangle(img, (int(w * 0.02), int(h * 0.12)), (bx1, int(h * 0.88)), ink, random.randint(1, 2))
        draw_text(img, (w * 0.03, h * 0.10, bx1 - 4, h * 0.50), shape_ar("دولة الكويت"), arabic, ink, fill=(0.6, 0.9), squeeze=(0.85, 1.15))
        draw_text(img, (w * 0.03, h * 0.52, bx1 - 4, h * 0.90), "KUWAIT", latin, ink, fill=(0.65, 0.9), squeeze=(0.85, 1.2))
        if random.random() < 0.6:                                   # the little mark between label and number
            mx = bx1 + int(w * 0.006)
            cv2.line(img, (mx, int(h * random.uniform(0.40, 0.55))), (mx + int(w * 0.012), int(h * random.uniform(0.40, 0.55))), ink, random.randint(2, 4))
        draw_text(img, (bx1 + w * 0.025, h * 0.06, w * 0.985, h * 0.94), f"{code}-{number}", latin, ink, fill=(0.8, 0.95))
    else:
        sx = int(w * random.uniform(0.095, 0.11))
        for k, letter in enumerate("KUWAIT"):
            y0 = h * 0.06 + k * (h * 0.88 / 6)
            draw_text(img, (w * 0.015, y0, sx - 2, y0 + h * 0.88 / 6), letter, latin, ink, fill=(0.7, 0.9), squeeze=(0.9, 1.1))
        cv2.line(img, (sx + 1, int(h * 0.05)), (sx + 1, int(h * 0.95)), ink, random.randint(1, 2))
        code_x1 = w * random.uniform(0.34, 0.42)
        draw_text(img, (w * 0.13, h * 0.05, code_x1, h * 0.43), code, latin, ink, fill=(0.75, 0.92))
        draw_text(img, (code_x1 + w * 0.03, h * 0.06, w * 0.975, h * 0.40), shape_ar("دولة الكويت"), arabic, ink, fill=(0.65, 0.9), squeeze=(0.85, 1.1))
        draw_text(img, (w * 0.125, h * 0.44, w * 0.985, h * 0.96), number, latin, ink, fill=(0.82, 0.95))
    cv2.rectangle(img, (0, 0), (w - 1, h - 1), ink, border)
    if random.random() < 0.3:                                       # screws / bolts
        for x in (int(w * 0.25), int(w * 0.75)):
            cv2.circle(img, (x, random.choice([int(h * 0.08), int(h * 0.92)])), max(2, h // 30), (120, 120, 120), -1)
    return img

def aug_light(img):
    img = img.astype(np.float32)
    if random.random() < 0.6:                                     # night / dusk / summer glare
        img = 255.0 * (img / 255.0) ** random.uniform(0.5, 1.9)
    if random.random() < 0.6:
        img = img * random.uniform(0.6, 1.3) + random.uniform(-35, 35)
    if random.random() < 0.15:                                    # glare blob
        h, w = img.shape[:2]
        yy, xx = np.mgrid[0:h, 0:w]
        cx, cy, r = random.uniform(0, w), random.uniform(0, h), random.uniform(0.15, 0.5) * max(h, w)
        blob = np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r)) * random.uniform(80, 200)
        img += blob[..., None] if img.ndim == 3 else blob
    return np.clip(img, 0, 255).astype(np.uint8)

def aug_blur_noise(img):
    if random.random() < 0.35:                                    # motion blur
        k = random.choice([3, 5, 7])
        kernel = np.zeros((k, k), np.float32); kernel[k // 2, :] = 1.0 / k
        rot = cv2.getRotationMatrix2D((k / 2 - 0.5, k / 2 - 0.5), random.uniform(0, 180), 1)
        img = cv2.filter2D(img, -1, cv2.warpAffine(kernel, rot, (k, k)))
    elif random.random() < 0.3:
        img = cv2.GaussianBlur(img, (3, 3), random.uniform(0.3, 1.2))
    if random.random() < 0.4:
        img = np.clip(img.astype(np.float32) + np.random.normal(0, random.uniform(3, 12), img.shape), 0, 255).astype(np.uint8)
    if random.random() < 0.12:                                    # dirt spots
        h, w = img.shape[:2]
        for _ in range(random.randint(2, 8)):
            cv2.circle(img, (random.randint(0, w), random.randint(0, h)), random.randint(1, max(2, h // 12)),
                       tuple(int(c) for c in np.random.randint(40, 120, 3)) if img.ndim == 3 else int(np.random.randint(40, 120)), -1)
    if random.random() < 0.5:                                     # JPEG artefacts
        ok, enc = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, random.randint(30, 90)])
        img = cv2.imdecode(enc, cv2.IMREAD_UNCHANGED)
    return img

fig, axes = plt.subplots(2, 3, figsize=(15, 4.5))
for ax, layout in zip(axes.ravel(), ["long", "long", "long", "standard", "standard", "standard"]):
    ax.imshow(render_plate(*random_plate_text(), layout)); ax.axis("off"); ax.set_title(layout)
show("rendered_plates.png")

# %% [markdown]
# ## 4. Detector dataset: real photos, Kuwaiti plates warped over the real plates
# * **CCPD**: exact 4 corners → the Kuwaiti plate follows the real perspective, tilt and rotation.
# * **UAE / car photos**: plate boxes → the Kuwaiti plate covers the box (near-frontal views).
# * The pasted plate takes the **brightness, colour cast and blur** of the plate it replaces, then the whole photo gets
#   light / blur / JPEG augmentation, so the detector cannot "spot the sticker".
# * The quad is grown to the layout's aspect ratio in the plate's own perspective so the original plate is fully covered.
# * Single class `plate` + 4 corners. Splits are made per **photo**, so validation and test photos are never trained on.

# %%
# ===================================================================== 4. Scenes + YOLO-pose dataset
DET = DATA / "detection"
if DET.exists() and not REUSE_SCENES:
    shutil.rmtree(DET)
for split in ("train", "val", "test"):
    (DET / "images" / split).mkdir(parents=True, exist_ok=True)
    (DET / "labels" / split).mkdir(parents=True, exist_ok=True)
SCENE_SIDE = int(CFG["det_imgsz"] * 1.25)

def split_of(name, val=10, test=8):
    bucket = int(hashlib.md5(name.encode()).hexdigest(), 16) % 100
    return "test" if bucket < test else "val" if bucket < test + val else "train"

def paste_plate(scene, plate_rgb, quad, harmonize=True):
    """Warp the rendered plate into quad (TL TR BR BL) on the BGR scene, matching the light of what it covers."""
    ph, pw = plate_rgb.shape[:2]
    h, w = scene.shape[:2]
    m = cv2.getPerspectiveTransform(np.float32([[0, 0], [pw, 0], [pw, ph], [0, ph]]), np.float32(quad))
    warped = cv2.warpPerspective(cv2.cvtColor(plate_rgb, cv2.COLOR_RGB2BGR), m, (w, h)).astype(np.float32)
    mask = cv2.warpPerspective(np.full((ph, pw), 255, np.uint8), m, (w, h))
    inside = mask > 127
    if harmonize and inside.sum() > 50:
        region = scene[inside].astype(np.float32)
        lum = region.mean()
        gain = np.clip(np.percentile(region, 90) / 235.0, 0.3, 1.15) * random.uniform(0.9, 1.08)
        cast = np.clip(region.mean(axis=0) / max(lum, 1), 0.85, 1.15)
        warped = warped * gain * cast
        side = math.sqrt(inside.sum())
        if side < 60 or random.random() < 0.3:
            warped = cv2.GaussianBlur(warped, (0, 0), random.uniform(0.4, 1.2) * (1.6 if side < 40 else 1.0))
    mask = cv2.GaussianBlur(mask, (3, 3), 0).astype(np.float32)[..., None] / 255.0
    return np.clip(scene * (1 - mask) + warped * mask, 0, 255).astype(np.uint8)

def resize_long_side(img, side):
    s = side / max(img.shape[:2])
    return cv2.resize(img, (int(img.shape[1] * s), int(img.shape[0] * s)), interpolation=cv2.INTER_AREA), s

def random_layout():
    return "long" if random.random() < 0.55 else "standard"

def scene_from_photo(item):
    """-> (BGR scene, [(quad, key, layout)]) or None"""
    img = cv2.imread(item["path"])
    if img is None:
        return None
    H, W = img.shape[:2]
    if "quads" in item:
        quads = [np.float32(q) for q in item["quads"]]
    elif "boxes_norm" in item:
        quads = [np.float32([[x0 * W, y0 * H], [x1 * W, y0 * H], [x1 * W, y1 * H], [x0 * W, y1 * H]]) for x0, y0, x1, y1 in item["boxes_norm"]]
    else:
        quads = [np.float32([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) for x0, y0, x1, y1 in item["boxes_px"]]
    img, s = resize_long_side(img, SCENE_SIDE)
    plates = []
    for q in quads:
        q = q * s
        if quad_ratio(q) < 0.5 or cv2.contourArea(q) < 60:
            continue
        layout = random_layout() if item["kind"] == "corners" else (
            ("long" if quad_ratio(q) > 2.6 else "standard") if random.random() < 0.8 else random_layout())
        jitter = (np.random.uniform(-0.02, 0.02, (4, 2)) * [np.ptp(q[:, 0]), np.ptp(q[:, 1])]).astype(np.float32) if item["kind"] == "boxes" else 0
        quad = fit_quad(q + jitter, layout, pad=random.uniform(1.05, 1.12))
        code, number = random_plate_text()
        img = paste_plate(img, render_plate(code, number, layout), quad)
        plates.append((quad, f"{code}-{number}", layout))
    return (aug_blur_noise(aug_light(img)), plates) if plates else None

def random_background(size):
    bg = np.zeros((size, size, 3), np.uint8)
    c1, c2 = np.random.randint(0, 255, 3), np.random.randint(0, 255, 3)
    t = np.linspace(0, 1, size)[:, None, None]
    bg[:] = (c1 * (1 - t) + c2 * t).astype(np.uint8)
    for _ in range(random.randint(5, 20)):
        p1 = (random.randint(0, size), random.randint(0, size))
        p2 = (p1[0] + random.randint(-200, 200), p1[1] + random.randint(-120, 120))
        colour = tuple(int(c) for c in np.random.randint(0, 255, 3))
        cv2.rectangle(bg, p1, p2, colour, -1) if random.random() < 0.5 else cv2.line(bg, p1, p2, colour, random.randint(1, 6))
    return bg

def synthetic_scene():
    size = SCENE_SIDE
    scene = random_background(size)
    plates = []
    for _ in range(random.choice([1, 1, 2])):
        layout = random_layout()
        lw, lh = LAYOUTS[layout]["size"]
        pw = random.uniform(0.15, 0.5) * size
        ph = pw * lh / lw
        x1, y1 = random.uniform(0, size - pw), random.uniform(0, size - ph)
        j = lambda a: random.uniform(-a, a)
        quad = np.float32([[x1 + j(0.08) * pw, y1 + j(0.1) * ph], [x1 + pw + j(0.08) * pw, y1 + j(0.1) * ph],
                           [x1 + pw + j(0.08) * pw, y1 + ph + j(0.1) * ph], [x1 + j(0.08) * pw, y1 + ph + j(0.1) * ph]])
        code, number = random_plate_text()
        scene = paste_plate(scene, render_plate(code, number, layout), quad, harmonize=False)
        plates.append((quad, f"{code}-{number}", layout))
    return aug_blur_noise(aug_light(scene)), plates

def yolo_pose_line(quad, w, h):
    q = np.array(quad, dtype=np.float32)
    vis = [(0 <= x < w and 0 <= y < h) for x, y in q]
    qn = np.clip(q, 0, [w - 1, h - 1]) / [w, h]
    x0, y0, x1, y1 = qn[:, 0].min(), qn[:, 1].min(), qn[:, 0].max(), qn[:, 1].max()
    kp = " ".join(f"{x:.6f} {y:.6f} {2 if v else 0}" for (x, y), v in zip(qn, vis))
    return f"0 {(x0 + x1) / 2:.6f} {(y0 + y1) / 2:.6f} {x1 - x0:.6f} {y1 - y0:.6f} {kp}"

scene_rows = []
def save_scene(name, split, img, plates, source):
    h, w = img.shape[:2]
    cv2.imwrite(str(DET / "images" / split / f"{name}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
    (DET / "labels" / split / f"{name}.txt").write_text("\n".join(yolo_pose_line(q, w, h) for q, _, _ in plates))
    for q, key, layout in plates:
        scene_rows.append({"image": f"{split}/{name}.jpg", "split": split, "key": key, "layout": layout, "source": source,
                           "quad": json.dumps(np.round(np.array(q), 1).tolist())})

if REUSE_SCENES:
    scenes = pd.read_csv(DET / "index.csv")
    DATA_YAML = DET / "plates.yaml"
    print(f"RESUME: re-using {len(scenes)} plates in {scenes.image.nunique()} scenes from the previous run")
else:
    t0 = time.time()
    for source in ("ccpd", "uae", "cars"):
        items = SOURCES[source]
        if not items:
            continue
        want, made, i = CFG[source], 0, 0
        while made < want and i < want * 4:
            item = items[i % len(items)]
            rep = i // len(items)                     # small sources are reused with new plates (never across splits)
            i += 1
            out = scene_from_photo(item)
            if out is None:
                continue
            save_scene(f"{source}_{made:06d}", split_of(item["path"]), out[0], out[1], source)
            made += 1
        print(f"{source}: {made} scenes")
    for k in range(CFG["synth"]):
        img, plates = synthetic_scene()
        save_scene(f"synth_{k:06d}", split_of(f"synth{k}"), img, plates, "synthetic")

    for r in KUWAIT_REAL:                                # labelled real Kuwaiti photos: train as they are
        if r["split"] == "train" and r["quads"]:
            img = cv2.imread(r["path"]); img, s = resize_long_side(img, SCENE_SIDE)
            lay = [(np.float32(q) * s, r["key"], layout_of_quad(np.float32(q))) for q in r["quads"]]
            for copy in range(3):                     # small but precious: oversample
                save_scene(f"kuwait_{Path(r['path']).stem}_{copy}", "train", aug_light(img) if copy else img, lay, "kuwait")

    scenes = pd.DataFrame(scene_rows)
    scenes.to_csv(DET / "index.csv", index=False)
    DATA_YAML = DET / "plates.yaml"
    DATA_YAML.write_text(f"path: {DET.as_posix()}\ntrain: images/train\nval: images/val\ntest: images/test\n"
                         f"kpt_shape: [4, 3]\nflip_idx: [1, 0, 3, 2]\nnames:\n  0: plate\n")
    print(f"{len(scenes)} plates in {scenes.image.nunique()} scenes, {time.time() - t0:.0f}s")
    print(scenes.groupby(["split", "source"]).size().unstack(fill_value=0))

fig, axes = plt.subplots(2, 3, figsize=(16, 9))
for ax, (_, r) in zip(axes.ravel(), scenes.drop_duplicates("source").head(3).pipe(lambda d: pd.concat([d, scenes.sample(min(3, len(scenes)), random_state=1)])).iterrows()):
    img = cv2.cvtColor(cv2.imread(str(DET / "images" / r["image"])), cv2.COLOR_BGR2RGB)
    q = np.array(json.loads(r["quad"]))
    ax.imshow(img); ax.plot(*np.vstack([q, q[:1]]).T, "-", color="lime"); ax.set_title(f"{r['source']} · {r['key']} · {r['layout']}"); ax.axis("off")
show("training_scenes.png")

# %% [markdown]
# ## 5. Detector: YOLO11-pose (box + 4 corners)
# * Starts from COCO-pose weights, single class `plate`.
# * **Any pose**: rotation ±10°, shear, perspective, scale 0.5–1.5, translation, mosaic and a little mixup; no flips
#   (mirrored digits never happen). Strong brightness / saturation changes for night bays and summer glare.
# * **Overfitting guard**: validation photos are real (CCPD / UAE / cars, never trained on), early stopping with
#   `patience`, weight decay, and mosaic switched off for the last epochs.
# * Licence: Ultralytics is **AGPL-3.0**; a closed-source commercial app needs an Ultralytics Enterprise licence.

# %%
# ===================================================================== 5. Train the detector
from ultralytics import YOLO

if SKIP_DETECTOR_TRAINING:
    print("RESUME: detector already trained ->", DET_BEST)
else:
  detector = YOLO(CFG["det_model"])
  detector.train(
    data=str(DATA_YAML), imgsz=CFG["det_imgsz"], epochs=CFG["det_epochs"], batch=CFG["det_batch"],
    patience=max(10, CFG["det_epochs"] // 5), optimizer="AdamW", lr0=0.0015, weight_decay=0.0005, cos_lr=True,
    mosaic=1.0, close_mosaic=max(1, min(10, CFG["det_epochs"] // 6)), mixup=0.05,
    degrees=10, shear=2.0, perspective=0.0008, translate=0.1, scale=0.5, fliplr=0.0, hsv_h=0.015, hsv_s=0.6, hsv_v=0.5,
    pose=12.0, kobj=1.0, device=0 if DEVICE == "cuda" else "cpu", workers=WORKERS,
    project=str(RUNS), name="plate_detector", exist_ok=True, plots=False, verbose=False,
  )
detector = YOLO(str(DET_BEST))
det_metrics = detector.val(data=str(DATA_YAML), split="test", imgsz=CFG["det_imgsz"], plots=False, verbose=False,
                           device=0 if DEVICE == "cuda" else "cpu", workers=0)
DET_RESULTS = {"box_map50": float(det_metrics.box.map50), "box_map50_95": float(det_metrics.box.map),
               "pose_map50": float(det_metrics.pose.map50), "pose_map50_95": float(det_metrics.pose.map)}
print("Detector test (real photos, held out):", DET_RESULTS)
results_csv = RUNS / "plate_detector" / "results.csv"
if results_csv.exists():
    hist = pd.read_csv(results_csv); hist.columns = [c.strip() for c in hist.columns]
    cols = [c for c in hist.columns if c.startswith(("train/", "val/")) and "loss" in c]
    hist[["epoch"] + cols].plot(x="epoch", figsize=(12, 4), title="detector losses (train vs val)")
    show("detector_losses.png")

# %% [markdown]
# ## 6. Line reader: CRNN-CTC, layout-free
# The plate is warped with **slightly wrong corners** (like a real detection), folded into one line (`plate_line`) and
# read as `code-number`. Training lines come from two places:
# * rendered plates with light / blur / dirt / JPEG augmentation (many fonts and squeezes);
# * the **real-photo scenes** from section 4, cut with the labelled quad + noise: real light, real blur, real cameras.
#
# Overfitting guards: dropout, weight decay, augmentation inside the loader, a validation set with unseen plate keys
# and unseen photos, and the best epoch kept.

# %%
# ===================================================================== 6a. Line dataset
REC = DATA / "lines"
if REC.exists():
    shutil.rmtree(REC)
for split in ("train", "val", "test"):
    (REC / split).mkdir(parents=True, exist_ok=True)

def noisy_corners(quad, amount):
    q = np.float32(quad)
    w, h = np.ptp(q[:, 0]), np.ptp(q[:, 1])
    return q + np.random.uniform(-amount, amount, (4, 2)).astype(np.float32) * [w, h]

def line_from_rendered(code, number, layout):
    plate = render_plate(code, number, layout)
    ph, pw = plate.shape[:2]
    m = int(0.25 * ph)
    canvas = np.full((ph + 2 * m, pw + 2 * m, 3), np.random.randint(20, 230), np.uint8)
    canvas[m:m + ph, m:m + pw] = cv2.cvtColor(plate, cv2.COLOR_RGB2BGR)
    canvas = aug_light(canvas)
    quad = np.float32([[m, m], [m + pw, m], [m + pw, m + ph], [m, m + ph]])
    return aug_blur_noise(plate_line(warp_plate(canvas, noisy_corners(quad, 0.025), layout), layout))

line_rows = []
def add_line(img, text, split, tag):
    file = f"{split}/{tag}_{len(line_rows):07d}.png"
    cv2.imwrite(str(REC / file), img)
    line_rows.append({"file": file, "split": split, "text": text, "source": tag})

t0 = time.time()
for i in range(CFG["plates"]):
    code, number = random_plate_text()
    add_line(line_from_rendered(code, number, random_layout()), f"{code}-{number}", split_of(f"{code}-{number}"), "render")
def repaint(img, quad, key, layout):
    """Paint the plate again with the CURRENT renderer at the same corners (real photo, light matched). A layout fix
    then only needs a new reader, never a new detector run (the detector learns the plate outline, not its text)."""
    code, number = key.split("-")
    return paste_plate(img, render_plate(code, number, layout), quad)

MIN_TEXT_PX = {"long": 14, "standard": 26}         # smaller plates are unreadable: the app asks to move closer
for _, r in scenes.iterrows():                       # real-photo scenes: every plate, twice with different corner noise
    img = cv2.imread(str(DET / "images" / r["image"]))
    q = np.array(json.loads(r["quad"]), np.float32)
    if r["source"] != "kuwait":
        img = repaint(img, q, r["key"], r["layout"])
    if (np.linalg.norm(q[3] - q[0]) + np.linalg.norm(q[2] - q[1])) / 2 < MIN_TEXT_PX[r["layout"]]:
        continue
    for _ in range(2 if r["split"] == "train" else 1):
        line = plate_line(warp_plate(img, noisy_corners(q, 0.02 if r["split"] == "train" else 0.0), r["layout"]), r["layout"])
        add_line(line, r["key"], r["split"], "scene" if r["source"] != "kuwait" else "kuwait")

# Real Kuwaiti lines: corners from the labels, or from the trained detector. train photos -> many noisy crops each
# (they are few, so the sampler also weights them x5); val photos -> one exact crop each (they choose the epoch).
KUWAIT_LINES_PER_PHOTO = 60 if RUN_MODE != "smoke" else 6
def kuwait_corners(img, r):
    if r["quads"]:
        return [np.float32(q) for q in r["quads"]]
    res = detector.predict(img, imgsz=CFG["det_imgsz"], conf=0.25, verbose=False, device=0 if DEVICE == "cuda" else "cpu")[0]
    if res.keypoints is None or len(res.boxes) == 0:
        return []
    best = int(res.boxes.conf.argmax())
    return [res.keypoints.xy.cpu().numpy()[best].astype(np.float32)]
kuwait_line_count = {"train": 0, "val": 0}
for r in KUWAIT_REAL:
    if r["split"] == "test":
        continue                                    # the test photos are never cut into training / selection lines
    img = cv2.imread(r["path"])
    if img is None:
        continue
    for q in kuwait_corners(img, r)[:1]:
        lay = layout_of_quad(q)
        if r["split"] == "train":
            for _ in range(KUWAIT_LINES_PER_PHOTO):
                src = aug_light(img) if random.random() < 0.5 else img
                line = plate_line(warp_plate(src, noisy_corners(q, 0.03), lay), lay)
                add_line(aug_blur_noise(line) if random.random() < 0.6 else line, r["key"], "train", "kuwait")
                kuwait_line_count["train"] += 1
        else:
            add_line(plate_line(warp_plate(img, q, lay), lay), r["key"], "val", "kuwait")
            kuwait_line_count["val"] += 1
print("real Kuwaiti reader lines:", kuwait_line_count)

lines_df = pd.DataFrame(line_rows)
lines_df.to_csv(REC / "labels.csv", index=False)
print(f"{len(lines_df)} lines in {time.time() - t0:.0f}s")
print(lines_df.groupby(["split", "source"]).size().unstack(fill_value=0))

fig, axes = plt.subplots(4, 2, figsize=(10, 4))
for ax, (_, r) in zip(axes.ravel(), lines_df.sample(8, random_state=2).iterrows()):
    ax.imshow(cv2.imread(str(REC / r["file"]), cv2.IMREAD_GRAYSCALE), cmap="gray"); ax.set_title(r["text"], fontsize=9); ax.axis("off")
show("reader_lines.png")

# %%
# ===================================================================== 6b. CRNN model + training
from torch.utils.data import Dataset, DataLoader

BLANK = 0
VOCAB = ["<blank>"] + list(LATIN_DIGITS + "-")
CHAR_TO_ID = {c: i for i, c in enumerate(VOCAB)}

class Line_Dataset(Dataset):
    def __init__(self, frame, train):
        self.df, self.train = frame.reset_index(drop=True), train
    def __len__(self):
        return len(self.df)
    def __getitem__(self, i):
        row = self.df.iloc[i]
        img = cv2.imread(str(REC / row["file"]), cv2.IMREAD_GRAYSCALE)
        if self.train:
            if random.random() < 0.6:                         # shift / scale / small rotation
                m = cv2.getRotationMatrix2D((LINE_W / 2, LINE_H / 2), random.uniform(-3, 3), random.uniform(0.9, 1.06))
                m[:, 2] += (random.uniform(-6, 6), random.uniform(-2, 2))
                img = cv2.warpAffine(img, m, (LINE_W, LINE_H), borderMode=cv2.BORDER_REPLICATE)
            if random.random() < 0.3:                         # contrast
                img = np.clip((img.astype(np.float32) - 128) * random.uniform(0.6, 1.4) + 128 + random.uniform(-25, 25), 0, 255).astype(np.uint8)
            if random.random() < 0.2:                         # inverted shadows / partial occlusion
                x = random.randint(0, LINE_W - 20); img = img.copy(); img[:, x:x + random.randint(4, 14)] //= 2
        x = torch.from_numpy(img).float().div(255).sub(0.5).div(0.5).unsqueeze(0)
        y = torch.tensor([CHAR_TO_ID[c] for c in str(row["text"])], dtype=torch.long)
        return x, y

def collate(batch):
    xs, ys = zip(*batch)
    return torch.stack(xs), torch.cat(ys), torch.tensor([len(y) for y in ys])

class CRNN(nn.Module):
    """MobileNetV3-Small (height /16, width /8) + 2-layer BiLSTM + CTC head. 32x256 line -> 32 time steps."""
    def __init__(self, num_classes=len(VOCAB)):
        super().__init__()
        try:
            mb = torchvision.models.mobilenet_v3_small(weights="DEFAULT").features
        except Exception:
            mb = torchvision.models.mobilenet_v3_small(weights=None).features
        mb[0][0] = nn.Conv2d(1, 16, 3, stride=(2, 1), padding=1, bias=False)
        self.backbone = mb[:9]
        self.drop = nn.Dropout(0.2)
        self.rnn = nn.LSTM(48, 128, num_layers=2, bidirectional=True, batch_first=True, dropout=0.25)
        self.head = nn.Linear(256, num_classes)
    def forward(self, x):
        f = self.backbone(x).mean(dim=2).permute(0, 2, 1)   # average over height (ONNX/TFLite friendly) -> B x T x C
        out, _ = self.rnn(self.drop(f))
        return self.head(self.drop(out)).log_softmax(-1)

def greedy_decode(log_probs):
    ids = log_probs.argmax(-1).cpu().numpy()
    probs = log_probs.exp().max(-1).values.cpu().numpy()
    texts, confs = [], []
    for seq, p in zip(ids, probs):
        out, prev, keep = [], BLANK, []
        for c, pc in zip(seq, p):
            if c != prev and c != BLANK:
                out.append(VOCAB[c]); keep.append(pc)
            prev = c
        texts.append("".join(out))
        confs.append(float(min(keep)) if keep else 0.0)
    return texts, confs

reader = CRNN().to(DEVICE)
print(f"{sum(p.numel() for p in reader.parameters()) / 1e6:.2f} M params, time steps:",
      reader(torch.zeros(1, 1, LINE_H, LINE_W, device=DEVICE)).shape[1])

train_df = lines_df[lines_df.split == "train"]
weights = np.where(train_df.source.values == "kuwait", 5.0, np.where(train_df.source.values == "scene", 1.5, 1.0))
sampler = torch.utils.data.WeightedRandomSampler(torch.as_tensor(weights, dtype=torch.double), len(train_df), replacement=True)
train_dl = DataLoader(Line_Dataset(train_df, True), batch_size=CFG["rec_batch"], sampler=sampler,
                      num_workers=WORKERS, collate_fn=collate, drop_last=len(train_df) > CFG["rec_batch"])
val_dl = DataLoader(Line_Dataset(lines_df[lines_df.split == "val"], False), batch_size=512, num_workers=WORKERS, collate_fn=collate)
kval_df = lines_df[(lines_df.split == "val") & (lines_df.source == "kuwait")]
kval_dl = DataLoader(Line_Dataset(kval_df, False), batch_size=256, num_workers=0, collate_fn=collate) if len(kval_df) else None
print(f"epoch selection: {'real Kuwaiti val lines (' + str(len(kval_df)) + '), then synthetic val' if kval_dl else 'synthetic val only (no real Kuwaiti val photos!)'}")

def evaluate_reader(model, loader):
    model.eval(); right = total = 0
    with torch.no_grad():
        for x, y, lengths in loader:
            texts, _ = greedy_decode(model(x.to(DEVICE)))
            truth = ["".join(VOCAB[i] for i in seg.tolist()) for seg in torch.split(y, lengths.tolist())]
            right += sum(t == tr for t, tr in zip(texts, truth)); total += len(texts)
    return right / max(total, 1)

ctc = nn.CTCLoss(blank=BLANK, zero_infinity=True)
optim = torch.optim.AdamW(reader.parameters(), lr=2e-3, weight_decay=5e-3)
steps = CFG["rec_epochs"] * max(1, len(train_dl))
sched = torch.optim.lr_scheduler.OneCycleLR(optim, max_lr=2e-3, total_steps=steps, pct_start=0.15)
scaler = torch.amp.GradScaler("cuda", enabled=DEVICE == "cuda")
READER_BEST = RUNS / "line_reader_best.pt"
best_score, reader_history = (-1.0, -1.0), []
for epoch in range(CFG["rec_epochs"]):
    reader.train(); total_loss, n = 0.0, 0
    for x, y, lengths in train_dl:
        x = x.to(DEVICE)
        with torch.autocast(DEVICE, enabled=DEVICE == "cuda"):
            log_probs = reader(x)
        T = log_probs.size(1)
        loss = ctc(log_probs.float().permute(1, 0, 2), y, torch.full((x.size(0),), T, dtype=torch.long), lengths)
        optim.zero_grad(set_to_none=True)
        scaler.scale(loss).backward(); scaler.unscale_(optim); nn.utils.clip_grad_norm_(reader.parameters(), 5.0)
        scaler.step(optim); scaler.update(); sched.step()
        total_loss += float(loss.detach()) * len(lengths); n += len(lengths)
    acc = evaluate_reader(reader, val_dl)
    kacc = evaluate_reader(reader, kval_dl) if kval_dl else -1.0
    reader_history.append({"epoch": epoch + 1, "train_loss": total_loss / max(n, 1), "val_exact": acc, "kuwait_val_exact": kacc})
    if (kacc, acc) > best_score:                     # real Kuwaiti plates first, synthetic val breaks ties
        best_score = (kacc, acc)
        torch.save(reader.state_dict(), READER_BEST)
    print(f"epoch {epoch + 1:02d}/{CFG['rec_epochs']}  train loss {total_loss / max(n, 1):.4f}  val line exact {acc:.4f}"
          + (f"  REAL Kuwaiti val {kacc:.4f}" if kval_dl else "") + ("  <- best" if best_score == (kacc, acc) else ""))
reader.load_state_dict(torch.load(READER_BEST, map_location=DEVICE))
test_df = lines_df[lines_df.split == "test"]
READER_RESULTS = {"best_epoch_kuwait_val": best_score[0] if kval_dl else None,
                  "line_exact_test": evaluate_reader(reader, DataLoader(Line_Dataset(test_df, False), batch_size=512, collate_fn=collate)),
                  "line_exact_test_real_photos": evaluate_reader(reader, DataLoader(Line_Dataset(test_df[test_df.source != "render"], False),
                                                                                    batch_size=512, collate_fn=collate)) if (test_df.source != "render").any() else None}
print("Reader test:", READER_RESULTS)

# %% [markdown]
# ## 7. End-to-end evaluation (what the worker experiences)
# Detector → corners → layout from the corner shape → warp → line → reader → `code-number`. When the text is not a
# valid key, the other layout is tried too. Two numbers matter:
# * **held-out real photos** (CCPD / UAE / cars with a Kuwaiti plate, never trained on);
# * **real Kuwaiti photos** (`KUWAIT_REAL_DIR`) — the number to trust before a pilot.

# %%
# ===================================================================== 7. End-to-end pipeline
CONF_THRESHOLD = 0.85

def read_plates(image_bgr):
    """Image -> list of {key, confidence, layout, corners} for every detected plate, best first."""
    result = detector.predict(image_bgr, imgsz=CFG["det_imgsz"], conf=0.25, verbose=False,
                              device=0 if DEVICE == "cuda" else "cpu")[0]
    if result.keypoints is None or len(result.boxes) == 0:
        return []
    batch, meta = [], []
    for p, corners in enumerate(result.keypoints.xy.cpu().numpy()):
        first = layout_of_quad(corners)
        for layout in (first, "standard" if first == "long" else "long"):
            batch.append(plate_line(warp_plate(image_bgr, corners, layout), layout)); meta.append((p, layout, corners))
    x = torch.from_numpy(np.stack(batch)).float().div(255).sub(0.5).div(0.5).unsqueeze(1).to(DEVICE)
    reader.eval()
    with torch.no_grad():
        texts, confs = greedy_decode(reader(x))
    det_conf = result.boxes.conf.cpu().numpy()
    outputs = {}
    # both layouts are read; the better VALID reading wins (a read without "code-number" shape never wins)
    for k, ((p, layout, corners), text, conf) in enumerate(zip(meta, texts, confs)):
        parsed = parse_reader(text)
        primary = k % 2 == 0
        score = conf * (1.0 if primary else 0.92) * (parsed[2] if parsed else 0.05)
        if p not in outputs or score > outputs[p]["confidence"]:
            outputs[p] = {"key": f"{parsed[0]}-{parsed[1]}" if parsed else "", "raw": text, "confidence": float(score),
                          "layout": layout, "corners": corners, "det_conf": float(det_conf[p])}
    return sorted(outputs.values(), key=lambda o: -o["confidence"])

def evaluate(items):
    rows = []
    for path, truth in items:
        img = cv2.imread(str(path))
        if img is None:
            continue
        t0 = time.time(); reads = read_plates(img); ms = (time.time() - t0) * 1000
        best = reads[0] if reads else None
        rows.append({"image": str(path), "truth": truth, "pred": best["key"] if best else "", "raw": best["raw"] if best else "",
                     "layout": best["layout"] if best else "", "correct": bool(best and best["key"] in truth.split("|")),
                     "detected": bool(reads), "confident": bool(best and best["confidence"] >= CONF_THRESHOLD), "ms": ms})
    df = pd.DataFrame(rows)
    if df.empty:
        return df, {}
    return df, {"images": len(df), "exact_match": float(df.correct.mean()), "detection_rate": float(df.detected.mean()),
                "exact_match_when_confident": float(df[df.confident].correct.mean()) if df.confident.any() else 0.0,
                "sent_to_server_fallback": float(1 - df.confident.mean()), "median_latency_ms": float(df.ms.median())}

test_imgs = scenes[scenes.split == "test"].groupby("image")["key"].apply(lambda k: "|".join(sorted(set(k)))).reset_index()
test_imgs = test_imgs.sample(min(CFG["eval_images"], len(test_imgs)), random_state=0)
EVAL_DIR = DATA / "eval_scenes"                     # held-out photos re-painted with the current plate renderer
EVAL_DIR.mkdir(parents=True, exist_ok=True)
eval_items = []
for _, r in test_imgs.iterrows():
    img = cv2.imread(str(DET / "images" / r["image"]))
    for _, plate in scenes[scenes.image == r["image"]].iterrows():
        if plate["source"] != "kuwait":
            img = repaint(img, np.array(json.loads(plate["quad"]), np.float32), plate["key"], plate["layout"])
    out = EVAL_DIR / Path(r["image"]).name
    cv2.imwrite(str(out), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
    eval_items.append((out, r["key"]))
e2e, E2E_RESULTS = evaluate(eval_items)
print("Held-out real photos:", json.dumps(E2E_RESULTS, indent=1))
real_test = [(r["path"], r["key"]) for r in KUWAIT_REAL if r["split"] == "test"]
e2e_kw, KUWAIT_RESULTS = evaluate(real_test) if real_test else (pd.DataFrame(), {})
print("Real Kuwaiti photos:", json.dumps(KUWAIT_RESULTS, indent=1) if KUWAIT_RESULTS else "none given (set KUWAIT_REAL_DIR)")
if len(e2e_kw):
    print(e2e_kw[~e2e_kw.correct][["image", "truth", "pred", "raw", "layout"]].head(15).to_string())

# %%
# What the pipeline read on real Kuwaiti photos (or held-out photos when none are given)
gallery = e2e_kw if len(e2e_kw) else e2e
fig, axes = plt.subplots(2, 3, figsize=(16, 9))
for ax, (_, r) in zip(axes.ravel(), gallery.sample(min(6, len(gallery)), random_state=3).iterrows()):
    img = cv2.imread(r["image"])
    for o in read_plates(img):
        cv2.polylines(img, [o["corners"].astype(int)], True, (0, 255, 0), max(2, img.shape[1] // 300))
    ax.imshow(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)); ax.axis("off")
    ax.set_title(f"read {r['pred'] or '—'} · truth {r['truth']}", color="green" if r["correct"] else "red")
show("end_to_end_examples.png")

# %% [markdown]
# ## 8. Export
# * Detector → **ONNX** (server / Inference Service) and, in `full` mode, **TFLite int8** (Android LiteRT; needs TensorFlow).
# * Line reader → **ONNX**, checked against PyTorch with ONNX Runtime.
# * `layout.json` (layouts, line builder, corner order), `vocab.json`, `model_card.json`, all in one zip.

# %%
# ===================================================================== 8. Export + package
import onnx, onnxruntime as ort

export = {}
try:
    onnx_path = Path(detector.export(format="onnx", imgsz=CFG["det_imgsz"], simplify=True))
except Exception as error:
    print("simplified ONNX export failed, retrying without simplify:", error)
    onnx_path = Path(detector.export(format="onnx", imgsz=CFG["det_imgsz"], simplify=False))
shutil.copy2(onnx_path, PKG / "plate_detector.onnx"); export["detector_onnx"] = True
shutil.copy2(DET_BEST, PKG / "plate_detector.pt")
if CFG["export_tflite"]:
    try:
        tfl = Path(detector.export(format="tflite", imgsz=CFG["det_imgsz"], int8=True, data=str(DATA_YAML)))
        shutil.copy2(tfl, PKG / "plate_detector_int8.tflite"); export["detector_tflite"] = True
    except Exception as error:
        print("TFLite export skipped:", error); export["detector_tflite"] = False

reader.eval().cpu()
dummy = torch.randn(2, 1, LINE_H, LINE_W)
torch.onnx.export(reader, dummy, str(PKG / "plate_line_reader.onnx"), input_names=["lines"], output_names=["log_probs"],
                  dynamic_axes={"lines": {0: "batch"}, "log_probs": {0: "batch"}}, opset_version=17)
# Newer PyTorch exporters write the weights to a separate .onnx.data file; the apps need ONE self-contained file.
_reader_model = onnx.load(str(PKG / "plate_line_reader.onnx"))           # loads the external data too
onnx.save_model(_reader_model, str(PKG / "plate_line_reader.onnx"), save_as_external_data=False)
for _extra in PKG.glob("plate_line_reader.onnx.data"):
    _extra.unlink()
onnx.checker.check_model(onnx.load(str(PKG / "plate_line_reader.onnx")))
session = ort.InferenceSession(str(PKG / "plate_line_reader.onnx"), providers=["CPUExecutionProvider"])
with torch.no_grad():
    diff = float(np.abs(session.run(None, {"lines": dummy.numpy()})[0] - reader(dummy).numpy()).max())
print("ONNX vs PyTorch max difference:", diff)
assert diff < 1e-3
export["reader_onnx"] = True
torch.save(reader.state_dict(), PKG / "plate_line_reader.pt")
reader.to(DEVICE)

(PKG / "vocab.json").write_text(json.dumps({"blank": 0, "vocab": VOCAB}, indent=1), encoding="utf-8")
(PKG / "layout.json").write_text(json.dumps({
    "layouts": LAYOUTS, "long_min_ratio": LONG_MIN_RATIO, "corner_order": "TL,TR,BR,BL",
    "line": {"height": LINE_H, "width": LINE_W, "separator_width": SEP_W, "input": "gray, (x/255-0.5)/0.5",
             "standard": "top row | separator bar | bottom row", "long": "text region", "output": "code-number",
             "decoding": "strict 'code-number' (Plate_Normalizer.parse_reader); read BOTH layouts, keep the best valid reading; 3-digit code -> drop first digit (x0.8)"},
}, indent=1), encoding="utf-8")
card = {
    "kind": "plate", "market": "Kuwait", "version": MODEL_VERSION, "run_mode": RUN_MODE, "created": time.strftime("%Y-%m-%d %H:%M"),
    "detector": {"arch": f"{CFG['det_model'].split('.')[0]} (single class plate, box + 4 corners)",
                 "input": f"1x3x{CFG['det_imgsz']}x{CFG['det_imgsz']} RGB 0-1", **DET_RESULTS},
    "reader": {"arch": "CRNN-CTC MobileNetV3-Small + 2x BiLSTM-128, layout-free line", "input": f"Nx1x{LINE_H}x{LINE_W}", **READER_RESULTS,
               "history": reader_history},
    "end_to_end_held_out_real_photos": E2E_RESULTS,
    "end_to_end_real_kuwaiti_photos": KUWAIT_RESULTS or "not measured: set KUWAIT_REAL_DIR",
    "data": {"scenes_per_source": scenes.groupby("source").image.nunique().to_dict(), "rendered_lines": CFG["plates"],
             "real_kuwaiti_photos": len(KUWAIT_REAL),
             "attribution": "CCPD (MIT, detectRecog/CCPD); UAE plates from Roboflow 'aue car' (CC BY 4.0); andrewmvd/car-plate-detection"},
    "export": export,
    "notes": "Base model for Kuwaiti private plates (long + standard layouts). Other plate types need real photos first. "
             "Do not ship without a real Kuwaiti end-to-end score.",
}
(PKG / "model_card.json").write_text(json.dumps(card, indent=1, default=float), encoding="utf-8")
ZIP = WORK / f"plate_package_{MODEL_VERSION}.zip"
with zipfile.ZipFile(ZIP, "w", zipfile.ZIP_DEFLATED) as z:
    for f in PKG.iterdir():
        z.write(f, f.name)
print("Package:", ZIP, f"{ZIP.stat().st_size / 1e6:.1f} MB")
print(json.dumps({k: v for k, v in card.items() if k in ("detector", "end_to_end_held_out_real_photos", "end_to_end_real_kuwaiti_photos")},
                 indent=1, default=float))
