# Training a station's own plate model (phase 9 runbook)

**Who:** company staff with the `ai.training` permission (Super Admin, Engineering).
**Where:** Admin Console → **AI training**, and Kaggle (GPU).

## Before you start

- The station's owner switched on photo sharing (S8). The owner's consent covers sharing the photos with Warshtek for training.
- Kaggle is a third party. Keep every dataset and notebook **private**. Delete the bundle dataset when you are done.

## Steps

1. Open **AI training** and find the station's **Open** job. Click **Download bundle**.
   - You get `plate_job_<id>.zip`: the photos, `labels.csv` (with the fixed split) and `job.json`.
   - If the station already has its own model, the zip also has a `base/` folder.
   - The job becomes *exported*. The photos in it are no longer deleted if the owner later switches sharing off.
2. In Kaggle, create a **private** dataset with the bundle zip.
   - Also add the platform package named in `job.json` → `baseVersion` (for example `plate_package_2.1.0-kw`).
3. Open `AI_Models/Plate_Recognition/07_Plate_Station_Fine_Tuning.ipynb` in Kaggle.
   - Add both datasets as inputs.
   - Turn on GPU and Internet. The notebook downloads the 50 public Kuwaiti photos it uses as the regression check.
   - Choose **Run all**. It takes about 10–30 minutes.
4. The notebook prints both scores, base and new, and a preview of the decision. The output is `station_package_<version>.zip`.
5. Back in **AI training**, click **Upload package** on the same job. The server checks:
   - the file list,
   - the station and job ids,
   - that the ONNX is complete,
   - the base version.

   The server then works out eligibility again from `metrics.json`, stores the package and tells the owner.
6. Delete the Kaggle bundle dataset and the notebook output.

If training cannot produce a model, click **Mark failed** and give a reason. The job closes, and its photos count as new again.

## What the owner sees (S8)

- **Eligible:** both numbers, before → after, with **Use it** and **Not now**. **Go back** returns to the previous model, or to the platform model if there is none.
- **Not eligible:** "Not better than the model you use now". The station keeps its current model.
- **Accuracy:** a weekly accuracy panel. The owner gets a notification if accuracy falls 5 points in a week.

## Rules (enforced by the server)

| Rule | Value |
|---|---|
| New confirmed photos needed | 300 |
| Training frequency | Pro: every 90 days · Enterprise: every 30 days · Basic: not included |
| Open jobs per station | 1 |
| Eligible when | better on the station's test photos (at least 20) **and** at most 0.5 point worse on the public Kuwaiti set |
| Used by | the server reader only. Phones keep the platform model. |
