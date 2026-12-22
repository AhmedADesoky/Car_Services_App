#!/usr/bin/env python3
"""Liveness_Package_Test · checks a liveness package (folder or zip) before it is uploaded as a base model.

usage:
  python Liveness_Package_Test.py --pkg liveness_package_1.5.0-kw.zip
  python Liveness_Package_Test.py --pkg liveness_package_1.5.0-kw --data <LCC_FASD dir> --report report.json

--data is optional: any folder tree with real|live and spoof|fake folders (e.g. LCC_FASD_evaluation). The images are
cropped exactly as the model card says and APCER / BPCER are measured at the card threshold.
Exit code 0 = every required test passed, 1 = at least one failed.
"""
import argparse, hashlib, json, math, sys, tempfile, time, zipfile
from pathlib import Path

import numpy as np

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--pkg", required=True, help="package folder or .zip")
ap.add_argument("--data", help="optional folder with real|live and spoof|fake sub-folders")
ap.add_argument("--max-images", type=int, default=0, help="limit the images per class from --data (0 = all)")
ap.add_argument("--report", help="write the results as JSON here")
args = ap.parse_args()

APCER_MAX, BPCER_MAX, SIZE_MB_MAX, LATENCY_MS_MAX = 0.02, 0.05, 30.0, 80.0   # 2.1: server model (Large x 2 + mirror)
results = []

def test(group, name, passed, detail="", required=True):
    results.append(dict(group=group, name=name, passed=bool(passed), detail=str(detail), required=required))

# ------------------------------------------------------------------ open the package (zip: flat names only)
pkg = Path(args.pkg)
if pkg.suffix == ".zip":
    tmp = Path(tempfile.mkdtemp(prefix="liveness_pkg_"))
    with zipfile.ZipFile(pkg) as z:
        for member in z.namelist():
            name = Path(member).name
            if name and name == member:            # no folders, no "../" paths
                (tmp / name).write_bytes(z.read(member))
    pkg = tmp
print("package:", Path(args.pkg).resolve())

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

# ------------------------------------------------------------------ files
for f in ("liveness.onnx", "face_detector_yunet.onnx", "model_card.json", "checksums.sha256"):
    test("files", f"{f} present", (pkg / f).exists())
bad = []
if (pkg / "checksums.sha256").exists():
    for line in (pkg / "checksums.sha256").read_text(encoding="utf-8").splitlines():
        if line.strip():
            digest, name = line.split(None, 1)
            if not (pkg / name.strip()).exists() or sha256(pkg / name.strip()) != digest:
                bad.append(name.strip())
test("files", "every file matches its checksum", (pkg / "checksums.sha256").exists() and not bad, ", ".join(bad))

if not (pkg / "model_card.json").exists() or not (pkg / "liveness.onnx").exists():
    print("model card or ONNX missing: cannot continue"); sys.exit(1)

# ------------------------------------------------------------------ model card
card = json.loads((pkg / "model_card.json").read_text(encoding="utf-8"))
S = card.get("input_size")
scales = card.get("crop_scales", {})
t = card.get("decision", {}).get("threshold")
test("model card", "input size is set", isinstance(S, int) and S >= 32, S)
test("model card", "crop scales for context and face", {"context", "face"} <= set(scales), scales)
test("model card", "threshold in (0, 1)", isinstance(t, (int, float)) and 0 < t < 1, t)
test("model card", "label convention stated (1 = attack)", "1 = attack" in str(card.get("labels", "")) or
     "1 = attack" in str(card.get("outputs", {}).get("spoof_score", "")), card.get("labels"))
ch = card.get("active_challenge", {})
test("model card", "head-turn challenge thresholds", all(k in ch for k in ("frontal_max", "turn_min", "max_frames"))
     and 0 < ch.get("frontal_max", 0) < ch.get("turn_min", 0), ch)
gate = card.get("brightness_gate", {}).get("min_face_luma")
test("model card", "brightness gate stated (1.2+)", isinstance(gate, (int, float)) and 0 <= gate < 128, gate, required=False)
sharp_gate = card.get("blur_gate", {}).get("min_face_sharpness")
test("model card", "blur gate stated (1.4+)", isinstance(sharp_gate, (int, float)) and sharp_gate >= 0, sharp_gate, required=False)
band = card.get("decision_band", {})
t_reject = band.get("reject_at_or_above", t)
test("model card", "decision band: accept < reject threshold (1.4+)", isinstance(t_reject, (int, float)) and t_reject >= t,
     band or "none", required=False)
test("model card", "release_ready in the model card", card.get("release_ready") is True, card.get("release_ready"))
failed = [c["name"] for c in card.get("release_checks", []) if c.get("required") and not c.get("passed")]
test("model card", "no failed release check in the card", "release_checks" in card and not failed, ", ".join(failed[:6]))

