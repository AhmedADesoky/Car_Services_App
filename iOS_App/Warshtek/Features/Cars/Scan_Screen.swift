import SwiftUI
import PhotosUI

/// What the worker is asked to confirm. source: "device" = read on the phone, "server" = Inference Service.
struct Plate_Candidate: Equatable {
    let code: String
    let number: String
    let source: String
    let predicted: String?
    let confidence: Double?
    let modelVersion: String?
}

/// Screen 07: frames are read ON THE PHONE (Vision); a read is accepted when it is confident (>= 0.85) twice in a row.
/// After 3 s without a confident read ONE frame goes to the server reader (max 2 tries, then "type it").
/// The worker always confirms (or corrects) the plate; the confirmation is logged with what the AI read.
@MainActor
@Observable
final class Scan_View_Model {
    private(set) var reading = false
    private(set) var candidate: Plate_Candidate?
    private(set) var hint: String?
    private(set) var confirming = false
    private(set) var error: UiError?
    var result: PlateScanResult?
    private(set) var lastMs: Int?
    let hasModel = true
    private let api: Api_Client
    private var busy = false
    private var lastKey: String?
    private var startedAt = Date()
    private var serverTries = 0
    private var candidateFrame: UIImage?

    init(api: Api_Client) { self.api = api }

    /// A frame was read on the camera queue.
    func onRead(_ read: Plate_Read?, frame: UIImage) {
        if candidate != nil || reading || confirming { return }
        if let read { lastMs = read.ms }
        if let read, !read.plateKey.isEmpty, read.confidence >= Plate_Reader.confident {
            if read.plateKey == lastKey { accept(read.plateKey, source: "device", confidence: read.confidence, version: Plate_Reader.version, frame: frame); return }
            lastKey = read.plateKey
        } else {
            lastKey = nil
        }
        let waited = Date().timeIntervalSince(startedAt)
        if serverTries < 2 && waited > (hasModel ? 3.0 : 1.2) { Task { await sendToServer(frame) } }
        else if serverTries >= 2 && waited > 9 { hint = "TYPE_IT" }
    }

    var acceptsFrames: Bool { candidate == nil && !reading && !confirming }

    /// "Read this photo" (gallery pick or "Read now"): phone first, server if not sure.
    func readPhoto(_ photo: UIImage) async {
        reading = true; error = nil; candidate = nil
        let read = await Task.detached(priority: .userInitiated) { Plate_Reader.read(photo) }.value
        reading = false
        if let read, !read.plateKey.isEmpty, read.confidence >= Plate_Reader.confident {
            lastMs = read.ms
            accept(read.plateKey, source: "device", confidence: read.confidence, version: Plate_Reader.version, frame: photo)
        } else {
            await sendToServer(photo, force: true)
        }
    }

    private func sendToServer(_ frame: UIImage, force: Bool = false) async {
        if !force { serverTries += 1 }
        reading = true; error = nil
        let jpeg = await Task.detached(priority: .userInitiated) { Image_Tools.jpeg(frame, maxSide: 1600, quality: 0.88) }.value
        guard let jpeg else { reading = false; return }
        let result = await apiCall { try await self.api.recognizePlate(jpeg: jpeg) }
        reading = false
        switch result {
        case .success(let r):
            if r.found, let key = r.plateKey { accept(key, source: "server", confidence: r.confidence, version: r.modelVersion, frame: frame) }
            else { hint = "NO_PLATE" }
        default:
            error = result.error; hint = "TYPE_IT"
        }
        startedAt = Date()
    }

    private func accept(_ key: String, source: String, confidence: Double, version: String?, frame: UIImage?) {
        candidateFrame = frame
        let parts = Plate_Key.split(key)
        candidate = Plate_Candidate(code: parts.code, number: parts.number, source: source, predicted: key, confidence: confidence, modelVersion: version)
        hint = nil
    }

    /// Back to scanning (wrong car in the frame).
    func rescan() { lastKey = nil; serverTries = 0; startedAt = Date(); candidate = nil; hint = nil; error = nil }

    /// The worker confirms (maybe corrected) the plate: logged with what the AI read.
    func confirm(code: String, number: String) async {
        guard let c = candidate else { return }
        guard let key = Plate_Key.of(code: code, number: number) else { error = UiError(code: "PLATE_INVALID"); return }
        confirming = true; error = nil
        let frame = candidateFrame
        let body = PlateScanRequest(finalText: key, ranOn: c.source, predictedText: c.predicted, confidence: c.confidence, modelVersion: c.modelVersion, hasPhoto: frame != nil)
        let result = await apiCall { try await self.api.plateScan(body) }
        confirming = false
        switch result {
        case .success(let r):
            self.result = r
            // pilot capture: only when the owner switched the consent on (the server then offers a one-path upload)
            if let upload = r.trainingUpload, let frame {
                Task.detached {
                    if let data = Image_Tools.jpeg(frame, maxSide: 1600) { _ = await Signed_Uploader.put(upload.uploadUrl, data: data, contentType: upload.contentType) }
                }
            }
        default:
            error = result.error
        }
    }

