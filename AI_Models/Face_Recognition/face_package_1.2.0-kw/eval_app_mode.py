#!/usr/bin/env python3
"""Face package 1.2.0-kw · corrected verification test (no retraining).

1. Threshold on CLEAN stranger pairs only, using every cross-person pair of LFW (tens of millions, not 3 000).
2. Honest split: the threshold is set on one half of the people and FAR/FRR are measured on the other half.
3. App mode: template = normalised mean of 3-5 enrollment photos vs 1 new photo (people with >= 4 photos).
Uses mobilefacenet.pt (PyTorch weights) + face_detector_yunet.onnx + model_card.json from the package.

usage: python eval_app_mode.py --pkg <face_package dir> --lfw <dir with person folders, e.g. lfw-deepfunneled>
"""
import argparse, json, math, time
from pathlib import Path
import cv2, numpy as np, torch, torch.nn as nn, torch.nn.functional as F

ap = argparse.ArgumentParser()
ap.add_argument("--pkg", required=True); ap.add_argument("--lfw", required=True)
ap.add_argument("--out", default="app_mode_report.json"); ap.add_argument("--trials", type=int, default=5)
ap.add_argument("--seed", type=int, default=0); ap.add_argument("--max_images", type=int, default=0)
args = ap.parse_args()
PKG, rng = Path(args.pkg), np.random.default_rng(args.seed)
card = json.loads((PKG / "model_card.json").read_text(encoding="utf-8"))
TEMPLATE = np.array(card["alignment_template"], np.float32)
OLD_T = card["decision"]["threshold_far_0.1pct"]
GATES = card["quality_gates"]
FAR_T, FRR_T = 1e-3, 0.03
torch.set_num_threads(max(1, torch.get_num_threads()))

# ------------------------------------------------------------------ model (same as the notebook)
class Conv_Bn(nn.Sequential):
    def __init__(s, ci, co, k=1, st=1, p=0, groups=1, act=True):
        l = [nn.Conv2d(ci, co, k, st, p, groups=groups, bias=False), nn.BatchNorm2d(co)]
        if act: l.append(nn.PReLU(co))
        super().__init__(*l)
class Depth_Wise(nn.Module):
    def __init__(s, ci, co, st=1, groups=1, residual=False):
        super().__init__(); s.block = nn.Sequential(Conv_Bn(ci, groups), Conv_Bn(groups, groups, 3, st, 1, groups=groups), Conv_Bn(groups, co, act=False)); s.residual = residual
    def forward(s, x):
        y = s.block(x); return x + y if s.residual else y
class Mobile_Face_Net(nn.Module):
    def __init__(s, emb=512):
        super().__init__()
        stage = lambda c, n, g: nn.Sequential(*[Depth_Wise(c, c, 1, g, residual=True) for _ in range(n)])
        s.body = nn.Sequential(Conv_Bn(3, 64, 3, 2, 1), Conv_Bn(64, 64, 3, 1, 1, groups=64), Depth_Wise(64, 64, 2, 128), stage(64, 4, 128),
                               Depth_Wise(64, 128, 2, 256), stage(128, 6, 256), Depth_Wise(128, 128, 2, 512), stage(128, 2, 256),
                               Conv_Bn(128, 512), Conv_Bn(512, 512, 7, 1, 0, groups=512, act=False))
        s.head = nn.Sequential(nn.Flatten(), nn.Linear(512, emb, bias=False), nn.BatchNorm1d(emb))
    def forward(s, x): return s.head(s.body(x))
net = Mobile_Face_Net(); net.load_state_dict(torch.load(PKG / "mobilefacenet.pt", map_location="cpu")); net.eval()

@torch.no_grad()
def embed(images, flip=True, batch=128):
    out = []
    for i in range(0, len(images), batch):
        x = torch.from_numpy(((np.stack(images[i:i + batch]).astype(np.float32) - 127.5) / 127.5).transpose(0, 3, 1, 2).copy())
        f = net(x) + (net(torch.flip(x, dims=[3])) if flip else 0)
        out.append(F.normalize(f, dim=1).numpy())
    return np.concatenate(out)

