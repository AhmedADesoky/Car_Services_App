# AI_Models_Plan — Plate, Face and Liveness models

Source: spec section 11 (AI Models), 3.6 (AI isolation per station), 8.6 (AI quality), 13 (phases).
All training happens in **Jupyter notebooks** under `AI_Models/` (PyTorch). Every model is exported to
**ONNX** (FastAPI server), **LiteRT `.tflite`** (Android) and **Core ML `.mlpackage`** (iOS).

| | Model 1 — Plate recognition | Model 2 — Face recognition | Model 3 — Face liveness |
|---|---|---|---|
| Owner | Android team (lead Abdelrahman Hisham) | Android team (lead Abdelrahman Hisham) | iOS team (lead Omar Mohamed) |
| Job | Find a **Kuwaiti** plate, read the code + number (English digits; **long** and **standard** layouts) | Face → 512-d embedding, 1:1 match | Live person vs photo / screen / video / mask |
| Target | 95 % exact match day, 90 % night | FAR 0.1 % at FRR ≤ 3 % | APCER ≤ 2 %, BPCER ≤ 5 % |
| On device | < 15 MB, < 1.5 s | < 10 MB | < 10 MB |
| Station fine-tune | **Yes** (own corrected scans only) | **No** (only templates + threshold) | Threshold per station; optional fine-tune with consent |

---

## Model 1 — License-plate recognition

### Architecture (two stages + voting)
1. **Detector — YOLO11n-pose** (640 px, ≈2.9 M params): single class `plate`, box + **4 corner keypoints**. The corner
   shape gives the layout (long ≥ 3 : 1, otherwise standard) and the corners warp the plate to that layout's canonical
   size (`Common_Utils/Kuwait_Plate_Layout.py`). Other plate types (taxi, transport, government) are added once real
   photos of them are collected.
   * Why: the best small real-time detector, with built-in export to ONNX / TFLite int8 / Core ML.
   * Licence: AGPL-3.0. A closed-source commercial app needs an Ultralytics licence. The fallback with the same pipeline is
     **YOLOX-Tiny (Apache-2.0)**.
2. **Recogniser on device — layout-free line reader (CRNN-CTC, 32×256)**. The warped plate is folded into one text line
   (long: the text region; standard: top row | separator | bottom row) and read as `code-number`.
   Charset = *0-9* and `-` (real Kuwaiti private plates carry English digits only). ≈1.5 M params.
   If the text is not a valid key, the other layout is tried; low confidence → server fallback.
3. **Recogniser on server — PARSeq** (permuted autoregressive ViT, Apache-2.0). It is called only when phone
   confidence < 0.85 (`POST /v1/plates/recognize`) and is more robust on dirty, blurred and angled plates.
4. **Pipeline:** frames every 150 ms → detector + corners → layout → warp → line → reader → valid-key check →
   **vote over the 3 sharpest frames**.
5. **Normalisation** (`Common_Utils/Plate_Normalizer.py`): display and key `12-34567` (typed Arabic-Indic digits accepted)
   (code 1-2 digits, number up to 5 digits). Code ranges per plate type are confirmed with MOI rules in P0.

