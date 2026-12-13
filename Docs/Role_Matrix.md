# Role matrix: who sees and does what

The app has **no role switch**. After sign-in it reads `GET /v1/auth/me`. The `permissions` list in that response decides:

- the home tab,
- the tabs and the scan button,
- the "More" menu,
- the buttons inside each screen.

The list is cached on the phone, so the menus still work if the app opens offline. The server checks every call again: anything hidden in the app returns **403** if called directly.

The checks run automatically:

| Test | What it checks |
|---|---|
| `Backend/Tests/Access/Role_Matrix.spec.ts` | Each role's `/auth/me` permissions. 37 actions × 5 roles: allowed or 403. Branch scope. |
| `Android_App/Feature_Station/src/test/.../Role_Access_Test.kt` | Which screens and which home each role gets. |

Legend: ✅ allowed · — hidden in the app and refused by the server (403) · 🏢 only for the person's own branch(es)

## Home screen per role

| Role | Home tab | Scan button |
|---|---|---|
| Owner | Owner dashboard (16) | ✅ |
| Branch manager | Owner dashboard (16), own branches 🏢 | ✅ |
| Accountant | Finance (23) | — |
| Cashier | Shift home (02): check in, orders to pay | — |
| Worker | Shift home (02): check in, my jobs | ✅ |

## Screens

| Screen | Needs | Owner | Branch mgr | Accountant | Cashier | Worker |
|---|---|---|---|---|---|---|
| 03–06 Check in / out | attendance.checkin | ✅ | ✅ | — | ✅ | ✅ |
| 07 Scan, 08 New car, 11 Repairs | orders.create | ✅ | ✅ | — | — | ✅ |
| Orders tab, 12 Order | orders.view | ✅ | ✅ | ✅ | ✅ | ✅ |
| Cars tab, 22 Customer | customers.view | ✅ | ✅ | ✅ | ✅ | ✅ |
| 13–15 Checkout / payment | payments.record | ✅ | ✅ | — | ✅ | ✅ |
| 16 Dashboard, 18 Performance | reports.operations | ✅ | ✅ 🏢 | — | — | — |
| 17 Attendance board | attendance.view | ✅ | ✅ 🏢 | — | — | — |
| 23 Finance | reports.finance | ✅ | — | ✅ | — | — |
| 24 Payments list | payments.view | ✅ | — | ✅ | ✅ 🏢 | — |
| S11 Cash drawer | cash.close | ✅ | ✅ 🏢 | ✅ | ✅ 🏢 | — |
| W1 Workers, W3 profile | workers.view | ✅ | ✅ | ✅ | — | — |
| W2 Add worker | workers.create | ✅ | — | — | — | — |
| W5 Account & security, 19 Role & branches | workers.update | ✅ | ✅ | — | — | — |
| W4 Face enrolment | workers.face.enroll | ✅ | — | — | — | — |
| W6 Deactivate | workers.deactivate | ✅ | — | — | — | — |
| S3 Setup, S6 Settings, S7 Plan, S8 AI (consent, own plate model: train / use / roll back) | settings.manage | ✅ | — | — | — | — |
| S4 Branches | branches.manage | ✅ | — | — | — | — |
| 20 Services & prices | catalog.manage | ✅ | — | — | — | — |
| 21 Tax & permissions | tax.manage | ✅ | — | — | — | — |
| S12 Roles | roles.manage | ✅ | — | — | — | — |
| 25 Excel / PDF export | data.export | ✅ | — | ✅ | — | — |
| 26 Activity log | audit.view | ✅ | — | ✅ | — | — |
| S9 Support access | support_access.grant | ✅ | — | — | — | — |
| S5 Notifications, S10 Offline, W7 Profile, S2 Password | everyone | ✅ | ✅ | ✅ | ✅ | ✅ |

## Actions the server refuses (from Role_Matrix.spec.ts)

| Action | Owner | Branch mgr | Accountant | Cashier | Worker |
|---|---|---|---|---|---|
| Cancel order | ✅ | ✅ | — | — | — |
| Refund | ✅ | — | — | — | — |
| Merge / delete customers | ✅ | — | — | — | — |
| Confirm / reverse journal, lock month | ✅ | — | ✅ | — | — |
| Manual attendance correction | ✅ | ✅ | — | — | — |
| Change tax rate, prices, roles, settings | ✅ | — | — | — | — |
| Excel: customers / journal | ✅ | — | ✅ (customer phones masked) | — | — |

Exported customer phones are shown in full only to users with `settings.manage` (the owner). Everyone else sees `••••1234`.

## Notifications: who gets each one

| Event | Goes to | Station switch (S6) |
|---|---|---|
| Car ready to pay | Users with payments.record in that branch, not the person who marked it ready | orderReady |
| Late check-in | Users with attendance.view (station-wide or that branch) | lateCheckIn |
| Refund | Users with reports.finance, not the person who refunded | refunds |
| Cash drawer not closed yesterday | Users with cash.close for that branch (once per branch per day) | drawerReminder |
| Own plate model ready (phase 9) | Users with settings.manage | aiModels |
| Plate reading accuracy fell 5+ points in a week (phase 9) | Users with settings.manage (once a day) | aiModels |

Each notification is stored in the in-app inbox (S5). Push (FCM / APNs) is sent through the outbox **only when the server has provider keys**. Until then, notifications are in-app only.

## Offline and sync rules (S10)

- **Queued offline:** job steps on an order item (start, pause, done, skip). The phone shows the change at once. It keeps the step in a private file and sends it when the connection is back (every 15 s, or with "Sync now").
- Each queued step has its own `Idempotency-Key`, so a repeated send never applies twice.
- **Online only:**
  - check-in / check-out (face and location checks)
  - payments, refunds, drawer close (receipt numbers, totals)
  - new orders and cars
  - anything about people, roles, prices or settings
- If the station refuses a queued step (for example, someone else already finished the job), it moves to "Not accepted by the station" with the reason. It is not retried blindly.
- On sign-out the phone tries to send what is waiting, then clears the queue.
