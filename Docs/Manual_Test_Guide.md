# Warshtek – Full Manual Test Guide

Use this guide to test the whole platform by hand, from a station's first request on the website to daily work in the
mobile app. Tick each box as you go. If something fails, note **the step number, what you did, what you expected and
what happened** (a screenshot helps).

> **Your test owner email:** use your own real inbox for the station owner, so you receive the activation link.
> Emails currently come from `warshtek77@gmail.com` and often land in **Spam** (see section 2.4).

---

## 0. Before you start

### 0.1 What must be running

| # | Part | Address | How to start (PowerShell, from `C:\Car_Services_App`) |
|---|---|---|---|
| 1 | Station API (used by the phone app) | http://localhost:3000/v1/health | `cd Backend; npm run start:dev` |
| 2 | Admin API (used by the admin console) | http://localhost:3001 | `cd Backend; npm run start:platform` |
| 3 | Public website | http://localhost:3002 | `cd Web_Public; npm run dev` |
| 4 | Admin console | http://localhost:3003 | `cd Web_Admin; npm run dev` |
| 5 | AI service (plate scan, face check-in) | http://127.0.0.1:8090/health | see 0.2 |
| 6 | Android emulator or phone with the debug app | – | Android Studio ▶ on `App`, or install `App-debug.apk` |

Check: opening http://localhost:3000/v1/health shows `"status":"ok"`.

### 0.2 Start the AI service (needed for sections 8 and 9)

Run once to install (first time only), from `AI_Models\Inference_Service`:

```powershell
py -3.12 -m venv .venv; .venv\Scripts\pip install -r Requirements.txt
```

Then each time:

```powershell
$env:INFERENCE_KEY = "<same value as INFERENCE_KEY in Backend\.env>"
$env:PLATE_PACKAGE_DIR = "C:\Car_Services_App\AI_Models\Plate_Recognition\plate_package_2.0.0-kw"
.venv\Scripts\python -m uvicorn Inference_Main:app --host 127.0.0.1 --port 8090
```

The face and liveness models are picked up automatically (newest `face_package_*` and `liveness_package_*`).
Without this service, plate scanning falls back to typing the plate, and face check-in will not work.

### 0.3 The phone and the backend

- **Emulator:** works as is (it reaches your PC at `10.0.2.2`).
- **Real phone:** must be on the same Wi-Fi as the PC, and the debug app must point to the PC's local IP.
- Location: on the emulator set a location (⋮ → Location) **inside the branch geofence** for check-in tests.

### 0.4 Accounts you will use

| Who | Where | Sign in with |
|---|---|---|
| Platform admin (you) | Admin console | your admin email + password + authenticator code |
| Station owner (new) | Activation page, then phone app | station code + username from the email + the password you choose |
| Workers / accountant | Phone app | accounts the owner creates in section 6 |

---

## 1. Public website – the station's request

1. [ ] Open http://localhost:3002. Check the navbar, the animated logo, and switch **EN / ع** – the Arabic page is right-to-left.
2. [ ] Scroll the plans section: **Basic**, **Pro**, **Enterprise** show with their limits.
3. [ ] Press **Request access / Get started**. Fill the form:
   - Business name (English and Arabic), your name, a Kuwaiti mobile `+965 5XXX XXXX`.
   - **Email = your test owner email.**
   - Choose a plan and features, add a message.
4. [ ] Validation: try sending with an empty name or a wrong phone/email → clear error under the field.
5. [ ] Submit → a success screen with a reference.
6. [ ] Try sending the same request again quickly → it should be refused or throttled, not duplicated.

## 2. Admin console – approve and create the station

### 2.1 Sign in
1. [ ] Open http://localhost:3003 → sign in with your admin email, password and authenticator code.
2. [ ] Wrong password 5 times → the account is locked for 15 minutes.

### 2.2 The request
1. [ ] **Requests** → the request from step 1 is at the top with status **New**.
2. [ ] Open it: all the fields you typed are there (Arabic shows correctly).
3. [ ] **Approve / Create station**. Choose:
   - **Plan:** for limit tests, pick **Basic** (10 workers, 1 branch).
   - **Features:** choose **some, not all** (for example: Plate scanning, WhatsApp receipts, Excel), so you can check the others are blocked.
   - Station code (for example `TEST01`), owner name, **owner email = your test email**, language.
