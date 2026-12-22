import SwiftUI
import AVFoundation
import ImageIO

/*
 * Attendance on the phone (screens 03-06 + 17). The phone only collects: 5 upright front-camera frames (frontal ->
 * head turned the asked way -> frontal), one GPS fix with the simulated-location flag, and a jailbreak hint.
 * Every decision (face match, liveness, head turn, geofence) is made by the server; frames are sent once over TLS
 * and never saved on the phone.
 */

/// Upright JPEG, long side at most 960 px (Android FaceShutter).
@MainActor
func faceShot(_ camera: Camera_Session) async -> Data? {
    guard let frame = camera.snapshot() else { return nil }
    return await Task.detached(priority: .userInitiated) { Image_Tools.jpeg(frame, maxSide: 960, quality: 0.88) }.value
}

/// The round front-camera window with a progress ring.
struct Face_Window: View {
    let session: AVCaptureSession
    let progress: Double
    let tint: Color
    /// Where the round camera window is on screen (global coordinates) - used by the screen light.
    var onCircle: ((CGRect) -> Void)? = nil
    var body: some View {
        ZStack {
            Ring_Progress(fraction: progress, lineWidth: 6, color: tint)
            Camera_Preview(session: session)
                .clipShape(Circle())
                .overlay(Circle().stroke(.white, lineWidth: 2))
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { onCircle?($0) }
                .padding(14)
        }
        .aspectRatio(1, contentMode: .fit)
        .padding(.horizontal, 40)
        .animation(.easeInOut(duration: 0.4), value: progress)
    }
}

/// A chip like "LIVE" / "Liveness on".
struct Scan_Chip: View {
    let text: String
    let color: Color
    var live: Bool = false
    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7).opacity(live ? 1 : 0.7)
            Text(text).font(Car_Font.tiny).foregroundStyle(Car_Colors.navy)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(Car_Colors.surface, in: Capsule())
    }
}

/* ===================================================================== screen light */

/// Below this mean brightness (0-255) of the middle of a frame the room is too dark for the liveness check:
/// the screen lights the face (white screen + full brightness) for the capture burst.
let darkRoomLuma = 70.0

/// Mean brightness (0-255) of the middle 40 % of a JPEG frame, where the face is.
func centreLuma(_ jpeg: Data) -> Double {
    guard let src = CGImageSourceCreateWithData(jpeg as CFData, nil),
          let img = CGImageSourceCreateThumbnailAtIndex(src, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                                                  kCGImageSourceThumbnailMaxPixelSize: 64] as CFDictionary)
    else { return 255 }
    let w = img.width, h = img.height
    var px = [UInt8](repeating: 0, count: w * h * 4)
    guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return 255 }
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    var sum = 0.0, n = 0.0
    for y in (h * 3 / 10)..<max(h * 3 / 10 + 1, h * 7 / 10) {
        for x in (w * 3 / 10)..<max(w * 3 / 10 + 1, w * 7 / 10) {
            let i = (y * w + x) * 4
            sum += 0.299 * Double(px[i]) + 0.587 * Double(px[i + 1]) + 0.114 * Double(px[i + 2]); n += 1
        }
    }
    return n > 0 ? sum / n : 255
}

