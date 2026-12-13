"""Kuwaiti plate reading with ONNX Runtime only - the same pipeline as the Kaggle notebook (section 7) and the apps:

    detector ONNX (yolo11n-pose, 1 class, box + 4 corners TL,TR,BR,BL)
      -> layout from the corner shape (long >= 3:1, else standard)
      -> warp to the layout's canonical size -> ONE gray text line 32 x 256 (Kuwait_Plate_Layout.plate_line)
      -> line reader ONNX (CRNN-CTC) -> greedy CTC decode -> strict "code-number" (Plate_Normalizer.parse_reader)
    Both layouts are read; the better VALID reading wins (a read without the "code-number" shape never wins).

No image is written anywhere: frames live only in memory for the duration of one request.
"""
from __future__ import annotations

import json
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional

import cv2
import numpy as np
import onnxruntime as ort

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "Common_Utils"))
import Kuwait_Plate_Layout as Layout  # noqa: E402
import Plate_Normalizer as Normalizer  # noqa: E402

DET_SIZE = 640
DET_MIN_CONF = 0.25
SECOND_LAYOUT_FACTOR = 0.92      # the layout the corners did NOT suggest is slightly less likely
INVALID_FACTOR = 0.05            # a read that is not "code-number" never beats a valid one


@dataclass
class Plate_Read:
    plate_key: str               # "CODE-NUMBER" or "" when nothing valid was read
    confidence: float            # 0..1 (reader min-char prob x layout factor x 3-digit-code factor)
    detector_confidence: float
    layout: str
    raw_text: str
    corners: List[List[float]]   # in the original image, TL, TR, BR, BL
    ms: float


class Plate_Reader:
    """One loaded model package (plate_detector.onnx, plate_line_reader.onnx, vocab.json, layout.json, model_card.json)."""

    def __init__(self, package_dir: Path, threads: int = 2, shared_detector: Optional["Plate_Reader"] = None):
        """shared_detector: a STATION package (phase 9) holds only its fine-tuned line reader; the plate detector and
        the plate layout geometry come from the platform package (they are not trained per station)."""
        self.dir = Path(package_dir)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        providers = ["CPUExecutionProvider"]
        if shared_detector is not None:
            self.detector = shared_detector.detector
        else:
            self.detector = ort.InferenceSession(str(self.dir / "plate_detector.onnx"), opts, providers=providers)
        self.reader = ort.InferenceSession(str(self.dir / "plate_line_reader.onnx"), opts, providers=providers)
        self.det_input = self.detector.get_inputs()[0].name
        self.rdr_input = self.reader.get_inputs()[0].name
        self.vocab = json.loads((self.dir / "vocab.json").read_text(encoding="utf-8"))["vocab"]
        if shared_detector is None:
            layout = json.loads((self.dir / "layout.json").read_text(encoding="utf-8"))
            # the package's own layout numbers win over the library defaults (a retrained package may refine them)
            for name, cfg in layout.get("layouts", {}).items():
                Layout.LAYOUTS[name] = {k: tuple(v) for k, v in cfg.items()}
            Layout.LONG_MIN_RATIO = float(layout.get("long_min_ratio", Layout.LONG_MIN_RATIO))
        card_path = self.dir / "model_card.json"
        self.version = json.loads(card_path.read_text(encoding="utf-8")).get("version", "unknown") if card_path.exists() else "unknown"

    # ------------------------------------------------------------------------------------- detector
    def detect(self, image_bgr: np.ndarray):
        """Letterbox to 640, run the detector, return (corners in image pixels, confidence) of the best plate."""
        h, w = image_bgr.shape[:2]
        scale = DET_SIZE / max(h, w)
        nh, nw = int(round(h * scale)), int(round(w * scale))
        canvas = np.full((DET_SIZE, DET_SIZE, 3), 114, np.uint8)
        top, left = (DET_SIZE - nh) // 2, (DET_SIZE - nw) // 2
        canvas[top:top + nh, left:left + nw] = cv2.resize(image_bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)
        x = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None].astype(np.float32) / 255.0
        out = self.detector.run(None, {self.det_input: x})[0][0].T          # 8400 x (4 box + 1 conf + 4 x 3 keypoints)
        best = out[int(out[:, 4].argmax())]
        conf = float(best[4])
        if conf < DET_MIN_CONF:
            return None, conf
        corners = (best[5:].reshape(4, 3)[:, :2] - [left, top]) / scale
        return corners.astype(np.float32), conf

    # --------------------------------------------------------------------------------------- reader
    def read_lines(self, lines: List[np.ndarray]):
        x = np.stack([Layout.reader_input(line)[0] for line in lines]).astype(np.float32)
        log_probs = self.reader.run(None, {self.rdr_input: x})[0]
        texts, confs = [], []
        for seq in log_probs:
            ids, probs = seq.argmax(-1), np.exp(seq.max(-1))
            chars, keep, prev = [], [], 0
            for c, p in zip(ids, probs):
                if c != prev and c != 0:
                    chars.append(self.vocab[int(c)])
                    keep.append(float(p))
                prev = c
            texts.append("".join(chars))
            confs.append(min(keep) if keep else 0.0)
        return texts, confs

    # ------------------------------------------------------------------------------------ end to end
    def read(self, image_bgr: np.ndarray) -> Optional[Plate_Read]:
        t0 = time.perf_counter()
        corners, det_conf = self.detect(image_bgr)
        if corners is None:
            return None
        first = Layout.layout_of_quad(corners)
        layouts = [first, "standard" if first == "long" else "long"]
        lines = [Layout.plate_line(Layout.warp_plate(image_bgr, corners, lay), lay) for lay in layouts]
        texts, confs = self.read_lines(lines)
        best = None
        for k, (lay, text, conf) in enumerate(zip(layouts, texts, confs)):
            parsed = Normalizer.parse_reader(text)
            score = conf * (1.0 if k == 0 else SECOND_LAYOUT_FACTOR) * (parsed[2] if parsed else INVALID_FACTOR)
            key = f"{parsed[0]}-{parsed[1]}" if parsed else ""
            if best is None or score > best[1]:
                best = (key, score, lay, text)
        return Plate_Read(plate_key=best[0], confidence=round(float(best[1]), 4), detector_confidence=round(det_conf, 4),
                          layout=best[2], raw_text=best[3], corners=corners.round(1).tolist(),
                          ms=round((time.perf_counter() - t0) * 1000, 1))


def decode_image(data: bytes) -> Optional[np.ndarray]:
    """JPEG / PNG bytes -> BGR image (None if it is not a decodable image)."""
    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or img.shape[0] < 32 or img.shape[1] < 32:
        return None
    return img
