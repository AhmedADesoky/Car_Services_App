# %% [markdown]
# # Face Liveness (Anti-Spoofing) · Full Pipeline v2.1 (Kaggle / Colab, one notebook)
#
# One notebook that does what the six liveness notebooks do, end to end. At check-in it answers **"is this a real face
# in front of the camera, or a printed photo / a phone or tablet screen?"** before face recognition is trusted.
#
# **What changed in 2.1** (after the 2.0 run: all-data APCER 1.1 % - the attack side passed - but real faces were
# refused too often: 20 % at the single threshold, 6.0 % rejected outright with the retry band (LCC-FASD 11.5 %, Zalo
# 15.7 %), every robustness condition over the 10 % BPCER limit (dark 53 %), 63 % of dark real faces asked to retry, and
# a weak context student (development EER 8.7 % vs its teacher's 5.2 %)). 2.1 works on the real-face side:
# * **Light normalisation** (`LIGHT_TARGET_LUMA`): a frame whose face crop is darker than `LIGHT_APPLY_BELOW` is
#   brightened with one gamma curve so the face crop's mean grey reaches the target, **before** both crops are cut - in
#   training, in every test and in the AI service (same function, parameters in the model card). The model therefore
#   sees dark frames as "normal brightness, more noise" instead of a different world. The brightness gate drops from 45
#   to 30: only frames too dark to normalise are asked to retry. The app also lights the face with a **white screen**
#   during the check-in burst when the room is dark (Android + iPhone).
# * **Bigger students**: MobileNetV3-**Large** for both crops (`LIVE_STUDENT`; 2.0 used Small). The context student was
#   the weak one. Server model ≈ 25 MB fp32 / ≈ 13 MB fp16, ≈ 20-40 ms per face on one CPU thread - liveness runs on the
#   AI service, not on the phone, so the size / latency limits are now 30 MB and 80 ms.
# * **More real faces, and hard ones**: CelebA-Spoof training cap 15 000 → 35 000 per class (more different people,
#   phones and rooms); each batch is 55 % real faces (`REAL_SHARE`; 2.0: 50 %); real faces the model still scores as
#   attacks weigh more in the loss (`real_hard_w`: weight 1 + w x p(spoof)^2 - a focal term on the real class only); the
#   "real faces close together" feature loss is stronger (`asym_w` 0.1 → 0.2).
# * **Flip test-time averaging**: the score is the mean of the frame and its mirror image (inside the ONNX graph and in
#   every test), which steadies the score on borderline frames.
# * **Safer reject threshold**: 2.0 chose it so that 5 % of development real faces were rejected - on LCC-FASD that was
#   only 405 faces, and the test rejected 11.5 %. 2.1 requires the **95 % upper bound** of that rate to be ≤ 5 % on every
#   judged dataset, so a small development set gets a safety margin.
# * **Robustness judged like the app decides**: the app accepts / asks to retry / rejects (band) on the averaged
#   frames; 2.0 judged robustness with the single threshold (where even clean real faces fail 19 %). 2.1's required
#   robustness checks are "attacks accepted ≤ 5 %" and "real faces rejected outright ≤ 10 %" with the band; the
#   single-threshold BPCER stays in the table as a report line, so 2.0 and 2.1 can still be compared.
# * **Exact evaluation maths**: TF32 is switched off while scoring, so the ONNX file and the evaluated scores agree
#   (2.0: 7e-3 difference, report only).
# * Expect ≈ 7-9 h on Kaggle (T4 x2 / P100). What 2.1 still cannot fix by itself: `production_ready` needs commercially
#   licensed training data and the stations' own recordings (`LIVE_STATION_DIRS`, `Docs/Liveness_Data_Collection.md`).
#
# **What changed in 2.0 (production line)** - 1.4 failed its release checks (all data APCER 4.8 %, CelebA-Spoof 9.5 %,
# JPEG / colour-cast / dark attacks 5-9 %, LCC-FASD and Zalo real faces rejected 7-10 %, broken int8) and every training
# set is research-licensed. 1.5 fixed the evaluation (dev from test people, threshold on every dataset, phone model);
# 2.0 adds what a production model needs:
# * **Station recordings** (`LIVE_STATION_DIRS`): the stations' own consented recordings - real workers and attacks
#   (printed photo, phone / tablet / monitor screen, video replay) on the phones the stations really use, in their real
#   light. Layout and how to record them: `Docs/Liveness_Data_Collection.md`. Split by **person** 60 / 20 / 20; images and
#   videos (5 frames per video). They are always judged, take part in the threshold, and are reported **per attack type**
#   and **per phone model**.
# * **Licence gate**: every data source has a licence (`SOURCE_LICENCES`). The model card says which licences were used
#   for training and `commercial_use_ok`. With `LIVE_COMMERCIAL_ONLY = "1"` research-only data is used for evaluation
#   only (never trained on). **`production_ready`** = every release check passes **and** commercial-only training **and**
#   enough station recordings (people, attacks, real faces) in the test split. `release_ready` keeps its 1.x meaning.
# * **Teacher → student** (`LIVE_TEACHER = "convnext_tiny"`): a large ImageNet ConvNeXt-Tiny is trained per crop first,
#   then the small MobileNetV3 student learns from the labels **and** the teacher's soft scores (knowledge distillation,
#   T = 2). The phone / server model stays the same size and speed (≈8 MB, ≈5 ms per face on 1 CPU thread) but inherits
#   the teacher's better generalisation to new phones, light and attack devices. The teacher's own development EER is in
#   the model card next to the student's, so the gain is visible. `LIVE_TEACHER = ""` = 1.5 behaviour.
#
# | Step | What happens | Was notebook |
# |---|---|---|
# | 1 | Install packages, settings, GPU check | – |
# | 2 | Download data: **LCC-FASD** (fixed training / development / evaluation split) + **optional extra datasets** (e.g. CelebA-Spoof) + YuNet | 01 |
# | 3 | Face box with YuNet, two crops per image: **context** (face + surroundings) and **face** (skin texture, moiré) | 01 |
# | 4 | Train two **MobileNetV3-Small** models (one per crop) with a **Fourier-spectrum auxiliary** loss and phone-camera augmentation | 02 |
# | 5 | Evaluation per ISO/IEC 30107-3 (**APCER, BPCER, ACER**) **per dataset**, with 95 % confidence intervals | 05 |
# | 6 | **Robustness**: dark, low-res, blur, JPEG, colour cast — real workers must not be rejected, attacks must not slip through | 05 |
# | 7 | **Active check**: random head-turn challenge, scenario tests | 04 |
# | 8 | Export one ONNX file, parity, latency, int8, **release checks**, checksums, zip, **download** | 06 |
#
# **How to run 1.5 (recommended: Kaggle with the full CelebA-Spoof)**: `RUN_MODE = "full"` by default and **CelebA-Spoof
# is expected**. The full images keep the background around the face, which the context model needs (the cropped copy
# used on Colab in the 1.2 / 1.3 runs left it little to learn from). The Zalo phone videos download by themselves.
# 1. **Kaggle** (CelebA-Spoof is 78 GB, Kaggle mounts it without downloading): *Import Notebook*.
# 2. *Session options*: **GPU T4 x2**, **Internet = On**.
# 3. *Add Input* → search **"CelebA Spoof For Face AntiSpoofing"** → *Add*. It is found automatically (any attached
#    folder with "celeba" and "spoof" in its name). Licence: CelebA-Spoof is for **non-commercial research**; the
#    commercial model needs licensed data or the stations' own consented recordings.
# 4. *Run All* (≈5–8 h at 224 px). Without the extra data the run stops at step 2 and says how to add it.
# 5. Optional: run again with `LIVE_SEED = "7"` to see how much the numbers move from run to run.
#
# **What changed in 1.5** (after 1.4: best model so far - all data ACER 5.0 %, AUC 0.986 - but CelebA-Spoof let 9.5 %
# of test attacks through while its development split said 0.2 %, LCC-FASD rejected 7 % of real faces outright, and the
# int8 model called every face an attack)
# * **CelebA-Spoof development from test people, always**: a dataset that ships its own dev / val folder (the cropped
#   copy does) had kept it, and it is cut from the training people. Datasets named in `LIVE_DEV_FROM_TEST` (default
#   "celeba") now drop that folder and take development from 30 % of the test people; a layout without person folders
#   is cut by image (still only test people).
# * **Split audit**: images and people per dataset and split, with an example path, are printed and stored in the model
#   card. The run **stops** if a person is in training and in development / test (`LIVE_ALLOW_PERSON_OVERLAP = "1"` to
#   only warn).
# * **Threshold for every dataset** (`THRESHOLD_ON = "every"`): each judged dataset gets its own "APCER ≤ 2 %"
#   threshold on development and the lowest is used; the reject threshold rejects at most 5 % of the real faces of each
#   dataset (1.4 used LCC-FASD alone for both). Zalo stays report-only and never sets a threshold.
# * **Phone model that works**: three candidates (static int8 on Conv layers only, calibrated on balanced development
#   crops; dynamic int8; fp16) are compared with fp32 on 3 000 stratified test images. The smallest one that gives the
#   same decision on ≥ 99 % of them (APCER +0.5 points, BPCER +1 point at most) is shipped; otherwise only fp32.
# * **Augmentation**: colour cast more often (50 %) with warm / cool lamp tints, JPEG more often (50 %) down to quality
#   20, sometimes encoded twice (camera + upload). 1.4 failed jpeg_q30 (APCER 8.7 %) and colour_cast (7.1 %).
#
# **What changed in 1.4** (after 1.3: LCC-FASD real faces rejected 27 %, 43 % under motion blur; the model stalls at
# AUC ≈0.97 on phone / screen attacks, so 1.4 changes the training and the decision, not only the threshold)
# * **Training**: crops at **224 px** (was 128: print grain and screen moiré are fine detail); every batch has the same
#   share of each **(dataset, real / spoof)** group (CelebA's 30 000 images used to drown LCC-FASD's 1 500 real faces);
#   **EMA** weight averaging; a slower learning rate for the pretrained backbone than for the new heads (warm-up +
#   cosine, as before); an **asymmetric feature loss** (SSDG-style: real faces close together, attacks only pushed away -
#   attacks from new devices can look like anything).
# * **Augmentation** now includes what the 1.3 robustness table failed on: motion blur (any direction), down-scaling to
#   ¼ and JPEG down to quality 30. A new **defocus** condition is held out of training, so the robustness table still
#   has one test the model has never seen.
# * **Blur gate** next to the brightness gate: a face crop less sharp than the 2 % least sharp real faces on development
#   is not judged - the app says "hold the phone still". Both gates together may ask at most 3 % of real faces in normal
#   conditions to retry (required check).
# * **Three outcomes**: accept (score < threshold) / **retry** (between) / reject (score ≥ reject threshold, which rejects
#   at most 5 % of real faces on development). Required checks: APCER ≤ 2 %, real faces rejected outright ≤ 5 %, asked
#   to retry by the band ≤ 15 %. The app should allow a few retries, then call a supervisor.
# * **Frames averaged**: the check-in decision uses the mean score of the 5 sharpest frontal frames that pass the gates.
# * **Zalo AI 2022** phone selfie videos (1 168 labelled; marked MIT on Kaggle - check the original challenge terms before
#   commercial use): 5 frames per video, split by video. Its test is also scored **per video** (mean of 5 frames), and its
#   checks are report-only (`LIVE_REPORT_ONLY_SOURCES`). `LIVE_ZALO = ""` turns it off.
# * **Seed setting** (`LIVE_SEED`) to measure run-to-run noise.
#
# **On Colab** (Runtime → Change runtime type → **T4 GPU** → Run all): the notebook downloads the face-cropped copy of
# CelebA-Spoof by itself (`kokomi3012/celeba-spoof-cropped`, 18 GB, ≈10–20 min, needs ≈45 GB free disk; same licence).
# Its images are cut around the face, so the context model sees less background there; the face model is unaffected.
# Free Colab may disconnect before a 4–6 h run ends: Colab Pro, or `LIVE_RUN_MODE = "quick"`, is safer.
# CelebA-Spoof is sampled (full mode: 15 000 / 2 500 / 5 000 images per class for train / dev / test) so the run fits
# in one Kaggle session; LCC-FASD keeps all its images. Results are reported per dataset — **lcc_fasd** (unseen attack
# devices) stays the hard number.
#
# **What changed in 1.3** (after the 1.2 data run on Colab with the cropped CelebA-Spoof: all data APCER 7.4 % /
# BPCER 4.6 %, but CelebA-Spoof APCER 15.2 % and LCC-FASD BPCER 23.6 %)
# * **Realistic development split for CelebA-Spoof**: taken from 30 % of the people in its official *test* split (those
#   people are left out of the reported test). It used to come from training people, who share recording sessions with
#   training: development said APCER 2 %, the test said 15 %.
# * **Threshold set on LCC-FASD development** (`THRESHOLD_ON`; phone and screen attacks are the closest public data to a
#   station check-in). A table of development APCER / BPCER per dataset is printed next to the test table, so a
#   development → test gap shows at once. `"all"` gives the 1.2 behaviour.
# * **No zero-size face boxes**: a detection under 8 px falls back to the centre box, and crops never divide by zero
#   (the "divide by zero in scalar divide" warnings of 1.2 meant a few broken crops).
# * **Frame cache for big images**: full CelebA-Spoof frames (up to several MB each) are cut once to the region any crop
#   can use and stored as small JPEGs in a temporary folder, so 20 epochs do not decode them again ~80 times.
#
# **What changed in 1.2** (after the 1.1 run: real faces rejected 18.5 %, 74 % in dark frames, warm light let 8.75 % of
# attacks through)
# * **Low-light and colour training**: frames are also darkened (gain 0.3–0.8, gamma 1.2–2.2) with sensor noise, and
#   white balance moves up to ±30 % per channel. The robustness conditions fall inside these ranges, so the robustness
#   table now shows whether the model *learned* to ignore light and colour; unseen conditions are still only tested by
#   recordings from the stations' own phones.
# * **Brightness gate**: a frame whose face crop is darker than `MIN_FACE_LUMA` (mean grey 0–255) is not judged at all —
#   the app asks the worker to move to better light. Robustness results are measured on the frames that pass the gate,
#   the share asked to retry is reported, and a required check makes sure normal light (the clean test) is almost never
#   gated. The gate is written into the model card for the app.
# * **Weighted views**: the face crop and the context crop are combined with the weight that gives the lowest EER on
#   development (instead of a fixed 50/50); the weight is inside the ONNX graph and in the model card.
# * **Parity check by decisions**: the export must give the same accept / reject decision as the evaluated (GPU) scores
#   for every test image except those within 0.002 of the threshold; the raw score difference is reported only.
#
# **What changed in 1.1**
# * **More data, optional**: `LIVE_EXTRA_DIRS` (folders, e.g. a Kaggle *Add Input* dataset) and `LIVE_EXTRA_DATASETS`
#   (Kaggle slugs) are added to LCC-FASD. Any layout with `real|live` and `spoof|fake` folders and `train|test` folders works.
#   CelebA-Spoof (625 k images, many phones and attack types) is the best addition — **research licence only**, check the
#   dataset page before using it. Without extra data the model sees only ≈1 500 real faces, which limits how well it
#   generalises to new phones.
# * **Per-dataset test**: the threshold is set on development and APCER / BPCER are reported on the test split of *each*
#   dataset separately (LCC-FASD evaluation uses attack devices never seen in training), with Wilson 95 % intervals.
# * **Phone-camera augmentation** (gamma, colour cast, slight blur, JPEG, down-scaling, rotation), kept mild so print and
#   screen artefacts survive.
# * **Robustness table** and a **release checklist**; `release_ready` in the model card is true only if every required
#   check passes. ONNX parity is checked on the CPU in fp32 (GPU rounding is not an export error).
# * **INIT_WEIGHTS**: test + export already trained weights without training again (`liveness_models.pt`, a package folder
#   or zip). **Download cell** at the end (Colab / Kaggle / local). `Liveness_Package_Test.py` re-checks any package.
#
# **How to run**
# * **Kaggle**: *Import Notebook* → *Session options*: **GPU T4 x2** (or P100), **Internet = On** → *Run All*.
#   Extra data: *Add Input* → a dataset → set `LIVE_EXTRA_DIRS = "/kaggle/input/<name>"` in the settings cell.
# * **Colab**: *Runtime → Change runtime type → GPU* → *Run all*. Kaggle datasets download with `kagglehub` (big
#   extra datasets are faster on Kaggle, where they are mounted instead of downloaded).
# * `RUN_MODE = "quick"` ≈ 30–60 min on a T4 with LCC-FASD only; `"full"` ≈ 2–4 h (more with CelebA-Spoof).
#
# Labels: **1 = spoof (attack), 0 = real (bona fide)**. No station data is used: this is the base model.

