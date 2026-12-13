# Warshtek mobile app – test cases

Test cases for the Android app, run by hand on a phone or the emulator. Each case has an ID, the steps and what should happen. Write **P** (pass) or **F** (fail) in the last column. For a fail, add a bug note (template at the end).

Start-up (backend, AI service, emulator) is in [Manual_Test_Guide.md](Manual_Test_Guide.md), section 0. The station must already be approved and activated (that guide, sections 1–3).

---

## 0. Test data to prepare

| What | Value to use |
|---|---|
| Station code | the code from the "your station is ready" page, e.g. `SHOTUK` |
| Branches | `Shuwaikh` (first branch), `Salmiya` (second branch) |
| People to create | 1 branch manager, 1 accountant, 1 cashier, 2 workers (one per branch) |
| Mobile numbers | international format, e.g. `+96550000001`, `+96550000002` … (made-up numbers are fine; WhatsApp only reaches real ones) |
| Plates (Kuwait) | code + number, e.g. `5 / 12345`, `12 / 4567`, `1 / 99` |
| Plate photos | 5–10 photos of Kuwaiti plates you took yourself: day, night, angled, far away, dirty. Copy them to the phone (on the emulator, drag the files onto the window; they appear in Photos/Downloads) |
| Services | `Oil change` 12.500 KWD, `Brake pads` 25.000 KWD, `Wash` 3.000 KWD |

Money is in KWD with 3 decimals (12.500). There is no VAT unless you turn it on in set-up.

---

## A. Connect the phone and sign in

| ID | Steps | Expected | P/F |
|---|---|---|---|
| A1 | Open the app on a new phone. Type a wrong station code, e.g. `NOPE99` → Continue | "Station code not found." The screen stays. | |
| A2 | Type the real station code → Continue | The sign-in screen shows the station's name and logo. | |
| A3 | Tap **عربي**, then **EN** | All text switches to Arabic, right-to-left, then back. | |
| A4 | Sign in as the owner with a wrong password | "Username or password is incorrect." | |
| A5 | Sign in as the owner with the right password (first time) | "Set up your account" opens. If the account has an email: **Email me a code**, with the masked address. | |
| A6 | Tap **Email me a code** | "Check your email". A code arrives (check Spam). A "Send a new code in 60s" countdown runs. | |
| A7 | Type a wrong 6-digit code → Verify | "That code is not correct or has expired." | |
| A8 | Wait for the countdown → **Send a new code** | A second email arrives. The first code no longer works. | |
| A9 | Type the newest code | 8 recovery codes are shown. **Copy all** works. "I saved them" must be ticked to continue. | |
| A10 | Sign out (More → Sign out) and sign in again | After the password, "Check your email" opens, with a fresh code sent. | |
| A11 | At the code step, type a recovery code instead | Signed in. The same recovery code does not work a second time. | |
| A12 | At "Set up your account", tap **Use an authenticator app instead** (needs a second owner-type account, e.g. the accountant) | Key and "Open authenticator app" are shown. A code from Google Authenticator turns it on. | |
| A13 | Type a wrong password 5 times for one worker | "Too many attempts. Try again in 15 minutes." (the owner can unlock, C10) | |
| A14 | **Change station** on the sign-in screen | Back to "Connect this phone". | |

## B. Station set-up (owner)

| ID | Steps | Expected | P/F |
|---|---|---|---|
| B1 | More → **Station setup**. Fill name, Arabic name, phone, governorate, address → Save & continue | Saved. Values remain after closing and reopening the app. | |
| B2 | Tax step: leave **Charge tax on receipts** off | "No VAT". Receipts show no tax line. | |
| B3 | First branch: name `Shuwaikh` → Create branch | Branch created. "Set-up is complete". | |
| B4 | More → **Branches & geofence** → Shuwaikh. Move the centre, set the radius to 150 m → Save check-in area | "Saved". | |
| B5 | Set the radius under 50 m | Warning: "Under 50 m: phone GPS may refuse real workers". | |
| B6 | Add the branch `Salmiya` | Created. The counter shows e.g. `2 / 5 branches`. | |
| B7 | On the Basic plan (1 branch), try to add a second branch | Refused, with a plan-limit message. | |
| B8 | More → **Services & prices**: add the 3 services from section 0 | They show in the list with the right price (3 decimals). | |
| B9 | Edit a price, then disable one service | The new price is used on new orders. The disabled service can't be added to an order. | |
| B10 | Upload a station logo (Settings or Station setup) | The logo shows on the sign-in screen after the next start. | |

## C. Workers and roles (owner)

