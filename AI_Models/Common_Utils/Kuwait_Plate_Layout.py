"""Real Kuwaiti plate layouts (v2), shared by training, evaluation, the Inference Service and (ported) the apps.

Real private plates carry English digits only, in two layouts:

    long (about 4.6 : 1)                         standard (about 1.8 : 1)
    +-------------+---------------------+       +---+--------------------+
    | دولة الكويت |                     |       | K |  1     دولة الكويت  |
    |   KUWAIT    |   10-14996          |       | U |                    |
    +-------------+---------------------+       | W |      43985         |
                                                | A |                    |
                                                | I |                    |
                                                | T |                    |
                                                +---+--------------------+

After the detector finds the 4 corners (TL, TR, BR, BL), the corner shape gives the layout, the plate is warped to the
layout's canonical size and folded into ONE text line that the reader reads as "code-number":
  long     -> the text region
  standard -> [top row] | separator bar | [bottom row]
Fractions come from real photos (Roboflow "Kuwait Plates", CC BY 4.0) - refine them with pilot-station photos.
"""
from __future__ import annotations

from typing import Dict, Sequence, Tuple

import numpy as np

LAYOUTS: Dict[str, dict] = {
    "long":     {"size": (520, 112), "text": (0.30, 0.05, 0.99, 0.95)},     # real label "دولة الكويت / KUWAIT" ~31-33 %
    "standard": {"size": (300, 170), "top": (0.115, 0.03, 0.99, 0.46), "bottom": (0.115, 0.42, 0.99, 0.98)},
}
LONG_MIN_RATIO = 3.0                 # corner box wider than 3:1 -> long plate
LINE_H, LINE_W, SEP_W = 32, 256, 12  # reader input: gray 32 x 256, (x/255 - 0.5) / 0.5


def quad_ratio(quad: Sequence[Tuple[float, float]]) -> float:
    q = np.asarray(quad, np.float32)
    w = (np.linalg.norm(q[1] - q[0]) + np.linalg.norm(q[2] - q[3])) / 2
    h = (np.linalg.norm(q[3] - q[0]) + np.linalg.norm(q[2] - q[1])) / 2
    return float(w / max(h, 1e-6))


def layout_of_quad(quad) -> str:
    return "long" if quad_ratio(quad) >= LONG_MIN_RATIO else "standard"


def warp_plate(image: np.ndarray, corners, layout: str) -> np.ndarray:
    """corners TL, TR, BR, BL in pixels -> canonical plate of that layout."""
    import cv2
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
    import cv2
    h, w = gray.shape[:2]
    return cv2.resize(gray, (max(1, int(round(w * height / max(h, 1)))), height), interpolation=cv2.INTER_AREA)


def plate_line(plate: np.ndarray, layout: str) -> np.ndarray:
    """Warped plate (BGR or gray) -> one gray text line LINE_H x LINE_W. Use the SAME function everywhere."""
    import cv2
    g = plate if plate.ndim == 2 else cv2.cvtColor(plate, cv2.COLOR_BGR2GRAY)
    bg, ink = int(np.median(g)), int(np.percentile(g, 3))
    if layout == "long":
        parts = [_to_height(_crop(g, LAYOUTS["long"]["text"]))]
    else:
        sep = np.full((LINE_H, SEP_W), bg, np.uint8)
        sep[4:-4, SEP_W // 2 - 1:SEP_W // 2 + 1] = ink
        parts = [_to_height(_crop(g, LAYOUTS["standard"]["top"])), sep, _to_height(_crop(g, LAYOUTS["standard"]["bottom"]))]
    line = np.hstack(parts)
    if line.shape[1] > LINE_W:
        line = cv2.resize(line, (LINE_W, LINE_H), interpolation=cv2.INTER_AREA)
    out = np.full((LINE_H, LINE_W), bg, np.uint8)
    out[:, :line.shape[1]] = line
    return out


def reader_input(line: np.ndarray) -> np.ndarray:
    """Gray uint8 line -> float32 1 x 1 x LINE_H x LINE_W tensor for plate_line_reader.onnx."""
    return ((line.astype(np.float32) / 255.0 - 0.5) / 0.5)[None, None]
