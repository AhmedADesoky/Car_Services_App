# Warshtek — Security audit before the test deployment (21 Dec 2026)

**Scope:** station API, admin API, database (Supabase), AI service, admin console, public website and chatbot, Android app, iPhone app (code only).
**Method:** package vulnerability scans, secret scan of the code and git history, code review of the risky areas, database permission checks against the dev database, and the existing attack-style test suites (station isolation, permissions, sign-in, admin onboarding).
**Not a penetration test:** the real server (HTTPS, firewall, open ports) did not exist yet. An outside penetration test is still recommended before the paid launch.

## Result in one line
No critical hole was found in the app's own code. Two high-risk issues and two medium ones were found and **fixed**; three low items remain open and are acceptable for a private test.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High** | **Station database role could reach company-only data.** The role the station API uses (`app_rw`) could read and write the AI data pool's secret key, read and write the admin staff's 2-step email codes, change plan prices and features, and run two company-only reports. Cause: migration 0003 gives `app_rw` rights on every new table and function by default, and these company tables were added later. It could only be abused through a bug or SQL injection in the station API (none was found), but it removed an important second wall. | **Fixed:** migration `202612211500_Tighten_Station_Grants.sql` (applied to the dev database). New test `Tests/Security/Station_Grants.spec.ts` fails if any company table or function becomes reachable again. |
| 2 | **High** | **AI service web framework out of date.** Starlette 0.41.3 (pulled in by FastAPI 0.115.6) had 14 published vulnerabilities, including request-parsing denial-of-service issues. Risk was reduced because the service is private and needs its key, but it handles every photo. | **Fixed:** FastAPI 0.168.4 / Starlette 1.11.2 / uvicorn 0.58.0 in `Requirements.txt`. The service was started and tested (health, key refused, plate request). `pip-audit`: 0 known vulnerabilities. |
| 3 | Medium (reported as critical by npm) | **cross-spawn 7.0.6** in the backend (command/argument injection on Windows). It is only used by a build helper when `argon2` is installed, not by the running server, so the real exposure was small. | **Fixed:** `overrides` in `Backend/package.json` → 7.1.2. `npm audit --omit=dev`: 0 vulnerabilities in all three Node projects. |
| 4 | Medium | **Website chatbot had no overall spending cap.** Each IP address was limited (30 questions / 10 min), but someone rotating IP addresses could run up the AI bill. | **Fixed:** daily cap for the whole site, `ASSISTANT_DAILY_LIMIT` (default 1000). After the cap the chatbot answers "busy" without calling the AI. Test: `Tests/Security/Assistant_Limit.spec.ts`. |
| 5 | Medium | **Company audit log reported as "broken" at entries 512 and 551.** Investigated: **not tampering.** Both entries were written on 14 Dec by an older version of the hashing code that hashed dates as empty values; that bug had already been fixed, but the tamper check could not verify the two old entries. | **Fixed:** the check accepts that old form **only** for entries written before 15 Dec 2026 and lists them as `legacyHashed`. All later entries must match exactly. The test deployment starts with a fresh database, so it has no such entries. |
| 6 | Low | The model-download route for the AI service compared the key by character length, so an unusual key could cause a server error (500) instead of "unauthorized". No bypass was possible. | **Fixed:** byte-length comparison. Station AI tests pass (10/10). |
| 7 | Low | **Account lock can be triggered by others.** Anyone who knows a station code and a username can lock that account for 15 minutes with 5 wrong passwords. | **Open:** acceptable for the test. Later: lock per device and IP, and show a check (CAPTCHA) instead of locking. |
| 8 | Low | Development-only packages (`glob` / `minimatch`, moderate): used by build tools, not shipped. | **Open:** update with the next dependency refresh. |
| 9 | Info | Because of the default privileges in migration 0003, every new table is open to the station role unless it has row-level security. | **Guarded** by the new test in #1. Run the backend tests before every deployment. |

