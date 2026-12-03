"""Exact-match + latency of the Inference Service reader on a folder of photos named "<anything>-<CODE>-<NUMBER>.jpg"
or "<CODE>-<NUMBER>.jpg" (the truth is taken from the file name).

    python Evaluate_Plates.py <photos folder> [package folder]
"""
import re
import sys
import time
from pathlib import Path

import cv2
import numpy as np

from Plate_Reader import Plate_Reader

CONFIDENT = 0.85   # below this the phone sends the photo to the server (and the worker confirms)

folder = Path(sys.argv[1])
package = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parents[1] / "Plate_Recognition" / "plate_package_2.0.1-kw"
reader = Plate_Reader(package)
rows = []
for path in sorted(folder.glob("*.jpg")) + sorted(folder.glob("*.png")):
    truth = re.findall(r"(\d{1,2})-(\d{1,5})", path.stem)
    if not truth:
        continue
    truth = f"{truth[-1][0]}-{truth[-1][1]}"
    img = cv2.imread(str(path))
    t0 = time.perf_counter()
    r = reader.read(img)
    ms = (time.perf_counter() - t0) * 1000
    rows.append((path.name, truth, r.plate_key if r else "", r.confidence if r else 0.0, ms))
if not rows:
    sys.exit("no photos with a plate in the file name")
ok = [r for r in rows if r[1] == r[2]]
confident = [r for r in rows if r[3] >= CONFIDENT]
ms = sorted(r[4] for r in rows[1:] or rows)          # first call warms up the sessions
print(f"package {reader.version}: {len(ok)}/{len(rows)} exact = {len(ok) / len(rows):.0%}")
print(f"confident (>= {CONFIDENT}): {len(confident)} photos, exact {sum(r[1] == r[2] for r in confident) / max(len(confident), 1):.0%}")
print(f"latency per photo (CPU): median {np.median(ms):.0f} ms, p95 {ms[int(0.95 * (len(ms) - 1))]:.0f} ms")
for r in rows:
    if r[1] != r[2]:
        print(f"   {r[0]:24s} truth {r[1]:9s} read {r[2] or '-':9s} conf {r[3]:.2f}")