4. [ ] The station appears under **Stations** with status **Invited / Pending activation**.

### 2.3 The station page
1. [ ] **Stations → your station**: plan, features, limits and the owner are shown.
2. [ ] Upload a **station logo** (drag a PNG/JPG) → it shows. Try a file over 1 MB → refused with a clear message.
3. [ ] **Resend invitation** works (a second email arrives; the first link stops working).

### 2.4 The invitation email
1. [ ] Within a minute, the email **"Activate your Warshtek owner account for …"** arrives. Look in **Spam** too.
2. [ ] It shows the **Warshtek logo** header, the station name, station code and username, the expiry time and the 4 next steps.
   In Arabic it reads right-to-left.
3. [ ] If it is in Spam: **Report not spam**, and add `warshtek77@gmail.com` to contacts.

## 3. Activate the owner account
1. [ ] Press **Activate my account** in the email → the activation page opens on the website.
2. [ ] Try a weak password → refused with the rules shown. Passwords that do not match → error.
3. [ ] Choose a strong password → success.
4. [ ] Open the same link again → "link already used". (An old link after 48 h → "expired".)
5. [ ] In the admin console the station is now **Active**.

## 4. Phone – connect and sign in as the owner
1. [ ] Open the app → **Connect this phone**: the animated Warshtek logo, placeholder `e.g. NOUR2025`.
2. [ ] Wrong code → clear error. Correct station code → connected.
3. [ ] Sign-in screen: **your station's logo and name** at the top, the animated Warshtek name under the welcome text.
4. [ ] Sign in with the username from the email + your password.
5. [ ] **First-time set-up:** set up 2-step verification with an authenticator app, save the recovery codes.
6. [ ] Sign out and in again → the 6-digit code is asked. A recovery code also works (once).
7. [ ] Switch language **EN / ع** → the whole app mirrors to right-to-left.

## 5. Station settings (owner)
1. [ ] **Settings → Brand → Station logo**: change the logo from the phone, then remove it → the sign-in screen follows.
2. [ ] Station details, working hours, tax, payment methods (Cash, KNET, Card) – save and reopen to confirm.
3. [ ] **Services / price list**: add 3 services with prices in **KWD (3 decimals, e.g. 2.500)**.

## 6. Plan limits (the important block)

### 6.1 Branches
1. [ ] **Branches**: the **Main branch** already exists.
2. [ ] On **Basic** (1 branch) → add a second branch → **blocked** with "Your plan allows 1 branches. Upgrade the plan or free a seat first."
3. [ ] In the admin console change the station to **Pro** (5 branches) → adding branches now works up to 5; the 6th is blocked.
4. [ ] Deactivate a branch → you can add one again (only active branches count).

### 6.2 Workers
1. [ ] **Workers → Add**: create a worker (name, username, role, branch). Create also an **Accountant** and a **Manager**.
2. [ ] Keep adding until the plan limit (Basic = 10). The next one is **blocked** with the plan-limit message.
   - Tip: to test faster, in **Admin console → Plans** temporarily set Basic's workers to **3**, test, then set it back to 10.
3. [ ] Suspended and invited workers **count**; a **deactivated** worker frees the seat.
4. [ ] Usernames: the same username can exist in another station (each station is separate) but not twice in one station.

### 6.3 Monthly plate scans
1. [ ] (Optional) In **Plans**, set Basic `plate_scans_month` low (e.g. 3), scan 4 plates → the 4th is blocked for the month.

## 7. Features on / off
For each feature: test with it **ON**, then switch it **OFF** in the admin console (station page → features), sign out
and in on the phone, and check it is hidden or refused ("This feature is not part of your station's plan").

| Feature | ON: what works | OFF: what you should see |
|---|---|---|
| Plate scanning (AI) | **Scan** button opens the camera and reads the plate | Scan screen says it is not in the plan; only **Type the plate** |
| Face + location check-in | Workers can enroll a face and check in / out | Check-in and face enrollment hidden / refused |
| WhatsApp receipts | "Send receipt on WhatsApp" after payment | Shows **No WhatsApp receipt** |
| Accounting & finance reports | Ledger, trial balance, journal entries, periods, finance dashboard, PDF | Finance screens hidden / refused |
| Excel import & export | Export customers, orders, workers… to Excel; import | Export / import hidden / refused |
| Your own plate model | Owner can start training a station model | Training not available |

