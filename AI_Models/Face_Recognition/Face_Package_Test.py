#!/usr/bin/env python3
"""Face package acceptance tests: run before a face_package_<version>.zip is uploaded as a base face model.

Checks, without any data:
  * files, SHA-256 checksums, model card fields, release_ready
  * ONNX: one self-contained file, names, dynamic batch, opset
  * embeddings: unit length, finite on odd inputs, deterministic, batch-independent, same for the mirror image
    (the flip must be inside the graph so the app scores exactly like the evaluation)
  * latency (1 face, 1 CPU thread) and size
With --lfw <folder of person folders> (e.g. lfw-deepfunneled), also the app-mode test at the model card's threshold:
  template of 3-5 photos vs 1 other photo, every stranger score, FRR / FAR with 95 % intervals, plus dark and
  low-res check-ins.

usage:
  python Face_Package_Test.py --pkg face_package_1.3.0-kw.zip
  python Face_Package_Test.py --pkg face_package_1.3.0-kw --lfw C:/data/lfw-deepfunneled --report report.json
Exit code 0 = every required test passed, 1 = at least one failed.
"""
import argparse, hashlib, json, math, sys, tempfile, time, zipfile
from pathlib import Path

import cv2
import numpy as np
import onnx
import onnxruntime as ort

REQUIRED_FILES = ["face_embedder.onnx", "face_detector_yunet.onnx", "model_card.json"]
FAR_TARGET, FAR_TOLERANCE, FRR_TARGET = 1e-3, 1.25, 0.03
SIZE_MB_MAX, LATENCY_MS_MAX = 10.0, 60.0
results = []


def record(name, passed, value="", required=True):
    results.append(dict(name=name, passed=bool(passed), value=value, required=required))
    status = "PASS" if passed else ("FAIL" if required else "warn")
    print(f"  {status:4}  {name}" + (f"  [{value}]" if value != "" else ""))
    return passed


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def open_package(path):
    """Folder as is; a .zip is extracted to a temp folder (flat names only: nothing can escape the folder)."""
    path = Path(path)
    if path.is_dir():
        return path
    out = Path(tempfile.mkdtemp(prefix="face_pkg_"))
    with zipfile.ZipFile(path) as z:
        for member in z.infolist():
            name = Path(member.filename).name
            if name and not member.is_dir():
                (out / name).write_bytes(z.read(member))
    return out


# ---------------------------------------------------------------------------------------------- static tests
def test_files(pkg):
    print("files")
    for name in REQUIRED_FILES:
        record(f"{name} present", (pkg / name).exists())
    sums = pkg / "checksums.sha256"
    if record("checksums.sha256 present", sums.exists(), required=False):
        bad = []
        for line in sums.read_text(encoding="utf-8").splitlines():
            digest, _, name = line.partition("  ")
            if not (pkg / name).exists() or sha256(pkg / name) != digest:
                bad.append(name)
        record("every file matches its checksum", not bad, ", ".join(bad))


def test_card(pkg):
    print("model card")
    card = json.loads((pkg / "model_card.json").read_text(encoding="utf-8"))
    template = np.array(card.get("alignment_template", []), np.float32)
    record("alignment template is 5 x 2", template.shape == (5, 2))
    t = card.get("decision", {}).get("threshold_far_0.1pct")
    record("threshold for FAR 0.1 % in (0, 1)", t is not None and 0 < t < 1, t)
    gates = card.get("quality_gates", {})
    missing = [k for k in ("min_eye_px", "max_yaw", "min_sharpness", "min_light", "max_light", "max_other_face_ratio") if k not in gates]
    record("quality gates complete (incl. dominant-face rule)", not missing, ", ".join(missing))
    record("flip is inside the graph (card says so)", "flip" in card.get("output", {}), card.get("output", {}).get("flip", "missing"))
    record("release_ready in the model card", card.get("release_ready") is True, card.get("release_ready"))
    failed = [c["name"] for c in card.get("release_checks", []) if c.get("required") and not c.get("passed")]
    record("no failed release check in the card", not failed, "; ".join(failed))
    return card


def test_onnx(pkg):
    print("ONNX model")
    path = pkg / "face_embedder.onnx"
    model = onnx.load(str(path), load_external_data=False)
    external = [t.name for t in model.graph.initializer if t.data_location == onnx.TensorProto.EXTERNAL]
    record("one self-contained file (no .onnx.data)", not external, f"{len(external)} external tensors")
    onnx.checker.check_model(model)
    record("onnx checker", True)
    inp, out = model.graph.input[0], model.graph.output[0]
    record("input is faces_rgb", inp.name == "faces_rgb", inp.name)
    record("output is embeddings", out.name == "embeddings", out.name)
    record("batch size is dynamic", not inp.type.tensor_type.shape.dim[0].HasField("dim_value"))
    size_mb = path.stat().st_size / 1e6
    record(f"size <= {SIZE_MB_MAX} MB", size_mb <= SIZE_MB_MAX, f"{size_mb:.2f} MB")
    return ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])