# ------------------------------------------------------------------ ONNX model
import onnx, onnxruntime as ort
model = onnx.load(str(pkg / "liveness.onnx"), load_external_data=False)
ext = [i.name for i in model.graph.initializer if i.data_location == onnx.TensorProto.EXTERNAL]
test("ONNX model", "one self-contained file (no .onnx.data)", not ext, f"{len(ext)} external tensors")
try:
    onnx.checker.check_model(model); ok = True; err = ""
except Exception as e:
    ok, err = False, e
test("ONNX model", "onnx checker", ok, err)
ins = [i.name for i in model.graph.input]; outs = [o.name for o in model.graph.output]
test("ONNX model", "inputs are context_rgb + face_rgb", ins == ["context_rgb", "face_rgb"], ins)
test("ONNX model", "outputs are spoof_score + view_scores", outs[:2] == ["spoof_score", "view_scores"], outs)
dim0 = model.graph.input[0].type.tensor_type.shape.dim[0]
test("ONNX model", "batch size is dynamic", bool(dim0.dim_param) or dim0.dim_value == 0, dim0.dim_param or dim0.dim_value)
size_mb = (pkg / "liveness.onnx").stat().st_size / 1e6
test("ONNX model", f"size <= {SIZE_MB_MAX} MB", size_mb <= SIZE_MB_MAX, f"{size_mb:.2f} MB")

# ------------------------------------------------------------------ behaviour
sess = ort.InferenceSession(str(pkg / "liveness.onnx"), providers=["CPUExecutionProvider"])
def run(c, f):
    return sess.run(None, {"context_rgb": np.ascontiguousarray(c, np.float32), "face_rgb": np.ascontiguousarray(f, np.float32)})

if isinstance(S, int):
    rng = np.random.default_rng(0)
    odd = np.stack([np.zeros((3, S, S)), np.full((3, S, S), 255.0), rng.uniform(0, 255, (3, S, S)), np.full((3, S, S), 128.0)])
    score, views = run(odd, odd[::-1])
    test("behaviour", "finite on black / white / noise / grey", np.isfinite(score).all() and np.isfinite(views).all())
    test("behaviour", "scores are probabilities in [0, 1]", (score >= 0).all() and (score <= 1).all() and (views >= 0).all() and (views <= 1).all())
    w = float(card.get("fusion", {}).get("face_weight", 0.5))       # 1.1 packages: plain mean
    mix = (1 - w) * views[:, 0] + w * views[:, 1]
    test("behaviour", f"spoof_score = weighted view scores (face weight {w})", np.abs(score[:, 0] - mix).max() < 1e-5,
         f"{np.abs(score[:, 0] - mix).max():.1e}")
    x = rng.uniform(0, 255, (6, 3, S, S))
    a = run(x, x[::-1])[0]; b = run(x, x[::-1])[0]
    test("behaviour", "deterministic", np.array_equal(a, b))
    one = np.concatenate([run(x[i:i + 1], x[::-1][i:i + 1])[0] for i in range(len(x))])
    test("behaviour", "batch-independent", np.abs(one - a).max() < 1e-5, f"{np.abs(one - a).max():.1e}")
    opts = ort.SessionOptions(); opts.intra_op_num_threads = 1; opts.inter_op_num_threads = 1
    s1 = ort.InferenceSession(str(pkg / "liveness.onnx"), opts, providers=["CPUExecutionProvider"])
    feed = {"context_rgb": x[:1].astype(np.float32), "face_rgb": x[1:2].astype(np.float32)}
    for _ in range(5):
        s1.run(None, feed)
    times = []
    for _ in range(30):
        t0 = time.perf_counter(); s1.run(None, feed); times.append((time.perf_counter() - t0) * 1000)
    ms = float(np.median(times))
    test("behaviour", f"latency <= {LATENCY_MS_MAX} ms (1 face, 1 thread, this CPU)", ms <= LATENCY_MS_MAX, f"{ms:.1f} ms", required=False)

# ------------------------------------------------------------------ optional: APCER / BPCER on real data
def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 1.0)
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (round(max(0.0, c - m), 4), round(min(1.0, c + m), 4))