    func consumed() { result = nil; candidate = nil; rescan() }
}

/* ===================================================================== screen 07 */

struct Scan_Plate_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access

    var body: some View {
        // AI plate reading is a subscription feature; without it the worker types the plate (always included)
        if access.can("feature.plate_scan") { Camera_Scan_Screen() } else { Typed_Plate_Screen() }
    }
}

private struct Typed_Plate_Screen: View {
    @Environment(Station_Nav.self) private var nav
    @State private var code = ""
    @State private var number = ""
    var body: some View {
        Car_Page(title: Screen.scan.title, subtitle: l("Type the plate", "اكتب اللوحة"), onBack: { nav.back() }) {
            Plate_Entry_Panel(code: $code, number: $number)
        }
    }
}

private struct Camera_Scan_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Scan_View_Model?
    @State private var camera = Camera_Session(position: .back)
    @State private var granted = false
    @State private var typing = false
    @State private var code = ""
    @State private var number = ""
    @State private var torch = false
    @State private var pick: PhotosPickerItem?

    var body: some View {
        Car_Page(title: Screen.scan.title, subtitle: l("Point at the plate", "وجّه الكاميرا للّوحة"), onBack: { nav.back() },
                 actions: granted ? [Page_Action(systemImage: torch ? "flashlight.on.fill" : "flashlight.off.fill", label: l("Torch", "الإضاءة")) { torch.toggle(); camera.setTorch(torch) }] : []) {
            if let vm {
                viewfinder(vm)
                if vm.candidate == nil, let e = vm.error { Error_Note(text: e.text) }
                if typing && vm.candidate == nil { Plate_Entry_Panel(code: $code, number: $number) }
            }
        } bottom: {
            if let vm {
                Floating_Action_Bar {
                    if let c = vm.candidate {
                        Glass_Card {
                            HStack {
                                Text(l("Is this the plate?", "هل هذه هي اللوحة؟")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                                Spacer()
                                Status_Pill(text: c.source == "device" ? l("Phone", "الهاتف") : l("Server", "الخادم"),
                                            color: (c.confidence ?? 0) >= Plate_Reader.confident ? Car_Colors.teal : Car_Colors.amber)
                            }
                            Plate_Fields(code: $code, number: $number)
                            if let e = vm.error { Error_Note(text: e.text) }
                            HStack(spacing: 10) {
                                Ghost_Button(title: l("Scan again", "امسح مجدداً"), systemImage: "arrow.clockwise") { vm.rescan() }
                                Car_Button(title: vm.confirming ? l("Checking…", "جارٍ التحقق…") : l("Confirm", "تأكيد"), systemImage: "checkmark",
                                           busy: vm.confirming, enabled: Plate_Key.of(code: code, number: number) != nil) {
                                    Task { await vm.confirm(code: code, number: number) }
                                }
                                .accessibilityIdentifier("confirm_plate")
                            }
                        }
                    } else {
                        HStack(spacing: 8) {
                            Ghost_Button(title: l("Type it", "اكتبها"), systemImage: "keyboard") { typing.toggle() }
                            PhotosPicker(selection: $pick, matching: .images) {
                                Label(l("Photo", "صورة"), systemImage: "photo.on.rectangle").font(Car_Font.bodyBold)
                                    .frame(maxWidth: .infinity, minHeight: 48).foregroundStyle(Car_Colors.navy)
                                    .overlay(RoundedRectangle(cornerRadius: Car_Shape.button, style: .continuous).stroke(Car_Colors.divider, lineWidth: 1.5))
                            }
                            if granted {
                                Ghost_Button(title: l("Read now", "اقرأ الآن"), systemImage: "camera") {
                                    if let frame = camera.snapshot() { Task { await vm.readPhoto(frame) } }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task {
            if vm == nil { vm = Scan_View_Model(api: app.api) }
            granted = await Camera_Session.requestAccess()
            guard granted, let vm else { return }
            camera.onFrame = { frame in
                // read on the camera queue; hand the answer to the main actor
                let read = Plate_Reader.read(frame)
                Task { @MainActor in if vm.acceptsFrames { vm.onRead(read, frame: frame) } }
            }
            _ = await camera.start()
        }
        .onDisappear { camera.setTorch(false); camera.stop() }
        .onChange(of: vm?.candidate) { _, c in if let c { code = c.code; number = c.number } }
        .onChange(of: vm?.result) { _, r in
            guard let r, let vm else { return }
            vm.consumed()
            route(r, nav: nav)
        }
        .onChange(of: pick) { _, item in
            guard let item, let vm else { return }
            Task {
                if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) { await vm.readPhoto(image) }
                pick = nil
            }
        }
    }

    @ViewBuilder private func viewfinder(_ vm: Scan_View_Model) -> some View {
        let status: String = {
            if vm.reading { return l("Reading on the server…", "جارٍ القراءة على الخادم…") }
            if vm.candidate != nil { return l("Plate read", "تمت قراءة اللوحة") }
            if vm.hint == "TYPE_IT" { return l("Can't read it. Type the plate or try a closer photo.", "تعذرت القراءة. اكتب اللوحة أو التقط صورة أقرب.") }
            if vm.hint == "NO_PLATE" { return l("No plate found. Move closer.", "لم يتم العثور على لوحة. اقترب أكثر.") }
            return l("Hold steady…", "ثبّت الهاتف…")
        }()
        ZStack {
            Color(hex: 0x060F1C)
            if granted {
                Camera_Preview(session: camera.session)
            } else if vm.candidate == nil && !vm.reading {
                Text(l("Allow the camera to scan plates, or type the plate.", "اسمح باستخدام الكاميرا لمسح اللوحات، أو اكتب اللوحة."))
                    .foregroundStyle(.white).multilineTextAlignment(.center).padding(24)
            }
            Plate_Guide()
            if let c = vm.candidate { Kuwait_Plate(plateKey: "\(c.code)-\(c.number)", large: true) }
            VStack(spacing: 2) {
                Spacer()
                Text(status).font(Car_Font.headline).foregroundStyle(.white).multilineTextAlignment(.center)
                if let ms = vm.lastMs { Text(l("on the phone: \(ms) ms", "على الهاتف: \(ms) مللي ثانية")).font(Car_Font.label).foregroundStyle(.white.opacity(0.5)) }
            }
            .padding(16)
        }
        .aspectRatio(0.85, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 30, style: .continuous))
    }
}

/// Plate-shaped corner guide over the camera.
private struct Plate_Guide: View {
    var body: some View {
        GeometryReader { geo in
            let bw = geo.size.width * 0.78, bh = bw * 0.36
            let l = (geo.size.width - bw) / 2, t = (geo.size.height - bh) / 2, c: CGFloat = 26
            Path { p in
                let corners: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [(l, t, 1, 1), (l + bw, t, -1, 1), (l, t + bh, 1, -1), (l + bw, t + bh, -1, -1)]
                for (x, y, dx, dy) in corners {
                    p.move(to: CGPoint(x: x + c * dx, y: y)); p.addLine(to: CGPoint(x: x, y: y)); p.addLine(to: CGPoint(x: x, y: y + c * dy))
                }
            }
            .stroke(Car_Colors.tealGlow, style: StrokeStyle(lineWidth: 3, lineCap: .round))
        }
        .environment(\.layoutDirection, .leftToRight)
    }
}

/// Code (2 digits) + number (5 digits) fields, always left-to-right.
struct Plate_Fields: View {
    @Binding var code: String
    @Binding var number: String
    var body: some View {
        HStack(spacing: 10) {
            Soft_Field(label: l("Code", "الرمز"), text: Binding(get: { code }, set: { code = String(Plate_Key.toWesternDigits($0).filter(\.isNumber).prefix(2)) }),
                       keyboard: .numberPad, identifier: "plate_code")
                .frame(width: 100)
            Soft_Field(label: l("Number", "الرقم"), text: Binding(get: { number }, set: { number = String(Plate_Key.toWesternDigits($0).filter(\.isNumber).prefix(5)) }),
                       keyboard: .numberPad, identifier: "plate_number")
        }
        .environment(\.layoutDirection, .leftToRight)
    }
}

/// Typed plate panel of screen 07 (when the camera cannot read the plate, or there is no AI plan).
struct Plate_Entry_Panel: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Binding var code: String
    @Binding var number: String
    @State private var vm: Plate_Entry_View_Model?

    var body: some View {
        Glass_Card {
            Text(l("Type the plate", "اكتب اللوحة")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
            Plate_Fields(code: $code, number: $number)
            if let e = vm?.error { Error_Note(text: e.text) }
            Car_Button(title: (vm?.busy ?? false) ? l("Looking…", "جارٍ البحث…") : l("Find the car", "ابحث عن السيارة"), systemImage: "magnifyingglass",
                       busy: vm?.busy ?? false, enabled: Plate_Key.of(code: code, number: number) != nil) {
                if let key = Plate_Key.of(code: code, number: number) { Task { await vm?.submit(key) } }
            }
            .accessibilityIdentifier("find_car")
        }
        .onAppear { if vm == nil { vm = Plate_Entry_View_Model(api: app.api) } }
        .onChange(of: vm?.outcome) { _, r in
            guard let r else { return }
            vm?.outcome = nil
            route(r, nav: nav)
        }
    }
}
