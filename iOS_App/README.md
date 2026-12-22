# Warshtek iOS app (ورشتك)

The SwiftUI version of the Warshtek station app. It does everything the Android app (`Android_App/`) does, for the same
backend (`Backend/`, contract in `Api_Contract/Open_Api.yaml`) and the same launch market (Kuwait: KWD with 3 decimals,
Kuwaiti plates, +965 phones, Arabic right-to-left and English).

- iOS 17+, iPhone only, SwiftUI with the Observation framework (`@Observable`), async/await and `URLSession`.
- **No third-party packages.** Apple frameworks only: AVFoundation (camera), Vision (on-device plate reading),
  CoreLocation (check-in geofence), MapKit (branch geofence), Charts (owner dashboards), PhotosUI (station logo),
  Core Image (2-step QR), Security (Keychain).
- The app only ever talks to **our backend**, with our own JWT (access + refresh). It holds no Supabase or other
  service keys. Tokens are kept in the Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).

> **Important:** this code was written on a Windows PC with no Xcode or Swift toolchain, so **it has never been compiled
> or run.** Expect a first round of compiler fixes. Everything that could not be checked is listed under
> [Not verified](#not-verified) below.

## Layout

```
iOS_App/
  project.yml                 XcodeGen spec (the .xcodeproj is generated, not committed)
  Config/                     Debug / Release / Shared .xcconfig (+ your own Local.xcconfig, git-ignored)
  Warshtek/
    App/                      @main app, App_State, Info.plist, assets, InfoPlist.strings (en / ar usage texts)
    Core/
      Network/                Api_Client (auth headers, idempotency keys, 401 -> one refresh), endpoints, Codable models
      Security/               Keychain store, Session_Store (tokens, station binding, language)
      Design_System/          colours, fonts, shared components, strings (en / ar), error texts
      Util/                   money (fils <-> KWD), tax maths, plate keys, dates (Asia/Kuwait)
    Features/
      Auth/                   S1 bind phone, 01 sign in + 2-step code, S2 first-time set-up, station logo cache
      Station/                tabs, navigation, access rules, worker home, offline queue
      Attendance/             face check-in / check-out, location, attendance board, location pings
      Cars/                   plate scan (Vision + server fallback), new car, returning car, history, customer
      Orders/                 repairs, in progress, checkout, payment, receipt, refunds, order photos / voice notes
      Owner/                  dashboard, performance, finance, payments, cash drawer
      Team/                   workers list, add worker wizard, worker profile, face enrolment, account security
      Setup/                  station set-up wizard, branches + geofence map, worker account, tax, roles
      System/                 Excel export, activity log, notifications, settings, plan, AI, support, offline, my account
    Testing_Support/          Ui_Test_Stub (Debug only): stubbed API for the UI tests
  Warshtek_Tests/             unit tests (XCTest) + Fixtures/*.json
  Warshtek_UI_Tests/          UI smoke test (XCUITest)
```

Screen names and numbers follow the Android app (`Feature_*` modules) so the two can be compared side by side.

## Build and run

Needs a Mac with **Xcode 15.3 or newer** (Swift 5.10) and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
brew install xcodegen
cd iOS_App
xcodegen generate          # writes Warshtek.xcodeproj from project.yml
open Warshtek.xcodeproj
```

Pick the **Warshtek** scheme and an iPhone simulator, then Run (⌘R). Run `xcodegen generate` again whenever files are
added or removed. The project file is generated, so don't edit it by hand.

For a real iPhone, choose your team under *Signing & Capabilities*, or put it in `Config/Local.xcconfig`:

```
DEVELOPMENT_TEAM = ABCDE12345
```

### Which backend the app talks to

| Build | Default address | Where it is set |
|---|---|---|
| Debug | `http://localhost:3000/v1/` | `Config/Debug.xcconfig` |
| Release | `https://api.carservices.app/v1/` | `Config/Release.xcconfig` |

The address goes into Info.plist as `API_BASE_URL`. To change it:

1. **Your own machine only:** create `Config/Local.xcconfig` (it is git-ignored) and override it there. Note `//` starts a
   comment in xcconfig files, so the URL is written with `$()`:
   ```
   API_BASE_URL = http:/$()/192.168.1.20:3000/v1/
   ```
   That is the address to use for a real iPhone on the same Wi-Fi as the Mac running the backend. The simulator can use
   `localhost`.
2. **Debug only, without rebuilding:** set the environment variable `WARSHTEK_API_URL` in *Edit Scheme → Run → Arguments*.

Plain `http://` is allowed only for local-network addresses (`NSAllowsLocalNetworking`); every other host must use https.

Start the backend first (`Backend/`, port 3000). The first screen asks for the station code, the same one the Android app
uses.

## Tests

From Xcode: ⌘U. From the command line:

```sh
xcodebuild test -project Warshtek.xcodeproj -scheme Warshtek \
  -destination 'platform=iOS Simulator,name=iPhone 15'
```

**Unit tests** (`Warshtek_Tests`) run with no backend: every request is answered by a `URLProtocol` stub.

- `Api_Client_Tests`: headers (Accept-Language, X-App-Version, Bearer), Idempotency-Key on POST, query encoding,
  problem+json, offline, refresh-once-on-401 (including three parallel calls sharing one refresh), multipart check-in, raw exports.
- `Model_Decoding_Tests`: decodes a JSON fixture of every main model and checks the defaults for missing keys.
- `Util_Tests`: tax maths (added / included, half-up rounding, the 0-25% rule), Kuwaiti plate keys and phones,
  KWD formatting and parsing (Arabic digits), Asia/Kuwait dates.
- `Strings_Tests`: English and Arabic tables have the same keys, error texts exist in both, RTL layout direction.
- `View_Model_Tests`: bind, sign in (signed in, 2-step email code, first-time set-up, wrong password, offline), orders,
  tax form and save, branch geofence radius clamp and If-Match, add-worker form rules.

**UI tests** (`Warshtek_UI_Tests`) launch the app with `-ui-testing`. Debug builds then swap in `Ui_Test_Stub`: an
in-memory session and a stubbed API, so no backend, network or Keychain is touched. The smoke test covers
bind (`DEMO01`) → sign in → worker home, plus the wrong-code and wrong-password paths. The stub's test credentials are in
`Warshtek/Testing_Support/Ui_Test_Stub.swift`; that code is compiled out of Release builds.

## TestFlight

1. In App Store Connect, create the app with bundle id `com.carservices.app` (Debug builds use `com.carservices.app.debug`
   so they install side by side).
2. Check the Release address in `Config/Release.xcconfig`, and raise `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` in
   `Config/Shared.xcconfig`. The build number must go up for every upload.
3. In Xcode, select *Any iOS Device (arm64)* and choose *Product → Archive*.
4. In the Organizer, choose *Distribute App → App Store Connect → Upload*. Automatic signing creates the distribution
   certificate and profile for your team.
5. In App Store Connect → TestFlight, answer the export-compliance question. The app uses only standard HTTPS/TLS, so
   *No* to proprietary encryption. Then add internal testers, or submit for beta review to reach external testers.
6. Fill in the App Privacy answers: camera (plates, face check-in), location while in use (check-in geofence) and face
   data processed by our own server for attendance. The permission texts, in English and Arabic, are in
   `Warshtek/App/*.lproj/InfoPlist.strings`.

## Not verified

Nothing below has been compiled or run (no Mac, Xcode or Swift on the machine it was written on):

- **The whole build.** Expect compiler errors: typos, `Sendable` / main-actor isolation warnings under Swift 6
  checking, type-checker timeouts in the larger SwiftUI bodies, and the `nonisolated(unsafe)` statics in the test
  stub, which need Swift 5.10.
- **All tests**, unit and UI. Fixtures were written to the backend contract, not captured from a running server.
- **XcodeGen output**: that `Warshtek_Tests/Fixtures/*.json` land in the test bundle's resources, the `#include?`
  of `Local.xcconfig`, `$()` in URLs, and that the scheme runs both test targets.
- **Decoding defaults**: every model decodes missing keys to the same defaults as Android (custom `init(from:)`),
  checked by reading only.
- **Camera**: preview rotation, front-camera mirroring and the upright JPEG for face frames on different devices.
- **Vision plate reading** accuracy on real Kuwaiti plates (`Plate_Reader`, version `ios-vision-1`), and when the
  server `/plates/recognize` fallback triggers.
- **Location**: the check-in fix timeout race in `Location_Fix`, and mock-location detection
  (`CLLocation.sourceInformation`, iOS 15+). That reports only simulated locations, not every spoofing method.
- **Jailbreak check** (`Device_Integrity`): a simple file and URL-scheme heuristic, always false in the simulator.
- **Keychain** on a fresh install after deleting the app: Keychain items survive uninstall, so `Session_Store` drops stored
  tokens when the station binding (kept in UserDefaults, which is wiped) is gone.
- **MapKit geofence**: the long-press-to-move-centre gesture may compete with map panning.
- **Charts** layout on small screens and in RTL.
- **Voice notes and photos** on orders: AVAudioRecorder and AVPlayer, signed-URL upload and download.
- **Station logo**: PhotosPicker → 512 px PNG upload (always `image/png`), and the logo cache.
- **File export** (`.fileExporter`) of xlsx / csv / pdf from the Excel screen.
- **Fonts**: IBM Plex Sans Arabic is not bundled; `Car_Font` checks for it and otherwise uses the system font (SF Arabic).
  To ship it, add the .ttf files to the target and list them under `UIAppFonts`.
- **SVG app logo** rendering from the asset catalog (`preserves-vector-representation`).
- **Worker home** polls orders twice: the home tiles and the order list each run their own 30 s loop. Harmless, but
  it could share one view model.
- **2-step QR code**: Core Image `qrCodeGenerator` scaling and sharpness.
- **NSAllowsLocalNetworking** being enough for `http://` to a Mac on the local Wi-Fi.
- **Subscription, reports and car times (added December 2026)**: the trial banner (`Subscription_Banner`), the
  "not in your plan" sheet after a 402 `FEATURE_NOT_IN_PLAN` (`Api_Client.onFeatureLocked`), the plan screen (choose a
  plan, pay on the gateway's page via `openURL`, then a 3-second `billing/payments/check` loop), invoice PDFs, the
  accounting reports screen (PDF / Excel / XBRL), the time-at-station price in Settings, and "Car out now" on the
  order screen after a second plate scan. Also the add-worker SMS/email link choice, new-password links from the
  worker's account screen, and "Forgot password?" by SMS or email. The activation and new-password links themselves
  open the public website page, so they work in Safari with no app screen.