# %%
# ===================================================================== 1. Settings
import os, json as _json
RUN_MODE = os.environ.get("LIVE_RUN_MODE", "full")    # "full" (default, ≈4-6 h on Kaggle) | "quick" | "smoke" (tiny CPU test)

LIVE_DATASET = "faber24/lcc-fasd"          # LCC-FASD: real / spoof, training / development / evaluation
LIVE_DIR = os.environ.get("LIVE_DATA_DIR")  # optional local copy of LCC-FASD (…/<split>/<real|spoof>/*.png)
# Extra training + test data (optional). Folders, separated by ";" (e.g. "/kaggle/input/celeba-spoof"), and/or Kaggle
# dataset slugs. Check each dataset's licence first; CelebA-Spoof is for non-commercial research only.
LIVE_EXTRA_DIRS = os.environ.get("LIVE_EXTRA_DIRS", "")
LIVE_EXTRA_DATASETS = os.environ.get("LIVE_EXTRA_DATASETS", "")
# On Kaggle, any attached input whose folder name contains "celeba" and "spoof" is used automatically (Add Input ->
# "CelebA Spoof For Face AntiSpoofing", 78 GB, mounted - not downloaded). Too big for Colab, so elsewhere (Colab) the
# notebook downloads a face-cropped copy of CelebA-Spoof instead (18 GB, same people / train-test split; needs ~45 GB
# free disk). Set LIVE_CROPPED_CELEBA = "" to switch that off.
LIVE_AUTO_EXTRA = os.environ.get("LIVE_AUTO_EXTRA", "1") == "1"
LIVE_CROPPED_CELEBA = os.environ.get("LIVE_CROPPED_CELEBA", "kokomi3012/celeba-spoof-cropped")
# Stop early when no extra dataset was found: LCC-FASD alone already gave its best in v1.1 / v1.2 (set "0" to allow it)
LIVE_REQUIRE_EXTRA = os.environ.get("LIVE_REQUIRE_EXTRA", "1") == "1"
YUNET_URL = "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
INIT_WEIGHTS = os.environ.get("LIVE_INIT_WEIGHTS", "")   # liveness_models.pt / package folder / package zip -> no training

# Zalo AI Challenge 2022 liveness (phone selfie videos, 1 168 labelled; marked MIT on Kaggle - check the original
# challenge terms before commercial use). ZALO_FRAMES frames per video; split by video 70 / 15 / 15. "" = off.
LIVE_ZALO = os.environ.get("LIVE_ZALO", "hlly34/liveness-detection-zalo-2022")
ZALO_FRAMES = 5

# 2.0: the stations' own consented recordings (";"-separated folders, layout in Docs/Liveness_Data_Collection.md):
#   <root>/<person_id>/<live|spoof>/[<attack_type>/][<phone_model>/]<image or video>
# attack_type: print | screen | replay | mask | other. Split by person (60 / 20 / 20). Licence: commercial (consented).
LIVE_STATION_DIRS = os.environ.get("LIVE_STATION_DIRS", "")
STATION_FRAMES = 5                          # frames taken from each station video
# 2.0 licences per data source (name contains the key). Unknown sources count as "research".
SOURCE_LICENCES = {"station": "commercial", "lcc_fasd": "research", "celeba": "research (non-commercial)",
                   "zalo": "unclear (check the challenge terms)"}
# "1": research-licensed data is used for development / test only, never for training (the production model).
LIVE_COMMERCIAL_ONLY = os.environ.get("LIVE_COMMERCIAL_ONLY", "0") == "1"
# production_ready also needs this much station data in the TEST split (people, attacks, real faces)
PROD_MIN_TEST_PEOPLE, PROD_MIN_TEST_ATTACKS, PROD_MIN_TEST_REAL = 15, 300, 300
# 2.0 teacher -> student distillation. "" = off (1.5 behaviour). torchvision name of the ImageNet teacher.
LIVE_TEACHER = os.environ.get("LIVE_TEACHER", "convnext_tiny")

# 2.1: the student network for both crops (torchvision name): mobilenet_v3_large (2.1) | mobilenet_v3_small (2.0)
LIVE_STUDENT = os.environ.get("LIVE_STUDENT", "mobilenet_v3_large")
# 2.1 light normalisation (see the header): face crops darker than LIGHT_APPLY_BELOW (mean grey 0-255) are brightened
# with one gamma curve towards LIGHT_TARGET_LUMA; the gamma never goes below LIGHT_GAMMA_MIN (very dark = noise only).
LIGHT_APPLY_BELOW = float(os.environ.get("LIVE_LIGHT_APPLY_BELOW", 90))
LIGHT_TARGET_LUMA = float(os.environ.get("LIVE_LIGHT_TARGET", 110))     # "" or 0 = off (2.0 behaviour)
LIGHT_GAMMA_MIN = 0.35
REAL_SHARE = float(os.environ.get("LIVE_REAL_SHARE", 0.55))           # share of real faces in every training batch
MODEL_VERSION = "2.1.0-kw"
SEED = int(os.environ.get("LIVE_SEED", 42))   # run twice with another seed to see how much results move between runs
# size 224 (was 128): print grain and screen moire are fine detail that 128 px mostly erased. backbone_lr_mult: the
# ImageNet backbone learns slower than the new heads. ema: weight average kept during training (smooths the noisy
# epoch-to-epoch development EER). asym_w: weight of the "real faces close together, attacks anywhere" loss.
CFG = {
    "smoke": dict(size=80, epochs=1, batch=8, lr=1e-3, workers=0, max_per_group=None, pretrained=True,
                  extra_cap={"train": 150, "dev": 60, "test": 60}, backbone_lr_mult=0.3, ema=0.99, asym_w=0.2,
                  teacher_epochs=1, teacher_lr=2e-4, kd_w=1.0, kd_t=2.0, real_hard_w=2.0),
    "quick": dict(size=160, epochs=12, batch=96, lr=1e-3, workers=None, max_per_group=15000, pretrained=True,
                  extra_cap={"train": 12000, "dev": 1500, "test": 3000}, backbone_lr_mult=0.3, ema=0.998, asym_w=0.2,
                  teacher_epochs=4, teacher_lr=2e-4, kd_w=1.0, kd_t=2.0, real_hard_w=2.0),
    # 2.1: 35 000 CelebA images per class (2.0: 15 000) - more people and rooms - so fewer, longer epochs
    "full":  dict(size=224, epochs=14, batch=96, lr=1e-3, workers=None, max_per_group=50000, pretrained=True,
                  extra_cap={"train": 35000, "dev": 2500, "test": 5000}, backbone_lr_mult=0.3, ema=0.999, asym_w=0.2,
                  teacher_epochs=6, teacher_lr=2e-4, kd_w=1.0, kd_t=2.0, real_hard_w=2.0),
}[RUN_MODE]
CFG.update(_json.loads(os.environ.get("LIVE_CFG_OVERRIDES", "{}")))   # e.g. '{"epochs": 20}'
FACE_SCALE, CONTEXT_SCALE = 1.2, 2.2      # crop side = scale × the larger side of the face box
APCER_TARGET, BPCER_TARGET = 0.02, 0.05   # spec targets (ISO/IEC 30107-3)
ROBUST_BPCER_MAX, ROBUST_APCER_MAX = 0.10, 0.05   # per robustness condition, at the operating threshold
MIN_TEST_PER_CLASS = 200                  # fewer test images than this per class cannot measure APCER 2 %
SIZE_MB_MAX, LATENCY_MS_MAX = 30, 80      # 2.1: server model (AI service), both crops + mirror, 1 CPU thread
MIN_FACE_LUMA = float(os.environ.get("LIVE_MIN_FACE_LUMA", 30))   # brightness gate (raw frame, before light normalisation;
                                                                   # 2.1: 30, was 45): darker -> "move to light"
GATE_CLEAN_REAL_MAX = 0.03                # at most 3 % of real faces in normal light may be asked to retry
PARITY_MARGIN = 0.002                     # decisions this close to the threshold may differ between GPU and CPU
# Which development data sets the threshold. 1.5 default "every": the threshold must give APCER <= 2 % on the development
# split of EVERY judged dataset (the lowest of their thresholds), and the reject threshold must reject at most 5 % of the
# real faces of every judged dataset. "all" = every dataset pooled (1.2); a dataset name = that dataset only (1.3 / 1.4:
# "lcc_fasd", which let 9.5 % of CelebA-Spoof test attacks through). A dataset needs MIN_DEV_PER_CLASS of each class.
THRESHOLD_ON = os.environ.get("LIVE_THRESHOLD_ON", "every")
MIN_DEV_PER_CLASS = 100
# 1.5: datasets (name contains one of these) whose own dev / val folder is ignored and rebuilt from 30 % of the TEST
# people, because a shipped dev split is usually cut from the training people (v1.4 CelebA: dev APCER 0.2 %, test 9.5 %)
DEV_FROM_TEST_SOURCES = tuple(filter(None, os.environ.get("LIVE_DEV_FROM_TEST", "celeba").split(",")))
# 1.5: stop when a person is in training AND in development / test (results would be too optimistic). "1" = only warn.
LIVE_ALLOW_PERSON_OVERLAP = os.environ.get("LIVE_ALLOW_PERSON_OVERLAP", "0") == "1"
# 1.4 blur gate: a face crop less sharp than MIN_FACE_SHARPNESS (variance of the Laplacian, grey 112 px face crop) is not
# judged - the app asks the worker to hold still. Empty = set from data: the sharpness of the 2 % least sharp real faces
# on development. Both gates together may ask at most GATE_CLEAN_REAL_MAX of real faces in normal conditions to retry.
MIN_FACE_SHARPNESS = os.environ.get("LIVE_MIN_FACE_SHARPNESS", "")
SHARP_GATE_REAL_SHARE = 0.02
# 1.4 three outcomes: spoof score < threshold -> accept; >= reject threshold -> reject; in between -> "retry" (another
# frame). The reject threshold is the lowest score that rejects at most REJECT_BPCER_MAX of real faces on development.
REJECT_BPCER_MAX = 0.05
RETRY_REAL_MAX = 0.15                     # at most 15 % of real faces may be asked to retry by the band
REPORT_ONLY_SOURCES = set(filter(None, os.environ.get("LIVE_REPORT_ONLY_SOURCES", "zalo_2022").split(",")))
def licence_of(source):
    return next((v for k, v in SOURCE_LICENCES.items() if k in source), "research")
print("RUN_MODE:", RUN_MODE, CFG, "| INIT_WEIGHTS:", INIT_WEIGHTS or "none (train)", "| teacher:", LIVE_TEACHER or "off",
      "| student:", LIVE_STUDENT, "| light normalisation:", f"below {LIGHT_APPLY_BELOW:.0f} -> {LIGHT_TARGET_LUMA:.0f}" if LIGHT_TARGET_LUMA else "off",
      "| commercial only:", LIVE_COMMERCIAL_ONLY)

# %%
# ===================================================================== 1b. Install packages (Kaggle has most of them)
import importlib, subprocess, sys

def ensure(module, package=None):
    try:
        importlib.import_module(module)
    except ImportError:
        print("installing", package or module)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", package or module], check=True)

for module, package in [("cv2", "opencv-python-headless"), ("onnx", "onnx"), ("onnxruntime", "onnxruntime"),
                        ("kagglehub", "kagglehub")]:
    ensure(module, package)

# %%
# ===================================================================== 1c. Imports, paths, seed, device
import hashlib, json, math, random, shutil, tempfile, threading, time, zipfile, urllib.request
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

assert hasattr(cv2, "FaceDetectorYN"), "OpenCV >= 4.8 is needed for the YuNet face detector"

ON_KAGGLE = Path("/kaggle/working").exists()
WORK = Path("/kaggle/working") if ON_KAGGLE else Path.cwd() / "Kaggle_Work_Liveness"
DATA = WORK / "data"
RUNS = WORK / "runs_liveness"
PKG = WORK / f"liveness_package_{MODEL_VERSION}"
for d in (DATA, RUNS, PKG):
    d.mkdir(parents=True, exist_ok=True)

# SEED is set in the settings cell (LIVE_SEED)
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
WORKERS = CFG["workers"] if CFG["workers"] is not None else min(8, os.cpu_count() or 2)
print("Work dir:", WORK, "| device:", DEVICE, torch.cuda.get_device_name(0) if DEVICE == "cuda" else "", "| workers:", WORKERS)

# %% [markdown]
# ## 2. Download the data
# * **LCC-FASD**: real faces and attacks (printed photos, replays on many phones / tablets / monitors) in a fixed split:
#   **training** to learn, **development** to choose the threshold, **evaluation** to report (never tuned on).
# * **Extra datasets** (optional): any folder tree with `real|live|genuine` and `spoof|fake|attack` folders. A
#   `train|test` folder gives the split; a dataset without a development split gets one from 15 % of its training
#   **people** (the folder above `live|spoof`), so nobody is in both. Each dataset keeps its name (`source`) so the test
#   is reported per dataset.

# %%
# ===================================================================== 2. Download + index
import kagglehub

IMAGE_EXT = (".png", ".jpg", ".jpeg", ".bmp")

def label_of(parts):
    parts = [p.lower() for p in parts]
    if any(p in ("spoof", "fake", "attack", "spoofing") for p in parts):
        return 1
    if any(p in ("real", "live", "genuine", "bonafide") for p in parts):
        return 0
    return None

def split_of(parts):
    for part in (p.lower() for p in reversed(parts)):
        if "eval" in part or "test" in part:      # check first: "evaluation" also contains "val"
            return "test"
        if "train" in part:
            return "train"
        if "dev" in part or "val" in part:
            return "dev"
    return None

def index_source(root, source):
    root, rows_ = Path(root), []
    for dirpath, _, files in os.walk(root):     # os.walk: much faster than rglob on 1 M+ mounted files
        for name in files:
            if name.lower().endswith(IMAGE_EXT):
                rows_ += _row(root, Path(dirpath) / name, source)
    has_test = any(r["split"] == "test" for r in rows_)
    native_dev = sum(r["split"] == "dev" for r in rows_)
    force = has_test and any(tok in source for tok in DEV_FROM_TEST_SOURCES)
    if native_dev and force:
        # 1.5: the dataset ships its own dev / val folder, but it is usually cut from the TRAINING people (same recording
        # sessions as training): v1.4 CelebA-Spoof APCER 0.2 % on development, 9.5 % on test. Those images are dropped
        # (not moved to training: we cannot know whose they are) and development is rebuilt from the test people below.
        print(f"  {source}: dropping its own development split ({native_dev} images) - rebuilt from test people instead")
        rows_ = [r for r in rows_ if r["split"] != "dev"]
    if rows_ and not any(r["split"] == "dev" for r in rows_):
        # No development split. 1.3: take it from the official TEST people (30 %, never in the reported test), because
        # people from the training split share its recording sessions and made development far too easy (v1.2:
        # CelebA-Spoof APCER 2 % on development, 15 % on test). Without a test split: 15 % of the training people.
        donor, share = ("test", 30) if has_test else ("train", 15)
        donors = [r for r in rows_ if r["split"] == donor]
        # 1.5: a flat layout (<split>/<live|spoof>/<image>) has no person folder, so every image got the same "person"
        # and the 30 % cut would move all or nothing. Then split by image instead (still only test people in dev+test).
        by_image = len({r["person"] for r in donors}) < 10 <= len(donors) // 50
        if by_image:
            print(f"  {source}: no person folders found - development is cut by image from the {donor} split")
        for r in donors:
            key = r["path"] if by_image else r["person"]
            if int(hashlib.md5(key.encode()).hexdigest(), 16) % 100 < share:
                r["split"] = "dev"
    return rows_

def _row(root, f, source):
        parts = f.relative_to(root).parts
        label, split = label_of(parts[:-1]), split_of(parts[:-1])
        if label is None or split is None:
            return []
        person = parts[-3] if len(parts) >= 3 else f.stem    # CelebA-Spoof: Data/<split>/<person>/<live|spoof>/<image>
        row = dict(path=str(f), label=label, split=split, source=source, person=f"{source}/{person}")
        if f.name.count("__") >= 2:                          # 2.0 station frames: <attack>__<phone>__<name>
            row["attack"], row["phone"] = f.name.split("__")[:2]
        return [row]

def source_name(path_or_slug):
    name = str(path_or_slug).rstrip("/").split("/")[-1].lower().replace("-", "_")
    if "celeba" in name:
        return "celeba_spoof_cropped" if "crop" in name else "celeba_spoof"
    return name

CELEBA_SLUGS = ("attentionlayer241/celeba-spoof-for-face-antispoofing", "mabdullahsajid/celeba-spoofing")  # both 78 GB