/// Full screen brightness while the light is on; the previous brightness is given back afterwards.
@MainActor
final class Screen_Brightness {
    private var saved: CGFloat?
    private var screen: UIScreen? { (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.screen }
    func on() { guard let screen, saved == nil else { return }; saved = screen.brightness; screen.brightness = 1 }
    func off() { if let saved, let screen { screen.brightness = saved }; saved = nil }
}

/// White screen with a round hole over the camera window, so the phone's screen lights the face in a dark room.
struct Screen_Light: View {
    let hole: CGRect
    let prompt: String
    var body: some View {
        GeometryReader { g in
            let origin = g.frame(in: .global).origin
            ZStack {
                Color.white
                    .mask {
                        ZStack {
                            Rectangle()
                            Circle().frame(width: hole.width, height: hole.height)
                                .position(x: hole.midX - origin.x, y: hole.midY - origin.y)
                                .blendMode(.destinationOut)
                        }
                        .compositingGroup()
                    }
                VStack(spacing: 6) {
                    Spacer()
                    Text(prompt).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk).multilineTextAlignment(.center)
                    Text(l("Low light: the screen is lighting your face", "إضاءة منخفضة: الشاشة تضيء وجهك"))
                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center)
                }
                .padding(.horizontal, 24).padding(.bottom, 120)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(true)
    }
}

/* ===================================================================== 03 check-in / out */

private enum Check_Stage: Int, Comparable {
    case ready, locating, look, turn, back, sending
    static func < (a: Check_Stage, b: Check_Stage) -> Bool { a.rawValue < b.rawValue }
}

struct Check_In_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var camera = Camera_Session(position: .front)
    @State private var location = Location_Fix()
    @State private var me: AttendanceMe?
    @State private var stage = Check_Stage.ready
    @State private var direction = "left"
    @State private var error: UiError?
    @State private var granted = false
    @State private var light = false                 // screen light on (dark room)
    @State private var hole: CGRect = .zero
    @State private var brightness = Screen_Brightness()

    private var kind: String { me?.checkedIn == true ? "out" : "in" }