## Checked and found sound
- **Secrets:** no keys or real passwords in the code or anywhere in git history. `Backend/.env`, `Deploy/*.env` and `local.properties` are git-ignored.
- **Station isolation:** every table with a station column has row-level security forced; the station role cannot bypass it; nothing is exposed through Supabase's public data API. The station comes only from the signed token. Cross-station test suite: pass.
- **Sign-in:** Argon2id passwords; same response time for unknown usernames; HS256 tokens with fixed issuer; 2-step challenge tokens cannot be used as session tokens; each request re-checks in the database that the station, user and device are still active and the permissions have not changed; refresh tokens and links are random 256-bit values stored only as hashes; reset and 2-step codes expire in 10 minutes with 5 tries; lock after 5 failures; rate limits on every sign-in route. Admin API tokens use a separate secret and audience.
- **Permissions:** every route must declare who may call it, otherwise it is refused. Routes open to any signed-in user only change that user's own data. Role matrix test: pass.
- **SQL injection:** all queries use parameters; the few built strings use fixed values only.
- **Uploads:** size and count limits on photos; logo type checked by its bytes; storage buckets private with size and type limits; order photos go straight to storage through short signed links.
- **Exports:** PDFs rendered without a shell and with all station text escaped; spreadsheet cells can never run formulas.
- **Payments:** the webhook only says which charge changed; its state, amount and reference are always fetched from the gateway. The practice gateway refuses to start in production.
- **Admin console:** tokens in httpOnly, SameSite=Strict cookies (never readable by page scripts); strict security headers and no framing; the admin API listens on 127.0.0.1 and refuses to start in production without an IP allow-list.
- **Public website:** no unsafe HTML; strict headers; request form limited to 3 per 10 minutes per IP; the chatbot has no tools and no access to station data.
- **AI service:** refuses to start without a 32+ character key; key compared in constant time; size limits on photos; runs as a non-root user in Docker; bound to 127.0.0.1 on the server.
- **Android:** HTTPS only outside debug builds; no backups; screenshots blocked; tokens encrypted with the Android Keystore; only the launcher screen is exposed; network logs never include request bodies.
- **iPhone (code only):** no exceptions to HTTPS; tokens in the Keychain, this device only.

## Tests run
- New: station grants 3/3, chatbot cap 1/1, Twilio SMS 4/4, audit text 8/8.
- Existing: station isolation, role matrix, security foundation, station logo, station identity, station 2-step email, tenant context, staff 2-step email, admin onboarding (including the audit tamper check), station AI — all pass.
- Type-check: backend and admin API clean.

## Not covered
- An OWASP ZAP scan of the running servers.
- The real server's HTTPS, firewall and open ports; it hasn't been created yet.
- Live attempts to make the chatbot break its rules (no AI key was used during the audit).
- iPhone app build (no Mac).
- An outside penetration test.

## Must-do settings on the test server
1. `NODE_ENV=production`. This turns on the production refusals: no SMS or email by log, no practice gateway, admin IP allow-list required.
2. `TRUST_PROXY=1` behind Caddy. Without it every user looks like the same IP, and the rate limits and locks hit everyone at once.
3. **New secrets for the server:** `JWT_ACCESS_SECRET`, `PLATFORM_JWT_SECRET`, `PLATFORM_ENCRYPTION_KEY`, `STATION_SECRETS_KEY`, `INFERENCE_KEY`, `PUBLIC_IP_HASH_SECRET`, all random and 32+ characters, none reused from your PC.
4. **Rotate the Supabase secret key** that was pasted in chat earlier, if not done yet.
5. `PLATFORM_ALLOWED_IPS` = your own IP address (or put the admin console behind a VPN).
6. Payments: Tap **test** keys (`PAYMENT_PROVIDER=tap`), not the practice gateway.
7. Firewall: open only 80 and 443 (and 22 for SSH, with key login only). The AI service and admin API must not be reachable from outside.
8. Run the migrations, then `npm test` on the backend before each deployment.