| ID | Steps | Expected | P/F |
|---|---|---|---|
| C1 | More → **Workers** → **+**. Fill Personal (English and Arabic name, mobile `+965…`) → Next | Moves to "Job & branch". A wrong mobile format is refused. | |
| C2 | Job title `Mechanic`, Full time, branch Shuwaikh → Next | Account & role step. | |
| C3 | Role **Worker** → Schedule → Review → **Add & send invite** | "Worker added", with the username, employee code and temporary password. Write them down. | |
| C4 | Repeat for a cashier (Shuwaikh), a branch manager (Shuwaikh), an accountant, and a worker in Salmiya | All 5 show in the list with the right role and branch. | |
| C5 | Search by name, username, code and phone | Each search finds the person. | |
| C6 | Seat counter | Shows e.g. `6 / 50 seats used`. On Basic (10), adding an 11th person is refused. | |
| C7 | Open a worker → **Enroll face now** (AI service on) | Camera opens. A good face is accepted. A photo of a photo is refused. | |
| C8 | Worker → **Account & security** → reset password | A new temporary password. The old one stops working. | |
| C9 | Worker → **Worker account & location** → change role or branch | The worker sees the new screens at the next sign-in. | |
| C10 | Lock a worker (A13), then unlock from Account & security | The worker can sign in at once. | |
| C11 | Suspend a worker | The worker is signed out and can't sign in. "Suspended" in the list. | |
| C12 | **Deactivate worker** with a reason | "Deactivated". The seat is freed (the counter drops). | |
| C13 | More → **Custom roles** (Pro and up): create a role, e.g. "Senior worker" with orders + payments | It can be picked in C3. | |

## D. Sign in as each role

Use the temporary passwords from C3/C4. Each first sign-in asks for a new password. Owner and accountant also turn on 2-step (A5–A9).

| ID | Role | Expected home and menus | P/F |
|---|---|---|---|
| D1 | Worker | Shift home: Check in, my jobs. Scan button shown. **No** Workers, Finance, Settings. | |
| D2 | Cashier | Shift home: orders to pay. **No** scan button. Payments list only for own branch. | |
| D3 | Branch manager | Owner dashboard for **own branch only**. Can't add workers or change settings. | |
| D4 | Accountant | Finance home. No scan button. Can export Excel and see the activity log. | |
| D5 | Owner | Owner dashboard. All of More. | |
| D6 | Any role: choose a password under 8 characters or containing the username | Refused, with the rule shown in red. | |
| D7 | A worker in Salmiya opens Orders | Sees only Salmiya orders. | |

## E. Attendance (worker, AI service on)

| ID | Steps | Expected | P/F |
|---|---|---|---|
| E1 | Worker → **Check in** inside the branch area (emulator: set the location in Extended controls → Location) | Face check, then "Check-in confirmed" with the time. | |
| E2 | Check in while far outside the area | "Check-in refused", with the distance. | |
| E3 | Check in with someone else's face or a photo on a screen | Refused. | |
| E4 | Worker without an enrolled face | Asked to have the owner enrol the face first. | |
| E5 | **Check out** at the end | Summary with hours worked. | |
| E6 | Owner → **Attendance board** | E1 and E5 show with times. E2/E3 refusals show as refused. | |
| E7 | Station with `face_attendance` off (admin console) | Check-in uses location only, or is hidden, as the plan says. | |

## F. Plate scanning (worker or owner)