    var body: some View {
        let busy = stage != .ready
        let turnLeft = direction == "left"
        let prompt: String = {
            switch stage {
            case .ready: return l("Center your face in the circle", "ضع وجهك داخل الدائرة")
            case .locating: return l("Getting your location…", "جارٍ تحديد موقعك…")
            case .look: return l("Look straight at the camera", "انظر مباشرة إلى الكاميرا")
            case .turn: return turnLeft ? l("Turn your head to your LEFT", "أدر رأسك إلى يسارك") : l("Turn your head to your RIGHT", "أدر رأسك إلى يمينك")
            case .back: return l("Look back at the camera", "انظر إلى الكاميرا مرة أخرى")
            case .sending: return l("Hold on… checking", "لحظة… جارٍ التحقق")
            }
        }()
        let progress: Double = [0, 0.1, 0.3, 0.55, 0.8, 0.95][stage.rawValue]
        Car_Page(title: kind == "out" ? l("Face check-out", "تسجيل الانصراف بالوجه") : l("Face check-in", "تسجيل الحضور بالوجه"),
                 subtitle: me?.branches.first?.name, onBack: { nav.back() }) {
            HStack(spacing: 8) {
                Scan_Chip(text: "LIVE", color: Car_Colors.orange, live: busy)
                Scan_Chip(text: l("Liveness on", "التحقق الحي"), color: Car_Colors.teal)
                Scan_Chip(text: l("Real GPS only", "GPS حقيقي فقط"), color: Car_Colors.teal)
            }
            .frame(maxWidth: .infinity)
            if let error { Error_Note(text: error.text) }
            if granted { Face_Window(session: camera.session, progress: progress, tint: stage == .turn ? Car_Colors.amber : Car_Colors.teal,
                                     onCircle: { hole = $0 }) }
            HStack(spacing: 8) {
                if stage == .turn {
                    // "your left" on a mirrored selfie preview is the screen's left
                    Image(systemName: turnLeft ? "arrow.left" : "arrow.right").font(.system(size: 22, weight: .bold)).foregroundStyle(Car_Colors.amber)
                }
                Text(prompt).font(Car_Font.headline).foregroundStyle(Car_Colors.navy).multilineTextAlignment(.center)
            }
            .environment(\.layoutDirection, .leftToRight)
            .frame(maxWidth: .infinity)
            Glass_Card(padding: 14) {
                Text(l("VERIFICATION", "التحقق")).font(Car_Font.tiny).tracking(1.4).foregroundStyle(Car_Colors.textSecondary)
                Verify_Row(ok: stage > .locating ? true : nil, text: l("Inside the branch · real GPS, checked on the server", "داخل الفرع · GPS حقيقي، يُتحقق منه على الخادم"))
                Verify_Row(ok: nil, text: l("Live person · head turn + passive check", "شخص حي · إدارة الرأس + فحص تلقائي"))
                Verify_Row(ok: nil, text: l("Face match · compared with your template only", "تطابق الوجه · مقارنة بقالبك فقط"))
            }
            Label(l("Photos are checked once and never saved. Only an encrypted template is kept.", "تُفحص الصور مرة واحدة ولا تُحفظ. يُحفظ قالب مشفّر فقط."), systemImage: "lock.shield")
                .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary).frame(maxWidth: .infinity)
        } bottom: {
            Floating_Action_Bar {
                if !granted {
                    Car_Button(title: l("Allow camera and location", "اسمح بالكاميرا والموقع"), systemImage: "shield") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                } else if me?.faceEnrolled == false {
                    Car_Button(title: l("Face not enrolled - ask your manager", "الوجه غير مسجل - راجع المدير"), enabled: false) {}
                } else if busy {
                    Car_Button(title: l("Checking…", "جارٍ التحقق…"), busy: true) {}
                } else {
                    Car_Button(title: kind == "out" ? l("Check out", "سجّل الانصراف") : l("Start face check", "ابدأ التحقق بالوجه"), systemImage: "faceid", enabled: me != nil) {
                        Task { await run() }
                    }
                    .accessibilityIdentifier("start_face_check")
                }
                Ghost_Button(title: l("Having trouble? Ask your manager", "مشكلة؟ اطلب من المدير")) { nav.back() }
            }
        }
        .task {
            let cam = await Camera_Session.requestAccess()
            let loc = await location.requestAccess()
            granted = cam && loc
            if granted { _ = await camera.start() }
            let r = await apiCall { try await app.api.attendanceMe() }
            me = r.value
            error = r.error
        }
        .overlay { if light { Screen_Light(hole: hole, prompt: prompt) } }
        .onDisappear { camera.stop(); brightness.off() }
    }

    private func run() async {
        error = nil
        stage = .locating
        guard let fix = await location.current() else { error = UiError(code: "LOCATION_UNAVAILABLE"); stage = .ready; return }
        let k = kind
        let c = await apiCall { try await app.api.attendanceChallenge(ChallengeRequest(kind: k)) }
        guard case .success(let challenge) = c else { error = c.error; stage = .ready; return }
        direction = challenge.direction
        var frames: [Data] = []
        func take() async { if let shot = await faceShot(camera) { frames.append(shot) } }
        func wait(_ ms: UInt64) async { try? await Task.sleep(nanoseconds: ms * 1_000_000) }
        stage = .look
        // dark room: light the face with the screen for the whole burst (the camera needs ~0.5 s to adjust)
        if let probe = await faceShot(camera), centreLuma(probe) < darkRoomLuma {
            light = true; brightness.on(); await wait(500)
        }
        await wait(600); await take(); await wait(250); await take()
        stage = .turn; await wait(1600); await take()
        stage = .back; await wait(1300); await take(); await wait(250); await take()
        if light { light = false; brightness.off() }
        if frames.count < 3 { error = UiError(code: "CAMERA_UNAVAILABLE"); stage = .ready; return }
        stage = .sending
        let meta = CheckMeta(challengeId: challenge.challengeId, nonce: challenge.nonce, location: fix,
                             integrity: Device_Integrity.looksJailbroken ? CheckIntegrity(rooted: true) : nil)
        let toSend = frames
        let r = await apiCall { () async throws -> CheckResult in
            if k == "in" { return try await app.api.checkIn(meta: meta, frames: toSend) }
            return try await app.api.checkOut(meta: meta, frames: toSend)
        }
        frames.removeAll()
        stage = .ready
        guard case .success(let result) = r else { error = r.error; return }
        nav.lastCheck = result
        nav.lastCheckKind = k
        nav.replace(result.result == "accepted" ? .checkInOk : .checkInRefused)
    }
}

/* ===================================================================== 04 / 05 result */

