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

## Test it end to end
1. Start the station API (3000), Admin API (3001), Admin Console and the public website.
2. Admin Console → Plans & billing: change a plan's price or tagline. Reload the website after about a minute and check that it changed.
3. On the website: request a station with 8 workers. The form should suggest the smallest fitting plan. Tick 2 features and use your own email.
4. Admin Console → Station requests: open the request, approve it and create the station. The email should arrive (or, with `console`, appear in the Admin API log).
5. Open the link, set the password, then sign in on the app and set up 2FA. Only the chosen features should appear. For example, without `face_attendance` there is no check-in card and no attendance board.
6. Admin Console → station → "Change plan & features": add `face_attendance`. Pull to refresh in the app, and check-in should appear.