data_report = None
if args.data and isinstance(S, int) and isinstance(t, (int, float)):
    import cv2
    det = cv2.FaceDetectorYN.create(str(pkg / "face_detector_yunet.onnx"), "", (320, 320), 0.5, 0.3, 20)
    def box_of(bgr):
        h, w = bgr.shape[:2]; s = 640 / max(h, w) if max(h, w) > 640 else 1.0
        img = cv2.resize(bgr, None, fx=s, fy=s) if s != 1.0 else bgr
        det.setInputSize((img.shape[1], img.shape[0])); _, fs = det.detect(img)
        if fs is None or len(fs) == 0:
            return None
        return max(fs, key=lambda r: r[2] * r[3])[:4] / s
    def square(bgr, box, scale, size):
        x, y, w, h = box; cx, cy, side = x + w / 2, y + h / 2, max(w, h) * scale; k = size / side
        m = np.array([[k, 0, size / 2 - k * cx], [0, k, size / 2 - k * cy]], np.float32)
        return cv2.warpAffine(bgr, m, (size, size), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    def crop(bgr, box, scale):
        return cv2.cvtColor(square(bgr, box, scale, S), cv2.COLOR_BGR2RGB).transpose(2, 0, 1).astype(np.float32)
    scores, labels, missed, gated, blurred = [], [], 0, 0, 0
    for cls, label in (("real", 0), ("live", 0), ("spoof", 1), ("fake", 1)):
        files = sorted(f for d in Path(args.data).rglob(cls) if d.is_dir() for f in d.iterdir()
                       if f.suffix.lower() in (".png", ".jpg", ".jpeg", ".bmp"))
        if args.max_images:
            files = files[: args.max_images]
        for f in files:
            bgr = cv2.imread(str(f))
            box = box_of(bgr) if bgr is not None else None
            if box is None:
                missed += 1; continue
            if isinstance(gate, (int, float)) and cv2.cvtColor(square(bgr, box, scales["face"], 48), cv2.COLOR_BGR2GRAY).mean() < gate:
                gated += 1; continue                      # the app would ask for better light, not decide
            if isinstance(sharp_gate, (int, float)) and cv2.Laplacian(cv2.cvtColor(square(bgr, box, scales["face"], 112),
                                                                                 cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() < sharp_gate:
                blurred += 1; continue                    # the app would ask to hold still, not decide
            s, _ = run(crop(bgr, box, scales["context"])[None], crop(bgr, box, scales["face"])[None])
            scores.append(float(s[0, 0])); labels.append(label)
    scores, labels = np.array(scores), np.array(labels)
    n_att, n_real = int((labels == 1).sum()), int((labels == 0).sum())
    if n_att and n_real:
        k_att, k_real = int((scores[labels == 1] < t).sum()), int((scores[labels == 0] >= t).sum())
        apcer, bpcer = k_att / n_att, k_real / n_real
        rejected = int((scores[labels == 0] >= t_reject).sum()); retry = k_real - rejected
        data_report = dict(images=len(labels), attacks=n_att, real=n_real, no_face=missed, below_brightness_gate=gated,
                           below_blur_gate=blurred, reject_threshold=t_reject, real_rejected=round(rejected / n_real, 4),
                           real_retry_band=round(retry / n_real, 4), threshold=t,
                           apcer=round(apcer, 4), apcer_95ci=wilson(k_att, n_att), bpcer=round(bpcer, 4), bpcer_95ci=wilson(k_real, n_real))
        test("real data", f"APCER <= {APCER_MAX} at the card threshold", apcer <= APCER_MAX,
             f"{apcer:.4f} {wilson(k_att, n_att)} on {n_att} attacks")
        test("real data", f"real faces rejected outright <= {BPCER_MAX} (reject threshold)", rejected / n_real <= BPCER_MAX,
             f"{rejected / n_real:.4f} {wilson(rejected, n_real)} on {n_real} real faces; retry band {retry / n_real:.4f}")
        test("real data", f"BPCER without the retry band <= {BPCER_MAX}", bpcer <= BPCER_MAX,
             f"{bpcer:.4f} {wilson(k_real, n_real)}", required=False)
    else:
        test("real data", "real and spoof images found under --data", False, f"{n_real} real, {n_att} attacks")

# ------------------------------------------------------------------ report
group = None
for r in results:
    if r["group"] != group:
        group = r["group"]; print(group)
    mark = "PASS" if r["passed"] else ("FAIL" if r["required"] else "WARN")
    print(f"  {mark}  {r['name']}" + (f"  [{r['detail']}]" if r["detail"] else ""))
failed = [r["name"] for r in results if r["required"] and not r["passed"]]
passed = sum(r["passed"] for r in results)
print(f"\n{passed}/{len(results)} passed" + (f"; FAILED: {', '.join(failed)}" if failed else ""))
print("PACKAGE REJECTED" if failed else "PACKAGE ACCEPTED")
if args.report:
    Path(args.report).write_text(json.dumps(dict(package=str(Path(args.pkg).resolve()), results=results, data=data_report,
                                                 accepted=not failed), indent=1), encoding="utf-8")
sys.exit(1 if failed else 0)