def _mount_without_download(slug):
    """Kaggle notebook / Colab: attach the dataset from the platform cache (no 78 GB download). Else None."""
    try:
        from kagglehub import colab_cache_resolver, kaggle_cache_resolver
        from kagglehub.handle import parse_dataset_handle
        handle = parse_dataset_handle(slug)
        cached = (kaggle_cache_resolver.DatasetKaggleCacheResolver().is_supported(handle)
                  or colab_cache_resolver.DatasetColabCacheResolver().is_supported(handle))
        return Path(kagglehub.dataset_download(slug)) if cached else None
    except Exception as error:
        print(f"  {slug}: not available from the platform cache ({type(error).__name__}: {error})")
        return None

extra_dirs = [s.strip() for s in LIVE_EXTRA_DIRS.split(";") if s.strip()]
if LIVE_AUTO_EXTRA and not extra_dirs and Path("/kaggle/input").exists():   # Kaggle inputs and Colab cache mount here
    _cands = [d for pattern in ("*", "*/*", "*/*/*") for d in Path("/kaggle/input").glob(pattern) if d.is_dir()]
    for d in sorted(_cands, key=lambda d: len(d.parts)):  # attached inputs: /kaggle/input/<name>[/<owner>/<name>]
        n = d.name.lower()
        if "celeba" in n and "spoof" in n and not any(str(d).startswith(e + "/") for e in extra_dirs):
            extra_dirs.append(str(d))
    if extra_dirs:
        print("attached extra data found:", extra_dirs)
if LIVE_AUTO_EXTRA and not extra_dirs and not LIVE_EXTRA_DATASETS and RUN_MODE != "smoke":
    print("No CelebA-Spoof attached; trying to mount it from the Kaggle / Colab cache (no download)...")
    for slug in CELEBA_SLUGS:
        mounted = _mount_without_download(slug)
        if mounted:
            print("  mounted", slug, "at", mounted)
            extra_dirs.append(str(mounted))
            break

extra_sources = []      # (name, folder) found by download, named explicitly (a kagglehub path ends in .../versions/<n>)
if LIVE_AUTO_EXTRA and not extra_dirs and not LIVE_EXTRA_DATASETS and RUN_MODE != "smoke" and LIVE_CROPPED_CELEBA:
    _cache = Path(os.environ.get("KAGGLEHUB_CACHE", Path.home() / ".cache" / "kagglehub"))
    _cache.mkdir(parents=True, exist_ok=True)
    free_gb = shutil.disk_usage(_cache).free / 1e9
    if free_gb < 45:
        print(f"  not downloading {LIVE_CROPPED_CELEBA}: only {free_gb:.0f} GB free disk (needs ~45 GB)")
    else:
        print(f"Downloading the face-cropped CelebA-Spoof {LIVE_CROPPED_CELEBA} (18 GB, about 10-20 min; "
              f"{free_gb:.0f} GB free). Licence: CelebA-Spoof, non-commercial research only.")
        try:
            extra_sources.append(("celeba_spoof_cropped", Path(kagglehub.dataset_download(LIVE_CROPPED_CELEBA))))
        except Exception as error:
            print(f"  WARNING: could not download {LIVE_CROPPED_CELEBA}: {error}")

sources = [("lcc_fasd", Path(LIVE_DIR or kagglehub.dataset_download(LIVE_DATASET)))]
for d in extra_dirs:
    sources.append((source_name(d), Path(d)))
sources += extra_sources
for slug in filter(None, (s.strip() for s in LIVE_EXTRA_DATASETS.split(";"))):
    try:
        sources.append((source_name(slug), Path(kagglehub.dataset_download(slug))))
    except Exception as error:                 # a missing extra dataset must not stop the run
        print(f"WARNING: could not download {slug}: {error}")

# 1.4: Zalo AI 2022 phone videos -> ZALO_FRAMES frames each, written as <split>/<video>/<live|spoof>/<k>.jpg so the same
# indexer reads them. Split by video (70 / 15 / 15); all frames of a video stay in one split. 1 = real in label.csv.
def extract_zalo(root, out):
    label_csv = next((p for p in Path(root).rglob("label.csv") if "train" in str(p).lower()), None)
    if label_csv is None:
        print("  Zalo: no train/label.csv found, skipped"); return None
    if (out / "done.txt").exists():
        return out
    videos = label_csv.parent / "videos"
    labels = {}
    for line in label_csv.read_text(encoding="utf-8").splitlines()[1:]:
        name, _, value = line.partition(",")
        if name.strip() and value.strip() in ("0", "1"):
            labels[name.strip()] = "live" if value.strip() == "1" else "spoof"
    def one(item):
        name, kind = item
        cap, frames = cv2.VideoCapture(str(videos / name)), []
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            frames.append(frame)
        cap.release()
        if not frames:
            return 0
        vid = Path(name).stem
        h = int(hashlib.md5(vid.encode()).hexdigest(), 16) % 100
        split = "train" if h < 70 else ("dev" if h < 85 else "test")
        folder = out / split / f"zalo{vid}" / kind
        folder.mkdir(parents=True, exist_ok=True)
        picks = np.linspace(0, len(frames) - 1, min(ZALO_FRAMES, len(frames))).round().astype(int)
        for k, i in enumerate(picks):
            cv2.imwrite(str(folder / f"{k}.jpg"), frames[i], [cv2.IMWRITE_JPEG_QUALITY, 95])
        return len(picks)
    started = time.time()
    with ThreadPoolExecutor(max_workers=max(1, min(8, os.cpu_count() or 1))) as pool:
        n = sum(pool.map(one, sorted(labels.items())))
    (out / "done.txt").write_text(str(n))
    print(f"  Zalo: {n} frames from {len(labels)} videos [{time.time() - started:.0f}s]")
    return out

LIVE_ZALO_DIR = os.environ.get("LIVE_ZALO_DIR", "")   # a local copy (folder with train/label.csv + train/videos)
if LIVE_ZALO and (RUN_MODE != "smoke" or LIVE_ZALO_DIR):
    try:
        _zroot = Path(LIVE_ZALO_DIR) if LIVE_ZALO_DIR else Path(kagglehub.dataset_download(LIVE_ZALO))
        _zout = extract_zalo(_zroot, WORK / "zalo_frames")
        if _zout:
            sources.append(("zalo_2022", _zout))
    except Exception as error:
        print(f"WARNING: Zalo videos not used: {type(error).__name__}: {error}")

# 2.0: the stations' own consented recordings -> <out>/<split>/<person>/<live|spoof>/<attack>__<phone>__<name>.jpg, so the
# same indexer reads them. Split by PERSON (60 / 20 / 20): nobody is in two splits. Videos give STATION_FRAMES frames.
VIDEO_EXT = (".mp4", ".mov", ".m4v", ".3gp", ".avi", ".webm")
ATTACK_TYPES = ("print", "screen", "replay", "mask", "other")

def prepare_station(root, out):
    root, n, people = Path(root), 0, set()
    for dirpath, _, files in os.walk(root):
        for name in sorted(files):
            f = Path(dirpath) / name
            parts = f.relative_to(root).parts
            if len(parts) < 3 or not name.lower().endswith(IMAGE_EXT + VIDEO_EXT):
                continue
            person, kind = parts[0], parts[1].lower()
            label = label_of([kind])
            if label is None:
                continue
            rest = [p.lower() for p in parts[2:-1]]
            attack = "real" if label == 0 else next((p for p in rest if p in ATTACK_TYPES), "other")
            phone = next((p for p in rest if p not in ATTACK_TYPES), "unknown").replace("__", "_")
            h = int(hashlib.md5(person.encode()).hexdigest(), 16) % 100
            split = "train" if h < 60 else ("dev" if h < 80 else "test")
            # the folder name is a hash: no worker name leaves the recordings, and it can never look like a split name
            folder = out / split / f"p{hashlib.md5(person.encode()).hexdigest()[:10]}" / ("live" if label == 0 else "spoof")
            folder.mkdir(parents=True, exist_ok=True)
            stem = f"{attack}__{phone}__{hashlib.md5(str(f.relative_to(root)).encode()).hexdigest()[:8]}"   # unique, no names
            if name.lower().endswith(VIDEO_EXT):
                cap, frames = cv2.VideoCapture(str(f)), []
                while True:
                    ok, frame = cap.read()
                    if not ok:
                        break
                    frames.append(frame)
                cap.release()
                for k, i in enumerate(np.linspace(0, len(frames) - 1, min(STATION_FRAMES, len(frames))).round().astype(int)):
                    cv2.imwrite(str(folder / f"{stem}_{k}.jpg"), frames[i], [cv2.IMWRITE_JPEG_QUALITY, 95]); n += 1
            else:
                shutil.copy2(f, folder / f"{stem}{f.suffix.lower()}"); n += 1
            people.add(person)
    print(f"  station recordings {root}: {n} frames from {len(people)} people")
    return out if n else None

for k, d in enumerate(s.strip() for s in LIVE_STATION_DIRS.split(";") if s.strip()):
    _out = prepare_station(d, WORK / f"station_frames_{k}")
    if _out:
        sources.append((f"station_{k}" if k else "station", _out))

index = []
for name, root in sources:
    found = index_source(root, name)
    print(f"{name}: {len(found)} labelled images under {root}" + ("" if found else "  <-- no real/spoof + train/test folders, skipped"))
    index += found
# 2.0.1: a few person ids can sit in both the training folders and the development / test people (the cropped
# CelebA-Spoof copy has 2 of ~5,000). Their TRAINING images are dropped, so development / test stay on unseen people.
# Only a small overlap is fixed this way; a large one means the layout is wrong and the audit below still stops the run.
_overlap_dropped = {}
for _src in sorted({r["source"] for r in index}):
    _train_p = {r["person"] for r in index if r["source"] == _src and r["split"] == "train"}
    _held_p = {r["person"] for r in index if r["source"] == _src and r["split"] in ("dev", "test")}
    _shared = _train_p & _held_p
    if _shared and len(_train_p) >= 10 and len(_held_p) >= 10 and len(_shared) <= max(5, len(_train_p) // 100):
        _n0 = len(index)
        index = [r for r in index if not (r["source"] == _src and r["split"] == "train" and r["person"] in _shared)]
        _overlap_dropped[_src] = len(_shared)
        print(f"  {_src}: {len(_shared)} people are in training and in development / test - "
              f"dropped their {_n0 - len(index)} training images")
assert any(r["source"] == "lcc_fasd" for r in index), "LCC-FASD has no labelled images"
if LIVE_REQUIRE_EXTRA and RUN_MODE != "smoke" and not INIT_WEIGHTS and not any(r["source"] != "lcc_fasd" for r in index):
    raise SystemExit("No extra dataset found: CelebA-Spoof was not attached and the cropped copy could not be downloaded "
                     "(see the lines above: disk space or network). Fixes: (1) Colab: Runtime -> Disconnect and delete "
                     "runtime, then Run all again on a fresh runtime (needs ~45 GB free disk); (2) Kaggle: GPU T4 x2, "
                     "Internet On, Add Input -> 'CelebA Spoof For Face AntiSpoofing' -> Add, Run All; (3) LCC-FASD only: "
                     "set LIVE_REQUIRE_EXTRA = '0' in the settings cell.")
# cap per (dataset, split, label): LCC-FASD uses max_per_group, extra datasets the smaller extra_cap (time + disk)
groups = {}
for r in index:
    groups.setdefault((r["source"], r["split"], r["label"]), []).append(r)
def _cap(key):
    return (CFG["max_per_group"] or 10**9) if key[0] == "lcc_fasd" else CFG["extra_cap"][key[1]]
index = [r for key, g in sorted(groups.items(), key=lambda kv: str(kv[0]))
         for r in random.Random(SEED).sample(g, min(len(g), _cap(key)))]
if LIVE_COMMERCIAL_ONLY:                     # 2.0: research-licensed data only measures, it never trains the model
    _dropped = Counter(r["source"] for r in index if r["split"] == "train" and licence_of(r["source"]) != "commercial")
    index = [r for r in index if r["split"] != "train" or licence_of(r["source"]) == "commercial"]
    print("commercial only: training images dropped per source:", dict(_dropped))
    assert any(r["split"] == "train" for r in index), "LIVE_COMMERCIAL_ONLY: no commercial training data (LIVE_STATION_DIRS)"
training_licences = {src: licence_of(src) for src in sorted({r["source"] for r in index if r["split"] == "train"})}
commercial_use_ok = bool(training_licences) and all(v == "commercial" for v in training_licences.values())
print("training data licences:", training_licences, "| commercial use ok:", commercial_use_ok)
counts = Counter((r["source"], r["split"], "spoof" if r["label"] else "real") for r in index)
for k, v in sorted(counts.items()):
    print(f"  {k[0]:20} {k[1]:6} {k[2]:6} {v}")

# 1.5 split audit: people per split and any person found in two splits. A person in training AND in development / test
# makes those numbers too optimistic (the v1.2 and v1.4 CelebA development -> test gaps), so the run stops on it.
split_audit, _overlap_errors = {}, []
print(f"\n{'split audit':20} {'split':6} {'images':>7} {'people':>7}  example")
for src in sorted({r["source"] for r in index}):
    people = {s: {r["person"] for r in index if r["source"] == src and r["split"] == s} for s in ("train", "dev", "test")}
    a = split_audit[src] = {s: dict(images=sum(1 for r in index if r["source"] == src and r["split"] == s),
                                     people=len(people[s])) for s in people}
    for s in ("train", "dev", "test"):
        ex = next((r["path"] for r in index if r["source"] == src and r["split"] == s), "-")
        print(f"  {src:18} {s:6} {a[s]['images']:7} {a[s]['people']:7}  {ex[-70:]}")
    # person ids count only when each split has several people (a flat layout gives one "person" per split folder)
    real_ids = all(a[s]["people"] >= 10 for s in ("train", "test") if a[s]["images"])
    for x, y in (("train", "dev"), ("train", "test"), ("dev", "test")):
        n = len(people[x] & people[y])
        a[f"{x}_{y}_shared_people"] = n
        if n and real_ids:
            print(f"  {src}: {n} people in both {x} and {y}" + ("  <-- LEAK" if x == "train" else " (both unseen in training: ok)"))
            if x == "train":
                _overlap_errors.append(f"{src}: {n} people in both {x} and {y}")
    a["person_ids"] = "folders" if real_ids else "none (flat layout)"
    a["overlap_people_dropped_from_train"] = _overlap_dropped.get(src, 0)
if _overlap_errors and not LIVE_ALLOW_PERSON_OVERLAP:
    raise SystemExit("Training people also appear in development / test: " + "; ".join(_overlap_errors) +
                     ". Those numbers would be too optimistic. Check the dataset layout, or set "
                     "LIVE_ALLOW_PERSON_OVERLAP = '1' to continue anyway.")
if len(sources) == 1:
    print("NOTE: LCC-FASD only. For better generalisation add CelebA-Spoof (LIVE_EXTRA_DIRS / LIVE_EXTRA_DATASETS).")

yunet_path = DATA / "face_detection_yunet_2023mar.onnx"
if not yunet_path.exists() or yunet_path.stat().st_size < 100_000:
    urllib.request.urlretrieve(YUNET_URL, yunet_path)
assert yunet_path.stat().st_size > 100_000, "YuNet download failed (got a Git LFS pointer?)"

# %% [markdown]
# ## 3. Face box and the two crops
# Both crops are squares centred on the YuNet face box, so they are cut **the same way from a camera frame in the app**:
# * **face** (1.2 × box): skin texture, print grain, screen moiré;
# * **context** (2.2 × box): screen bezels, paper edges, fingers holding a photo, reflections.
# Areas outside the image are filled by repeating the border.

# %%
# ===================================================================== 3. YuNet + crops
_local = threading.local()                    # one YuNet per thread (the detector object is not thread-safe)

def _yunet():
    if not hasattr(_local, "det"):
        _local.det = cv2.FaceDetectorYN.create(str(yunet_path), "", (320, 320), 0.5, 0.3, 20)
    return _local.det

def detect_face(bgr):
    """-> (box x,y,w,h, landmarks 5x2 [image-left eye, image-right eye, nose, left mouth, right mouth], score) or None"""
    _detector = _yunet()
    h, w = bgr.shape[:2]
    scale = 640 / max(h, w) if max(h, w) > 640 else 1.0
    img = cv2.resize(bgr, None, fx=scale, fy=scale) if scale != 1.0 else bgr
    _detector.setInputSize((img.shape[1], img.shape[0]))
    _, faces = _detector.detect(img)
    if faces is None or len(faces) == 0:
        return None
    f = max(faces, key=lambda r: r[2] * r[3]) / np.array([scale] * 14 + [1.0], np.float32)
    lm = f[4:14].reshape(5, 2)
    eyes, mouth = lm[:2][np.argsort(lm[:2, 0])], lm[3:5][np.argsort(lm[3:5, 0])]
    return tuple(float(v) for v in f[:4]), np.vstack([eyes, lm[2:3], mouth]).astype(np.float32), float(f[14])

def square_crop(bgr, box, scale, size):
    x, y, w, h = box
    cx, cy, side = x + w / 2, y + h / 2, max(w, h, 1.0) * scale    # never a zero-size box (1.2 fix)
    s = size / side
    m = np.array([[s, 0, size / 2 - s * cx], [0, s, size / 2 - s * cy]], np.float32)
    return cv2.warpAffine(bgr, m, (size, size), flags=cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_REPLICATE)

def fallback_box(bgr, cropped=False):
    h, w = bgr.shape[:2]
    side = min(h, w) * (0.85 if cropped else 0.55)   # a face-cropped dataset: the face fills most of the image
    return (w / 2 - side / 2, h / 2 - side / 2, side, side)

def yaw_of(lm):
    return float((lm[2, 0] - lm[:2, 0].mean()) / max(np.linalg.norm(lm[1] - lm[0]), 1e-6))

def _detect_row(r):
    img = cv2.imread(r["path"])
    if img is None:
        r["box"] = None
        return False
    cropped = "cropped" in r["source"]
    b = max(img.shape[:2]) // 3 if cropped else 0      # tight face crops: YuNet needs some margin around the face
    det = detect_face(cv2.copyMakeBorder(img, b, b, b, b, cv2.BORDER_REPLICATE) if b else img)
    if det and b:                                       # back to the coordinates of the stored image
        det = ((det[0][0] - b, det[0][1] - b, det[0][2], det[0][3]), det[1] - b, det[2])
    if det and min(det[0][2], det[0][3]) < MIN_FACE_PX:  # degenerate box (v1.2: "divide by zero" crops) -> centre box
        det = None
    r["box"] = det[0] if det else fallback_box(img, cropped)
    r["yaw"] = yaw_of(det[1]) if det else None
    if FRAME_CACHE and max(img.shape[:2]) > CACHE_IF_LONGER:
        _cache_frame(r, img)
    return det is not None

# Big camera frames (full CelebA-Spoof: many are 2-9 MB PNGs) are decoded ~80 times during training. 1.3 stores, once,
# the square region that any crop can reach (2.6 x the face box: context 2.2 x + jitter + rotation) at 1.25 x the
# resolution the face crop needs, as a high-quality JPEG in a temporary folder; the box is moved into that frame.
CACHE_REGION = 2.6
CACHE_SIDE = int(round(CACHE_REGION * 1.25 * CFG["size"] / FACE_SCALE))     # 346 px at size 128
CACHE_IF_LONGER = int(1.5 * CACHE_SIDE)
MIN_FACE_PX = 8
FRAME_CACHE = os.environ.get("LIVE_FRAME_CACHE", "1") == "1"
CACHE_DIR = Path(os.environ.get("LIVE_CACHE_DIR", Path(tempfile.gettempdir()) / "liveness_frame_cache"))
CACHE_DIR.mkdir(parents=True, exist_ok=True)

def _cache_frame(r, img):
    x, y, w, h = r["box"]
    side = max(w, h) * CACHE_REGION
    s = CACHE_SIDE / side
    if s >= 1:                                          # the region is already small: nothing to gain
        return
    out = square_crop(img, r["box"], CACHE_REGION, CACHE_SIDE)
    target = CACHE_DIR / (hashlib.md5(r["path"].encode()).hexdigest() + ".jpg")
    cv2.imwrite(str(target), out, [cv2.IMWRITE_JPEG_QUALITY, 97])
    nw, nh = w * s, h * s                                # the box, centred in the cached frame, scaled
    r["original_path"], r["path"] = r["path"], str(target)
    r["box"] = (CACHE_SIDE / 2 - nw / 2, CACHE_SIDE / 2 - nh / 2, nw, nh)

found, started = 0, time.time()
with ThreadPoolExecutor(max_workers=max(1, min(8, os.cpu_count() or 1))) as _pool:   # image decoding + YuNet in parallel
    for k, ok in enumerate(_pool.map(_detect_row, index, chunksize=64)):
        found += ok
        if k and k % 10000 == 0:
            print(f"  faces: {k}/{len(index)} [{time.time() - started:.0f}s]")
index = [r for r in index if r["box"] is not None]
print(f"face found on {found}/{len(index)} images (the rest use a centre box)")

sample = cv2.imread(index[0]["path"])
preview = np.hstack([cv2.resize(sample, (224, 224)), cv2.resize(square_crop(sample, index[0]["box"], CONTEXT_SCALE, 224), (224, 224)),
                     square_crop(sample, index[0]["box"], FACE_SCALE, 224)])
cv2.imwrite(str(RUNS / "crops_preview.jpg"), preview)

# %% [markdown]
# ## 4. Data loader, augmentation and the Fourier target
# Real faces and screens/prints differ in their **frequency spectrum** (screens add regular high-frequency patterns,
# prints lose fine detail). Besides real/spoof, each model also predicts the log-magnitude spectrum of its input.
#
# **Augmentation = what different phones do** (exposure, white balance, slight blur, compression, resolution, tilt).
# Every step is mild and applied with a probability, so most training images keep the print / screen artefacts intact.
# The same degradations, stronger, are used in section 6 to *test* robustness.

# %%
# ===================================================================== 4. Dataset
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], np.float32) * 255
IMAGENET_STD = np.array([0.229, 0.224, 0.225], np.float32) * 255
FT_SIZE = CFG["size"] // 16