| ID | Steps | Expected | P/F |
|---|---|---|---|
| F1 | Tap the scan button → allow the camera. Point at a plate (or a plate photo on another screen) | "Is this the plate?" with code and number. The source (Phone / Server) and the time are shown. | |
| F2 | **Photo** → pick a day photo from the gallery | Plate read. "Is this the plate?". | |
| F3 | Photo of a night / angled / far plate | Either read correctly, or "Can't read it. Type the plate or try a closer photo." Never a crash. | |
| F4 | Photo with no plate (e.g. a wall) | "No plate found. Move closer." / can't read. | |
| F5 | The reading is wrong: fix the number by hand → Confirm | The corrected plate is used. (Corrections help the station's own AI model later.) | |
| F6 | **Type it** → code `5`, number `12345` → Find the car | New plate → "New car". Known plate → "Returning car". | |
| F7 | Torch button (real phone) | Light on/off. | |
| F8 | Deny the camera permission | "Allow the camera to scan plates, or type the plate." Typing still works. | |
| F9 | Station with `plate_scan` off | No camera scan. Typing the plate still works. | |
| F10 | Basic plan: monthly scan limit reached | Scan is refused with a limit message. Typing still works. | |

## G. Cars and customers

| ID | Steps | Expected | P/F |
|---|---|---|---|
| G1 | New plate → **New car**: make, model, year, colour, mileage, type (Sedan/Hatch/Pickup) | Fields fill in. Year and mileage only take numbers. | |
| G2 | Customer name + mobile, tick **Send receipts on WhatsApp** → Save & open order | Car and customer saved. "Problem & repairs" opens. | |
| G3 | Second car with the same mobile | "This mobile belongs to …". **Add the car to …** links it to the same customer. | |
| G4 | Cars tab → search by mobile, last 4 digits, plate | Each finds the car/customer. | |
| G5 | Open a customer → **Customer & car map** | Profile with visits and spending. The car map shows the parts worked on. | |
| G6 | **Car history** of a returning car | Last visits, newest first. | |

## H. Orders

| ID | Steps | Expected | P/F |
|---|---|---|---|
| H1 | "What's the problem?" `Noise when braking`, mileage, add services Oil change + Brake pads, assign to a worker → Open the order | Order created, "Waiting". Subtotal = 37.500 KWD. | |
| H2 | Tap parts on the car map (Front-left wheel → Replaced) | The part is marked on the map and kept on the order. | |
| H3 | Assigned worker → **Start the order** | "In progress", timer running. The owner gets no wrong notification. | |
| H4 | Mark each job done | Jobs counter `2/2`. | |
| H5 | **+ Add** more work (Wash) | Total becomes 40.500. | |
| H6 | **Ready for checkout** | "Ready to pay". The cashier of that branch gets a notification. Not the worker who did it, not the other branch. | |
| H7 | Another order → **Cancel the order** with a reason | "Cancelled", with the reason in the activity log. | |
| H8 | Orders tab filters: Waiting / In progress / Ready to pay / Paid / Cancelled | Each tab shows the right orders. | |
| H9 | Open the same car again while an order is open | "Open the current order" instead of a second order. | |

## I. Checkout and payment (cashier or owner)

| ID | Steps | Expected | P/F |
|---|---|---|---|
| I1 | Try to take payment before the order is ready | "Mark the order ready first." | |
| I2 | **Cash**: received 50.000 on 40.500 | Change 9.500. Less than the total → "not enough". | |
| I3 | **KNET**: type the reference number from the terminal | Saved. The screen says never to type the card number. | |
| I4 | **Split**: cash part + KNET part | Parts must add up to the total. | |
| I5 | Confirm payment | "Paid". The receipt number is shown. | |
| I6 | WhatsApp receipt (customer agreed, real number) | "Receipt sent on WhatsApp", with the PDF link. If it fails: **Send again** / **Share it instead**. | |
| I7 | Customer did not agree to WhatsApp | "No WhatsApp receipt". **Share receipt** still works. | |
| I8 | **Open the PDF** | The receipt PDF opens: station name, items, KWD with 3 decimals, no VAT line. | |
| I9 | Owner → **Payments & corrections** → refund 1.000 on a receipt | Refund saved. The accountant gets a notification. Totals drop by 1.000. | |
| I10 | **Cash drawer close** at the end of the day | Expected cash vs counted cash. The difference is shown and saved. | |

## J. Owner screens and reports

| ID | Steps | Expected | P/F |
|---|---|---|---|
| J1 | **Owner dashboard** | Today's orders, revenue, cars in progress. It matches what you did in H and I. | |
| J2 | **Employee performance** | Jobs per worker match H4. | |
| J3 | **Finance** (owner or accountant) | Revenue, refunds and payment methods match I. | |
| J4 | Branch manager opens the dashboard | Only own-branch numbers. | |

## K. System screens

| ID | Steps | Expected | P/F |
|---|---|---|---|
| K1 | **Notifications** | List with unread count. Opening one marks it read. Turning a kind off in settings stops it. | |
| K2 | **Excel import & export** → export this month / last month, and the Finance PDF | File downloads. Accountant's export shows masked phone numbers. | |
| K3 | **Import from Excel** on the same screen | Marked "Coming in a later update" (not testable yet). | |
| K4 | **Activity log**, filter by category | Only that kind of action. Your actions from B–I are there. | |
| K5 | **Settings**: logo on receipts, ask for rating, team notifications (car ready, late check-in, refunds, cash drawer), KNET terminal | Each switch is saved and still set after restarting the app. | |
| K6 | **Plan & usage** | Plan name, workers / branches / scans used vs the limit. | |
| K7 | **Station AI**: consent, own plate model (Pro and up) | Consent can be turned on and off. Train / use / roll back buttons follow the plan. | |
| K8 | **Support access**: grant for 1 hour, then revoke | The admin console sees the access only during that time. | |
| K9 | **My profile**: change mobile, language | Saved. | |
| K10 | **Password & 2-step**: change password | Other phones are signed out. | |

## L. Offline and errors

| ID | Steps | Expected | P/F |
|---|---|---|---|
| L1 | Turn on airplane mode, open the app (already signed in) | Menus still show (permissions cached). **Offline & sync** shows queued items. | |
| L2 | Offline: mark a job done | Queued. After airplane mode is off, it syncs and the order updates. | |
| L3 | Stop the backend, sign in | "Cannot reach the server…". No crash. | |
| L4 | Owner suspends a worker who is using the app | Within a minute the worker sees "You were signed out on this phone." | |
| L5 | Admin suspends the station (admin console) | Sign-in shows "This station is suspended." | |

## M. Look and feel

| ID | Steps | Expected | P/F |
|---|---|---|---|
| M1 | Go through A, F, H, I in Arabic | All text in Arabic, right-to-left, numbers readable, nothing cut off. | |
| M2 | Small phone (5") and large phone/tablet | Buttons reachable, nothing overlaps. | |
| M3 | Turn the phone sideways on the scan screen | The camera keeps working. | |
| M4 | App icon and splash | The Warshtek logo, sharp, not stretched. | |

---

## Bug note template

```
ID:            (e.g. F3)
Phone:         (model, Android version, or emulator)
Signed in as:  (role)
Steps:         1. …  2. …
Expected:      …
What happened: …
Screenshot:    (attach)
```
