"""Inference Service (FastAPI + ONNX Runtime). PRIVATE: only the Core API calls it, over the private network, with a
shared key (INFERENCE_KEY). It is never exposed to phones or the internet (phase 4 security gate).

    POST /plate/recognize   body = the JPEG / PNG bytes (max 5 MB), headers X-Inference-Key, X-Tenant-Id, X-Model-Version
    POST /face/analyze      body = JSON {"frames": [base64 JPEG/PNG, 1-5], "embeddings": true}: per-frame face, yaw,
                            quality gates, 512-d embedding, liveness score + one liveness decision (phase 6 / W4)
    GET  /health            model versions loaded

Rules (spec section 3.6): images are decoded in memory and dropped after the answer - nothing is written to disk and
logs keep only the confidence and the latency, never the image or the plate text.

Run:  uvicorn Inference_Main:app --host 127.0.0.1 --port 8090   (from this folder)
"""
from __future__ import annotations

import base64
import binascii
import hmac
import logging
import os
import time
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from Face_Checker import Face_Checker
from Model_Router import Model_Router
from Plate_Reader import decode_image

MAX_BYTES = 5 * 1024 * 1024
JPEG, PNG = b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n"

log = logging.getLogger("inference")
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")

app = FastAPI(title="Warshtek Inference Service", docs_url=None, redoc_url=None, openapi_url=None)
router = Model_Router.from_env()
faces = Face_Checker.from_env()          # None when no face / liveness package is installed (check-in answers 503)
MAX_FACE_FRAMES, MAX_FACE_FRAME_BYTES = 5, 2 * 1024 * 1024
KEY = os.environ.get("INFERENCE_KEY", "")
if len(KEY) < 32:
    raise RuntimeError("INFERENCE_KEY must be set (at least 32 characters) - the service refuses to start without it")


def _check_key(given: Optional[str]) -> None:
    if not given or not hmac.compare_digest(given.encode(), KEY.encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


@app.get("/health")
def health():
    return {"status": "ok", "plate": router.default.version, "face": faces.versions() if faces else None}


@app.post("/plate/recognize")
async def recognize(request: Request, x_inference_key: Optional[str] = Header(default=None),
                    x_tenant_id: Optional[str] = Header(default=None), x_model_version: Optional[str] = Header(default=None)):
    _check_key(x_inference_key)
    length = int(request.headers.get("content-length") or 0)
    if length > MAX_BYTES:
        raise HTTPException(status_code=413, detail="image larger than 5 MB")
    data = await request.body()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="image larger than 5 MB")
    if not (data.startswith(JPEG) or data.startswith(PNG)):
        raise HTTPException(status_code=415, detail="JPEG or PNG only")
    t0 = time.perf_counter()
    image = await run_in_threadpool(decode_image, data)
    del data
    if image is None:
        raise HTTPException(status_code=422, detail="not a readable image")
    reader = await run_in_threadpool(router.plate, x_tenant_id, x_model_version)   # may fetch a station package once
    result = await run_in_threadpool(reader.read, image)
    del image
    total_ms = round((time.perf_counter() - t0) * 1000, 1)
    if result is None:
        log.info("plate none ms=%s", total_ms)
        return {"found": False, "modelVersion": reader.version, "ms": total_ms}
    log.info("plate conf=%.3f det=%.3f ms=%s", result.confidence, result.detector_confidence, total_ms)
    return {
        "found": True, "plateKey": result.plate_key or None, "confidence": result.confidence, "detectorConfidence": result.detector_confidence,
        "layout": result.layout, "rawText": result.raw_text, "corners": result.corners, "modelVersion": reader.version, "ms": total_ms,
    }


@app.post("/face/analyze")
async def face_analyze(request: Request, x_inference_key: Optional[str] = Header(default=None)):
    """Frames are decoded in memory and dropped after the answer. Logs: frame count, outcome, timing - no image, no
    embedding, no score per person."""
    _check_key(x_inference_key)
    if faces is None:
        raise HTTPException(status_code=503, detail="face packages not installed")
    if int(request.headers.get("content-length") or 0) > MAX_FACE_FRAMES * MAX_FACE_FRAME_BYTES * 4 // 3 + 4096:
        raise HTTPException(status_code=413, detail="too large")
    try:
        body = await request.json()
        raw = body.get("frames") if isinstance(body, dict) else None
        if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_FACE_FRAMES or not all(isinstance(x, str) for x in raw):
            raise ValueError
        blobs = [base64.b64decode(x, validate=True) for x in raw]
        crops = body.get("crops") is True        # face crops for the consented training-data pool, never stored here
    except (ValueError, binascii.Error):
        raise HTTPException(status_code=400, detail="frames: 1-5 base64 images")
    del raw, body
    if any(len(b) > MAX_FACE_FRAME_BYTES for b in blobs):
        raise HTTPException(status_code=413, detail="each frame up to 2 MB")
    if not all(b.startswith(JPEG) or b.startswith(PNG) for b in blobs):
        raise HTTPException(status_code=415, detail="JPEG or PNG only")
    t0 = time.perf_counter()
    images = [await run_in_threadpool(decode_image, b) for b in blobs]
    del blobs
    if any(img is None for img in images):
        raise HTTPException(status_code=422, detail="not a readable image")
    result = await run_in_threadpool(faces.analyze, images, True, crops)
    del images
    result["ms"] = round((time.perf_counter() - t0) * 1000, 1)
    log.info("face frames=%d outcome=%s ms=%s", len(result["frames"]), result["liveness"]["outcome"], result["ms"])
    return result