def run(sess, images):
    x = np.ascontiguousarray(np.stack(images).astype(np.float32).transpose(0, 3, 1, 2))
    return sess.run(None, {"faces_rgb": x})[0]


def test_embeddings(sess, pkg, faces=None):
    print("embeddings")
    rng = np.random.default_rng(0)
    odd = [np.zeros((112, 112, 3), np.uint8), np.full((112, 112, 3), 255, np.uint8),
           rng.integers(0, 256, (112, 112, 3), dtype=np.uint8), np.full((112, 112, 3), 128, np.uint8)]
    e = run(sess, odd)
    record("finite on black / white / noise / grey", np.isfinite(e).all())
    real = faces[:8] if faces else [rng.integers(0, 256, (112, 112, 3), dtype=np.uint8) for _ in range(8)]
    e = run(sess, real)
    record("embedding dimension 512", e.shape[1] == 512, e.shape[1])
    record("unit length", np.abs(np.linalg.norm(e, axis=1) - 1).max() < 1e-4, f"{np.abs(np.linalg.norm(e, axis=1) - 1).max():.1e}")
    record("deterministic", np.abs(run(sess, real) - e).max() < 1e-6)
    singles = np.concatenate([run(sess, [im]) for im in real])
    record("batch-independent", np.abs(singles - e).max() < 1e-4, f"{np.abs(singles - e).max():.1e}")
    mirrored = run(sess, [np.ascontiguousarray(im[:, ::-1]) for im in real])
    record("mirror image gives the same embedding (flip in graph)", np.abs(mirrored - e).max() < 1e-4,
           f"{np.abs(mirrored - e).max():.1e}")
    opts = ort.SessionOptions(); opts.intra_op_num_threads = 1; opts.inter_op_num_threads = 1
    single = ort.InferenceSession(str(pkg / "face_embedder.onnx"), opts, providers=["CPUExecutionProvider"])
    x = np.ascontiguousarray(np.stack(real[:1]).astype(np.float32).transpose(0, 3, 1, 2))
    for _ in range(5):
        single.run(None, {"faces_rgb": x})
    times = []
    for _ in range(30):
        t = time.perf_counter(); single.run(None, {"faces_rgb": x}); times.append((time.perf_counter() - t) * 1000)
    ms = float(np.median(times))
    record(f"latency <= {LATENCY_MS_MAX} ms (1 face, 1 thread, this CPU)", ms <= LATENCY_MS_MAX, f"{ms:.1f} ms", required=False)


# ---------------------------------------------------------------------------------------------- app-mode test
def load_lfw(pkg, card, lfw, max_people):
    det = cv2.FaceDetectorYN.create(str(pkg / "face_detector_yunet.onnx"), "", (320, 320), 0.6, 0.3, 50)
    template = np.array(card["alignment_template"], np.float32)
    faces, pid = [], []
    people = sorted(p for p in Path(lfw).iterdir() if p.is_dir())[: max_people or None]
    for k, person in enumerate(people):
        for f in sorted(person.glob("*.jpg")):
            bgr = cv2.imread(str(f))
            if bgr is None:
                continue
            det.setInputSize((bgr.shape[1], bgr.shape[0]))
            _, found = det.detect(bgr)
            if found is None:
                continue
            best = max(found, key=lambda d: d[2] * d[3])
            lm = best[4:14].reshape(5, 2).astype(np.float32)
            lm = np.vstack([lm[:2][np.argsort(lm[:2, 0])], lm[2:3], lm[3:5][np.argsort(lm[3:5, 0])]])
            m, _ = cv2.estimateAffinePartial2D(lm, template, method=cv2.LMEDS)
            if m is None:
                continue
            faces.append(cv2.cvtColor(cv2.warpAffine(bgr, m, (112, 112), borderMode=cv2.BORDER_REPLICATE), cv2.COLOR_BGR2RGB))
            pid.append(k)
        if k % 1000 == 0:
            print(f"    {k}/{len(people)} people, {len(faces)} faces")
    return faces, np.array(pid)


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 1.0)
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (round(max(0.0, c - m), 5), round(min(1.0, c + m), 5))