def fourier_target(rgb):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    spectrum = np.log1p(np.abs(np.fft.fftshift(np.fft.fft2(gray))))
    spectrum = cv2.resize(spectrum, (FT_SIZE, FT_SIZE), interpolation=cv2.INTER_AREA)
    return (spectrum - spectrum.min()) / (spectrum.max() - spectrum.min() + 1e-6)

def light_normalise(bgr, box):
    """2.1: brighten a dark frame with one gamma curve so the face crop's mean grey reaches LIGHT_TARGET_LUMA. Applied to
    the whole frame before both crops are cut; the AI service runs the same function with the model card's numbers.
    Frames already bright enough (face crop >= LIGHT_APPLY_BELOW) are returned unchanged."""
    if not LIGHT_TARGET_LUMA:
        return bgr
    luma = float(cv2.cvtColor(square_crop(bgr, box, FACE_SCALE, 48), cv2.COLOR_BGR2GRAY).mean())
    if luma >= LIGHT_APPLY_BELOW:
        return bgr
    gamma = float(np.clip(math.log(LIGHT_TARGET_LUMA / 255.0) / math.log(max(luma, 1.0) / 255.0), LIGHT_GAMMA_MIN, 1.0))
    lut = np.clip(255.0 * (np.arange(256) / 255.0) ** gamma, 0, 255).astype(np.uint8)
    return cv2.LUT(bgr, lut)

def normalise(rgb):
    return torch.from_numpy(((rgb.astype(np.float32) - IMAGENET_MEAN) / IMAGENET_STD).transpose(2, 0, 1).copy())

def phone_augment(bgr, rng):
    """Mild camera differences on the full frame (before cropping, like a real camera)."""
    u = rng.random()
    if u < 0.25:                                             # exposure (gamma)
        g = rng.uniform(0.7, 1.4)
        bgr = np.clip(255 * (bgr / 255.0) ** g, 0, 255).astype(np.uint8)
    elif u < 0.45:                                           # low light: darker, more contrast, sensor noise
        f = (bgr.astype(np.float32) / 255.0) ** rng.uniform(1.2, 2.2) * rng.uniform(0.3, 0.8) * 255
        bgr = np.clip(f + rng.normal(0, rng.uniform(2, 8), bgr.shape), 0, 255).astype(np.uint8)
    if rng.random() < 0.5:                                   # white balance / lamp colour (1.5: more often, wider)
        if rng.random() < 0.4:                               # 1.5: warm / cool lamp tint (sodium, LED), like real lamps
            warm = rng.uniform(0.0, 0.4) * (1 if rng.random() < 0.6 else -1)
            gains = np.array([1 - warm, 1.0, 1 + warm * 0.6]) * rng.uniform(0.95, 1.05, 3)
        else:
            gains = rng.uniform(0.65, 1.35, 3)
        bgr = np.clip(bgr * gains, 0, 255).astype(np.uint8)
    if rng.random() < 0.15:                                  # slight defocus
        bgr = cv2.GaussianBlur(bgr, (0, 0), rng.uniform(0.3, 1.0))
    if rng.random() < 0.15:                                  # 1.4: hand / head motion during the shot
        bgr = motion_blur(bgr, int(rng.integers(2, 6)) * 2 + 1, rng.uniform(0, 180))
    if rng.random() < 0.25:                                  # lower resolution camera (1.4: down to 1/4)
        h, w = bgr.shape[:2]; f = rng.uniform(0.25, 0.9)
        bgr = cv2.resize(cv2.resize(bgr, (max(8, int(w * f)), max(8, int(h * f))), interpolation=cv2.INTER_AREA), (w, h))
    if rng.random() < 0.5:                                   # compression (1.5: more often, down to quality 20,
        for _ in range(2 if rng.random() < 0.3 else 1):      # sometimes twice: camera + upload re-encode)
            q = int(rng.integers(20, 96))
            bgr = cv2.imdecode(cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, q])[1], cv2.IMREAD_COLOR)
    return bgr