func refusalText(_ reason: String?) -> (String, String) {
    switch reason {
    case "MOCK_LOCATION": return (l("Fake location detected", "تم اكتشاف موقع وهمي"), l("Turn off any location-changing app and try again.", "أوقف أي تطبيق يغيّر الموقع وحاول مرة أخرى."))
    case "OUTSIDE_GEOFENCE": return (l("You are outside the branch", "أنت خارج الفرع"), l("Move inside the branch area and try again.", "ادخل نطاق الفرع وحاول مرة أخرى."))
    case "GPS_INACCURATE": return (l("GPS is not precise enough", "الموقع غير دقيق"), l("Step outside or near a window for a few seconds.", "اخرج أو اقترب من نافذة لبضع ثوانٍ."))
    case "INTEGRITY_FAILED": return (l("This phone cannot be used", "لا يمكن استخدام هذا الهاتف"), l("Jailbroken or modified phones cannot check in. Ask your manager.", "الهواتف المعدّلة لا يمكنها التسجيل. راجع المدير."))
    case "NO_FACE": return (l("We couldn't see your face", "لم نتمكن من رؤية وجهك"), l("Hold the phone at eye level, face fully in the circle.", "أمسك الهاتف بمستوى العين ووجهك داخل الدائرة."))
    case "ONE_PERSON": return (l("Only one person please", "شخص واحد فقط"), l("Make sure nobody else is in the picture.", "تأكد أن لا أحد غيرك في الصورة."))
    case "CHALLENGE_FAILED": return (l("Head turn not seen", "لم نرَ إدارة الرأس"), l("Turn your head the way the arrow shows, then look back.", "أدر رأسك باتجاه السهم ثم انظر للكاميرا."))
    case "TOO_DARK": return (l("Too dark", "الإضاءة ضعيفة"), l("Face a light and try again.", "واجه مصدر ضوء وحاول مرة أخرى."))
    case "TOO_BLURRY": return (l("The picture was blurry", "الصورة غير واضحة"), l("Hold the phone still.", "ثبّت الهاتف."))
    case "LIVENESS_UNSURE": return (l("We couldn't confirm it's you live", "لم نتأكد أنك أمام الكاميرا"), l("Try again in good light, without glasses or mask.", "حاول مرة أخرى في إضاءة جيدة بدون نظارة أو كمامة."))
    case "SPOOF_SUSPECTED": return (l("Check-in refused", "تم رفض التسجيل"), l("This looked like a photo or a screen. Your manager was told.", "بدا كصورة أو شاشة. تم إبلاغ المدير."))
    case "FACE_MISMATCH": return (l("Face not recognised", "لم يتم التعرف على الوجه"), l("Try again, or ask your manager to check you in.", "حاول مرة أخرى أو اطلب من المدير تسجيلك."))
    default: return (l("We couldn't check you in", "تعذّر تسجيل حضورك"), l("Try again, or ask your manager.", "حاول مرة أخرى أو راجع المدير."))
    }
}

struct Check_In_Result_Screen: View {
    @Environment(Station_Nav.self) private var nav
    let ok: Bool

    var body: some View {
        let r = nav.lastCheck
        let out = nav.lastCheckKind == "out"
        let accent = ok ? Car_Colors.teal : Car_Colors.orange
        let text: (String, String) = ok
            ? (out ? l("You're checked out", "تم تسجيل انصرافك") : l("You're checked in", "تم تسجيل حضورك"),
               (r?.record?.lateMinutes ?? 0) > 0 ? l("\(r?.record?.lateMinutes ?? 0) minutes late.", "متأخر \(r?.record?.lateMinutes ?? 0) دقيقة.") : l("Have a good shift!", "وردية موفقة!"))
            : refusalText(r?.reason)
        Car_Page(title: ok ? Screen.checkInOk.title : Screen.checkInRefused.title, onBack: { nav.back() }) {
            VStack(spacing: 12) {
                Image(systemName: ok ? "checkmark.circle.fill" : "nosign").font(.system(size: 100)).foregroundStyle(accent)
                Text(text.0).font(Car_Font.display).foregroundStyle(Car_Colors.navy).multilineTextAlignment(.center)
                Text(text.1).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 30)
            .accessibilityIdentifier(ok ? "check_ok" : "check_refused")
            Glass_Card {
                let place = r?.checks?.location
                Key_Value(key: l("Branch", "الفرع"), value: place?.branchName ?? "—")
                if let d = place?.distanceM, place?.inside != true { Key_Value(key: l("Distance", "المسافة"), value: "\(d) m") }
                if ok {
                    Key_Value(key: out ? l("Checked out", "الانصراف") : l("Checked in", "الحضور"), value: Date_Format.hhmm(out ? r?.record?.checkOutAt : r?.record?.checkInAt))
                }
                if ok && out, let w = r?.record?.minutesWorked { Key_Value(key: l("Worked", "مدة العمل"), value: Date_Format.hoursMinutes(w)) }
                if let live = r?.checks?.liveness {
                    Key_Value(key: l("Live check", "التحقق الحي"), value: live == "accept" ? l("Passed", "ناجح") : l("Not passed", "غير ناجح"))
                }
                if let matched = r?.checks?.faceMatched {
                    Key_Value(key: l("Face match", "تطابق الوجه"), value: matched ? l("Matched", "مطابق") : l("No match", "غير مطابق"))
                }
                if let m = r?.models, !m.livenessReleaseReady && !m.livenessApproved {
                    Text(l("Pilot face check (model \(m.liveness))", "فحص تجريبي (نموذج \(m.liveness))")).font(Car_Font.tiny).foregroundStyle(Car_Colors.textSecondary)
                }
            }
            if !ok {
                Glass_Card {
                    Car_Row(title: l("Still stuck?", "ما زالت المشكلة؟"), subtitle: l("Your manager can check you in manually from the attendance board.", "يمكن للمدير تسجيلك يدوياً من لوحة الحضور."), systemImage: "shield")
                }
            }
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: ok ? tr("done") : tr("try_again"), color: ok ? Car_Colors.navy : Car_Colors.orange) {
                    if ok { nav.home() } else { nav.replace(.checkIn) }
                }
            }
        }
    }
}