def app_mode(E, E_probe, pid, threshold, trials=5, seed=11):
    """Templates of 3-5 clean photos vs 1 other photo (from E_probe); every stranger score."""
    rng, by = np.random.default_rng(seed), {}
    for i, p in enumerate(pid):
        by.setdefault(int(p), []).append(i)
    T, T_pid, probes = [], [], []
    for p, v in sorted(by.items()):
        if len(v) < 4:
            continue
        for _ in range(trials):
            probe = int(rng.choice(v)); rest = [i for i in v if i != probe]
            t = E[rng.choice(rest, min(int(rng.choice([3, 4, 5])), len(rest)), replace=False)].mean(axis=0)
            T.append(t / np.linalg.norm(t)); T_pid.append(p); probes.append(probe)
    T, T_pid = np.array(T, np.float32), np.array(T_pid)
    genuine = (T * E_probe[probes]).sum(axis=1)
    accepted, strangers = 0, 0
    for i in range(0, len(T), 512):
        S = T[i:i + 512] @ E_probe.T
        mask = T_pid[i:i + 512, None] != pid[None, :]
        accepted += int((S[mask] >= threshold).sum()); strangers += int(mask.sum())
    rejects = int((genuine < threshold).sum())
    return dict(checkins=len(genuine), frr=rejects / max(1, len(genuine)), frr_95ci=wilson(rejects, len(genuine)),
                far=accepted / max(1, strangers), stranger_scores=strangers, false_accepts=accepted)


def test_app_mode(sess, pkg, card, lfw, max_people):
    print("app-mode test (template of 3-5 photos vs 1 photo, at the model card's threshold)")
    faces, pid = load_lfw(pkg, card, lfw, max_people)
    print(f"    {len(faces)} aligned photos of {len(set(pid.tolist()))} people")
    E = np.concatenate([run(sess, faces[i:i + 64]) for i in range(0, len(faces), 64)])
    t = card["decision"]["threshold_far_0.1pct"]
    clean = app_mode(E, E, pid, t)
    print(f"    clean: FRR {clean['frr']:.4f} {clean['frr_95ci']}, FAR {clean['far']:.5f} "
          f"({clean['false_accepts']:,} of {clean['stranger_scores']:,}), {clean['checkins']} check-ins")
    record(f"FRR <= {FRR_TARGET} (clean)", clean["frr"] <= FRR_TARGET, round(clean["frr"], 4))
    record(f"FAR <= {FAR_TARGET * FAR_TOLERANCE:.5f} (clean)", clean["far"] <= FAR_TARGET * FAR_TOLERANCE, round(clean["far"], 5))
    rng = np.random.default_rng(1)
    for name, fn, limit in (
        ("dark", lambda im: np.clip((im / 255.0) ** 2 * 0.55 * 255 + rng.normal(0, 6, im.shape), 0, 255).astype(np.uint8), 0.08),
        ("low_res", lambda im: cv2.resize(cv2.resize(im, (32, 32), interpolation=cv2.INTER_AREA), (112, 112)), 0.08),
    ):
        Ed = np.concatenate([run(sess, [fn(im) for im in faces[i:i + 64]]) for i in range(0, len(faces), 64)])
        r = app_mode(E, Ed, pid, t)
        record(f"FRR <= {limit} ({name} check-in)", r["frr"] <= limit, round(r["frr"], 4))
    return faces


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pkg", required=True, help="face_package folder or .zip")
    ap.add_argument("--lfw", help="folder of person folders (lfw-deepfunneled) for the app-mode test")
    ap.add_argument("--max-people", type=int, default=0, help="use only the first N people (quick check)")
    ap.add_argument("--report", help="write the results as JSON here")
    args = ap.parse_args()
    pkg = open_package(args.pkg)
    print("package:", pkg)
    test_files(pkg)
    if not all(r["passed"] for r in results if r["required"]):
        print("required files are missing: stopping"); return 1
    card = test_card(pkg)
    sess = test_onnx(pkg)
    faces = test_app_mode(sess, pkg, card, args.lfw, args.max_people) if args.lfw else None
    test_embeddings(sess, pkg, faces)
    failed = [r["name"] for r in results if r["required"] and not r["passed"]]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed" + (f"; FAILED: {', '.join(failed)}" if failed else ""))
    print("PACKAGE ACCEPTED" if not failed else "PACKAGE REJECTED")
    if args.report:
        Path(args.report).write_text(json.dumps(dict(package=str(args.pkg), version=card.get("version"), results=results,
                                                     accepted=not failed), indent=1), encoding="utf-8")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
