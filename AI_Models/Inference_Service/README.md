# Inference_Service (phase 4)

FastAPI + ONNX Runtime service. **Private**: only the Core API calls it, over the private network, with a shared key.
It is never exposed to phones or the internet.

| Route | What |
|---|---|
| `POST /plate/recognize` | body = JPEG / PNG bytes (max 5 MB). Headers: `X-Inference-Key`, `X-Tenant-Id`, optional `X-Model-Version`. Answers `{found, plateKey, confidence, layout, rawText, corners, modelVersion, ms}` |
| `GET /health` | loaded plate model version |
| `POST /face/verify`, `POST /liveness/check` | phase 6 |

Files:
- `Plate_Reader.py`: the plate pipeline (same as the Kaggle notebook and the Android `Plate_Model.kt`): detector ONNX → 4 corners → layout → one text line → reader ONNX → strict `code-number`.
- `Model_Router.py`: which package serves which station. Platform package by default; a station whose owner approved its own fine-tuned reader (phase 9) gets it when the backend sends `X-Model-Version`. Station packages hold only the line reader (detector + layout come from the platform package), are fetched once from the backend (`GET /v1/internal/ai/plate/<tenant>/<version>`, same `X-Inference-Key`) with SHA-256 checks, and are cached under `PLATE_PACKAGES_ROOT/<tenant>/<version>/`. Never another station's package; any failure falls back to the platform model.
- `Inference_Main.py`: the HTTP app (key check, 5 MB + JPEG/PNG check by content, nothing written to disk, logs keep only confidence + latency).
- `Evaluate_Plates.py`: exact match + latency on a folder of photos named `...<CODE>-<NUMBER>.jpg`.

Run locally (from this folder):

```powershell
python -m venv .venv; .venv\Scripts\pip install -r Requirements.txt
$env:INFERENCE_KEY = "<same value as INFERENCE_KEY in Backend/.env>"
$env:LIVENESS_APPROVED_VERSION = "2.0.0-kw"   # approved for the test phase
.venv\Scripts\python -m uvicorn Inference_Main:app --host 127.0.0.1 --port 8090
```

The plate package defaults to `../Plate_Recognition/plate_package_2.1.0-kw` (override with `PLATE_PACKAGE_DIR`).

Face check-in: the newest `face_package_*` and `liveness_package_*` folders are used (override with `FACE_PACKAGE_DIR` /
`LIVENESS_PACKAGE_DIR`). The liveness model in use is **2.0.0-kw**. Its model card says `release_ready: false` (real faces
in poor light are still refused too often); to approve it for real use anyway, set
`$env:LIVENESS_APPROVED_VERSION = "2.0.0-kw"` before starting. `/health` then shows `livenessApproved: true` and the app
stops labelling the check "pilot". **Liveness 2.0.0-kw is approved for the test phase (21 Dec 2026)**: `Deploy/Inference_Compose.yml` sets it by default; for a local run set the variable yourself. Keep the head-turn challenge on: on its own the passive model let a still photo through.

Liveness 2.1 (`Liveness_Full_Pipeline_Kaggle`, train on Kaggle) brings a `light_normalisation` block in its model card:
the service then brightens a dark frame with the card's gamma rule before cutting the model crops (the brightness / blur
gates still read the raw frame). 2.0 cards have no such block and are scored exactly as before. A 2.1 package needs its
own sign-off: `$env:LIVENESS_APPROVED_VERSION = "2.1.0-kw"` (the 2.0 approval does not carry over).

Per-station models (phase 9): also set `BACKEND_URL` (e.g. `http://127.0.0.1:3000/v1`, private network) and optionally
`PLATE_PACKAGES_ROOT` (default: a folder in the system temp directory).
Measured on 50 real Kuwaiti photos (CPU): 44/50 = 88 % exact, median 45 ms per photo.