/* ===================================================================== 06 check-out summary */

struct Check_Out_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var me: AttendanceMe?
    @State private var error: UiError?

    var body: some View {
        let open = me?.open
        let minutes = open?.checkInAt.flatMap { Date_Format.parse($0) }.map { max(0, Int(Date().timeIntervalSince($0) / 60)) } ?? 0
        Car_Page(title: Screen.checkOut.title, subtitle: l("Today", "اليوم"), onBack: { nav.back() }) {
            if let error { Error_Note(text: error.text) }
            Glass_Card {
                HStack(spacing: 18) {
                    ZStack {
                        Ring_Progress(fraction: min(1, Double(minutes) / 480), lineWidth: 9, color: Car_Colors.amber)
                        Text(Date_Format.hoursMinutes(minutes)).font(.system(size: 22, weight: .heavy)).foregroundStyle(Car_Colors.navy)
                    }
                    .frame(width: 104, height: 104)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(open != nil ? l("On shift", "في الوردية") : l("Not checked in", "لم تسجل الحضور")).font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
                        Text(open != nil ? "\(l("Since", "منذ")) \(Date_Format.hhmm(open?.checkInAt))" : "—").font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
                        if let late = open?.lateMinutes, late > 0 { Text(l("\(late) min late", "متأخر \(late) د")).font(Car_Font.body).foregroundStyle(Car_Colors.orange) }
                    }
                }
            }
            Face_Data_Donation_Card()
            let recent = (me?.recent ?? []).filter { $0.status != "open" }.prefix(7)
            if !recent.isEmpty {
                Glass_Card {
                    Text(l("Last days", "الأيام الأخيرة")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                    ForEach(Array(recent)) { r in
                        Key_Value(key: "\(r.workDate ?? "")  \(Date_Format.hhmm(r.checkInAt)) → \(Date_Format.hhmm(r.checkOutAt))",
                                  value: Date_Format.hoursMinutes(r.minutesWorked ?? 0) + (r.status == "auto_closed" ? " ⚠" : ""))
                    }
                }
            }
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: me?.checkedIn == true ? l("Check out with my face", "سجّل الانصراف بوجهك") : l("Check in", "سجّل الحضور"), systemImage: "faceid") {
                    nav.replace(.checkIn)
                }
            }
        }
        .task {
            let r = await apiCall { try await app.api.attendanceMe() }
            me = r.value; error = r.error
        }
    }
}

/// The worker's OWN switch (shown only when the station donates, or already on): keep up to two small face pictures from
/// each check-in for Warshtek's anonymised liveness training. Nobody else can switch it on for them; OFF deletes them.
struct Face_Data_Donation_Card: View {
    @Environment(App_State.self) private var app
    @State private var consent: FaceDataConsent?
    @State private var busy = false
    @State private var error: UiError?