## 8. Daily work (sign in as the different roles)

### 8.1 Roles and permissions
1. [ ] Sign in as a **worker**: can create orders, cannot see finance, settings or other workers' data.
2. [ ] Sign in as the **accountant**: finance and receipts, cannot manage workers.
3. [ ] Owner can change a role's permissions; the worker sees the change after signing in again.

### 8.2 Customers and cars
1. [ ] Add a customer with a +965 phone, then add a car with a **Kuwaiti plate** (code + number).
2. [ ] Search by plate, name and phone. Open the customer → visits, last visit, the **2D car map** (mark damage areas).

### 8.3 Orders (with plate scan)
1. [ ] **Start new order → Scan**: point the camera at a Kuwaiti plate (a printed photo works) → plate read in about 1–2 s.
   Known customer → their car opens; unknown plate → create a new customer.
2. [ ] Bad light / no plate → "Try again" and **Type the plate** still works.
3. [ ] Add services, a note, assign a worker → **In progress** → **Done**.

### 8.4 Checkout and payments
1. [ ] Checkout: subtotal, discount, total in KWD with 3 decimals (no VAT in Kuwait).
2. [ ] Pay by **Cash**, **KNET** and **Card**, and a **split** payment.
3. [ ] Receipt: view it; send on WhatsApp (if the feature is on).
4. [ ] **Refund** part of a paid order with a reason → totals and the receipt update.
5. [ ] End of day: **Counted cash** vs expected, the difference is recorded.

### 8.5 Attendance (face + location) – needs the AI service
1. [ ] Owner: **Workers → a worker → Face → Enroll**: follow the prompts (3–5 photos) → **Enrolled**.
2. [ ] Sign in as that worker → **Check in**: face match ✓, **Live person** ✓, location inside the branch ✓ → checked in.
3. [ ] Liveness: try with a **photo of the face on another phone screen** → refused (not a live person).
4. [ ] Another person's face → refused (no face match).
5. [ ] Location outside the branch geofence → refused.
6. [ ] Check out; the owner sees the **Schedule / attendance** report for Today / Week / Month.

### 8.6 Accounting (if on)
1. [ ] After a few paid orders: ledger accounts, trial balance (debits = credits), journal entries.
2. [ ] Reverse a journal entry; **lock a period** → changes in that period are refused.
3. [ ] Finance dashboard and the **finance summary PDF**.

### 8.7 Excel (if on)
1. [ ] Export customers, orders and workers → open the files in Excel (Arabic shows correctly).
2. [ ] Import a customers file with one bad row → good rows imported, the bad row reported.

### 8.8 Notifications, audit and offline
1. [ ] **Notifications**: station messages (new orders, plan-limit warnings) appear.
2. [ ] Admin console → **Audit**: your actions (station created, logo changed, plan changed) are listed.
3. [ ] Turn the phone's internet off, create an order, turn it back on → it syncs without duplicates.

## 9. AI models – focused checks

| Model | Test | Pass when |
|---|---|---|
| Plate reader | 10 different Kuwaiti plates (day, evening, angled) | at least 8 of 10 exact; each answer under 2 s |
| Face recognition | Enrolled worker checks in 5 times | 5/5 accepted; another person 0/5 |
| Liveness | Printed photo, photo on a screen, video on a screen | all refused; the real person accepted |
| Own plate model (if on) | Owner starts training after enough corrected scans | training request accepted, status shown in admin **Training** |

## 10. Admin console – the rest
1. [ ] **Dashboard**: numbers of stations, requests, active users update.
2. [ ] **Plans**: edit a plan's limits and prices → the website's plans section shows the change.
3. [ ] **Roles** and **Team**: add another admin (they get their own sign-in + authenticator).
4. [ ] **Stations**: suspend the test station → the phone is signed out and cannot sign in; reactivate → works again.
5. [ ] **Training**: model versions per station.

## 11. Clean up after testing
- [ ] Put back any plan limits you changed for testing (Basic = 10 workers, 1 branch, 3000 scans).
- [ ] Suspend or delete the test station if you do not need it.

---

### Bug note template
```
Step:        (e.g. 6.2.2)
Account:     (owner / worker / admin)
Did:         ...
Expected:    ...
Got:         ...
Screenshot:  attached
```
