# Test plate photos (for test cases F1–F5)

Real car photos with a Kuwaiti plate painted over the original plate, at the same angle and light.
Source cars: the public Kaggle set "car-plate-detection" (andrewmvd). The photos are not committed (see `.gitignore`).
On the emulator they are in **Photos → Pictures/Warshtek_Test_Plates**.

Result of the plate reader (package 2.0.0-kw) on 2026-12-11: 12 of 13 right.

| File | Plate | Reader result |
|---|---|---|
| Plate_01_Day_12-83471.jpg | 12-83471 | right |
| Plate_02_Day_5-12345.jpg | 5-12345 | right |
| Plate_03_Day_11-96648.jpg | 11-96648 (square plate) | right |
| Plate_04_Day_10-44191.jpg | 10-44191 | right |
| Plate_05_Day_13-54818.jpg | 13-54818 (square plate) | right |
| Plate_06_Day_1-99.jpg | 1-99 (short number) | **wrong: 4-0199** – use it for F5, fix by hand |
| Plate_07_Night_7-30562.jpg | 7-30562 | right |
| Plate_08_Night_15-4567.jpg | 15-4567 (square plate) | right |
| Plate_09_Angled_16-72904.jpg | 16-72904 | right |
| Plate_10_LowRes_9-61238.jpg | 9-61238 | right |
| Plate_11_Blurry_3-47710.jpg | 3-47710 | right |
| Plate_12_Dirty_14-25093.jpg | 14-25093 (square plate) | right |
| Plate_13_No_Plate.jpg | none | right: no plate found |

Truth.txt has the same list (file, plate, kind, layout, source photo).