    var body: some View {
        Group {
            if let c = consent, c.stationDonates || c.granted {
                Glass_Card {
                    Text(l("Help make face check-in safer", "ساعد في جعل تسجيل الوجه أكثر أماناً")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                    Text(l("If you agree, up to two small pictures of your face from each check-in are given to Warshtek to train the fake-face detector. They are kept without your name, station or location, and never used to identify you. Saying no changes nothing for you. Switch it off at any time and the pictures not used yet are deleted.",
                           "إذا وافقت، تُعطى حتى صورتين صغيرتين لوجهك من كل تسجيل حضور إلى ورشتك لتدريب كاشف الوجوه المزيفة. تُحفظ بدون اسمك أو محطتك أو موقعك، ولا تُستخدم أبداً للتعرف عليك. الرفض لا يغير شيئاً بالنسبة لك. يمكنك الإيقاف في أي وقت وتُحذف الصور غير المستخدمة."))
                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    Toggle_Row(title: l("Share my check-in face pictures", "مشاركة صور وجهي عند الحضور"),
                               isOn: Binding(get: { c.granted }, set: { on in Task { await set(on, c) } }), enabled: !busy)
                    if let error { Error_Note(text: error.text) }
                }
            }
        }
        .task {
            if case .success(let c) = await apiCall({ try await app.api.faceDataConsent() }) { consent = c }
        }
    }

    private func set(_ on: Bool, _ c: FaceDataConsent) async {
        guard !busy else { return }
        busy = true
        let r = await apiCall { try await app.api.setFaceDataConsent(FaceDataConsentRequest(granted: on, acceptText: on ? c.textVersion : nil)) }
        if let v = r.value { consent = v }
        error = r.error
        busy = false
    }
}

/* ===================================================================== pings */

/// While the worker is checked in and the app is open: one location ping every `pingMinutes` (default 10).
/// The server refuses pings outside a shift, so nothing is tracked after check-out. No background tracking.
@MainActor
final class Attendance_Pinger {
    private let api: Api_Client
    private let location = Location_Fix()

    init(api: Api_Client) { self.api = api }

    func run() async {
        while !Task.isCancelled {
            let me = await apiCall { try await self.api.attendanceMe() }.value
            if me?.checkedIn == true, location.authorized, let fix = await location.current(), !fix.mock {
                let ping = LocationPing(at: Date_Format.iso(), lat: fix.lat, lng: fix.lng, accuracyM: fix.accuracyM)
                _ = await apiCall { try await self.api.attendancePings(PingBatch(pings: [ping])) }
            }
            let minutes = max(1, me?.pingMinutes ?? 10)
            try? await Task.sleep(nanoseconds: UInt64(minutes) * 60 * 1_000_000_000)
        }
    }
}

/* ===================================================================== 17 board */

private func stateLook(_ state: String) -> (String, Color) {
    switch state {
    case "in": return (l("On site", "في المحطة"), Car_Colors.teal)
    case "in_late": return (l("Late", "متأخر"), Car_Colors.amber)
    case "out": return (l("Left", "انصرف"), Car_Colors.navy)
    case "absent": return (l("Absent", "غائب"), Car_Colors.orange)
    case "not_yet": return (l("Not yet", "لم يصل"), Car_Colors.textSecondary)
    default: return (l("Off", "إجازة"), Car_Colors.outline)
    }
}

struct Attendance_Board_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var board: AttendanceBoard?
    @State private var error: UiError?
    @State private var filter = 0
    @State private var manual: BoardWorker?
    @State private var reason = ""
    @State private var busy = false
    @State private var dialogError: UiError?

