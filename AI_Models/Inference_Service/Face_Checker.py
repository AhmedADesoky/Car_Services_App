"""Face check for attendance (phase 6) and face enrolment (W4): one camera burst in, numbers out.

The Core API sends 3-5 JPEG frames of ONE check-in (frontal, turned the asked way, back to frontal). For every frame this
module returns what the API needs to decide - nothing is stored, nothing is logged except counts and timings:
  * face boxes (the biggest face is the worker; a second face at least half its width = "two people")
  * yaw signal for the head-turn challenge: (nose x - eye-centre x) / eye distance, IMAGE coordinates (upright, not
    mirrored) - the same signal the liveness notebook measured its thresholds on
  * enrolment quality gates (face_package model_card.json "quality_gates")
  * the 512-d face embedding (MobileFaceNet, normalised; compared with cosine on the API, the template never comes here)
  * the passive liveness spoof score (0 = real, 1 = attack) + the liveness brightness / blur gates
and one liveness decision for the burst: mean spoof score of up to N sharpest frontal frames that pass both gates, then
the accept / retry / reject band of the liveness model card.

Packages: FACE_PACKAGE_DIR (face_package_<v>) and LIVENESS_PACKAGE_DIR (liveness_package_<v>). Defaults: the newest
package folders next to this service. Thresholds are read from each package's model_card.json, never hard-coded.
"""
from __future__ import annotations

import base64
import json
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

import cv2
import numpy as np
import onnxruntime as ort

AI_ROOT = Path(__file__).resolve().parents[1]


def _newest(folder: Path, prefix: str) -> Optional[Path]:
    found = sorted((p for p in folder.glob(f"{prefix}*") if p.is_dir() and (p / "model_card.json").exists()),
                   key=lambda p: [int(x) if x.isdigit() else x for x in p.name.replace("-", ".").split(".")])
    return found[-1] if found else None


def _session(path: Path, threads: int) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    return ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])


def square_crop(bgr, box, scale, size):
    """Same crop as the liveness notebook: square, centred on the face box, side = scale x max(w, h), border replicated."""
    x, y, w, h = box
    cx, cy, side = x + w / 2, y + h / 2, max(w, h, 1.0) * scale
    s = size / side
    m = np.array([[s, 0, size / 2 - s * cx], [0, s, size / 2 - s * cy]], np.float32)
    return cv2.warpAffine(bgr, m, (size, size), flags=cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_REPLICATE)


def light_normalise(bgr, box, scale, rule):
    """Liveness 2.1 light normalisation (same function as the notebook; numbers from the model card's
    "light_normalisation"): a frame whose face crop is darker than apply_if_face_luma_below is brightened with one gamma
    curve towards target_face_luma before the model crops are cut. rule None (packages before 2.1) = unchanged."""
    if not rule:
        return bgr
    luma = float(cv2.cvtColor(square_crop(bgr, box, scale, 48), cv2.COLOR_BGR2GRAY).mean())
    if luma >= float(rule["apply_if_face_luma_below"]):
        return bgr
    target = float(rule["target_face_luma"])
    gamma = float(np.clip(np.log(target / 255.0) / np.log(max(luma, 1.0) / 255.0), float(rule.get("gamma_min", 0.35)), 1.0))
    lut = np.clip(255.0 * (np.arange(256) / 255.0) ** gamma, 0, 255).astype(np.uint8)
    return cv2.LUT(bgr, lut)


@dataclass
class Frame_Result:
    faces: int = 0
    found: bool = False
    box: Optional[List[float]] = None
    detector_score: float = 0.0
    yaw: Optional[float] = None
    roll_deg: Optional[float] = None
    eye_px: Optional[float] = None
    quality_ok: bool = False
    quality_reasons: List[str] = field(default_factory=list)
    sharpness: Optional[float] = None          # enrolment gate (aligned 112 px crop)
    light: Optional[float] = None
    live_luma: Optional[float] = None          # liveness gates (1.2 x face crop)
    live_sharpness: Optional[float] = None
    live_gates_ok: bool = False
    spoof_score: Optional[float] = None
    embedding: Optional[List[float]] = None

    def public(self, with_embedding: bool) -> dict:
        d = {k: v for k, v in self.__dict__.items() if k != "embedding"}
        if with_embedding:
            d["embedding"] = self.embedding
        return d