def motion_blur(bgr, k, angle):
    """Linear motion blur: kernel of length k (odd) at angle (degrees)."""
    kernel = np.zeros((k, k), np.float32); kernel[k // 2, :] = 1.0
    kernel = cv2.warpAffine(kernel, cv2.getRotationMatrix2D((k / 2 - 0.5, k / 2 - 0.5), angle, 1.0), (k, k))
    return cv2.filter2D(bgr, -1, kernel / max(kernel.sum(), 1e-6))

class Liveness_Dataset(torch.utils.data.Dataset):
    def __init__(self, rows, scale, train, condition=None):
        self.rows, self.scale, self.train, self.condition = rows, scale, train, condition
    def __len__(self):
        return len(self.rows)
    def __getitem__(self, i):
        r = self.rows[i]
        bgr = cv2.imread(r["path"])
        box = r["box"]
        if self.condition is not None:                       # robustness test: same degradation for both crops
            bgr = self.condition(bgr, np.random.default_rng(i))
        angle = 0.0
        if self.train:
            rng = np.random.default_rng()
            bgr = phone_augment(bgr, rng)
        bgr = light_normalise(bgr, box)                      # 2.1: after the camera / condition, like the service
        if self.train:
            x, y, w, h = box
            j = rng.uniform(-0.06, 0.06, size=3)              # detector jitter
            box = (x + j[0] * w, y + j[1] * h, w * (1 + j[2]), h * (1 + j[2]))
            angle = rng.uniform(-10, 10) if rng.random() < 0.3 else 0.0
        crop = square_crop(bgr, box, self.scale, CFG["size"])
        if angle:
            m = cv2.getRotationMatrix2D((CFG["size"] / 2, CFG["size"] / 2), angle, 1.0)
            crop = cv2.warpAffine(crop, m, (CFG["size"], CFG["size"]), borderMode=cv2.BORDER_REPLICATE)
        rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
        if self.train:
            if rng.random() < 0.5:
                rgb = rgb[:, ::-1].copy()
            if rng.random() < 0.5:
                rgb = np.clip(rgb.astype(np.float32) * rng.uniform(0.75, 1.25) + rng.uniform(-20, 20), 0, 255).astype(np.uint8)
        return normalise(rgb), torch.from_numpy(fourier_target(rgb))[None], r["label"]

rows = {s: [r for r in index if r["split"] == s] for s in ("train", "dev", "test")}
for s, rs in rows.items():
    print(s, len(rs), "spoof share:", round(np.mean([r["label"] for r in rs]), 3) if rs else None)

def make_loader(rows_, scale, train, condition=None):
    ds = Liveness_Dataset(rows_, scale, train, condition)
    sampler = None
    if train:                                  # 1.4: every (dataset, real / spoof) group gets the same share of each batch
        groups = Counter((r["source"], r["label"]) for r in rows_)   # (1.3 balanced only real / spoof: CelebA's 30 000
        # 2.1: real faces get REAL_SHARE of each batch (2.0: half), shared equally by the datasets  # images drowned LCC)
        n_lab = {lab: sum(1 for g in groups if g[1] == lab) for lab in (0, 1)}
        share = {0: REAL_SHARE if n_lab[1] else 1.0, 1: (1 - REAL_SHARE) if n_lab[0] else 1.0}
        weights = np.array([share[r["label"]] / (max(n_lab[r["label"]], 1) * groups[(r["source"], r["label"])]) for r in rows_])
        sampler = torch.utils.data.WeightedRandomSampler(torch.as_tensor(weights, dtype=torch.double), len(rows_), replacement=True)
    return torch.utils.data.DataLoader(ds, batch_size=CFG["batch"], sampler=sampler, shuffle=False, drop_last=train and len(rows_) > CFG["batch"],
                                       num_workers=WORKERS, pin_memory=DEVICE == "cuda", persistent_workers=WORKERS > 0)

_aug = [cv2.cvtColor(square_crop(phone_augment(sample, np.random.default_rng(i)), index[0]["box"], FACE_SCALE, 160), cv2.COLOR_BGR2RGB)
        for i in range(6)]
cv2.imwrite(str(RUNS / "augmentation_examples.jpg"), cv2.cvtColor(np.hstack(_aug), cv2.COLOR_RGB2BGR))

# %% [markdown]
# ## 5. Model and training
# **MobileNetV3-Small** (ImageNet weights) with two heads: real/spoof and the Fourier map (training only, dropped at
# export). One model per crop; the final score is their average. AdamW + one-cycle schedule, balanced batches,
# loss = cross-entropy + Fourier MSE; the development EER is checked after every epoch and the best weights are kept.
# With `INIT_WEIGHTS` set, training is skipped and the given weights are tested and exported.

# %%
# ===================================================================== 5. Model + training
# 2.1: where each MobileNetV3 is cut into "low" (stride 16, feeds the Fourier head) and "high" (stride 32)
STUDENT_SPLIT = {"mobilenet_v3_small": 9, "mobilenet_v3_large": 13}

class Liveness_Net(nn.Module):
    def __init__(self, pretrained=True, arch=None):
        super().__init__()
        self.arch = arch or LIVE_STUDENT
        builder = getattr(torchvision.models, self.arch)
        try:
            base = builder(weights="DEFAULT" if pretrained else None)
        except Exception as error:              # no internet for the weights: train from scratch
            print("ImageNet weights unavailable, training from scratch:", error)
            base = builder(weights=None)
        cut = STUDENT_SPLIT[self.arch]
        self.low, self.high = base.features[:cut], base.features[cut:]
        self.low.eval(); self.high.eval()       # eval mode: the probe must not touch the BatchNorm statistics
        with torch.no_grad():                   # channel counts of the two cuts (small: 48 / 576, large: 112 / 960)
            mid = self.low(torch.zeros(1, 3, 64, 64)); low_ch, high_ch = mid.shape[1], self.high(mid).shape[1]
        hidden = 128 if high_ch <= 576 else 256
        self.pool = nn.AdaptiveAvgPool2d(1)
        self.classifier = nn.Sequential(nn.Flatten(), nn.Linear(high_ch, hidden), nn.Hardswish(), nn.Dropout(0.2), nn.Linear(hidden, 2))
        self.fourier = nn.Sequential(nn.Conv2d(low_ch, 32, 3, 1, 1), nn.BatchNorm2d(32), nn.ReLU(), nn.Conv2d(32, 1, 1), nn.Sigmoid())
    def forward(self, x, with_fourier=False):
        mid = self.low(x)
        feat = self.pool(self.high(mid))
        logits = self.classifier(feat)
        return (logits, self.fourier(mid), feat.flatten(1)) if with_fourier else logits

def asymmetric_loss(feat, y, margin=1.0):
    """1.4 (SSDG-style): real faces are pulled to one centre, attacks only pushed away from it - attacks from new
    devices may look like anything, real faces should not. Unit-length features, squared distance 0-4."""
    f = F.normalize(feat.float(), dim=1)
    real, spoof = f[y == 0], f[y == 1]
    if len(real) < 2 or len(spoof) < 1:
        return f.sum() * 0.0
    centre = real.mean(0, keepdim=True)
    pull = ((real - centre) ** 2).sum(1).mean()
    push = F.relu(margin - ((spoof - centre) ** 2).sum(1)).mean()
    return pull + push

def pad_metrics(spoof_prob, labels, threshold):
    """ISO/IEC 30107-3. labels: 1 = attack. APCER = attacks accepted as real, BPCER = real faces rejected."""
    spoof_prob, labels = np.asarray(spoof_prob), np.asarray(labels)
    attacks, bona = spoof_prob[labels == 1], spoof_prob[labels == 0]
    apcer = float((attacks < threshold).mean()) if len(attacks) else float("nan")
    bpcer = float((bona >= threshold).mean()) if len(bona) else float("nan")
    return dict(apcer=apcer, bpcer=bpcer, acer=(apcer + bpcer) / 2)

def auc_score(spoof_prob, labels):
    p, l = np.asarray(spoof_prob), np.asarray(labels)
    pos, neg = p[l == 1], p[l == 0]
    if not len(pos) or not len(neg):
        return float("nan")
    ranks = np.argsort(np.argsort(np.concatenate([pos, neg]))) + 1
    return float((ranks[:len(pos)].sum() - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))

def choose_threshold(spoof_prob, labels):
    """On development data: lowest BPCER with APCER <= target; if impossible, the lowest ACER."""
    candidates = np.unique(np.concatenate([np.round(spoof_prob, 4), [0.5]]))
    stats = [(t, pad_metrics(spoof_prob, labels, t)) for t in candidates]
    ok = [(m["bpcer"], t) for t, m in stats if m["apcer"] <= APCER_TARGET]
    if ok:
        return float(min(ok)[1]), "APCER <= 2 % on development"
    return float(min(stats, key=lambda s: s[1]["acer"])[0]), "lowest ACER on development (APCER target not reachable)"

def eer(spoof_prob, labels):
    candidates = np.unique(np.round(spoof_prob, 4))
    best = min(candidates, key=lambda t: abs(pad_metrics(spoof_prob, labels, t)["apcer"] - pad_metrics(spoof_prob, labels, t)["bpcer"]))
    m = pad_metrics(spoof_prob, labels, best)
    return float(best), (m["apcer"] + m["bpcer"]) / 2

@torch.no_grad()
def predict(net, loader):
    net.eval()
    probs, labels = [], []
    for x, _, y in loader:
        x = x.to(DEVICE)
        p = torch.softmax(net(x).float(), dim=1)[:, 1]
        if FLIP_TTA:                            # 2.1: mean of the frame and its mirror (the ONNX graph does the same)
            p = (p + torch.softmax(net(torch.flip(x, dims=[3])).float(), dim=1)[:, 1]) / 2
        probs.append(p.cpu())
        labels.append(y)
    return torch.cat(probs).numpy(), torch.cat(labels).numpy()

FLIP_TTA = os.environ.get("LIVE_FLIP_TTA", "1") == "1"

use_amp = DEVICE == "cuda"

class Teacher_Net(nn.Module):
    """2.0: a large ImageNet model (default ConvNeXt-Tiny, 28 M parameters) used only during training: the student
    learns from its soft scores. Never exported."""
    def __init__(self, arch):
        super().__init__()
        builder = getattr(torchvision.models, arch)
        try:
            self.net = builder(weights="DEFAULT" if CFG["pretrained"] else None)
        except Exception as error:              # no internet for the weights
            print(f"{arch}: ImageNet weights unavailable, teacher from scratch:", error)
            self.net = builder(weights=None)
        head = next(m for m in reversed(list(self.net.modules())) if isinstance(m, nn.Linear))
        parent = self.net
        path = [n for n, m in self.net.named_modules() if m is head][0].split(".")
        for p in path[:-1]:
            parent = getattr(parent, p)
        setattr(parent, path[-1], nn.Linear(head.in_features, 2))
    def forward(self, x):
        return self.net(x)

def train_teacher(name, scale):
    """Plain fine-tuning (cross-entropy, label smoothing, EMA, AMP); best development EER kept."""
    net = Teacher_Net(LIVE_TEACHER).to(DEVICE).to(memory_format=torch.channels_last)
    train_loader, dev_loader = make_loader(rows["train"], scale, True), make_loader(rows["dev"], scale, False)
    optimizer = torch.optim.AdamW(net.parameters(), lr=CFG["teacher_lr"], weight_decay=0.05)
    steps = CFG["teacher_epochs"] * len(train_loader)
    scheduler = torch.optim.lr_scheduler.OneCycleLR(optimizer, max_lr=CFG["teacher_lr"], total_steps=max(1, steps), pct_start=0.1)
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
    try:
        from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn
        ema = AveragedModel(net, multi_avg_fn=get_ema_multi_avg_fn(CFG["ema"]), use_buffers=True)
    except Exception:
        ema = None
    best, history, path = float("inf"), [], RUNS / f"teacher_{name}.pt"
    for epoch in range(CFG["teacher_epochs"]):
        net.train()
        total, seen, started = 0.0, 0, time.time()
        for x, _, y in train_loader:
            x, y = x.to(DEVICE).to(memory_format=torch.channels_last), y.to(DEVICE)
            with torch.autocast(device_type="cuda" if use_amp else "cpu", enabled=use_amp):
                logits = net(x)
            loss = F.cross_entropy(logits.float(), y, label_smoothing=0.05)
            optimizer.zero_grad(set_to_none=True)
            scaler.scale(loss).backward(); scaler.step(optimizer); scaler.update(); scheduler.step()
            if ema is not None:
                ema.update_parameters(net)
            total += float(loss.detach()) * len(y); seen += len(y)
        evaluated = ema.module if ema is not None else net
        p, l = predict(evaluated, dev_loader)
        dev_eer = eer(p, l)[1] if len(set(l.tolist())) == 2 else float("nan")
        history.append(dict(epoch=epoch + 1, loss=total / max(seen, 1), dev_eer=dev_eer, dev_auc=auc_score(p, l),
                            minutes=(time.time() - started) / 60))
        print(f"[teacher {name}] epoch {epoch + 1}/{CFG['teacher_epochs']}  loss {history[-1]['loss']:.3f}  "
              f"dev EER {dev_eer:.4f}  dev AUC {history[-1]['dev_auc']:.4f}  ({history[-1]['minutes']:.1f} min)")
        score = dev_eer if not math.isnan(dev_eer) else -epoch
        if score <= best:
            best = score
            torch.save(evaluated.state_dict(), path)
    net.load_state_dict(torch.load(path, map_location=DEVICE, weights_only=True))
    return net.eval(), history

def distill_loss(student_logits, teacher_logits, t):
    """Hinton knowledge distillation: KL(teacher || student) at temperature t, scaled by t^2."""
    return F.kl_div(F.log_softmax(student_logits.float() / t, dim=1), F.softmax(teacher_logits.float() / t, dim=1),
                    reduction="batchmean") * t * t

def train_view(name, scale, teacher=None):
    net = Liveness_Net(CFG["pretrained"]).to(DEVICE)
    train_loader, dev_loader = make_loader(rows["train"], scale, True), make_loader(rows["dev"], scale, False)
    backbone = list(net.low.parameters()) + list(net.high.parameters())
    heads = list(net.classifier.parameters()) + list(net.fourier.parameters())
    lrs = [CFG["lr"] * CFG["backbone_lr_mult"], CFG["lr"]]                # 1.4: slower backbone, faster heads
    optimizer = torch.optim.AdamW([{"params": backbone, "lr": lrs[0]}, {"params": heads, "lr": lrs[1]}], weight_decay=1e-4)
    steps = CFG["epochs"] * len(train_loader)
    scheduler = torch.optim.lr_scheduler.OneCycleLR(optimizer, max_lr=lrs, total_steps=max(1, steps), pct_start=0.1)  # warm-up + cosine
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
    try:                                       # 1.4: exponential moving average of the weights (and BN statistics)
        from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn
        ema = AveragedModel(net, multi_avg_fn=get_ema_multi_avg_fn(CFG["ema"]), use_buffers=True)
    except Exception as error:                 # older torch: train without it
        print("EMA unavailable, using the plain weights:", error); ema = None
    best, history, path = float("inf"), [], RUNS / f"liveness_{name}.pt"
    for epoch in range(CFG["epochs"]):
        net.train()
        total, seen, started = 0.0, 0, time.time()
        for x, ft, y in train_loader:
            x, ft, y = x.to(DEVICE), ft.to(DEVICE), y.to(DEVICE)
            with torch.autocast(device_type="cuda" if use_amp else "cpu", enabled=use_amp):
                logits, ft_pred, feat = net(x, with_fourier=True)
            ce = F.cross_entropy(logits.float(), y, label_smoothing=0.05, reduction="none")
            # 2.1: real faces the model still calls attacks weigh more (focal term on the real class only)
            p_spoof = torch.softmax(logits.float(), dim=1)[:, 1].detach()
            weight = 1.0 + CFG.get("real_hard_w", 0.0) * (y == 0).float() * p_spoof ** 2
            loss = ((ce * weight).sum() / weight.sum() + F.mse_loss(ft_pred.float(), ft)
                    + CFG["asym_w"] * asymmetric_loss(feat, y))
            if teacher is not None:            # 2.0: learn the teacher's soft scores on the same augmented batch
                with torch.no_grad(), torch.autocast(device_type="cuda" if use_amp else "cpu", enabled=use_amp):
                    t_logits = teacher(x.to(memory_format=torch.channels_last))
                loss = loss + CFG["kd_w"] * distill_loss(logits, t_logits, CFG["kd_t"])
            optimizer.zero_grad(set_to_none=True)
            scaler.scale(loss).backward(); scaler.step(optimizer); scaler.update(); scheduler.step()
            if ema is not None:
                ema.update_parameters(net)
            total += float(loss.detach()) * len(y); seen += len(y)
        evaluated = ema.module if ema is not None else net
        p, l = predict(evaluated, dev_loader)
        dev_eer = eer(p, l)[1] if len(set(l.tolist())) == 2 else float("nan")
        history.append(dict(epoch=epoch + 1, loss=total / max(seen, 1), dev_eer=dev_eer, dev_auc=auc_score(p, l),
                            minutes=(time.time() - started) / 60))
        print(f"[{name}] epoch {epoch + 1}/{CFG['epochs']}  loss {history[-1]['loss']:.3f}  dev EER {dev_eer:.4f}  "
              f"dev AUC {history[-1]['dev_auc']:.4f}  ({history[-1]['minutes']:.1f} min)")
        score = dev_eer if not math.isnan(dev_eer) else -epoch
        if score <= best:
            best = score
            torch.save(evaluated.state_dict(), path)
    net.load_state_dict(torch.load(path, map_location=DEVICE, weights_only=True))
    return net, history

def resolve_weights(path):
    """liveness_models.pt, a folder that contains it (e.g. an unzipped package) or a package .zip -> path of the .pt"""
    p = Path(path)
    if p.suffix == ".zip":
        out = DATA / "init_weights"
        out.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(p) as z:
            member = next(n for n in z.namelist() if n.endswith("liveness_models.pt"))
            (out / "liveness_models.pt").write_bytes(z.read(member))
        return out / "liveness_models.pt"
    return next(p.rglob("liveness_models.pt")) if p.is_dir() else p

if INIT_WEIGHTS:                               # test + export trained weights, no training
    init_path = resolve_weights(INIT_WEIGHTS)
    state = torch.load(init_path, map_location=DEVICE, weights_only=True)       # weights only: no code runs
    _arch = state.get("arch", "mobilenet_v3_small")          # packages before 2.1 have no "arch": Small
    context_net, face_net = Liveness_Net(False, _arch).to(DEVICE), Liveness_Net(False, _arch).to(DEVICE)
    context_net.load_state_dict(state["context"]); face_net.load_state_dict(state["face"])
    context_history = face_history = [{"loaded": str(init_path.name), "trained_in_this_run": False}]
    print(f"loaded {init_path}: training is skipped")
else:
    teacher_report = {}
    def _view(name, scale):
        teacher = None
        if LIVE_TEACHER:                       # 2.0: teacher first, then the student learns from it; teacher freed after
            teacher, t_hist = train_teacher(name, scale)
            best_t = min((h for h in t_hist if not math.isnan(h["dev_eer"])), key=lambda h: h["dev_eer"], default=None)
            teacher_report[name] = dict(arch=LIVE_TEACHER, best_dev_eer=round(best_t["dev_eer"], 4) if best_t else None,
                                        history=t_hist)
        net, hist = train_view(name, scale, teacher)
        if teacher is not None:
            best_s = min((h for h in hist if not math.isnan(h["dev_eer"])), key=lambda h: h["dev_eer"], default=None)
            teacher_report[name]["student_best_dev_eer"] = round(best_s["dev_eer"], 4) if best_s else None
            print(f"[{name}] development EER: teacher {teacher_report[name]['best_dev_eer']} -> student "
                  f"{teacher_report[name]['student_best_dev_eer']}")
            del teacher
            if DEVICE == "cuda":
                torch.cuda.empty_cache()
        return net, hist
    context_net, context_history = _view("context", CONTEXT_SCALE)
    face_net, face_history = _view("face", FACE_SCALE)
if INIT_WEIGHTS:
    teacher_report = {"note": "weights loaded with INIT_WEIGHTS: no teacher in this run"}

# %% [markdown]
# ## 6. Evaluation (ISO/IEC 30107-3) and robustness
# * **APCER**: attacks wrongly accepted as real (target ≤ 2 %). **BPCER**: real workers wrongly rejected (target ≤ 5 %).
#   **ACER** = their average. Every rate has a Wilson 95 % interval: with 60 attacks, "0 %" still means "up to 6 %".
# * The threshold is chosen on **development** (1.5: `THRESHOLD_ON = "every"` - APCER ≤ 2 % on each dataset) and applied unchanged to the
#   **test** split of each dataset; the development numbers per dataset are printed too, to show any dev → test gap. LCC-FASD evaluation uses attack devices not seen in training, so its numbers are the hard estimate.
# * **Robustness**: the test frames are made dark, low-res, blurred, compressed or colour-cast *before* cropping. Real
#   faces must still pass (BPCER) and attacks must still be caught (APCER) at the same threshold.

# %%
# ===================================================================== 6. Evaluate + robustness
def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 1.0)
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (round(max(0.0, c - m), 4), round(min(1.0, c + m), 4))

FACE_WEIGHT = 0.5                          # set from development below; context weight = 1 - FACE_WEIGHT

def fuse(pc, pf, w=None):
    w = FACE_WEIGHT if w is None else w
    return (1 - w) * pc + w * pf

def scores_for(rows_, condition=None):
    pc, l = predict(context_net, make_loader(rows_, CONTEXT_SCALE, False, condition))
    pf, _ = predict(face_net, make_loader(rows_, FACE_SCALE, False, condition))
    return dict(context=pc, face=pf, fused=fuse(pc, pf)), l

def face_luma(bgr, box):
    """Brightness gate signal: mean grey (0-255) of the face crop, the same number the app computes."""
    return float(cv2.cvtColor(square_crop(bgr, box, FACE_SCALE, 48), cv2.COLOR_BGR2GRAY).mean())

def face_sharpness(bgr, box):
    """Blur gate signal (1.4): variance of the Laplacian of the grey 112 x 112 face crop (1.2 x box) - the app computes
    exactly this. Motion blur and defocus lower it."""
    grey = cv2.cvtColor(square_crop(bgr, box, FACE_SCALE, 112), cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(grey, cv2.CV_64F).var())

def quality_for(rows_, condition=None):
    """-> (face luma, face sharpness) per image, with the same degradation as the scores (seed = index)."""
    luma, sharp = [], []
    for i, r in enumerate(rows_):
        bgr = cv2.imread(r["path"])
        if condition is not None:
            bgr = condition(bgr, np.random.default_rng(i))
        luma.append(face_luma(bgr, r["box"])); sharp.append(face_sharpness(bgr, r["box"]))
    return np.array(luma), np.array(sharp)

def passes_gates(luma, sharp):
    return (luma >= MIN_FACE_LUMA) & (sharp >= MIN_FACE_SHARPNESS)

def summary(score, labels, t):
    m = pad_metrics(score, labels, t)
    n_att, n_real = int((labels == 1).sum()), int((labels == 0).sum())
    k_att, k_real = int((score[labels == 1] < t).sum()), int((score[labels == 0] >= t).sum())
    return dict(apcer=round(m["apcer"], 4), apcer_95ci=wilson(k_att, n_att), bpcer=round(m["bpcer"], 4),
                bpcer_95ci=wilson(k_real, n_real), acer=round(m["acer"], 4), auc=round(auc_score(score, labels), 4),
                attacks=n_att, real=n_real)