### Data (best available)
| Data | Why | Notes |
|---|---|---|
| **Kuwaiti pilot-station capture** (3-5 k frames, owner's written consent) | real Kuwaiti plates, bays, summer glare | ours |
| **CCPD** (`dasew1/ccpd2019-30`, MIT) | real photos with exact 4 corners: tilt, rotation, blur, night | Kuwaiti plate warped over each real plate |
| **UAE plates** (`falahalhammadi/anpr-uae-plates` = Roboflow "aue car", CC BY 4.0) | Gulf streets and cameras | plate boxes; attribution required |
| `andrewmvd/car-plate-detection` | mixed car photos | plate boxes |
| Roboflow "Kuwait Plates" (60 photos, CC BY 4.0) | the only public real Kuwaiti set found | **real test set** + layout reference |
| **Open Images v7 — Vehicle registration plate** | detector pre-training at scale | CC-BY 4.0 |
| **Synthetic Kuwaiti plates (100 k+)** | rare types, night, rain, glare, angles; exact cell alignment | notebook 02, OFL fonts |
| Station corrected scans | per-station fine-tune only | stay in the tenant's storage prefix |

Split by **plate key** so the same car is never in train and test. No public Kuwaiti dataset of useful size is known - the synthetic generator and the pilot capture campaign are the critical path.

### Notebooks — `AI_Models/Plate_Recognition/`
**One-notebook option (Kaggle) — v2, the one to use:** `Plate_Full_Pipeline_Kaggle.ipynb` renders the two real layouts,
warps them over the real plates in CCPD / UAE / car photos (light matched), and trains YOLO11n-pose (single class, early
stopping on real-photo validation) and the layout-free line reader. It evaluates end to end on held-out real photos and on
**your real Kuwaiti photos** (`KUWAIT_REAL_DIR`), then exports ONNX and zips a package. Edit `Plate_Full_Pipeline_Kaggle.py`,
then rebuild with `python Build_Kaggle_Notebook.py`. `RUN_MODE = "quick"` (~2–3 h on a T4) or `"full"` (~8–10 h).
Notebooks 01–06 below still use the v1 two-row layout and are kept for reference only until they are refreshed.

| Notebook | Output |
|---|---|
| `01_Plate_Dataset_Preparation` | YOLO dataset `plates.yaml`, recognition crops `labels.csv` |
| `02_Plate_Synthetic_Generator` | `Data/Plates/Synthetic` + labels |
| `03_Plate_Detector_Training` | `best.pt`, mAP50 (target ≥ 0.97) |
| `04_Plate_Recognizer_Training` | CRNN weights; PARSeq fine-tune recipe |
| `05_Plate_Pipeline_Evaluation` | exact match day / night, CER, latency, fallback rate |
| `06_Plate_Model_Export` | `Weights/plate/<ver>/` ONNX + tflite + mlpackage + `Model_Card.json` |
| `07_Plate_Station_Fine_Tuning` | per-tenant candidate + `Promotion.json` |

---

## Model 2 — Face recognition

### Architecture
* **Detector + 5 landmarks:** **YuNet** (OpenCV Zoo, MIT, 75 k params). Alternative: MediaPipe BlazeFace.
* **Alignment:** similarity transform to the ArcFace 112×112 template. The same code is used everywhere.
* **Teacher (server): IResNet-50 + AdaFace loss** → 512-d. AdaFace adapts the margin to image quality, which makes it the most
  robust choice for low-light, blurry phone selfies, i.e. exactly the garage check-in case.
* **Student (device): MobileFaceNet** (≈1 M params). It is trained with AdaFace **plus cosine distillation** to the teacher,
  so phone and server embeddings are compatible (the server re-does the 1:1 decision).
* **Never trained on station faces.** A station stores only its workers' templates, encrypted with the tenant key, plus its threshold.

### Data
| Data | Use | Licence |
|---|---|---|
| **WebFace4M** (4 M imgs / 200 k ids) | main training | research — apply |
| CASIA-WebFace (0.5 M / 10 k) | first baseline | research |
| **DigiFace-1M** (synthetic) | pose / lighting variety | research |
| LFW, CFP-FP, AgeDB-30, **IJB-C** | evaluation | research |
| Consented in-house set (Kuwait station workers: South Asian, Arab, Filipino and other backgrounds; garage light, caps / masks) | bias + threshold checks per group | written consent |

⚠️ Before a **commercial launch** the owner must choose: licensed training data, or a licensed face SDK.

### Enrollment and verification rules (notebook 07, same thresholds in the apps)
One dominant face (background faces under half its width are ignored) · eye distance > 80 px · sharp · exposure OK · yaw / pitch < 20° · liveness passed on each frame →
average **3–5** embeddings → template. Verification: on-device embedding + liveness give instant feedback;
the **server decides** 1:1 against that worker's templates only.

### Notebooks — `AI_Models/Face_Recognition/`
**One-notebook option (Kaggle):** `Face_Full_Pipeline_Kaggle.ipynb` runs steps 01–03 and 05–07 end to end on a Kaggle GPU.
It downloads WebFace 112×112 (`yakhyokhuja/webface-112x112`), LFW (`jessicali9530/lfw-dataset`) and YuNet. Then it trains
MobileFaceNet + AdaFace and evaluates on LFW (10-fold accuracy, ROC, TAR@FAR, threshold for FAR 0.1 %, a dark + low-res
check). It also runs the enrolment quality gates and the 3–5 frame template, exports a normalised-embedding ONNX with a
parity check, and zips a package with its model card. `RUN_MODE = "quick"` (~1–1.5 h on a T4) or `"full"`.
Distillation from the IResNet-50 teacher (04) is still a separate, later step.
`01_Face_Dataset_Preparation` · `02_Face_Detection_Alignment` · `03_Face_Embedding_Training` ·
`04_Face_Distillation_Mobile` · `05_Face_Verification_Evaluation` · `06_Face_Model_Export` ·
`07_Face_Enrollment_Quality_Gates`

---

## Model 3 — Face liveness (anti-spoofing)

### Architecture (hybrid, defence in depth)
1. **Active check (device):** 2 random prompts from {blink, turn left, turn right, smile}, verified with
   **MediaPipe Face Landmarker** blendshapes + head pose. No training; thresholds are tuned in notebook 04.
2. **Passive check (device):** **multi-scale MiniFASNetV2-SE** ensemble on face crops ×2.7 and ×4.0 (80×80),
   with an **auxiliary Fourier-spectrum loss** that learns moiré / halftone patterns of screens and prints.
   ≈0.45 M params each, < 2 MB total.
3. **Passive check (server):** **DINOv2 ViT-S/14 fine-tuned with LoRA** on one frame per check-in. It gives the best
   cross-domain generalisation to unseen phones and attack media.
4. **Decision:** fused score `0.4·device + 0.6·server`. The threshold is set at BPCER = 5 % and stored per station in
   `tenant_ai_models.config`.

### Data
| Data | Use |
|---|---|
| **CelebA-Spoof** (625 k imgs, 10 k subjects) | main training |
| **OULU-NPU** (6 phones) | training + protocol tests |
| **SiW / SiW-Mv2** | masks, makeup, more attacks |
| Replay-Attack, MSU-MFSD | **cross-dataset test only** |
| In-house attacks (printed photo, phone/tablet replay in our garages, with consent) | fine-tune + final test |

### Notebooks — `AI_Models/Face_Liveness/`
**One-notebook option (Kaggle):** `Liveness_Full_Pipeline_Kaggle.ipynb` runs steps 01, 02 and 04–06 end to end on a Kaggle GPU.
It downloads LCC-FASD (`faber24/lcc-fasd`, real / spoof, fixed training / development / evaluation split) and YuNet.
It trains two MobileNetV3-Small models with the Fourier auxiliary loss: a *context* crop (2.2× the face box) and a *face* crop (1.2×).
The threshold is chosen on development and APCER / BPCER / ACER / AUC are reported on evaluation. A random head-turn
challenge runs from the YuNet landmarks, with its thresholds measured on real faces. The notebook exports **one** ONNX
(both crops in, fused spoof score out) with a parity check and a model card. The server ViT (03) and the blink / smile
prompts (MediaPipe) are later steps.

**v2.1 (current notebook):** two MobileNetV3-**Large** students (distilled from ConvNeXt-Tiny teachers), light normalisation
of dark frames (same rule in the notebook and the AI service, from the model card), 55 % real faces per batch with extra
weight on hard real faces, mirror-image averaging, a reject threshold with a 95 % safety bound, and robustness judged with
the app's accept / retry / reject band. The phone apps light the face with a white screen in dark rooms during check-in.
`01_Liveness_Dataset_Preparation` · `02_Liveness_Passive_Training` · `03_Liveness_Server_Vit_Training` ·
`04_Liveness_Active_Prompts` · `05_Liveness_Evaluation` (APCER / BPCER / ACER, ISO/IEC 30107-3) ·
`06_Liveness_Model_Export`

---

## Per-station MLOps (spec 11.3) — built in phase 9
How it works today (runbook: `Docs/Station_Model_Training.md`):
1. **Collect:** with the owner's consent, each confirmed scan's photo → `plate_training_samples` (that station only).
   Each photo gets a fixed train / val / test split (80/10/10) from its id, so it never moves between jobs.
2. **Trigger:** the owner taps "Train my model" (S8). It needs the consent, a plan with `fine_tune` (Pro quarterly,
   Enterprise monthly), ≥ 300 new photos and no open job. The job takes a snapshot of those photos.
3. **Train:** on Kaggle (`07_Plate_Station_Fine_Tuning.ipynb`). The Admin Console gives ONE station's bundle
   (permission `ai.training`, audited). Only the **line reader** is fine-tuned; the detector and layout stay the platform's.
4. **Evaluate:** end to end, exactly like the server reads, base vs new. The **server** recomputes eligibility from
   `metrics.json`: better on the station's test photos (n ≥ 20) AND at most 0.5 point worse on the 50 public Kuwaiti photos.
5. **Package:** reader ONNX (weights inlined) + vocab + model card + metrics (+ `.pt` for the next fine-tune). It is
   stored in the private `station-models` bucket under `tenants/<id>/models/plate/<version>/`, with SHA-256 per file.
6. **Promote / rollback:** the owner sees both numbers and taps "Use it" (only for eligible models). The old active model
   becomes `previous`. "Go back" restores it, or the platform model when there is none.
7. **Serve:** the **server reader only** (phones keep the platform model). The backend sends `X-Model-Version`; the
   Inference Service fetches that one station's package once (signed URLs, hash-checked), and falls back to the platform model on any error.
8. **Monitor:** accuracy proxy = 1 − correction rate per model version. The owner is notified when the last 7 days are
   ≥ 5 points below the 28 days before (checked at most once a day per station).

## Serving — `AI_Models/Inference_Service/` (phase P4+)
FastAPI + ONNX Runtime: `Inference_Main.py` (endpoints `/plate/recognize`, `/face/verify`, `/liveness/check`)
and `Model_Router.py`, which loads `(tenant_id, kind) → active version`. Logs keep only confidence and latency, never images.

## Timeline (AI track, parallel to the apps)
| Weeks | Plate + face (Abdelrahman) | Liveness + registry (Omar) |
|---|---|---|
| 0–3 | dataset plan, licences, synthetic generator, labelling | attack-data protocol, consent forms, registry design |
| 3–8 | detector + CRNN v0; face baseline | passive liveness v0; active prompts |
| 8–12 | plate v1 ≥ 90 %; LiteRT; Android benchmark | liveness v1; Core ML conversion of all 3 |
| 12–19 | pilot field data → plate v1.1 ≥ 95 %; face thresholds | attack testing; server inference; per-tenant routing |
| 19–31 | fine-tune pipeline; face bias tests | registry, promotion, rollback, monitoring; AI page in apps |