# ------------------------------------------------------------------ detection, alignment, gates (same as the notebook)
det = cv2.FaceDetectorYN.create(str(PKG / "face_detector_yunet.onnx"), "", (320, 320), 0.6, 0.3, 50)
def detect(bgr):
    h, w = bgr.shape[:2]; det.setInputSize((w, h)); _, fs = det.detect(bgr); out = []
    for f in (fs if fs is not None else []):
        lm = f[4:14].reshape(5, 2).astype(np.float32)
        out.append(dict(box=f[:4], score=float(f[14]), lm=np.vstack([lm[:2][np.argsort(lm[:2, 0])], lm[2:3], lm[3:5][np.argsort(lm[3:5, 0])]])))
    return sorted(out, key=lambda d: d["box"][2] * d["box"][3], reverse=True)
def align(bgr, lm):
    m, _ = cv2.estimateAffinePartial2D(lm, TEMPLATE, method=cv2.LMEDS)
    return None if m is None else cv2.warpAffine(bgr, m, (112, 112), borderMode=cv2.BORDER_REPLICATE)
def gate_ok(bgr):
    """App enrollment gates on a x3 frame (LFW photos are 250 px, a phone frame is ~720 px)."""
    big = cv2.resize(bgr, None, fx=3, fy=3); fs = [f for f in detect(big) if f["score"] >= 0.6]
    if not fs or (len(fs) > 1 and fs[1]["box"][2] > GATES["max_other_face_ratio"] * fs[0]["box"][2]): return False
    lm = fs[0]["lm"]; ev = lm[1] - lm[0]; eye = float(np.linalg.norm(ev))
    roll = abs(math.degrees(math.atan2(ev[1], ev[0]))); yaw = abs((lm[2, 0] - (lm[0, 0] + lm[1, 0]) / 2) / max(eye, 1e-6))
    a = align(big, lm)
    if a is None: return False
    g = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY); sh = cv2.Laplacian(g, cv2.CV_64F).var(); li = g.mean()
    return (fs[0]["score"] >= GATES["min_score"] and eye >= GATES["min_eye_px"] and yaw <= GATES["max_yaw"] and roll <= GATES["max_roll_deg"]
            and sh >= GATES["min_sharpness"] and GATES["min_light"] <= li <= GATES["max_light"])
def degrade(rgb, r):
    x = (rgb.astype(np.float32) / 255.0) ** 2.0 * 0.55 * 255 + r.normal(0, 6, rgb.shape)
    x = np.clip(x, 0, 255).astype(np.uint8)
    return cv2.resize(cv2.resize(x, (40, 40), interpolation=cv2.INTER_AREA), (112, 112))

# ------------------------------------------------------------------ load every photo
t0 = time.time()
people = sorted(p for p in Path(args.lfw).iterdir() if p.is_dir())
faces, pid, gates = [], [], []
for k, person in enumerate(people):
    for f in sorted(person.glob("*.jpg")):
        bgr = cv2.imread(str(f))
        if bgr is None: continue
        fs = detect(bgr)
        a = align(bgr, fs[0]["lm"]) if fs else None
        if a is None: continue                     # the app would ask again; no face = not a verification attempt
        faces.append(cv2.cvtColor(a, cv2.COLOR_BGR2RGB)); pid.append(k); gates.append(gate_ok(bgr))
    if args.max_images and len(faces) >= args.max_images: break
pid, gates = np.array(pid), np.array(gates)
print(f"{len(faces)} aligned photos of {len(set(pid))} people ({gates.mean():.1%} pass the enrollment gates) [{time.time()-t0:.0f}s]")
E_flip = embed(faces, True); E_app = embed(faces, False)
print(f"embedded [{time.time()-t0:.0f}s]")

# ------------------------------------------------------------------ helpers
BINS = np.linspace(-1, 1, 20001)                          # 1e-4 resolution
def impostor_hist(A, pa, B, pb, block=2048):
    """Histogram of every cross-person score between rows of A and B (same matrix: upper triangle only)."""
    same_mat = A is B; h = np.zeros(len(BINS) - 1, np.int64)
    for i in range(0, len(A), block):
        S = A[i:i + block] @ B.T
        mask = pa[i:i + block, None] != pb[None, :]
        if same_mat: mask &= (np.arange(i, i + len(S))[:, None] < np.arange(len(B))[None, :])
        h += np.histogram(S[mask], BINS)[0]
    return h
def thr_at(h, far):
    """Lowest threshold whose stranger acceptance rate is <= far."""
    tail = np.cumsum(h[::-1])[::-1] / h.sum()              # P(score >= BINS[i])
    i = int(np.argmax(tail <= far)); return float(BINS[i])
def far_at(h, t): return float(h[BINS[:-1] >= t - 1e-9].sum() / h.sum())
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d; m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (round(max(0, c - m), 4), round(min(1, c + m), 4))