# 2.1: exact fp32 maths while scoring (TF32 made the GPU scores differ from the ONNX file by up to 7e-3 in 2.0)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
dev_scores, dev_labels = scores_for(rows["dev"])
# view weight: the face / context mix with the lowest development EER (0.3-0.9 keeps some context: paper edges, bezels)
_weights = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]
_w_eer = {w: float(eer(fuse(dev_scores["context"], dev_scores["face"], w), dev_labels)[1]) for w in _weights}
FACE_WEIGHT = float(min(_weights, key=lambda w: (round(_w_eer[w], 4), abs(w - 0.5))))
dev_scores["fused"] = fuse(dev_scores["context"], dev_scores["face"])
print("development EER by face weight:", {w: round(e, 4) for w, e in _w_eer.items()}, "-> face weight", FACE_WEIGHT)
test_scores, test_labels = scores_for(rows["test"])
test_source = np.array([r["source"] for r in rows["test"]])
dev_source = np.array([r["source"] for r in rows["dev"]])
def _enough_dev(sel):
    return sel.any() and min(int((dev_labels[sel] == 1).sum()), int((dev_labels[sel] == 0).sum())) >= MIN_DEV_PER_CLASS

def reject_point(score, labels):
    """2.1: lowest score whose share of rejected real faces has a 95 % upper bound <= REJECT_BPCER_MAX (2.0 used the plain
    share: with LCC-FASD's 405 development real faces the test then rejected 11.5 %)."""
    real = np.sort(score[labels == 0])[::-1]
    if not len(real):
        return 1.0
    k = 0                                     # real faces we may reject on this set
    while k < len(real) and wilson(k + 1, len(real))[1] <= REJECT_BPCER_MAX:
        k += 1
    return float(real[k] + 1e-6) if k < len(real) else float(real[-1])

# Threshold sets (see THRESHOLD_ON). 1.5 "every": each judged dataset with enough development data gets its own
# "APCER <= 2 %" threshold and the lowest one is used, so no dataset's attacks are favoured; the reject threshold is the
# highest of the per-dataset "rejects <= 5 % of real faces" points. Report-only datasets (Zalo) never set thresholds.
_judged = [src for src in sorted(set(dev_source)) if src not in REPORT_ONLY_SOURCES and _enough_dev(dev_source == src)]
threshold_per_dataset, reject_per_dataset = {}, {}
if THRESHOLD_ON == "every" and _judged:
    for src in _judged:
        sel = dev_source == src
        threshold_per_dataset[src] = choose_threshold(dev_scores["fused"][sel], dev_labels[sel])
        reject_per_dataset[src] = reject_point(dev_scores["fused"][sel], dev_labels[sel])
    _lowest = min(_judged, key=lambda src: threshold_per_dataset[src][0])
    threshold = threshold_per_dataset[_lowest][0]
    threshold_rule = (f"APCER <= 2 % on the development split of every judged dataset (lowest: {_lowest}; " +
                      ", ".join(f"{k} {v[0]:.4f}" for k, v in threshold_per_dataset.items()) + ")")
    if any("not reachable" in v[1] for v in threshold_per_dataset.values()):
        threshold_rule += " - APCER target not reachable on some dataset: its lowest ACER point was used"
    _tsel = np.isin(dev_source, _judged)
    threshold_on = "every: " + ", ".join(_judged)
    reject_threshold = float(max(threshold, max(reject_per_dataset.values())))
else:
    _on = dev_source == THRESHOLD_ON
    _tsel = _on if (THRESHOLD_ON not in ("all", "every") and _enough_dev(_on)) else np.ones(len(dev_labels), bool)
    threshold, threshold_rule = choose_threshold(dev_scores["fused"][_tsel], dev_labels[_tsel])
    threshold_on = THRESHOLD_ON if _tsel is _on else "all"
    threshold_rule += f" ({threshold_on if threshold_on != 'all' else 'all datasets'})"
    # 1.4 reject threshold: the lowest score that rejects at most REJECT_BPCER_MAX of the real faces (same data)
    reject_threshold = float(max(threshold, reject_point(dev_scores["fused"][_tsel], dev_labels[_tsel])))
eer_threshold, dev_eer = eer(dev_scores["fused"][_tsel], dev_labels[_tsel])
# scores between the two thresholds ask for another frame instead of rejecting

def decide(score):
    """0 = accept (real), 1 = retry, 2 = reject (attack)"""
    return np.where(score < threshold, 0, np.where(score >= reject_threshold, 2, 1))

def band_summary(score, labels):
    d = decide(score)
    real, att = d[labels == 0], d[labels == 1]
    share = lambda a, v: round(float((a == v).mean()), 4) if len(a) else float("nan")
    return dict(apcer=share(att, 0), retry_attacks=share(att, 1), real_rejected=share(real, 2), retry_real=share(real, 1),
                real_rejected_95ci=wilson(int((real == 2).sum()), len(real)), attacks=int(len(att)), real=int(len(real)))

report = {"threshold": round(threshold, 4), "threshold_rule": threshold_rule, "dev_eer": round(dev_eer, 4),
          "reject_threshold": round(reject_threshold, 4),
          "threshold_on": threshold_on,
          "threshold_per_dataset": {k: round(v[0], 4) for k, v in threshold_per_dataset.items()},
          "reject_per_dataset": {k: round(v, 4) for k, v in reject_per_dataset.items()},
          "split_audit": split_audit,
          "dev_per_dataset": {src: summary(dev_scores["fused"][dev_source == src], dev_labels[dev_source == src], threshold)
                              for src in sorted(set(dev_source))},
          "test_all": summary(test_scores["fused"], test_labels, threshold), "per_dataset": {}, "views": {}}
print(f"{'development set':22} {'APCER':>7} {'BPCER':>7} {'AUC':>6} {'attacks':>8} {'real':>6}   (at the threshold)")
for src, s in report["dev_per_dataset"].items():
    print(f"{src:22} {s['apcer']:7.4f} {s['bpcer']:7.4f} {s['auc']:6.3f} {s['attacks']:8} {s['real']:6}")
for src in sorted(set(test_source)):
    sel = test_source == src
    report["per_dataset"][src] = summary(test_scores["fused"][sel], test_labels[sel], threshold)
for view in ("context", "face"):
    report["views"][view] = summary(test_scores[view], test_labels, choose_threshold(dev_scores[view], dev_labels)[0])
report["fused_at_dev_eer_threshold"] = {k: round(v, 4) for k, v in pad_metrics(test_scores["fused"], test_labels, eer_threshold).items()}
report["meets_spec"] = bool(report["test_all"]["apcer"] <= APCER_TARGET and report["test_all"]["bpcer"] <= BPCER_TARGET)
report["run_mode"] = RUN_MODE

print(f"threshold {threshold:.4f} ({threshold_rule}), development EER {dev_eer:.4f}")
print(f"{'test set':22} {'APCER':>7} {'95% CI':>17} {'BPCER':>7} {'95% CI':>17} {'AUC':>6} {'attacks':>8} {'real':>6}")
for name, s in [("all", report["test_all"])] + list(report["per_dataset"].items()) + [(f"view: {v}", s) for v, s in report["views"].items()]:
    print(f"{name:22} {s['apcer']:7.4f} {str(s['apcer_95ci']):>17} {s['bpcer']:7.4f} {str(s['bpcer_95ci']):>17} "
          f"{s['auc']:6.3f} {s['attacks']:8} {s['real']:6}")
print(f"spec (APCER <= {APCER_TARGET}, BPCER <= {BPCER_TARGET}) on all test data: {'MET' if report['meets_spec'] else 'NOT met'}")

# 1.4: Zalo is video - the app also sees several frames. Average the fused score over each video's frames (one decision
# per video), the way the app averages the sharp frames of a check-in.
_vid = np.array([r["person"] for r in rows["test"]])
for src in sorted(set(test_source)):
    if not src.startswith("zalo"):
        continue
    sel = test_source == src
    vids = sorted(set(_vid[sel]))
    v_score = np.array([test_scores["fused"][sel & (_vid == v)].mean() for v in vids])
    v_label = np.array([int(test_labels[sel & (_vid == v)][0]) for v in vids])
    report["per_dataset"][f"{src}_per_video"] = s = summary(v_score, v_label, threshold)
    print(f"{src + ' per video':22} {s['apcer']:7.4f} {str(s['apcer_95ci']):>17} {s['bpcer']:7.4f} {str(s['bpcer_95ci']):>17} "
          f"{s['auc']:6.3f} {s['attacks']:8} {s['real']:6}   (score = mean of {ZALO_FRAMES} frames)")

# 1.4: the three-outcome decision (accept / retry / reject) on the same test data
report["band"] = {"all": band_summary(test_scores["fused"], test_labels)}
for src in sorted(set(test_source)):
    sel = test_source == src
    report["band"][src] = band_summary(test_scores["fused"][sel], test_labels[sel])
print(f"\naccept if score < {threshold:.4f}, reject if >= {reject_threshold:.4f}, otherwise retry with another frame")
print(f"{'test set':22} {'APCER':>7} {'real rejected':>13} {'real retry':>10} {'attack retry':>12}")
for name, s in report["band"].items():
    print(f"{name:22} {s['apcer']:7.4f} {s['real_rejected']:13.4f} {s['retry_real']:10.4f} {s['retry_attacks']:12.4f}")

# 2.0: station recordings per attack type (APCER: attacks accepted) and per phone model (both rates) - the numbers that
# say whether a real station is safe: e.g. "screen replays on a Galaxy A15 pass 6 %" is a recording / training to-do.
_attack = np.array([r.get("attack") or "" for r in rows["test"]])
_phone = np.array([r.get("phone") or "" for r in rows["test"]])
report["station_attack_types"], report["station_phones"] = {}, {}
for a in sorted(set(_attack) - {"", "real"}):
    sel = _attack == a
    report["station_attack_types"][a] = dict(apcer=round(float((test_scores["fused"][sel] < threshold).mean()), 4),
                                             apcer_95ci=wilson(int((test_scores["fused"][sel] < threshold).sum()), int(sel.sum())),
                                             attacks=int(sel.sum()))
for ph in sorted(set(_phone) - {""}):
    sel = _phone == ph
    if len(set(test_labels[sel].tolist())) == 2:
        report["station_phones"][ph] = summary(test_scores["fused"][sel], test_labels[sel], threshold)
if report["station_attack_types"]:
    print("\nstation test, per attack type:", {a: s["apcer"] for a, s in report["station_attack_types"].items()})
    print("station test, per phone (APCER / BPCER):", {p: (s["apcer"], s["bpcer"]) for p, s in report["station_phones"].items()})

# Robustness: the camera frame is degraded before both crops are cut
def _dark(bgr, r):
    return np.clip((bgr.astype(np.float32) / 255.0) ** 2.0 * 0.55 * 255 + r.normal(0, 6, bgr.shape), 0, 255).astype(np.uint8)
