# Plans_And_Features — subscriptions, the public website and owner activation

## How a subscription is built
A station pays for **a plan** (its size) plus **only the features it chooses**.

| Part | What it decides | Where it is edited |
|---|---|---|
| Plan (`app.plans`) | workers, branches, plate scans / month, whether own-AI training is allowed (and how often), custom roles, base monthly price, names and taglines in Arabic and English, order, "Most chosen", shown on the website or not | Admin Console → Plans & billing (`plans.manage`) |
| Feature (`app.plan_features`) | name and description in Arabic and English, monthly price, offered or not | Admin Console → Plans & billing → Features |
| Station (`app.tenants.features`) | the features this station gets | Admin Console → station → "Change plan & features" (`stations.update`), or when creating the station |

Monthly total = plan base price + the price of each chosen feature.
A price of 0 is shown on the website as "Price confirmed with you".

### The features and what they switch on
| Code | Without it the station… |
|---|---|
| `plate_scan` | has no AI camera reading. Workers type the plate instead (typing is always included). `POST /plates/recognize` and camera scans → 402 |
| `face_attendance` | has no check-in, attendance board or face enrolment. Those permissions are removed and `/attendance/*` and `/workers/:id/face*` → 402 |
| `whatsapp_receipts` | sends no WhatsApp receipts. The toggles are hidden, checkout never queues one, and `POST /receipts/:id/whatsapp` → 402 |
| `accounting` | has no ledger, journal, periods, finance dashboard or finance PDF (`reports.finance` and `accounting.manage` removed) |
| `excel` | has no Excel / CSV export (`data.export` and `data.import` removed) |
| `own_ai_model` | cannot request its own plate model (S8). It also needs a plan with fine-tuning |

New feature codes need code changes, because each one switches real screens and routes.
The admin can rename, re-price or stop offering a feature, but cannot invent new ones.

### How enforcement works
- On every request the station access guard reads `tenants.features`:
  - A route marked `@Feature('x')` answers **402 `FEATURE_NOT_IN_PLAN`** if the station lacks `x`.
  - Permissions that belong to a missing feature are dropped from the user's effective permissions.
  - Each enabled feature is added to the permissions as `feature.<code>`.
- `GET /v1/auth/me` returns the effective `permissions` and `features`. The Android app hides screens with the same rule it already uses for permissions, so a station sees **only** what it subscribed to.
- A change made by the admin applies on the next request. No new sign-in is needed.
- Stations created before this change keep every feature (column default).

## The public website shows the live catalogue
- `GET /v1/public/catalog` returns the active, public plans and active features. It is cached for 30 seconds.
- The website page re-validates every 30 seconds.
- An admin edit appears on the website within about a minute: name, price, limits, "Most chosen", hidden or shown, a new plan.
- The request form suggests the smallest plan that fits the workers and branches typed. The visitor ticks the features they want and sees an estimated monthly total.
- Email is required on the form, because that is where the activation link goes.
- The website AI assistant reads the same live catalogue, so its prices are never stale.

## Request → station → activation email
1. A visitor sends the form. The plan, features, size and contact (with email) are stored in `station_requests`.
2. Admin Console → Station requests → "Approve & create station". The form is pre-filled with the plan, features and owner email, and staff can adjust them.
3. "Create station & send invitation" creates the station with exactly those features and **emails the owner automatically**:
   - a one-time link, valid 48 h;
   - in the station's language (Arabic or English);
   - the email also gives the station code and username.
4. The owner opens the link, chooses a password, then signs in on the app and sets up 2-step verification.
5. "Resend invitation" on the station page sends a new link by email. The old link stops working.

If there is no email address, the link goes by SMS. If sending fails, the station still exists and the admin sees a warning so they can resend.

### Email settings (`Backend/.env`, used by both APIs)
```
EMAIL_PROVIDER=resend            # or sendgrid; "console" (default) prints the email in the log, development only
RESEND_API_KEY=...               # or SENDGRID_API_KEY=...
EMAIL_FROM=Warshtek <no-reply@your-domain.com>   # a sender on a domain verified with the provider
```
In production, sending refuses to run without a real provider.

## Trials and the Free plan

**Every station can start on a trial.** The company controls it from the station page in the Admin Console, in the **Trial & plan** panel:

| Setting | Where | Rule |
|---|---|---|
| Trial length | New station form, or "Change trial" | 1–180 days, or an exact end date (Kuwait time). Default = the plan's *Free trial length* (30 days) |
| Grace period | Same | 0–30 days (default 7). Features stay on while the owner decides |
| Features to try | Same | Any active features; the panel shows which ones will be **hidden** after the trial |
| End now | "End trial now" | Moves the station to the Free plan at once |
| Convert | "Convert to a paid plan" | Ends the trial on a paid plan; a paying station cannot be put back on trial |

Every change needs a reason and goes into the company audit log (`station.trial_start`, `station.trial_change`, `station.trial_ended`, `station.trial_converted`).

**What happens when a trial ends**