class Face_Checker:
    def __init__(self, face_dir: Path, liveness_dir: Path, threads: int = 2):
        self.face_dir, self.liveness_dir = Path(face_dir), Path(liveness_dir)
        self.face_card = json.loads((self.face_dir / "model_card.json").read_text(encoding="utf-8"))
        self.live_card = json.loads((self.liveness_dir / "model_card.json").read_text(encoding="utf-8"))
        self.embedder = _session(self.face_dir / "face_embedder.onnx", threads)
        self.liveness = _session(self.liveness_dir / "liveness.onnx", threads)
        self.yunet_path = str(self.face_dir / "face_detector_yunet.onnx")
        self.template = np.array(self.face_card["alignment_template"], np.float32)
        self.gates = self.face_card["quality_gates"]
        self.min_score = float(self.face_card["detector"].get("score_threshold", 0.6))
        lc = self.live_card
        self.live_size = int(lc.get("input_size", 224))
        self.crop_context, self.crop_face = lc["crop_scales"]["context"], lc["crop_scales"]["face"]
        self.min_luma = float(lc["brightness_gate"]["min_face_luma"])
        self.light_rule = lc.get("light_normalisation")     # 2.1+; None = frames are scored as they come
        self.min_live_sharp = float((lc.get("blur_gate") or {}).get("min_face_sharpness", 0.0))
        band = lc.get("decision_band") or {}
        self.accept_below = float(band.get("accept_below", lc["decision"]["threshold"]))
        self.reject_at = float(band.get("reject_at_or_above", lc["decision"]["threshold"]))
        self.frames_averaged = int(band.get("frames_averaged", 5))
        ch = lc.get("active_challenge") or {}
        self.frontal_max = float(ch.get("frontal_max", 0.2))
        self.turn_min = float(ch.get("turn_min", 0.5))
        self.face_version = self.face_card["version"]
        self.live_version = lc["version"]
        self.live_release_ready = bool(lc.get("release_ready"))
        # 2.0: release checks + licence-clean training data + enough station recordings (1.x cards: false)
        self.live_production_ready = bool(lc.get("production_ready"))
        # 2.0.1: the operator's own sign-off. LIVENESS_APPROVED_VERSION = the liveness version approved for real use even
        # though its card's measured checks are not all green. The card's own numbers are never changed; the app stops
        # labelling the check "pilot" only for exactly that version (a new package needs a new sign-off).
        self.live_approved = os.environ.get("LIVENESS_APPROVED_VERSION", "").strip() == self.live_version
        self._local = threading.local()          # cv2.FaceDetectorYN is not thread-safe: one per worker thread

    @classmethod
    def from_env(cls) -> Optional["Face_Checker"]:
        face = os.environ.get("FACE_PACKAGE_DIR") or _newest(AI_ROOT / "Face_Recognition", "face_package_")
        live = os.environ.get("LIVENESS_PACKAGE_DIR") or _newest(AI_ROOT / "Face_Liveness", "liveness_package_")
        if not face or not live:
            return None
        return cls(Path(face), Path(live), threads=int(os.environ.get("ORT_THREADS", "2")))

    def versions(self) -> dict:
        return {"face": self.face_version, "liveness": self.live_version, "livenessReleaseReady": self.live_release_ready,
                "livenessProductionReady": self.live_production_ready, "livenessApproved": self.live_approved}

    def thresholds(self) -> dict:
        return {"faceMatch": self.face_card["decision"]["threshold_far_0.1pct"], "livenessAcceptBelow": self.accept_below,
                "livenessRejectAt": self.reject_at, "frontalMax": self.frontal_max, "turnMin": self.turn_min}

    # ------------------------------------------------------------------ per frame
    def _detector(self):
        det = getattr(self._local, "det", None)
        if det is None:
            det = self._local.det = cv2.FaceDetectorYN.create(self.yunet_path, "", (320, 320), self.min_score, 0.3, 50)
        return det

    def _faces(self, bgr):
        h, w = bgr.shape[:2]
        scale = 640 / max(h, w) if max(h, w) > 640 else 1.0
        img = cv2.resize(bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale != 1.0 else bgr
        det = self._detector()
        det.setInputSize((img.shape[1], img.shape[0]))
        _, faces = det.detect(img)
        out = []
        for f in ([] if faces is None else faces):
            f = f / np.array([scale] * 14 + [1.0], np.float32)
            lm = f[4:14].reshape(5, 2).astype(np.float32)
            eyes, mouth = lm[:2][np.argsort(lm[:2, 0])], lm[3:5][np.argsort(lm[3:5, 0])]
            out.append(dict(box=[float(v) for v in f[:4]], score=float(f[14]), lm=np.vstack([eyes, lm[2:3], mouth])))
        return sorted(out, key=lambda d: -d["box"][2])

    def analyze_frame(self, bgr) -> Frame_Result:
        r = Frame_Result()
        faces = self._faces(bgr)
        r.faces = len(faces)
        if not faces:
            r.quality_reasons.append("no_face")
            return r
        if len(faces) > 1 and faces[1]["box"][2] > self.gates["max_other_face_ratio"] * faces[0]["box"][2]:
            r.quality_reasons.append("two_faces")
            return r
        f = faces[0]
        lm, box = f["lm"], f["box"]
        r.found, r.box, r.detector_score = True, [round(v, 1) for v in box], round(f["score"], 3)
        eye = lm[1] - lm[0]
        r.eye_px = round(float(np.linalg.norm(eye)), 1)
        r.roll_deg = round(float(np.degrees(np.arctan2(eye[1], eye[0]))), 1)
        r.yaw = round(float((lm[2, 0] - lm[:2, 0].mean()) / max(r.eye_px, 1e-6)), 4)
        m, _ = cv2.estimateAffinePartial2D(lm, self.template, method=cv2.LMEDS)
        if m is None:
            r.quality_reasons.append("no_face")
            r.found = False
            return r
        aligned = cv2.warpAffine(bgr, m, (112, 112), borderMode=cv2.BORDER_REPLICATE)
        grey = cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY)
        r.sharpness = round(float(cv2.Laplacian(grey, cv2.CV_64F).var()), 1)
        r.light = round(float(grey.mean()), 1)
        g = self.gates
        if f["score"] < g["min_score"]: r.quality_reasons.append("face_not_clear")
        if r.eye_px < g["min_eye_px"]: r.quality_reasons.append("move_closer")
        if abs(r.yaw) > g["max_yaw"]: r.quality_reasons.append("look_straight")
        if abs(r.roll_deg) > g["max_roll_deg"]: r.quality_reasons.append("head_level")
        if r.sharpness < g["min_sharpness"]: r.quality_reasons.append("blurry")
        if r.light < g["min_light"]: r.quality_reasons.append("too_dark")
        if r.light > g["max_light"]: r.quality_reasons.append("too_bright")
        r.quality_ok = not r.quality_reasons
        # embedding (flip is inside the graph)
        rgb = cv2.cvtColor(aligned, cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None].astype(np.float32)
        emb = self.embedder.run(None, {self.embedder.get_inputs()[0].name: rgb})[0][0]
        emb = emb / max(float(np.linalg.norm(emb)), 1e-9)
        r.embedding = [round(float(v), 6) for v in emb]
        # liveness gates + score (same crops and gate signals as the liveness model card)
        face48 = cv2.cvtColor(square_crop(bgr, box, self.crop_face, 48), cv2.COLOR_BGR2GRAY)
        face112 = cv2.cvtColor(square_crop(bgr, box, self.crop_face, 112), cv2.COLOR_BGR2GRAY)
        r.live_luma = round(float(face48.mean()), 1)
        r.live_sharpness = round(float(cv2.Laplacian(face112, cv2.CV_64F).var()), 1)
        r.live_gates_ok = r.live_luma >= self.min_luma and r.live_sharpness >= self.min_live_sharp
        # the gates above read the raw frame; the model crops come from the light-normalised frame (2.1+)
        lit = light_normalise(bgr, box, self.crop_face, self.light_rule)
        c = cv2.cvtColor(square_crop(lit, box, self.crop_context, self.live_size), cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None]
        fc = cv2.cvtColor(square_crop(lit, box, self.crop_face, self.live_size), cv2.COLOR_BGR2RGB).transpose(2, 0, 1)[None]
        out = self.liveness.run(None, {"context_rgb": c.astype(np.float32), "face_rgb": fc.astype(np.float32)})[0]
        r.spoof_score = round(float(out[0, 0]), 4)
        return r

    # ------------------------------------------------------------------ one burst
    def liveness_decision(self, frames: List[Frame_Result]) -> dict:
        frontal = [f for f in frames if f.found and f.yaw is not None and abs(f.yaw) <= self.frontal_max]
        if not frontal:
            return {"outcome": "retry", "reason": "no_frontal_face"}
        usable = sorted((f for f in frontal if f.live_gates_ok), key=lambda f: -(f.live_sharpness or 0))
        if not usable:
            dark = all((f.live_luma or 0) < self.min_luma for f in frontal)
            return {"outcome": "retry", "reason": "too_dark" if dark else "too_blurry"}
        scores = [f.spoof_score for f in usable[: self.frames_averaged]]
        spoof = float(np.mean(scores))
        outcome = "accept" if spoof < self.accept_below else ("reject" if spoof >= self.reject_at else "retry")
        return {"outcome": outcome, "reason": None if outcome == "accept" else ("spoof_suspected" if outcome == "reject" else "unsure"),
                "spoofScore": round(spoof, 4), "framesScored": len(scores)}

    def data_crop(self, bgr, box) -> str:
        """Training-data crop (only for workers who agreed to donate): the liveness context crop (face + a little
        border, no room or place), 256 px, re-encoded JPEG = no EXIF / location / device metadata."""
        ok, jpg = cv2.imencode(".jpg", square_crop(bgr, box, self.crop_context, 256), [cv2.IMWRITE_JPEG_QUALITY, 92])
        return base64.b64encode(jpg.tobytes()).decode("ascii") if ok else ""

    def analyze(self, images: List[np.ndarray], with_embeddings: bool = True, with_crops: bool = False) -> dict:
        frames = [self.analyze_frame(img) for img in images]
        out = [f.public(with_embeddings) for f in frames]
        if with_crops:
            for d, f, img in zip(out, frames, images):
                d["crop"] = self.data_crop(img, f.box) if f.found and f.box else None
        return {"frames": out, "liveness": self.liveness_decision(frames),
                "versions": self.versions(), "thresholds": self.thresholds()}