ids = np.array(sorted(set(pid))); rng.shuffle(ids); half = set(ids[: len(ids) // 2].tolist())
inA = np.array([p in half for p in pid])

def genuine_pairs(E, sel):
    idx = np.where(sel)[0]; s = []
    by = {}
    for i in idx: by.setdefault(pid[i], []).append(i)
    for v in by.values():
        for a in range(len(v)):
            for b in range(a + 1, len(v)): s.append(float(E[v[a]] @ E[v[b]]))
    return np.array(s)

def templates(E, sel, r, k_choices=(3, 4, 5), probe_E=None):
    """For people with >=4 photos: trials x (template of k other photos, probe photo). Gate-passing photos preferred for enrollment."""
    probe_E = E if probe_E is None else probe_E
    by = {}
    for i in np.where(sel)[0]: by.setdefault(pid[i], []).append(i)
    T, Tp, G = [], [], []
    for p, v in by.items():
        if len(v) < 4: continue
        for _ in range(args.trials):
            probe = int(r.choice(v)); rest = [i for i in v if i != probe]
            good = [i for i in rest if gates[i]]; pool = good if len(good) >= 3 else rest
            k = min(int(r.choice(k_choices)), len(pool)); enr = r.choice(pool, k, replace=False)
            t = E[enr].mean(0); t /= np.linalg.norm(t)
            T.append(t); Tp.append(p); G.append(float(t @ probe_E[probe]))
    return np.array(T), np.array(Tp), np.array(G)

report = dict(photos=len(faces), people=int(len(set(pid))), gate_pass_rate=round(float(gates.mean()), 3), old_threshold=OLD_T)
r_deg = np.random.default_rng(1)
deg_rgb = [degrade(im, r_deg) for im in faces]
for mode, E in (("notebook (flip TTA)", E_flip), ("app (ONNX, one pass)", E_app)):
    Ed = embed(deg_rgb, mode.startswith("notebook"))
    out = {}
    # ---- 1:1 (photo vs photo), threshold on clean strangers of half A, measured on half B
    hA = impostor_hist(E[inA], pid[inA], E[inA], pid[inA]); hB = impostor_hist(E[~inA], pid[~inA], E[~inA], pid[~inA])
    t = thr_at(hA, FAR_T); gB = genuine_pairs(E, ~inA)
    frr = float((gB < t).mean()); far = far_at(hB, t)
    out["1:1"] = dict(threshold=round(t, 4), stranger_pairs_A=int(hA.sum()), stranger_pairs_B=int(hB.sum()), genuine_pairs_B=len(gB),
                      FAR_B=round(far, 5), FRR_B=round(frr, 4), FRR_B_95ci=wilson(int((gB < t).sum()), len(gB)),
                      FRR_B_at_old_threshold=round(float((gB < OLD_T).mean()), 4), FAR_B_at_old_threshold=round(far_at(hB, OLD_T), 5))
    # ---- app mode: template (3-5) vs 1 new photo
    res = {}
    for probe_name, PE in (("clean probe", E), ("dark/low-res probe", Ed)):
        TA, pA, _ = templates(E, inA, np.random.default_rng(10), probe_E=PE)
        TB, pB, gB2 = templates(E, ~inA, np.random.default_rng(11), probe_E=PE)
        hTA = impostor_hist(TA, pA, PE[inA], pid[inA]); hTB = impostor_hist(TB, pB, PE[~inA], pid[~inA])
        tT = thr_at(hTA, FAR_T); fr = int((gB2 < tT).sum())
        res[probe_name] = dict(threshold=round(tT, 4), stranger_scores_A=int(hTA.sum()), stranger_scores_B=int(hTB.sum()), checkins_B=len(gB2),
                               FAR_B=round(far_at(hTB, tT), 5), FRR_B=round(fr / len(gB2), 4), FRR_B_95ci=wilson(fr, len(gB2)),
                               FRR_B_at_FAR_1e_4=round(float((gB2 < thr_at(hTA, 1e-4)).mean()), 4),
                               meets_spec=bool(fr / len(gB2) <= FRR_T and far_at(hTB, tT) <= FAR_T))
    out["template_3to5_vs_1"] = res
    report[mode] = out
    print(json.dumps({mode: out}, indent=1))
Path(args.out).write_text(json.dumps(report, indent=1), encoding="utf-8")
print("saved", args.out, f"[{time.time()-t0:.0f}s]")