1. Reminders go to the owner's email (or the contact phone) 7, 3 and 1 days before the end, and on the last day. Each reminder is sent once.
2. During the grace period nothing changes, apart from a "choose a plan" note in the apps (`/v1/auth/me` → `subscription.trial.phase = "grace"`).
3. After the grace period, the station API hides every feature that is not in the Free plan **at once**. The check is in `Tenant_Context_Guard` and doesn't wait for any job.
4. Every 10 minutes the company API moves those stations to the Free plan: status `active`, plan `free`, and features = the Free plan's included features.

**No data is deleted.** The hidden features come back as soon as the station subscribes.

**The Free plan** (code `free`, price 0, edited on the Plans page like any plan):

| Limit | Default | Why |
|---|---|---|
| Branches | 1 | one-site workshops |
| Workers | 2 | owner + one helper |
| Orders per month | 150 | a small workshop's month; enforced when an order is opened (`PLAN_LIMIT_REACHED`, 402) |
| Plate scans per month | 50 | enough to show the value of the plate reader |
| Included features | Plate scan | face check-in, WhatsApp receipts, accounting, Excel and own AI model stay paid |

Orders, customers, cars, checkout (cash) and receipts on screen are part of the core and always available.

## Accounts: activation links, never shared passwords

- **Owner:** the company creates the station, and the owner gets a one-time link (email, or SMS if there's no email) and chooses a password.
- **Employees** (worker, cashier, branch manager, accountant): the owner or manager picks **SMS or email** when adding them. The person gets the station code, their username and a one-time link that is valid for 48 hours (`ACCOUNT_LINK_TTL_HOURS`). They choose their own password on the website's `/activate` page. Until then the account is `invited` and can't sign in.
- **"New password" for an employee:** the manager sends a new one-time link by SMS or email. The old password keeps working until the link is used; after that, every session ends. The manager never sees or sets the password.
- **Forgot password (every role, the owner included):** on the sign-in screen the person picks *Code by SMS* or *Code by email*.
  - The code has 6 digits, lasts 10 minutes, allows 5 tries and is limited to 3 per hour.
  - The answer is the same whether or not the account exists.
  - People can add a recovery email in their profile. If their 2-step codes already go to that email, it can only be changed from the 2-step settings.

## Paying for a plan (owner, in the app)

- **Screen:** More → Plan & usage (Android S7, iPhone S7). It shows the current plan, trial or paid-until date, open
  invoices, the public plans, the paid add-on features the chosen plan allows, usage, and the invoice history (PDF).
- **Pay:** `POST /v1/billing/checkout` creates the invoice first, then the payment provider's own page opens in the
  browser. The app checks `POST /v1/billing/payments/check` every 3 seconds; the provider's webhook and return page do
  the same check on the server. A paid invoice switches the plan at once (`app.apply_paid_invoice`).
- **Free plan:** switched at once, no payment.
- **Card data:** typed only on the provider's page (Tap). We keep the provider reference, the brand and the last 4
  digits, never the card number or CVV. `PAYMENT_PROVIDER=test` gives a practice page that takes no money and is
  refused when `NODE_ENV=production`.
- **Renewal:** KNET cannot charge again by itself, so each month is an invoice the owner pays. The platform sweep (every
  10 minutes) issues the renewal invoice 7 days before `paid_until`, emails reminders at 7, 3, 1 and 0 days, and after
  `billing_grace_days` moves the station to Free (paid features hidden, data kept) and expires the open invoice.
- **In the app:** the banner on the home screens shows the trial days left, renewal due, grace or Free; a call refused
  with 402 `FEATURE_NOT_IN_PLAN` shows a friendly "not in your plan" sheet with a button to the plan screen.

## Accounting reports and car times

- **Screen:** More → Accounting reports (code 27; needs `data.export` and `reports.finance`). Endpoint
  `GET /v1/exports/reports/:report?format=&from=&to=&lang=`, at most 400 days, audited as `data.export`.
- **Financial statements** (PDF, Excel, XBRL 2.1 with IFRS tags, KWD): profit and loss (revenue 4000, refunds 4900,
  cash over/short 6900, profit) and financial position (cash 1000, KNET/card clearing 1010, tax payable 2100,
  retained earnings).
- **Sales summary** per day, **trial balance**, **general journal**, **payments** and **orders** (PDF or Excel).
- **Orders report** has the car times: car in (the first plate scan), work started, work finished, car out (the second
  scan), waiting / repair / worked / at-station minutes, services, the time charge, total and receipt number.
- **Time charge:** Settings → Time at the station. The owner sets a price per started hour (KWD) after some free
  minutes. It is added as an automatic `stay_time` line when the car leaves, and only to orders that are not yet paid.

## Test it end to end
1. Start the station API (3000), Admin API (3001), Admin Console and the public website.
2. Admin Console → Plans & billing: change a plan's price or tagline. Reload the website after about a minute and check that it changed.
3. On the website: request a station with 8 workers. The form should suggest the smallest fitting plan. Tick 2 features and use your own email.
4. Admin Console → Station requests: open the request, approve it and create the station. The email should arrive (or, with `console`, appear in the Admin API log).
5. Open the link, set the password, then sign in on the app and set up 2FA. Only the chosen features should appear. For example, without `face_attendance` there is no check-in card and no attendance board.
6. Admin Console → station → "Change plan & features": add `face_attendance`. Pull to refresh in the app, and check-in should appear.
