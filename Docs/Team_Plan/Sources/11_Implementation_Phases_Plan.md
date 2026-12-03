<div class="cover" markdown="1">
# Implementation Phases Plan — Status · Phases · Testing · Security · Performance
<div class="meta">Status on 25 Nov 2026 · Launch market: <b>Kuwait</b> (KWD with fils, no VAT today, KNET, +965, Kuwaiti plates).<br>Team: Ahmed Abdelsamad (core backend + websites) · Fares Wael (iOS + money backend) · Ahmed Mongi (Android) · Mostafa Tayar (backend modules + DevOps) · Abdelrahman Hisham (Android AI, plate + face models) · Omar Mohamed (iOS AI, liveness, Inference Service).<br>Week 1 starts Monday 30 Nov 2026. Every phase ends with a <b>quality gate</b>: nothing moves on until its tests, security checks and performance budgets pass.</div>
<span class="badge">MASTER PLAN</span>
</div>

## 1. Where we are (25 Nov 2026)

### 1.1 Done (built and verified)
| Area | What exists | Proof |
|---|---|---|
| Multi-tenant core | private `app` schema, RLS **forced** on every tenant table, `app_rw` / `platform_rw` without BYPASSRLS, tenant only from the JWT | RLS coverage check + cross-tenant tests (CI) |
| Station sign-in | device binding (station code), login, lockout 5 / 15 min, Argon2id, rotating refresh tokens with reuse detection | `Tests/Cross_Tenant`, `Tests/Identity` |
| Permissions (#1) | **default-deny** global guard (`@Public` / `@Any_User` / `@Requires`), permissions read from the DB on every request, roles API (list / create / edit / delete), set user roles, keep-one-owner rule, no privilege escalation | `Tests/Tenant_Context` (9), `Tests/Identity` (7) |
| Account basics (#6, part) | forced password change (S2), **2FA** (TOTP + 8 recovery codes) required for owner + accountant, codes single-use, logout that kills the token at once, sign out everywhere, owner signs another person out, sessions list | `Tests/Identity` |
| Company side | Admin API + Admin Console (staff RBAC, mandatory 2FA, hash-chained audit, station requests, create station + owner activation link, plans, team, roles) | `Tests/Platform` |
| Public website | Arabic/English + RTL, Kuwait copy, Kuwaiti plate visuals, request form (6 governorates, honeypot, rate limit), owner activation page, floating **AI assistant** (Claude, product-only, fallback to FAQ) | browser-verified |
| Kuwait defaults | KWD (3 decimals), Asia/Kuwait, +965, migration applied | migration `202611251000` |
| Android | real flows: bind → sign in → 2FA code → account set-up (password + 2FA + recovery codes) → logout; design system, floating nav, ~45 screens designed (sample data) | emulator-verified |
| AI (design) | Kuwaiti plate pipeline v2 (real long + standard layouts, corners → layout → one-line reader, trained over real CCPD / UAE photos), 21 notebooks; **three single Kaggle notebooks** (plate, face recognition, face liveness), each smoke-tested end to end | local smoke run, ONNX parity |
| **Phase 1 — security foundation** | **idempotency store** (key + business change + answer in ONE transaction: retries and concurrent duplicates get the stored answer) · **station audit log** (per-station hash chain, append-only by grants + trigger, `GET /v1/audit`, `/v1/audit/verify`) · **Crypto_Service** (one data key per station, wrapped by the master key, created with the station; 2FA secrets, phone numbers and outbox payloads encrypted with it) · **outbox + relay** (encrypted payload, retries with back-off, payload erased after delivery) · **forgot password** by SMS code + **owner unlock** · CI security gates (gitleaks, Semgrep, CodeQL, npm audit, OSV, Dependabot) | `Tests/Security` (14) — full backend suite 39/39 |
| **Phase 2 — owner set-up & workers** | **S3** set-up wizard (details → tax, no VAT by default → first branch → done) · **S4** branches + check-in area (radius 30–1000 m, optional polygon checked: 3–50 points, not self-intersecting, < 1 km²; GPS warning under 50 m; "use my location") · **W1–W7** workers: list with search / filters / cursor paging / seats, add (Idempotency-Key required, temporary password shown once, SMS invite via outbox), edit with If-Match, branches, weekly schedule (no overlaps), reset password, suspend / reactivate, deactivate (frees the seat, face deleted after 30 days), devices, my profile · civil ID, phone, pay **encrypted** with the station key; civil ID + pay only for owner / accountant · **plan seat limits** (workers, branches) · **W4 face enrolment** with the fake engine (consent, quality gates, same-person check, duplicate check inside the station, encrypted template, reset) · Android screens wired to the API | `Tests/Workers` (12) incl. IDOR on 16 routes; full backend suite 51/51; emulator walk-through S3 → S4 → W2 → W4 → W3 |
| **Phase 3 — catalog, customers, vehicles** | services + categories, **price history** per branch (database refuses overlaps), `priceAt` for orders, retire, **versioned tax** (S3 tax step writes it; Kuwait 0 %) · customers: phone **encrypted** + keyed hashes (full number / last 4), name search (prefix → all words → typo), merge, anonymise, WhatsApp consent · vehicles: **Kuwaiti key `CODE-NUMBER` unique per station**, ownership history, transfer · plate scan log + monthly quota · **Android** 07 typed plate, 08 new car (existing-customer check), 09 returning car, 10 history, 20 services + prices, 22 customer + 2D map, Cars tab search — all on the API | `Tests/Customers` (10); 100k customers: name search 27 ms, phone 0.05 ms in the database; emulator walk-through |
| **Phase 4 — orders + plate scan** | **orders** state machine (open → in progress → ready; reopen; cancel with reason, owner/manager only), station-wide numbers `<branch prefix>-<n>`, **one active order per car** (database), price + tax **snapshot** per line, assignees, **job timers** (start / pause / resume / done keep worked seconds), skip / remove, **part outcomes** (repaired / replaced / checked / follow-up) → car history, 2D map, follow-ups, customer stats · **Inference Service** (FastAPI + ONNX Runtime, private, shared key, nothing written to disk) + `POST /v1/plates/recognize` (5 MB, JPEG/PNG by content, quota) · **order photos + voice notes** (private bucket, signed one-path URLs, 5 MB + type checked by the API AND by storage, re-checked on confirm) · **pilot plate capture** (owner consent with text version, consented confirmed scans only, consent off deletes unexported photos, export tool -> KUWAIT_REAL_DIR) · Inference Service **container** (non-root, read-only, private bind) · **Android**: camera scan with the plate model **on the phone** (ONNX Runtime, same pipeline as the server), server fallback below 0.85 or without the model, worker confirms every plate; gallery photo; 11 open order, 12 order + timers + parts, Orders tab, worker home | `Tests/Orders` (9) + `Order_Files` (4) incl. IDOR on 14 routes + concurrent taps; `Tests/Plates` (3); scan → order 6 s through the API (gate 30 s); server fallback p95 476 ms through the API (gate 1 s), 45 ms model time; real Kuwaiti photos 44/50 = 88 %; emulator walk-through scan → new car → order → ready |
| **Phase 5 — checkout & payments** | checkout in ONE transaction: server total wins (stale / tampered total refused), cash / KNET / card / **split** with change, **gap-free receipt numbers** per branch + year (`SH-2026-000001`, a failed checkout burns no number), receipts / payments / refunds **append-only** by grants · **refunds** (partial, never more than paid even in parallel, own gap-free numbers `R-…`, reason in the audit log, `finance.correct` only) · card numbers **refused** (Luhn check), only the terminal reference kept · **receipt PDF** (headless Chrome, Arabic / English per customer, 80 mm, QR with keyed verification code, private storage, 5-minute links) · **WhatsApp receipt** through the outbox after commit, only with consent, PDF link inside, delivery status sending / sent / failed, resend never charges again · WhatsApp Cloud API provider · **Android** 13 checkout, 14 payment (cash / KNET / card / split, change), 15 receipt (PDF, WhatsApp status, share, refund) | `Tests/Checkout` (7): 12 parallel checkouts -> 12 consecutive numbers; idempotent retry = one payment; WhatsApp with PDF sent < 60 s (one render ≈ 0.6 s); full backend suite 84/84; emulator walk-through order -> split payment -> receipt -> PDF -> refund |
| CI | GitHub Actions: backend (typecheck, build, migrate, RLS check, tests), Android (build + unit tests), web (lint + build), **security** (secrets, SAST, dependencies) | `.github/workflows` |

### 1.2 Started, not finished
| Item | What is missing |
|---|---|
| Phase 4 leftovers | plate model: 88 % on 50 real Kuwaiti photos - consented pilot photos (capture is built: owner switch on S8, export with `npm run Plate_Training_Export`) + the v2.2 reader run on Colab; live camera scan on a real phone; Inference Service image built and run on the private host (Dockerfile + `Deploy/Inference_Compose.yml` ready, not built here); LiteRT int8 detector (ONNX Runtime today, +18 MB per ABI) |
| Phase 5 leftovers | checkout **p95 < 500 ms** must be measured next to the database (from a laptop: 12 parallel checkouts p95 ≈ 10 s, all EU round trips queued behind the gap-free number lock); real WhatsApp needs a Meta Business account + an approved `receipt` template (`MESSAGING_PROVIDER=whatsapp_cloud`); production API image needs Chromium + Arabic fonts for PDFs; item discounts (spec ORD, `finance.correct` / cap) not built; terminal references stored in clear (no card data - spec asks to encrypt them); cash drawer close is phase 7 |
| Phase 3 leftovers | none (Android screens wired; checkout 13-15 is phase 5) |
| Phase 2 leftovers | worker list **p95 < 300 ms** with 1,000 workers must be measured next to the database (query itself 0.2–5 ms; from a laptop ≈ 500 ms of network round trips); Google Maps editor for S4 (needs a Maps API key — a drawn map + coordinates today); real face engine (Phase 6, Abdelrahman / Omar); anonymise + hard delete of workers; worker documents (W3 tab) |
| Phase 1 gate leftovers | idempotency **< 5 ms p95** must be measured next to the database (from a laptop the two extra statements cost ≈ 135 ms of network round trips); the first green run of `Security_Ci` on GitHub; a real SMS provider for reset codes (console provider today); phone numbers for workers come with W2 |
| Android screens | dashboard, attendance, finance, payments list, cash drawer and data screens still use sample data (their phases: 6-8) |
| AI plate model | pipeline + notebook ready; **no model trained yet**, no real Kuwaiti plate photos yet |
| Security hardening | certificate pinning (SEC-03); master key in a cloud KMS instead of `.env` |

### 1.3 Not started
| Area | Items |
|---|---|
| Owner set-up | S3 setup wizard, S4 branches + geofence, W1–W7 workers lifecycle, W4 face enrolment |
| Business core | item discounts, cash drawer close (phase 7) |
| Attendance | check-in sequence (face + liveness + geofence), pings, board, corrections |
| Money & reports | accounting journal, cash drawer close, dashboards, reports, Excel import/export, notifications, offline sync |
| AI | trained face / liveness models, face + liveness on the Inference Service, model registry + signed packages, per-station fine-tune jobs |
| iOS | the whole app (SwiftUI) |
| Company side | SMS/WhatsApp provider for invitations, support access (S9), billing, station deletion + export, legal pages (Kuwait CITRA data-privacy notice), sitemap |
| Operations | production hosting, VPN / IP allowlist for the Admin side, backups + restore drill, monitoring + alerting, load / security test environments |

## 2. Phase plan

Each phase lists **scope · owners · exit gate**. The gate always includes the four test families of section 3 (functional, security, performance, latency) at the level that phase needs. iOS (Fares) follows Android by about one phase on the same APIs.

| Phase | Weeks | Scope | Main owners |
|---|---|---|---|
| **1. Security foundation** | 1–3 | idempotency store + interceptor · station audit (hash chain) · Crypto_Service + station key at station creation · outbox + relay · forgot password + owner unlock · CI security gates | Ahmed A., Mostafa (CI) |
| **2. Owner set-up & workers** | 3–6 | S3 wizard · S4 branches + geofence editor · W1–W7 workers · W4 face enrolment (fake engine first) · roles screen wired · plan seat limits | Mostafa (API), Mongi, Fares, Abdelrahman |
| **3. Catalog, customers, vehicles** | 6–9 | services + price history · customers (encrypted phone + HMAC search) · vehicles + **Kuwaiti plate key** `CODE-NUMBER` · 2D car map data · plate AI v0 trained on Kaggle | Mostafa, Mongi, Fares, Abdelrahman (AI) |
| **4. Orders + plate scan** | 9–14 | orders state machine, items, assignees, timers · plate scan on phone (LiteRT / Core ML) + Inference Service fallback · **pilot capture of real Kuwaiti plates** (consented) | Ahmed A., Abdelrahman, Omar, Mongi |
| **5. Checkout & payments** | 14–17 | gap-free receipts (KWD, 3 decimals, no VAT unless a station enables it) · cash / KNET / card / split · refunds · WhatsApp receipts via outbox | Fares, Mostafa |
| **6. Attendance** | 17–21 | check-in sequence (face + liveness + geofence + device integrity) · pings · board · corrections · manual fallback | Ahmed A., Abdelrahman, Omar |
| **7. Money & dashboards** | 21–24 | journal, cash drawer close, dashboards, finance + performance reports | Mostafa, Fares |
| **8. Data & resilience** | 24–26 | Excel import/export (undo 24 h) · notifications · offline sync (orders 8 h offline) · audit UI | Mostafa, Ahmed A., Mongi |
| **9. Per-station AI & company ops** | 26–28 | fine-tune jobs + promotion rule · signed model packages · support access (S9) · billing basics · deletion + export | Omar, Abdelrahman, Ahmed A. |
| **10. Hardening** | 28–32 | external pen-test + fixes · full load / soak / spike · latency under bad networks · DR drill · accessibility · legal review (Kuwait) | everyone |
| **11. Pilot → launch** | 32–36 | 1–2 Kuwaiti stations for 4 weeks · daily monitoring · launch checklist · go-live | everyone |

### 2.1 Exit gates per phase (summary)
| Phase | Functional gate | Security gate | Performance / latency gate |
|---|---|---|---|
| 1 | duplicate POST with same key never creates twice; audit chain verifies; secrets encrypted at rest | gitleaks, Semgrep, CodeQL, `npm audit` (no high) green in CI; RLS check green | idempotency adds < 5 ms p95 |
| 2 | owner adds a worker who signs in on a second phone | IDOR tests: every `/workers/{id}` with another station's id → 404 | worker list p95 < 300 ms (1,000 workers) |
| 3 | plate key `12-34567` unique per station; customer search by phone works without plaintext | encrypted columns never in logs / exports; HMAC search only | search p95 < 250 ms with 100 k customers |
| 4 | worker opens an order from a scan in < 30 s | uploads: signed URLs only, 5 MB / type checks; inference service private | plate scan < 1.5 s on device; fallback p95 < 1 s server |
| 5 | receipts gap-free under concurrency; refunds audited | money endpoints idempotent; amount tampering rejected; no card data stored | checkout p95 < 500 ms; WhatsApp sent < 60 s |
| 6 | check-in only inside geofence with a live face | spoof attacks (photo / video / mask / fake GPS) refused (APCER ≤ 2 %) | check-in < 4 s on 4G |
| 7 | drawer close matches payments to the fils | reports respect role scopes | dashboard p95 < 800 ms (1 year of data) |
| 8 | 8 h offline then sync with zero duplicates | import validates every row; formula injection blocked in exports | import 5,000 rows < 60 s |
| 9 | fine-tune promoted only when better | model packages signed + per-station encrypted; one station never gets another's model | package download < 15 MB |
| 10 | full regression green | **external pen-test: no open critical / high** | load + soak + spike targets met (section 5) |
| 11 | pilot KPIs met | incident runbook tested | real-world p95 within budget for 14 days |

## 3. Test strategy (every phase)

| Level | Tool | Runs | Covers |
|---|---|---|---|
| Unit | Jest (backend), JUnit + Turbine (Android), XCTest (iOS), pytest (AI utils) | every push | rules, money math (fils), plate normaliser, state machines |
| API integration | Jest + Supertest against a real migrated DB | every push (CI) | each endpoint: happy path, validation, permissions, **cross-station isolation** |
| Contract | `Api_Contract/Open_Api.yaml` + Schemathesis | nightly | API matches the contract; fuzzes inputs |
| Web E2E | Playwright (Chromium + WebKit, AR + EN) | every PR | request form, activation, admin flows, 2FA |
| Mobile UI | Compose UI tests / Espresso; XCUITest | every PR (emulator) | sign-in, set-up, scan → order → checkout |
| AI | notebook evaluation cells + model cards | every model version | exact match day / night, row agreement, FAR / FRR, APCER / BPCER, latency |
| Regression pack | all of the above | before every release | nothing that worked breaks |

Rules: every bug gets a test first · every new endpoint ships with a permission test **and** a cross-station test · coverage target 80 % on services that touch money, identity or attendance.

## 4. Security & vulnerability testing

### 4.1 Automatic (CI, every push / PR)
| Check | Tool | Blocks merge when |
|---|---|---|
| Secrets in code | **gitleaks** | any finding |
| Static analysis | **Semgrep** (OWASP + Node/React/Kotlin rules) + **GitHub CodeQL** | high / critical |
| Dependencies | `npm audit`, **Dependabot**, OSV-Scanner (Gradle + npm + pip) | high / critical without a fix plan |
| Container / IaC | **Trivy** (images, Dockerfiles) | critical |
| Database isolation | `Db_Rls_Check` + cross-station test suite | any table without forced RLS, any leak |
| Mobile static | **MobSF** on every release APK / IPA | high findings (debuggable, cleartext, exported components) |

### 4.2 Scheduled
| Test | Tool / method | When |
|---|---|---|
| Dynamic scan (DAST) | **OWASP ZAP** baseline on every staging deploy, full active scan weekly | staging |
| API fuzzing | Schemathesis (contract-driven) + ZAP API scan | nightly |
| Auth attacks | scripted: brute force + lockout, token replay, refresh reuse, 2FA code replay, JWT `alg=none` / wrong key, expired / restricted tokens | every release |
| Access control | automated IDOR matrix: every role × every endpoint × own / other station → expected 200 / 403 / 404 | every release |
| Mobile | OWASP **MASVS L2** checklist, Frida / objection root + hook tests, certificate pinning bypass attempt | phase 4, 6, 10 |
| Biometric | presentation-attack tests (printed photo, screen replay, video, 3D mask), fake GPS apps | phase 6, 10 |
| External pen-test | independent firm, web + API + mobile, **OWASP ASVS L2** scope | phase 10 (and yearly) |
| Supabase | Security Advisor + Performance Advisor review | every migration |

### 4.3 Vulnerability handling
| Severity | Fix within | Release |
|---|---|---|
| Critical | 24 h (hotfix) | blocked |
| High | 7 days | blocked |
| Medium | 30 days | allowed with a ticket |
| Low | next phase | allowed |

## 5. Performance & low-latency testing

### 5.1 Budgets (targets)
| What | Target |
|---|---|
| API reads | p95 < 300 ms, p99 < 800 ms |
| API writes (orders, payments) | p95 < 500 ms |
| Check-in end to end | < 4 s on 4G |
| Plate scan on phone | < 1.5 s (detector + line reader) |
| Server plate fallback | p95 < 1 s |
| App cold start | < 2 s on a mid-range Android (Samsung A-series), 60 fps scrolling |
| Websites | LCP < 2.5 s, INP < 200 ms, CLS < 0.1 on 4G (Lighthouse CI ≥ 90) |
| Error rate under load | < 0.1 % |

### 5.2 Load tests (k6, staging sized like production)
| Scenario | Shape | Pass when |
|---|---|---|
| Normal day | 50 stations × 20 workers, realistic mix (scan, order, checkout, check-in) | budgets met |
| Morning check-in spike | 1,000 check-ins in 10 minutes | check-in p95 < 2 s server side |
| Stress | ramp until errors > 1 % | find the limit; must be ≥ 3× normal day |
| Soak | normal day for 8 hours | no memory growth, no connection leaks, stable p95 |
| Database | `EXPLAIN ANALYZE` on every new query, index review, pooler limits | no sequential scans on hot paths |

### 5.3 Low-latency & bad-network tests
| Test | How | Pass when |
|---|---|---|
| Slow / unstable mobile network | Android emulator network profiles (EDGE, 3G, 4G), Apple Network Link Conditioner, packet loss 5–10 % | no frozen UI, retries succeed, no duplicate orders |
| High latency to the server | **toxiproxy** in front of the API (+300 ms, jitter) | flows complete; timeouts handled gracefully |
| Offline | airplane mode for 8 h, then reconnect | orders sync with zero duplicates (idempotency keys) |
| Region latency | hosting region close to Kuwait (Middle East / EU-Central), measured from a Kuwaiti 4G line | API RTT within budget |
| Device performance | Android **Macrobenchmark + Baseline Profiles**, Perfetto traces; Xcode Instruments | cold start and scroll targets met |
| AI on device | benchmark on 3 reference phones (low / mid / high) | plate < 1.5 s, face < 1 s on the mid phone |
| Web | Lighthouse CI + WebPageTest from the Middle East region | Core Web Vitals green |

## 6. Environments & release gates
| Environment | Purpose | Data |
|---|---|---|
| Local | development | seed data only |
| CI | automated tests | fresh migrated DB per run |
| Staging | ZAP, k6, Playwright, pilot rehearsal | synthetic data, production-like size |
| Production | stations | real data, encrypted, backups + restore drill monthly |

**Every release needs:** CI green · no open critical / high vulnerability · regression pack green · performance budgets met on staging · migration tested on a production copy · rollback plan written.

## 7. Risks to watch
| Risk | Mitigation |
|---|---|
| No public Kuwaiti plate data | synthetic generator + consented pilot capture + per-station fine-tune |
| Plate types / colours not confirmed | confirm with Kuwait MOI rules in phase 3 before training v1 |
| Face model licence (research datasets) | choose licensed data or a licensed SDK before launch |
| Data-privacy rules for biometrics in Kuwait | legal review of the CITRA data-privacy regulation in phase 10 (earlier for consent forms) |
| KNET integration details | start the acquirer onboarding in phase 3 (lead time) |
| Small team, parallel work | contract-first APIs, fake engines for AI, weekly integration demo |
