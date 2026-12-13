import SwiftUI
import CoreImage.CIFilterBuiltins

/* ===================================================================== S2 password & 2-step (signed in) */

/// Change password, then (optionally) turn on authenticator 2-step and save the recovery codes.
/// Unlike first sign-in set-up, this uses the normal session (POST auth/password, auth/mfa/setup, auth/mfa/enable).
struct Password_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var step = 0
    @State private var current = ""
    @State private var pass = ""
    @State private var setup: MfaSetupResponse?
    @State private var code = ""
    @State private var recovery: [String] = []
    @State private var saved = false
    @State private var busy = false
    @State private var error: UiError?

    private var rules: [(String, Bool)] {
        [(l("At least 10 characters", "١٠ أحرف على الأقل"), pass.count >= 10),
         (l("Letters and numbers", "حروف وأرقام"), pass.contains(where: \.isLetter) && pass.contains(where: \.isNumber)),
         (l("A symbol", "رمز"), pass.contains { !$0.isLetter && !$0.isNumber })]
    }

    var body: some View {
        Car_Page(title: Screen.s2.title, subtitle: l("Step \(step + 1) of 3", "الخطوة \(step + 1) من ٣"), onBack: { nav.back() }) {
            Step_Dots(current: step, total: 3)
            if let error { Error_Note(text: error.text) }
            switch step {
            case 0:
                Text(l("Choose a new password", "اختر كلمة مرور جديدة")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Soft_Field(label: l("Current password", "كلمة المرور الحالية"), text: $current, secure: true)
                Soft_Field(label: l("New password", "كلمة المرور الجديدة"), text: $pass, secure: true)
                Glass_Card(padding: 14) {
                    ForEach(rules, id: \.0) { r in Verify_Row(ok: r.1 ? true : nil, text: r.0) }
                    Meter_Bar(fraction: Double(rules.filter(\.1).count) / 3)
                }
            case 1:
                Text(l("Turn on 2-step verification", "فعّل التحقق بخطوتين")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Text(l("Scan this code with Google Authenticator or Microsoft Authenticator.", "امسح الرمز بتطبيق Google Authenticator أو Microsoft Authenticator."))
                    .foregroundStyle(Car_Colors.textSecondary)
                if let setup {
                    Glass_Card {
                        if let qr = Self.qr(setup.otpauthUri) {
                            Image(uiImage: qr).interpolation(.none).resizable().scaledToFit().frame(width: 180, height: 180).frame(maxWidth: .infinity)
                        }
                        HStack {
                            Text(setup.secret).font(.system(.body, design: .monospaced)).foregroundStyle(Car_Colors.navy).textSelection(.enabled)
                            Spacer()
                            Button { UIPasteboard.general.string = setup.secret } label: { Image(systemName: "doc.on.doc") }.foregroundStyle(Car_Colors.teal)
                        }
                        .environment(\.layoutDirection, .leftToRight)
                    }
                    Soft_Field(label: l("6-digit code", "الرمز المكوّن من ٦ أرقام"),
                               text: Binding(get: { code }, set: { code = String(Plate_Key.toWesternDigits($0).filter(\.isNumber).prefix(6)) }),
                               placeholder: "123456", keyboard: .numberPad)
                } else {
                    Loading_View()
                }
                Ghost_Button(title: l("Skip for now", "تخطَّ الآن")) { nav.back() }
            default:
                Text(l("Save your recovery codes", "احفظ رموز الاسترداد")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Text(l("Each code works once if you lose your phone. They are shown only now.", "كل رمز يعمل مرة واحدة إذا فقدت هاتفك. تظهر الآن فقط."))
                    .foregroundStyle(Car_Colors.textSecondary)
                One_Time_Secret(title: l("Recovery codes", "رموز الاسترداد"), lines: recovery)
                Toggle(l("I saved them somewhere safe", "حفظتها في مكان آمن"), isOn: $saved).tint(Car_Colors.teal)
            }
        } bottom: {
            Floating_Action_Bar {
                switch step {
                case 0:
                    Car_Button(title: l("Continue", "متابعة"), busy: busy, enabled: !current.isEmpty && rules.allSatisfy(\.1)) { Task { await changePassword() } }
                case 1:
                    Car_Button(title: tr("verify"), busy: busy, enabled: code.count == 6 && setup != nil) { Task { await enable() } }
                default:
                    Car_Button(title: l("Finish", "إنهاء"), enabled: saved) { nav.back() }
                }
            }
        }
    }

    private func changePassword() async {
        busy = true
        error = nil
        let r = await app.auth.changeOwnPassword(current: current, new: pass)
        busy = false
        guard r.value != nil else { error = r.error; return }
        current = ""; pass = ""
        step = 1
        let s = await app.auth.startOwnTwoStep()
        setup = s.value
        // already on (or not allowed): nothing more to do here
        if s.value == nil { error = s.error }
    }

    private func enable() async {
        busy = true
        error = nil
        let r = await app.auth.enableOwnTwoStep(code: code)
        busy = false
        if let codes = r.value { recovery = codes; step = 2 } else { error = r.error }
    }

    /// otpauth:// link as a QR image (Core Image, no third-party code).
    static func qr(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let cg = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/* ===================================================================== W7 my profile */

struct My_Profile_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let userName: String
    @State private var vm: My_Profile_View_Model?
    @State private var phone = ""
    @State private var editing = false

    var body: some View {
        let p = vm?.profile
        Car_Page(title: Screen.w7.title, onBack: { nav.back() }) {
            VStack(spacing: 8) {
                Avatar_View(name: p?.fullNameEn ?? (userName.isEmpty ? "Me" : userName), size: 92)
                Text(p?.fullNameEn ?? userName).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                let tag = [p?.roles.first.map(roleLabel), p?.primaryBranch?.name].compactMap { $0 }.joined(separator: " · ")
                Status_Pill(text: tag.isEmpty ? "—" : tag)
            }
            .frame(maxWidth: .infinity)
            if let e = vm?.error { Error_Note(text: e.text) }
            Glass_Card(padding: 8) {
                Car_Row(title: l("Username", "اسم المستخدم"), subtitle: p.map { "@\($0.username)" } ?? "—", systemImage: "person", showsChevron: false)
                Car_Row(title: l("Phone", "الهاتف"), subtitle: p?.phone ?? l("Not set - needed for password reset codes", "غير محدد - مطلوب لرموز استعادة كلمة المرور"), systemImage: "phone") {
                    phone = p?.phone ?? "+965"
                    editing.toggle()
                }
                Car_Row(title: l("Language", "اللغة"), subtitle: p?.locale == "en" ? "English" : "العربية", systemImage: "globe") {
                    let next = p?.locale == "en" ? "ar" : "en"
                    Task {
                        await vm?.save(phone: nil, locale: next)
                        if vm?.saved == true, app.language != App_Language.from(next) { app.toggleLanguage() }
                    }
                }
                Car_Row(title: Screen.s2.title, subtitle: l("Change your password", "غيّر كلمة المرور"), systemImage: "lock") { nav.open(.s2) }
            }
            if editing {
                Glass_Card {
                    Soft_Field(label: l("Mobile", "الهاتف"), text: $phone, placeholder: "+965 5xxx xxxx", keyboard: .phonePad)
                    Car_Button(title: tr("save"), busy: vm?.busy == true, enabled: phone.count >= 8) {
                        Task { await vm?.save(phone: phone, locale: nil); if vm?.error == nil { editing = false } }
                    }
                }
            }
            if vm?.saved == true { Status_Pill(text: l("Saved", "تم الحفظ")) }
            if let p, p.hasWorkerProfile {
                Section_Title(text: l("My work", "عملي"))
                Glass_Card {
                    Key_Value(key: l("Employee code", "رقم الموظف"), value: p.employeeCode)
                    Key_Value(key: l("Branches", "الفروع"), value: p.branches.isEmpty ? "—" : p.branches.map(\.name).joined(separator: ", "))
                    Key_Value(key: l("Shifts per week", "الورديات أسبوعياً"), value: "\(p.schedule.count)")
                }
            }
        }
        .task {
            if vm == nil { vm = My_Profile_View_Model(api: app.api); await vm?.load() }
        }
    }
}