    var body: some View {
        let t = board?.totals
        let expected = max(1, (t?.workers ?? 0) - (t?.off ?? 0))
        let shown = (board?.workers ?? []).filter { w in
            switch filter {
            case 1: return w.state == "in" || w.state == "in_late"
            case 2: return w.state == "in_late" || w.records.contains { $0.lateMinutes > 0 }
            case 3: return w.state == "absent" || w.state == "not_yet"
            case 4: return w.state == "off"
            default: return true
            }
        }
        Car_Page(title: Screen.attendance.title, subtitle: board?.date ?? l("Today", "اليوم"), onBack: { nav.back() }) {
            if let error { Error_Note(text: error.text) { Task { await load() } } }
            Glass_Card {
                HStack(spacing: 16) {
                    ZStack {
                        Ring_Progress(fraction: Double(t?.inside ?? 0) / Double(expected))
                        Text("\(t?.inside ?? 0)/\(expected)").font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
                    }
                    .frame(width: 90, height: 90)
                    VStack(alignment: .leading, spacing: 6) {
                        Status_Pill(text: "\(t?.inside ?? 0) \(l("on site", "في المحطة"))", color: Car_Colors.teal)
                        Status_Pill(text: "\(t?.late ?? 0) \(l("late", "متأخر"))", color: Car_Colors.amber)
                        Status_Pill(text: "\(t?.absent ?? 0) \(l("absent", "غائب")) · \(t?.notYet ?? 0) \(l("not yet", "لم يصل"))", color: Car_Colors.orange)
                    }
                }
            }
            Pill_Tabs(options: [(0, l("Everyone", "الكل")), (1, l("On site", "في المحطة")), (2, l("Late", "متأخر")), (3, l("Missing", "غائب")), (4, l("Off", "إجازة"))], selection: $filter)
            ForEach(shown) { w in
                let look = stateLook(w.state)
                let rec = w.records.first
                let shift = w.shifts.first.map { "\($0.start.prefix(5))–\($0.end.prefix(5))" } ?? l("No shift", "لا وردية")
                let times = rec.map { r in " · \(Date_Format.hhmm(r.checkInAt))\(r.checkOutAt != nil ? " → \(Date_Format.hhmm(r.checkOutAt))" : "")\(r.methodIn == "manual" ? " ✎" : "")" } ?? ""
                Glass_Card(padding: 10) {
                    HStack {
                        Avatar_View(name: w.name, size: 38)
                        Car_Row(title: w.name, subtitle: shift + times, showsChevron: false) { reason = ""; dialogError = nil; manual = w }
                        Status_Pill(text: look.0, color: look.1)
                    }
                }
            }
        }
        .task { await load() }
        .sheet(item: Binding(get: { manual.map(Identified_Worker.init) }, set: { manual = $0?.worker })) { item in
            manualSheet(item.worker)
        }
    }

    private func load() async {
        let r = await apiCall { try await app.api.attendanceBoard() }
        if let b = r.value { board = b }
        error = r.error
    }

    @ViewBuilder private func manualSheet(_ w: BoardWorker) -> some View {
        let checkingOut = w.state == "in" || w.state == "in_late"
        VStack(alignment: .leading, spacing: 14) {
            Text(checkingOut ? l("Manual check-out", "انصراف يدوي") : l("Manual check-in", "حضور يدوي")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
            Text(w.name).font(Car_Font.bodyBold)
            Text(l("Use only when the face check cannot work. The reason is kept in the audit log.", "استخدمه فقط عند تعذّر التحقق بالوجه. يُحفظ السبب في سجل التدقيق."))
                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            Soft_Field(label: l("Reason", "السبب"), text: $reason)
            if let dialogError { Error_Note(text: dialogError.text) }
            HStack(spacing: 10) {
                Ghost_Button(title: tr("cancel")) { manual = nil }
                Car_Button(title: checkingOut ? l("Check out", "تسجيل انصراف") : l("Check in", "تسجيل حضور"), busy: busy,
                           enabled: reason.trimmingCharacters(in: .whitespaces).count >= 3) {
                    Task {
                        busy = true
                        let body = ManualAttendanceRequest(userId: w.userId, kind: checkingOut ? "out" : "in", reason: reason.trimmingCharacters(in: .whitespaces))
                        let r = await apiCall { try await app.api.manualAttendance(body) }
                        busy = false
                        if r.value != nil { manual = nil; await load() } else { dialogError = r.error }
                    }
                }
            }
            Spacer()
        }
        .padding(22)
        .presentationDetents([.medium])
    }
}

private struct Identified_Worker: Identifiable {
    let worker: BoardWorker
    var id: String { worker.userId }
}
