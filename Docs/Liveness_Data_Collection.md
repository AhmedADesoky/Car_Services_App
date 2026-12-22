# Liveness: recording the stations' own data (needed for a production model)

The public datasets the liveness model was trained on (LCC-FASD, CelebA-Spoof, Zalo) are **research-licensed**, and
none of them was recorded on the phones, light and people of Kuwaiti stations. A production model must be trained on
data you are allowed to use commercially and that looks like a real check-in. This guide says what to record and how
to hand it to the training notebook (`AI_Models/Face_Liveness/Liveness_Full_Pipeline_Kaggle`, v2.0+; 2.1 uses the same layout).

The app never stores check-in frames. These recordings are made **separately, on purpose, with written consent**.

## 1. Consent and privacy (before anything is recorded)
* Every person signs a short consent form: what is recorded (face photos / short videos), why (training the
  anti-spoofing model), how long it is kept, who can see it, and that they can ask for deletion at any time.
* Use a **code per person** (P001, P002, ...), never a name, in the folder names. Keep the code-to-name list apart,
  locked, and only for deletion requests.
* Store recordings encrypted (an encrypted drive or a private, access-controlled bucket). Do not send them by WhatsApp.

## 2. How much
| What | Minimum for a first production model | Better |
|---|---|---|
| People | 60 (≥ 15 end up in the test split) | 150+ |
| Phones | 5 models the stations really use (cheap Android, mid Android, iPhone) | 10+ |
| Real check-ins per person | 10 short videos (3-5 s) | 20 |
| Attacks per person | 10 of each type below | 20 |

Mix men and women, ages and skin tones, with and without beards, glasses, ghutra or hijab (the face itself uncovered).

## 3. What to record
**Real (live)**: the worker holds the phone like a check-in, front camera, 3-5 s video, turning the head left or right
and back. Record in every light the stations have: daylight outside, shade, indoor fluorescent, evening sodium lamps,
backlight (sun behind the person), and a dim corner. Some with the phone moving, some still.

**Attacks (spoof)**, filmed with the same phones, same places:
| Attack type (folder name) | How |
|---|---|
| `print` | Colour print of the person's face (A4 and photo size), held flat, bent, and with the eyes cut out |
| `screen` | The person's photo shown on another phone, a tablet, and a laptop / monitor, at full brightness |
| `replay` | A video of the person (turning their head) played on another phone / tablet / monitor |
| `mask` | (optional) a paper or 3D mask |
| `other` | Anything else you try |

Vary the distance, angle, glare on the screen, and whether fingers / screen edges are visible.

## 4. Folder layout (what the notebook reads)
```
Station_Liveness_Data/
  P001/
    live/
      galaxy_a15/  clip_01.mp4  clip_02.mp4 ...
      iphone_13/   clip_01.mp4 ...
    spoof/
      screen/  galaxy_a15/  clip_01.mp4 ...
      print/   iphone_13/   photo_01.jpg ...
      replay/  galaxy_a15/  clip_01.mp4 ...
  P002/
    ...
```
* `live` or `spoof` is the second folder. For attacks, the attack type comes next; the phone model folder is optional
  (lower case, no spaces).
* Videos (.mp4 / .mov) give 5 frames each; photos (.jpg / .png) are used as they are.
* People are split **60 / 20 / 20** into training / development / test automatically, so nobody's recordings are in two
  splits. Results are reported per attack type and per phone.

## 5. Training the production model
1. Zip `Station_Liveness_Data` and upload it to Kaggle as a **private** dataset.
2. Open the liveness notebook on Kaggle (GPU T4 x2, Internet on), *Add Input* → your private dataset.
3. In the settings cell set:
   * `LIVE_STATION_DIRS = "/kaggle/input/<your-dataset>/Station_Liveness_Data"`
   * `LIVE_COMMERCIAL_ONLY = "1"`: research data is then used only to **measure**, never to train.
4. *Run All* (about 8-10 h with the teacher).
5. The model card must say **`"production_ready": true`**. If not, the *production check* lines say what is missing:
   usually more people, more of one attack type, or a phone with too many rejections. Record more of that and run again.
6. Download the package, run `Liveness_Package_Test.py --pkg <zip>`, and put the folder next to the Inference Service.

Until a model is production ready, the station app shows face check-in results as normal, but treat face check-in as
**pilot only**: keep the manager able to approve attendance by hand.

## Ongoing data from real check-ins (admin console → Data)

Besides the recording sessions above, the app can collect data continuously from real use:

1. The station owner switches on **Station AI → "Donate anonymised data"** (text `ai-data-v1`).
2. Each worker who agrees switches on **"Share my check-in face pictures"** on their own phone (text `face-data-v1`).
   Nobody can switch it on for them; saying no changes nothing.
3. After each check-in, up to two 256 px face crops are kept (never the full camera frame), with what the system decided.
4. In the admin console, **Data → Collect new data** moves them into the pool without station, worker, branch,
   location, exact time or photo metadata. Staff mark each face **Real** or **Fake** (with the attack type), then
   **Download** a zip that the liveness notebook reads directly (`LIVE_STATION_DIRS=<folder>`, `LIVE_COMMERCIAL_ONLY=1`).
5. Switching off (owner or worker) deletes everything of theirs that is not yet in a downloaded dataset.

Real check-ins give mostly **real** faces. Attacks are rare in real use, so the recording sessions above are still
needed for the print / screen / replay examples.