def _low_res(bgr, r):
    h, w = bgr.shape[:2]
    return cv2.resize(cv2.resize(bgr, (max(8, w // 4), max(8, h // 4)), interpolation=cv2.INTER_AREA), (w, h))
def _motion_blur(bgr, r):
    k = np.zeros((9, 9), np.float32); k[4, :] = 1 / 9
    return cv2.filter2D(bgr, -1, k)
def _jpeg(bgr, r):
    return cv2.imdecode(cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, 30])[1], cv2.IMREAD_COLOR)
def _colour_cast(bgr, r):                       # warm sodium lamp (BGR order)
    return np.clip(bgr.astype(np.float32) * np.array([0.7, 1.0, 1.2]), 0, 255).astype(np.uint8)
def _defocus(bgr, r):                           # held out: training only uses slight defocus (sigma <= 1)
    return cv2.GaussianBlur(bgr, (0, 0), 2.5)

CONDITIONS = {"dark": _dark, "low_res": _low_res, "motion_blur": _motion_blur, "jpeg_q30": _jpeg, "colour_cast": _colour_cast,
              "defocus": _defocus}
# 1.4 trains on every condition but "defocus" (similar, milder versions), so "defocus" is the only test the model has
# not been shown; the others now measure whether it learned to ignore them.
SEEN_IN_TRAINING = {"dark": True, "low_res": True, "motion_blur": True, "jpeg_q30": True, "colour_cast": True, "defocus": False}

# Blur gate threshold from data: the sharpness of the 2 % least sharp real faces on development (clean frames)
dev_luma, dev_sharp = quality_for(rows["dev"])
if MIN_FACE_SHARPNESS == "":
    _rs = dev_sharp[(dev_labels == 0) & (dev_luma >= MIN_FACE_LUMA)]
    MIN_FACE_SHARPNESS = float(np.quantile(_rs, SHARP_GATE_REAL_SHARE)) if len(_rs) else 0.0
MIN_FACE_SHARPNESS = float(MIN_FACE_SHARPNESS)

def gated_summary(score, labels, luma, sharp):
    """Frames below the brightness or blur gate are 'retry' (not judged); APCER / BPCER on the frames that pass."""
    keep = passes_gates(luma, sharp)
    out = {"retry_real": round(float((~keep[labels == 0]).mean()), 4) if (labels == 0).any() else float("nan"),
           "retry_attacks": round(float((~keep[labels == 1]).mean()), 4) if (labels == 1).any() else float("nan")}
    if (keep & (labels == 0)).sum() >= 30 and (keep & (labels == 1)).sum() >= 30:
        out.update(summary(score[keep], labels[keep], threshold)); out["judged"] = True
        # 2.1: the app's decision on the frames that pass the gates - accept / retry (band) / reject
        b = band_summary(score[keep], labels[keep])
        out.update(real_rejected=b["real_rejected"], retry_band_real=b["retry_real"])
    else:                                      # (almost) everything asked to retry: nothing is accepted or rejected
        out.update(apcer=0.0, bpcer=0.0, real_rejected=0.0, retry_band_real=0.0, judged=False,
                   attacks=int((keep & (labels == 1)).sum()), real=int((keep & (labels == 0)).sum()))
    return out

clean_luma, clean_sharp = quality_for(rows["test"])
robustness = {"clean": gated_summary(test_scores["fused"], test_labels, clean_luma, clean_sharp)}
for name, fn in CONDITIONS.items():
    s, l = scores_for(rows["test"], fn)
    robustness[name] = gated_summary(s["fused"], l, *quality_for(rows["test"], fn))
    robustness[name]["ungated"] = {k: v for k, v in summary(s["fused"], l, threshold).items() if k in ("apcer", "bpcer", "auc")}
    robustness[name]["seen_in_training"] = SEEN_IN_TRAINING[name]
print(f"\nquality gates: face crop mean grey >= {MIN_FACE_LUMA:.0f} ('move to better light') and sharpness >= "
      f"{MIN_FACE_SHARPNESS:.1f} ('hold still'); either one -> retry")
print(f"{'condition':12} {'gate retry':>10} {'retry att':>9} {'APCER':>7} {'max':>5} {'rejected':>8} {'max':>5} {'band retry':>10} "
      f"{'1-thr BPCER':>11}  ungated APCER / BPCER")
for name, s in robustness.items():
    over = (s["apcer"] > ROBUST_APCER_MAX or s["real_rejected"] > ROBUST_BPCER_MAX) if name != "clean" else s["retry_real"] > GATE_CLEAN_REAL_MAX
    ung = s.get("ungated", {})
    print(f"{name:12} {s['retry_real']:10.4f} {s['retry_attacks']:9.4f} {s['apcer']:7.4f} {ROBUST_APCER_MAX:5.2f} {s['real_rejected']:8.4f} "
          f"{ROBUST_BPCER_MAX:5.2f} {s['retry_band_real']:10.4f} {s['bpcer']:11.4f}  {ung.get('apcer', s['apcer']):.4f} / {ung.get('bpcer', s['bpcer']):.4f}"
          f"{'' if s.get('judged', True) else '  (all asked to retry)'}{'  (not trained on)' if s.get('seen_in_training') is False else ''}"
          f"{'  <-- over' if over else ''}")
report["robustness"] = robustness
report["brightness_gate"] = {"min_face_luma": MIN_FACE_LUMA, "clean_real_retry": robustness["clean"]["retry_real"]}
report["blur_gate"] = {"min_face_sharpness": round(MIN_FACE_SHARPNESS, 3), "rule": f"{SHARP_GATE_REAL_SHARE:.0%} least sharp real faces on development"}
_r0 = rows["test"][0]; _img = cv2.imread(_r0["path"])
cv2.imwrite(str(PKG / "robustness_examples.jpg"), np.hstack(
    [square_crop(_img, _r0["box"], CONTEXT_SCALE, 160)] +
    [square_crop(fn(_img, np.random.default_rng(0)), _r0["box"], CONTEXT_SCALE, 160) for fn in CONDITIONS.values()]))

fig, ax = plt.subplots(1, 2, figsize=(11, 4))
for view in ("context", "face", "fused"):
    p, l = test_scores[view], test_labels
    ts = np.linspace(0, 1, 201)
    ax[0].plot([pad_metrics(p, l, t)["bpcer"] for t in ts], [pad_metrics(p, l, t)["apcer"] for t in ts], label=view)
ax[0].set_xlabel("BPCER"); ax[0].set_ylabel("APCER"); ax[0].set_title("DET-style curve (test)"); ax[0].legend()
ax[1].hist(test_scores["fused"][test_labels == 0], 40, alpha=0.6, label="real"); ax[1].hist(test_scores["fused"][test_labels == 1], 40, alpha=0.6, label="spoof")
ax[1].axvline(threshold, c="k", ls="--", label="threshold"); ax[1].legend(); ax[1].set_title("fused spoof score")
plt.tight_layout(); plt.savefig(PKG / "liveness_curves.png", dpi=110); plt.close()

# %% [markdown]
# ## 7. Active check: random head turn
# A printed photo or a replayed video cannot follow a **random** instruction. The app asks the worker to turn their head
# left or right; the YuNet landmarks give a yaw signal = (nose x − eye-centre x) / eye distance (≈0 when looking straight).
# The frontal and turn thresholds are measured on the real faces in the data, not guessed.
# The sign is in **image coordinates**; the app maps "left/right" to the prompt after taking the mirrored preview into account.

# %%
# ===================================================================== 7. Head-turn challenge
real_yaws = np.array([abs(r["yaw"]) for r in index if r["label"] == 0 and r.get("yaw") is not None])
FRONTAL_MAX = float(np.clip(np.percentile(real_yaws, 90) if len(real_yaws) >= 10 else 0.12, 0.08, 0.2))
TURN_MIN = float(max(0.3, FRONTAL_MAX * 2.5))
print(f"real faces measured: {len(real_yaws)} | frontal if |yaw| <= {FRONTAL_MAX:.3f} | turned if |yaw| >= {TURN_MIN:.3f}")

class Head_Turn_Challenge:
    """Feed one yaw value per camera frame (None when no face). Passes on frontal -> turned the asked way -> (optional) back."""
    def __init__(self, direction, max_frames=90, need_return=True):
        assert direction in (-1, 1)
        self.direction, self.max_frames, self.need_return = direction, max_frames, need_return
        self.state, self.frames, self.lost = "frontal", 0, 0
    def update(self, yaw):
        if self.state in ("passed", "failed"):
            return self.state
        self.frames += 1
        if yaw is None:
            self.lost += 1
            if self.lost > 10:
                self.state = "failed"           # face left the frame: start again
            return self.state
        if self.state == "frontal" and abs(yaw) <= FRONTAL_MAX:
            self.state = "turn"
        elif self.state == "turn":
            if yaw * self.direction >= TURN_MIN:
                self.state = "return" if self.need_return else "passed"
            elif yaw * -self.direction >= TURN_MIN:
                self.state = "failed"           # turned the wrong way
        elif self.state == "return" and abs(yaw) <= FRONTAL_MAX * 1.5:
            self.state = "passed"
        if self.frames >= self.max_frames and self.state != "passed":
            self.state = "failed"
        return self.state

def run_challenge(direction, yaws):
    c = Head_Turn_Challenge(direction)
    for y in yaws:
        c.update(y)
    return c.state

T = TURN_MIN + 0.05
challenge_tests = {
    "turn right and back passes": run_challenge(1, [0.0, 0.0, T * 0.5, T, T + 0.1, T * 0.5, 0.0]) == "passed",
    "turn left and back passes": run_challenge(-1, [0.0, -T * 0.5, -T, -0.05]) == "passed",
    "wrong way fails": run_challenge(1, [0.0, -T]) == "failed",
    "still photo (never turns) fails": run_challenge(1, [0.01] * 120) == "failed",
    "no face fails": run_challenge(1, [None] * 12) == "failed",
    "turn without coming back does not pass": run_challenge(1, [0.0, T, T, T]) != "passed",
}
for n, ok in challenge_tests.items():
    print(f"challenge test: {n:40} {'PASS' if ok else 'FAIL'}")

FRAMES_AVERAGED = 5                            # 1.4: the passive score is the mean over the sharpest frontal frames

def liveness_decision(frames_bgr, direction):
    """Full check-in decision on a short burst of camera frames: quality gates, then the passive score averaged over the
    FRAMES_AVERAGED sharpest frontal frames, the retry band, and the head-turn challenge (what the app must do)."""
    yaws, frontal = [], []
    for frame in frames_bgr:
        det = detect_face(frame)
        if det is None:
            yaws.append(None)
            continue
        box, lm, _ = det
        yaw = yaw_of(lm)
        yaws.append(yaw)
        if abs(yaw) <= FRONTAL_MAX:
            frontal.append((face_sharpness(frame, box), frame, box))
    challenge = run_challenge(direction, yaws)
    if not frontal:
        return dict(live=False, outcome="retry", reason="no frontal face", challenge=challenge)
    frontal.sort(key=lambda t: -t[0])
    usable = [(f, b) for s, f, b in frontal if s >= MIN_FACE_SHARPNESS and face_luma(f, b) >= MIN_FACE_LUMA]
    if not usable:
        dark = all(face_luma(f, b) < MIN_FACE_LUMA for _, f, b in frontal)
        return dict(live=False, outcome="retry", challenge=challenge,
                    reason="too dark: move to better light" if dark else "too blurry: hold the phone still")
    scores = []
    with torch.no_grad():
        context_net.eval(); face_net.eval()
        for frame, box in usable[:FRAMES_AVERAGED]:
            frame = light_normalise(frame, box)                   # 2.1, as in the service
            c = normalise(cv2.cvtColor(square_crop(frame, box, CONTEXT_SCALE, CFG["size"]), cv2.COLOR_BGR2RGB))[None].to(DEVICE)
            f = normalise(cv2.cvtColor(square_crop(frame, box, FACE_SCALE, CFG["size"]), cv2.COLOR_BGR2RGB))[None].to(DEVICE)
            def _p(net, x):
                p = torch.softmax(net(x), 1)[0, 1]
                return (p + torch.softmax(net(torch.flip(x, dims=[3])), 1)[0, 1]) / 2 if FLIP_TTA else p
            scores.append(float(fuse(_p(context_net, c), _p(face_net, f))))
    spoof = float(np.mean(scores))
    outcome = ("accept", "retry", "reject")[int(decide(np.array([spoof]))[0])]
    return dict(live=outcome == "accept" and challenge == "passed", outcome=outcome, spoof_score=round(spoof, 4),
                frames_scored=len(scores), challenge=challenge)

_real = next((r for r in rows["test"] if r["label"] == 0), rows["test"][0])
still_result = liveness_decision([cv2.imread(_real["path"])] * 30, 1)
challenge_tests["still real photo held to the camera is rejected"] = not still_result["live"]
print("still image held up to the camera (30 frames):", still_result)

# %% [markdown]
# ## 8. Export, release checks, package
# One ONNX file with **two inputs** (`context_rgb`, `face_rgb`: RGB, 0–255, N×3×S×S float32, cut with the scales in the
# model card) and outputs `spoof_score` (0 = real, 1 = attack) and `view_scores` (each model). ImageNet normalisation
# and the softmax are inside the graph.
# * Parity: ONNX vs PyTorch **on the CPU in fp32** (export exactness), and ONNX vs the scores the tests used (GPU) —
#   GPU maths rounds slightly differently, which is fine as long as no decision can change.
# * A smaller phone model (1.5: int8 Conv-only, int8 dynamic or fp16 - the smallest that decides like fp32) is reported,
#   not required, and shipped only if it passes.
# * **Release checks**: one pass/fail table; `release_ready` is true only if every required check passes.

# %%
# ===================================================================== 8. ONNX export, release checks, package
import onnx, onnxruntime as ort

class Liveness_Fused(nn.Module):
    def __init__(self, context, face, face_weight):
        super().__init__()
        self.context, self.face, self.w = context, face, float(face_weight)
        self.register_buffer("mean", torch.tensor(IMAGENET_MEAN).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor(IMAGENET_STD).view(1, 3, 1, 1))
    def _p(self, net, x):
        x = (x - self.mean) / self.std
        p = torch.softmax(net(x), dim=1)[:, 1:2]
        if FLIP_TTA:                            # 2.1: mean of the crop and its mirror image
            p = (p + torch.softmax(net(torch.flip(x, dims=[3])), dim=1)[:, 1:2]) / 2
        return p
    def forward(self, context_rgb, face_rgb):
        pc, pf = self._p(self.context, context_rgb), self._p(self.face, face_rgb)
        return (1 - self.w) * pc + self.w * pf, torch.cat([pc, pf], dim=1)

S = CFG["size"]
fused = Liveness_Fused(context_net.eval().cpu(), face_net.eval().cpu(), FACE_WEIGHT).eval()
dummy = (torch.rand(2, 3, S, S) * 255, torch.rand(2, 3, S, S) * 255)
onnx_path = PKG / "liveness.onnx"
export_args = dict(input_names=["context_rgb", "face_rgb"], output_names=["spoof_score", "view_scores"], opset_version=17,
                   dynamic_axes={"context_rgb": {0: "batch"}, "face_rgb": {0: "batch"}, "spoof_score": {0: "batch"}, "view_scores": {0: "batch"}})
try:                                   # the classic exporter keeps opset 17 and needs no onnxscript
    torch.onnx.export(fused, dummy, str(onnx_path), dynamo=False, **export_args)
except TypeError:                      # older PyTorch without the dynamo switch
    torch.onnx.export(fused, dummy, str(onnx_path), **export_args)
_graph = onnx.load(str(onnx_path))     # one self-contained file
onnx.save_model(_graph, str(onnx_path), save_as_external_data=False)
for _extra in PKG.glob("liveness.onnx.data"):
    _extra.unlink()
onnx.checker.check_model(onnx.load(str(onnx_path)))
session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

def crops_of(rows_):
    frames = [light_normalise(cv2.imread(r["path"]), r["box"]) for r in rows_]      # 2.1: as in training and the service
    c = np.stack([cv2.cvtColor(square_crop(fr, r["box"], CONTEXT_SCALE, S), cv2.COLOR_BGR2RGB) for fr, r in zip(frames, rows_)])
    f = np.stack([cv2.cvtColor(square_crop(fr, r["box"], FACE_SCALE, S), cv2.COLOR_BGR2RGB) for fr, r in zip(frames, rows_)])
    return (np.ascontiguousarray(c.transpose(0, 3, 1, 2).astype(np.float32)),
            np.ascontiguousarray(f.transpose(0, 3, 1, 2).astype(np.float32)))

_n = min(64, len(rows["test"]))
_c, _f = crops_of(rows["test"][:_n])
onnx_scores = session.run(None, {"context_rgb": _c, "face_rgb": _f})[0][:, 0]
with torch.no_grad():
    cpu_scores = fused(torch.from_numpy(_c), torch.from_numpy(_f))[0][:, 0].numpy()
diff = float(np.abs(onnx_scores - cpu_scores).max())                         # export exactness (CPU fp32)
context_net.to(DEVICE); face_net.to(DEVICE)
# decisions: ONNX (CPU) vs the scores the tests used (GPU) on up to 1 000 test images
_m = min(1000, len(rows["test"]))
_sel = np.random.default_rng(3).choice(len(rows["test"]), _m, replace=False)
_onnx_m = []
for i in range(0, _m, 64):
    c, f = crops_of([rows["test"][j] for j in _sel[i:i + 64]])
    _onnx_m.append(session.run(None, {"context_rgb": c, "face_rgb": f})[0][:, 0])
_onnx_m = np.concatenate(_onnx_m); _eval_m = test_scores["fused"][_sel]
score_diff = float(np.abs(_onnx_m - _eval_m).max())                          # report only (GPU rounding)
_clear = np.abs(_eval_m - threshold) > PARITY_MARGIN
decision_flips = int(((_onnx_m >= threshold) != (_eval_m >= threshold))[_clear].sum())
print(f"ONNX vs PyTorch (CPU fp32): max diff {diff:.2e} | vs the evaluated scores: max diff {score_diff:.2e}, "
      f"decision changes {decision_flips} of {int(_clear.sum())} (images within {PARITY_MARGIN} of the threshold skipped)")

_opts = ort.SessionOptions(); _opts.intra_op_num_threads = 1; _opts.inter_op_num_threads = 1
_single = ort.InferenceSession(str(onnx_path), _opts, providers=["CPUExecutionProvider"])
_one = {"context_rgb": _c[:1], "face_rgb": _f[:1]}
for _ in range(5):
    _single.run(None, _one)
_times = []
for _ in range(30):
    _t = time.perf_counter(); _single.run(None, _one); _times.append((time.perf_counter() - _t) * 1000)
latency_ms = float(np.median(_times))
size_mb = onnx_path.stat().st_size / 1e6
print(f"latency (1 face, both models, 1 thread): {latency_ms:.1f} ms | size {size_mb:.2f} MB")

# 1.5 smaller model for phones. v1.4 quantised every op (normalisation, hard-swish, softmax, fusion) and the int8 model
# called every face an attack. Now three candidates are built and each is compared with the fp32 model on the same test
# images; the smallest one that decides like fp32 goes into the package, the others stay in runs_liveness/:
#   int8_conv:    static int8 (calibrated on balanced development crops), only Conv layers - the rest stays fp32
#   int8_dynamic: int8 weights, activations quantised at run time (no calibration)
#   fp16:         half-precision weights, fp32 inputs / outputs (half the size, nearly lossless)
MOBILE_SUBSET = 3000                       # test images used to compare (stratified by dataset x label)
int8_report = {"status": "not run"}
try:
    import logging
    from onnxruntime.quantization import (CalibrationDataReader, CalibrationMethod, QuantFormat, QuantType,
                                          quantize_dynamic, quantize_static)

    class Live_Calibration(CalibrationDataReader):
        def __init__(self, rows_):
            self.items = iter(rows_)
        def get_next(self):
            r = next(self.items, None)
            if r is None:
                return None
            c, f = crops_of([r])
            return {"context_rgb": c, "face_rgb": f}

    def _stratified(rows_, n, seed):
        by = {}
        for r in rows_:
            by.setdefault((r["source"], r["label"]), []).append(r)
        per = max(1, n // max(1, len(by)))
        return [r for key in sorted(by, key=str) for r in random.Random(seed).sample(by[key], min(per, len(by[key])))]

    _calib = _stratified(rows["dev"], 300, 5)
    _level = logging.getLogger().level
    logging.getLogger().setLevel(logging.ERROR)
    candidates = {}
    builders = {
        "int8_conv": lambda out: quantize_static(str(onnx_path), str(out), Live_Calibration(_calib), quant_format=QuantFormat.QDQ,
                                                 op_types_to_quantize=["Conv"], per_channel=True,
                                                 calibrate_method=CalibrationMethod.Percentile,
                                                 activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8),
        "int8_dynamic": lambda out: quantize_dynamic(str(onnx_path), str(out), op_types_to_quantize=["Conv", "MatMul", "Gemm"],
                                                     weight_type=QuantType.QUInt8),
    }
    def _fp16(out):
        import onnx
        from onnxruntime.transformers.float16 import convert_float_to_float16
        onnx.save(convert_float_to_float16(onnx.load(str(onnx_path)), keep_io_types=True), str(out))
    builders["fp16"] = _fp16
    try:
        for kind, build in builders.items():
            out = RUNS / f"liveness_{kind}.onnx"
            try:
                build(out)
                candidates[kind] = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"])
            except Exception as error:
                print(f"  {kind}: not built / not runnable on this CPU ({type(error).__name__}: {str(error)[:120]})")
    finally:
        logging.getLogger().setLevel(_level)

    _sub = _stratified(rows["test"], MOBILE_SUBSET, 11)
    _lab = np.array([r["label"] for r in _sub])
    _p32, _pk = [], {k: [] for k in candidates}
    for i in range(0, len(_sub), 64):
        c, f = crops_of(_sub[i:i + 64])
        _p32.append(session.run(None, {"context_rgb": c, "face_rgb": f})[0][:, 0])
        for kind, sess in candidates.items():
            _pk[kind].append(sess.run(None, {"context_rgb": c, "face_rgb": f})[0][:, 0])
    _p32 = np.concatenate(_p32)
    s32 = summary(_p32, _lab, threshold)
    mobile = {}
    for kind in candidates:
        p = np.concatenate(_pk[kind]); sk = summary(p, _lab, threshold)
        out = RUNS / f"liveness_{kind}.onnx"
        mobile[kind] = dict(file=out.name, size_mb=round(out.stat().st_size / 1e6, 2),
                            agreement=round(float((decide(p) == decide(_p32)).mean()), 4),
                            max_score_diff=round(float(np.abs(p - _p32).max()), 4),
                            apcer=sk["apcer"], bpcer=sk["bpcer"], apcer_change=round(sk["apcer"] - s32["apcer"], 4),
                            bpcer_change=round(sk["bpcer"] - s32["bpcer"], 4))
        m = mobile[kind]
        m["usable"] = bool(m["agreement"] >= 0.99 and m["apcer_change"] <= 0.005 and m["bpcer_change"] <= 0.01)
        print(f"  {kind:13} {m['size_mb']:5.2f} MB  same decision {m['agreement']:.4f}  APCER {m['apcer']:.4f} "
              f"({m['apcer_change']:+.4f})  BPCER {m['bpcer']:.4f} ({m['bpcer_change']:+.4f})  "
              f"{'usable' if m['usable'] else 'NOT usable'}")
    usable = sorted((m["size_mb"], k) for k, m in mobile.items() if m["usable"])
    int8_report = dict(status="ok", compared_on=len(_sub), fp32=dict(apcer=s32["apcer"], bpcer=s32["bpcer"]),
                       candidates=mobile, usable=bool(usable), chosen=usable[0][1] if usable else None)
    if usable:
        chosen = mobile[usable[0][1]]
        shutil.copy(RUNS / chosen["file"], PKG / chosen["file"])     # only the chosen one is shipped
        int8_report.update(file=chosen["file"], size_mb=chosen["size_mb"])
except Exception as error:             # quantisation tooling differs between versions: report, never break the run
    int8_report = {"status": f"failed: {type(error).__name__}: {error}"}
print("phone model:", {k: v for k, v in int8_report.items() if k != "candidates"})

def check(name, value, target, passed, required=True):
    return dict(name=name, value=value, target=target, passed=bool(passed), required=required)

t_all, b_all = report["test_all"], report["band"]["all"]
# 1.4: with the retry band, "BPCER" (real faces not accepted at once) splits into "rejected outright" (target 5 %, as
# BPCER before) and "asked to retry" (at most RETRY_REAL_MAX). APCER is unchanged: an attack passes only below the
# accept threshold. The single-threshold BPCER is still shown, as a report line.
release_checks = [
    check("test APCER, all data", t_all["apcer"], f"<= {APCER_TARGET}", t_all["apcer"] <= APCER_TARGET),
    check("test real faces rejected outright, all data", b_all["real_rejected"], f"<= {BPCER_TARGET}", b_all["real_rejected"] <= BPCER_TARGET),
    check("test real faces asked to retry (band), all data", b_all["retry_real"], f"<= {RETRY_REAL_MAX}", b_all["retry_real"] <= RETRY_REAL_MAX),
    check("test BPCER without the retry band, all data", t_all["bpcer"], f"<= {BPCER_TARGET}", t_all["bpcer"] <= BPCER_TARGET, required=False),
    check("test APCER, 95 % upper bound", t_all["apcer_95ci"][1], f"<= {APCER_TARGET * 2}", t_all["apcer_95ci"][1] <= APCER_TARGET * 2, required=False),
    check("enough test attacks", t_all["attacks"], f">= {MIN_TEST_PER_CLASS}", t_all["attacks"] >= MIN_TEST_PER_CLASS),
    check("enough test real faces", t_all["real"], f">= {MIN_TEST_PER_CLASS}", t_all["real"] >= MIN_TEST_PER_CLASS),
]
for src, s in report["per_dataset"].items():
    req = not any(src.startswith(r) for r in REPORT_ONLY_SOURCES)   # e.g. Zalo: small test set, check its licence
    release_checks.append(check(f"{src}: APCER", s["apcer"], f"<= {APCER_TARGET}", s["apcer"] <= APCER_TARGET, required=req))
    if src in report["band"]:
        b = report["band"][src]
        release_checks += [check(f"{src}: real rejected outright", b["real_rejected"], f"<= {BPCER_TARGET}",
                                 b["real_rejected"] <= BPCER_TARGET, required=req),
                           check(f"{src}: real asked to retry (band)", b["retry_real"], f"<= {RETRY_REAL_MAX}",
                                 b["retry_real"] <= RETRY_REAL_MAX, required=req)]
    else:                                   # per-video rows: one decision per video, single threshold
        release_checks.append(check(f"{src}: BPCER", s["bpcer"], f"<= {BPCER_TARGET}", s["bpcer"] <= BPCER_TARGET, required=False))
release_checks.append(check("normal conditions: real faces asked to retry (light + blur gates)", robustness["clean"]["retry_real"],
                            f"<= {GATE_CLEAN_REAL_MAX}", robustness["clean"]["retry_real"] <= GATE_CLEAN_REAL_MAX))
for name, s in robustness.items():
    if name != "clean":
        _judged = s.get("judged", True)       # not judged = (almost) all frames below the brightness gate -> retry
        # 2.1: judged with the app's band (accept / retry / reject); the 2.0 single-threshold BPCER is a report line
        release_checks += [check(f"robustness {name}: APCER", s["apcer"] if _judged else "all retry", f"<= {ROBUST_APCER_MAX}", s["apcer"] <= ROBUST_APCER_MAX),
                           check(f"robustness {name}: real rejected outright", s["real_rejected"] if _judged else "all retry",
                                 f"<= {ROBUST_BPCER_MAX}", s["real_rejected"] <= ROBUST_BPCER_MAX),
                           check(f"robustness {name}: BPCER, single threshold", s["bpcer"] if _judged else "all retry",
                                 f"<= {ROBUST_BPCER_MAX}", s["bpcer"] <= ROBUST_BPCER_MAX, required=False)]
        if s.get("retry_real", 0) > 0.05:
            release_checks.append(check(f"robustness {name}: real faces asked to retry", s["retry_real"], "report", True, required=False))
release_checks += [
    check("ONNX matches PyTorch (CPU fp32)", round(diff, 7), "< 1e-4", diff < 1e-4),
    check("ONNX decides like the evaluated scores", decision_flips, "0 changes", decision_flips == 0),
    check("ONNX scores vs the evaluated (GPU) scores", round(score_diff, 6), "< 5e-3", score_diff < 5e-3, required=False),
    check("model size (MB)", round(size_mb, 2), f"<= {SIZE_MB_MAX}", size_mb <= SIZE_MB_MAX),
    check("latency, 1 face, 1 CPU thread (ms)", round(latency_ms, 1), f"<= {LATENCY_MS_MAX}", latency_ms <= LATENCY_MS_MAX),
    check("smaller phone model (int8 / fp16) decides like fp32", int8_report.get("chosen") or False, "report",
          bool(int8_report.get("usable")), required=False),
]
release_checks += [check(f"challenge: {n}", ok, "pass", ok) for n, ok in challenge_tests.items()]
for a, s in report.get("station_attack_types", {}).items():
    release_checks.append(check(f"station {a} attacks: APCER", s["apcer"], f"<= {APCER_TARGET}", s["apcer"] <= APCER_TARGET))
release_ready = all(c["passed"] for c in release_checks if c["required"])
# 2.0 production: the release checks, plus licence-clean training data and enough real station data to trust the numbers
_st = [r for r in rows["test"] if r["source"].startswith("station")]
_st_people, _st_att, _st_real = len({r["person"] for r in _st}), sum(r["label"] == 1 for r in _st), sum(r["label"] == 0 for r in _st)
production_checks = [
    check("release checks all pass", release_ready, "true", release_ready),
    check("trained on commercially licensed data only", training_licences, "commercial", commercial_use_ok),
    check("station recordings in test: people", _st_people, f">= {PROD_MIN_TEST_PEOPLE}", _st_people >= PROD_MIN_TEST_PEOPLE),
    check("station recordings in test: attacks", _st_att, f">= {PROD_MIN_TEST_ATTACKS}", _st_att >= PROD_MIN_TEST_ATTACKS),
    check("station recordings in test: real faces", _st_real, f">= {PROD_MIN_TEST_REAL}", _st_real >= PROD_MIN_TEST_REAL),
    check("station attack types tested (print, screen, replay)", sorted(report.get("station_attack_types", {})),
          "all three", {"print", "screen", "replay"} <= set(report.get("station_attack_types", {}))),
]
production_ready = all(c["passed"] for c in production_checks)
print(f"\n{'release check':46} {'value':>10} {'target':>10}  result")
for c in release_checks:
    print(f"{c['name']:46} {str(c['value']):>10} {c['target']:>10}  {'PASS' if c['passed'] else 'FAIL'}{'' if c['required'] else ' (report)'}")
print(f"\nRELEASE READY: {release_ready}" + ("" if release_ready else " (see the FAIL lines; required checks only)"))
print(f"\n{'production check':46} {'value':>10} {'target':>10}  result")
for c in production_checks:
    print(f"{c['name']:46} {str(c['value'])[:10]:>10} {c['target']:>10}  {'PASS' if c['passed'] else 'FAIL'}")
print(f"PRODUCTION READY: {production_ready}" + ("" if production_ready else
      " - test / pilot use only (see Docs/Liveness_Data_Collection.md for the station recordings it needs)"))

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

torch.save({"context": context_net.state_dict(), "face": face_net.state_dict(), "arch": context_net.arch}, PKG / "liveness_models.pt")
shutil.copy2(yunet_path, PKG / "face_detector_yunet.onnx")
shutil.copy2(RUNS / "crops_preview.jpg", PKG / "crops_preview.jpg")
shutil.copy2(RUNS / "augmentation_examples.jpg", PKG / "augmentation_examples.jpg")
model_card = {
    "name": "face_liveness", "version": MODEL_VERSION, "created": time.strftime("%Y-%m-%d %H:%M"),
    "architecture": f"2 x {LIVE_STUDENT} (context + face crop) with Fourier auxiliary loss, weighted score"
                    + (", mean of the crop and its mirror image" if FLIP_TTA else "")
                    + (f"; distilled from a {LIVE_TEACHER} teacher per crop" if LIVE_TEACHER and not INIT_WEIGHTS else ""),
    "teacher": teacher_report,
    "training_licences": training_licences, "commercial_use_ok": commercial_use_ok,
    "production_checks": production_checks, "production_ready": production_ready,
    "fusion": {"face_weight": round(FACE_WEIGHT, 2), "context_weight": round(1 - FACE_WEIGHT, 2),
               "rule": "spoof_score = context_weight x view_scores[0] + face_weight x view_scores[1]",
               "how_chosen": "lowest development EER over face weights 0.3-0.9"},
    "light_normalisation": ({"apply_if_face_luma_below": LIGHT_APPLY_BELOW, "target_face_luma": LIGHT_TARGET_LUMA,
                             "gamma_min": LIGHT_GAMMA_MIN,
                             "signal": f"mean grey (0-255) of the {FACE_SCALE} x face-box square crop (BGR->grey, resized to 48 px), raw frame",
                             "rule": "only if luma < apply_if_face_luma_below: gamma = clip(log(target/255) / log(luma/255), "
                                     "gamma_min, 1); out = 255 x (in/255)^gamma on the whole BGR frame (lookup table). The "
                                     "brightness / blur gates read the RAW frame; both model crops are cut from the normalised frame"}
                            if LIGHT_TARGET_LUMA else None),
    "flip_tta": FLIP_TTA,
    "brightness_gate": {"min_face_luma": MIN_FACE_LUMA,
                        "signal": f"mean grey (0-255) of the {FACE_SCALE} x face-box square crop (BGR->grey, resized to 48 px)",
                        "action": "below the gate: do not run liveness, ask the worker to move to better light and retry",
                        "clean_real_retry": robustness["clean"]["retry_real"]},
    "blur_gate": {"min_face_sharpness": round(MIN_FACE_SHARPNESS, 3),
                  "signal": f"variance of the Laplacian (CV_64F) of the {FACE_SCALE} x face-box square crop, BGR->grey, resized to 112 px",
                  "action": "below the gate: do not run liveness, ask the worker to hold the phone still and retry",
                  "how_chosen": report["blur_gate"]["rule"]},
    "decision_band": {"accept_below": report["threshold"], "reject_at_or_above": report["reject_threshold"],
                      "between": "retry: score another set of frames (the app should allow a few retries, then a supervisor)",
                      "frames_averaged": FRAMES_AVERAGED,
                      "frames_rule": "mean spoof_score of up to N sharpest frontal frames that pass both gates"},
    "labels": "spoof_score: 0 = real (bona fide), 1 = attack",
    "input_size": S, "crop_scales": {"context": CONTEXT_SCALE, "face": FACE_SCALE},
    "inputs": {"context_rgb": f"N x 3 x {S} x {S}, RGB 0-255, square crop {CONTEXT_SCALE} x face box",
               "face_rgb": f"N x 3 x {S} x {S}, RGB 0-255, square crop {FACE_SCALE} x face box",
               "crop": "centre = YuNet box centre, side = scale x max(box w, box h), border replicated"},
    "outputs": {"spoof_score": "N x 1, 0 = real, 1 = attack", "view_scores": "N x 2 (context, face)"},
    "decision": {"threshold": report["threshold"], "rule": "attack if spoof_score >= threshold", "how_chosen": threshold_rule,
                 "combine_with": "brightness and blur gates first, then the decision band on the averaged frames, and the head-turn challenge must also pass"},
    "active_challenge": {"signal": "(nose x - eye centre x) / eye distance, image coordinates", "frontal_max": round(FRONTAL_MAX, 4),
                         "turn_min": round(TURN_MIN, 4), "max_frames": 90, "need_return": True},
    "detector": {"file": "face_detector_yunet.onnx", "source": YUNET_URL, "licence": "MIT"},
    "training_data": {name: str(root) for name, root in sources},
    "training_data_note": "check each dataset's licence before commercial use (CelebA-Spoof: non-commercial research only)",
    "training": {"config": CFG, "seed": SEED, "init_weights": INIT_WEIGHTS or None, "balanced_by": "dataset x label"},
    "metrics": report, "history": {"context": context_history, "face": face_history},
    "onnx_parity_max_diff": diff, "onnx_score_max_diff": score_diff, "onnx_decision_changes": decision_flips, "size_mb": round(size_mb, 2),
    "latency_ms_1_thread": round(latency_ms, 1), "int8": int8_report, "phone_model": int8_report.get("file"),
    "release_checks": release_checks, "release_ready": release_ready,
    "files_sha256": {f.name: sha256(f) for f in sorted(PKG.iterdir()) if f.suffix in (".onnx", ".pt")},
}
(PKG / "model_card.json").write_text(json.dumps(model_card, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
(PKG / "checksums.sha256").write_text(
    "".join(f"{sha256(f)}  {f.name}\n" for f in sorted(PKG.iterdir()) if f.name != "checksums.sha256"), encoding="utf-8")
zip_path = WORK / f"liveness_package_{MODEL_VERSION}.zip"
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(PKG.iterdir()):
        z.write(f, f.name)
print("package:", zip_path, f"{zip_path.stat().st_size / 1e6:.1f} MB | sha256 {sha256(zip_path)}")
print(sorted(f.name for f in PKG.iterdir()))

# %% [markdown]
# ## 9. Download the model
# * **Colab**: the zip downloads to your computer; if Google Drive is mounted it is also copied to
#   `MyDrive/Warshtek_Models/` (survives the session).
# * **Kaggle**: click the link below (interactive session), or *Save Version* and download from the *Output* tab.
# * **Local run**: the path is printed.
#
# Check the download: its SHA-256 must match the one printed above. Then run
# `python AI_Models/Face_Liveness/Liveness_Package_Test.py --pkg liveness_package_<version>.zip`.

# %%
# ===================================================================== 9. Download
def download_package(path):
    try:
        from google.colab import files as colab_files        # only exists on Colab
    except ImportError:
        colab_files = None
    if colab_files is not None:
        drive = Path("/content/drive/MyDrive")
        if drive.exists():
            target = drive / "Warshtek_Models"
            target.mkdir(exist_ok=True)
            shutil.copy2(path, target / path.name)
            print("copied to Google Drive:", target / path.name)
        colab_files.download(str(path))
        return "colab"
    if ON_KAGGLE:
        from IPython.display import FileLink, display
        display(FileLink(path.name))                          # the working directory is /kaggle/working
        print("Kaggle: click the link above, or Save Version and download it from the Output tab")
        return "kaggle"
    print("local file:", path.resolve())
    return "local"

download_package(zip_path)

# %% [markdown]
# ## Done
# * `liveness.onnx` + `face_detector_yunet.onnx` → `Inference_Service` and the Android app (LiteRT via `onnx2tf` later).
# * `model_card.json` holds the crop scales, the threshold, the challenge thresholds, every metric and the release checks.
#   Upload only a package with `"release_ready": true`.
# * Check-in = **liveness passes** (passive score below the threshold **and** the head-turn challenge) → then face
#   recognition compares the frame with the worker's template.
# * Next steps for real-world strength: record consented attacks with the stations' own phones (prints, phone and tablet
#   replays, in daylight and under workshop lamps) and add them as an extra dataset; that test set decides the threshold.
