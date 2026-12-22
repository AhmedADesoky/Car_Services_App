import SwiftUI

// MARK: - S1 Bind

struct Bind_Screen: View {
    @Environment(App_State.self) private var app
    @State private var vm: Bind_View_Model?

    var body: some View {
        ZStack {
            Aurora_Background()
            if let vm { Bind_Form(vm: vm) }
        }
        .onAppear { if vm == nil { vm = Bind_View_Model(repository: app.auth) } }
    }
}

private struct Bind_Form: View {
    @Environment(App_State.self) private var app
    @Bindable var vm: Bind_View_Model

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack { Spacer(); Language_Toggle { app.toggleLanguage() } }
                Warshtek_Logo(size: 76).frame(maxWidth: .infinity).padding(.top, 20)
                Text(tr("bind_title")).font(Car_Font.display).foregroundStyle(Car_Colors.navy)
                Text(tr("bind_subtitle")).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
                Soft_Field(label: tr("station_code"), text: $vm.stationCode, placeholder: l("e.g. NOUR2025", "مثال: NOUR2025"),
                           capitalization: .characters, identifier: "station_code")
                if let error = vm.errorText { Error_Note(text: error) }
                Car_Button(title: tr("continue"), systemImage: "link", busy: vm.loading) { Task { await vm.bind() } }
                    .accessibilityIdentifier("bind_continue")
            }
            .padding(22)
        }
    }
}

// MARK: - Sign in flow (01 + S2)

struct Sign_In_Flow: View {
    @Environment(App_State.self) private var app
    @State private var vm: Login_View_Model?
    @State private var setup: Setup_View_Model?

    var body: some View {
        ZStack {
            Aurora_Background()
            if let setup {
                Account_Setup_Screen(vm: setup) {
                    setup.cancel(); self.setup = nil
                }
            } else if let vm {
                Login_Screen(vm: vm)
            }
        }
        .onAppear { if vm == nil { vm = Login_View_Model(repository: app.auth) } }
        .onChange(of: vm?.needsSetup ?? false) { _, needs in
            if needs, let vm {
                vm.needsSetup = false
                setup = Setup_View_Model(repository: app.auth)
            }
        }
        .task { await app.auth.refreshStationLogo() }
    }
}

struct Login_Screen: View {
    @Environment(App_State.self) private var app
    @Bindable var vm: Login_View_Model
    @State private var showForgot = false
    @State private var confirmChange = false

    private var greeting: String {
        let hour = Calendar.current.component(.hour, from: Date())
        if hour < 12 { return l("Good morning", "صباح الخير") }
        if hour < 18 { return l("Good afternoon", "مساء الخير") }
        return l("Good evening", "مساء النور")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Station_Badge(name: app.session.stationName ?? l("Your station", "محطتك"), image: app.logo.image)
                    Spacer()
                    Language_Toggle { app.toggleLanguage() }
                }
                if vm.mfaToken != nil { codeStep } else { passwordStep }
            }
            .padding(22)
        }
        .sheet(isPresented: $showForgot) { Forgot_Password_Sheet(username: vm.username) }
        .confirmationDialog(tr("change_station"), isPresented: $confirmChange, titleVisibility: .visible) {
            Button(tr("change_station"), role: .destructive) { vm.changeStation() }
            Button(tr("cancel"), role: .cancel) {}
        } message: {
            Text(l("This phone will forget this station. You need the new station code to continue.",
                   "سينسى هذا الهاتف هذه المحطة. ستحتاج كود المحطة الجديدة للمتابعة."))
        }
    }

    private var passwordStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            Warshtek_Logo(size: 64).frame(maxWidth: .infinity).padding(.top, 12)
            Text(greeting).font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            Text(tr("welcome_back")).font(Car_Font.display).foregroundStyle(Car_Colors.navy)
            Text(l("Your workshop, wired smart.", "ورشتك… بعقل ذكي")).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            Soft_Field(label: tr("username"), text: $vm.username, placeholder: l("e.g. karim.adel", "مثال: karim.adel"), identifier: "username")
            Soft_Field(label: tr("password"), text: $vm.password, placeholder: l("Enter your password", "أدخل كلمة المرور"), secure: true, identifier: "password")
            HStack {
                Spacer()
                Button(tr("forgot_password")) { showForgot = true }.font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            }
            if let error = vm.errorText { Error_Note(text: error) }
            Car_Button(title: tr("sign_in"), systemImage: "arrow.forward", busy: vm.loading) { Task { await vm.signIn() } }
                .accessibilityIdentifier("sign_in")
            HStack(spacing: 6) {
                Text(tr("not_your_station")).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                Button(tr("change_station")) { confirmChange = true }.font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private var codeStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            Image(systemName: vm.mfaMethod == "email" ? "envelope.badge" : "lock.shield")
                .font(.system(size: 40)).foregroundStyle(Car_Colors.teal).padding(.top, 20)
            Text(vm.mfaMethod == "email" ? l("Check your email", "تحقق من بريدك") : l("2-step verification", "التحقق بخطوتين"))
                .font(Car_Font.display).foregroundStyle(Car_Colors.navy)
            if vm.mfaMethod == "email" {
                Text("\(tr("code_sent_to")) \(vm.codeSentTo ?? "")").font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            } else {
                Text(l("Open your authenticator app and type the 6-digit code for this station.",
                       "افتح تطبيق المصادقة واكتب الرمز المكوّن من ٦ أرقام لهذه المحطة.")).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            }
            Soft_Field(label: l("Code", "الرمز"), text: Binding(get: { vm.code }, set: { vm.onCodeChange($0) }),
                       placeholder: l("6-digit code or recovery code", "رمز من ٦ أرقام أو رمز استرداد"),
                       capitalization: .characters, identifier: "mfa_code")
                .textContentType(.oneTimeCode)
            if let error = vm.errorText { Error_Note(text: error) }
            Car_Button(title: l("Verify", "تحقق"), systemImage: "checkmark.shield", busy: vm.loading) { Task { await vm.verifyCode() } }
            if vm.mfaMethod == "email" {
                Ghost_Button(title: vm.resendIn > 0 ? l("Send a new code in \(vm.resendIn)s", "إرسال رمز جديد بعد \(vm.resendIn) ث") : l("Send a new code", "إرسال رمز جديد"),
                             enabled: vm.resendIn == 0) { Task { await vm.resendCode() } }
            }
            Button(l("Back to sign in", "العودة لتسجيل الدخول")) { vm.cancelCode() }
                .font(Car_Font.label).foregroundStyle(Car_Colors.teal).frame(maxWidth: .infinity)
        }
    }
}

// MARK: - S2 Account set-up

struct Account_Setup_Screen: View {
    @Bindable var vm: Setup_View_Model
    let onCancel: () -> Void
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Button { onCancel() } label: { Image(systemName: "xmark").font(.system(size: 16, weight: .bold)).foregroundStyle(Car_Colors.navy) }
                    Spacer()
                    Text(l("Set up your account", "إعداد حسابك")).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                }
                if vm.expired {
                    Error_Note(text: Ui_Error_Text.authText(code: "SETUP_EXPIRED", arabic: Language_State.shared.isArabic) ?? "")
                    Car_Button(title: l("Back to sign in", "العودة لتسجيل الدخول")) { onCancel() }
                } else {
                    switch vm.step {
                    case .password: passwordStep
                    case .twoStepIntro: introStep
                    case .twoStepCode: codeStep
                    case .recoveryCodes: recoveryStep
                    case .done: ProgressView().frame(maxWidth: .infinity)
                    }
                }
            }
            .padding(22)
        }
    }

    private var passwordStep: some View {
        let lengthOk = vm.newPassword.count >= vm.minLength
        let classes = [vm.newPassword.contains { $0.isLowercase }, vm.newPassword.contains { $0.isUppercase },
                       vm.newPassword.contains { $0.isNumber }, vm.newPassword.contains { !$0.isLetter && !$0.isNumber }].filter { $0 }.count
        let noName = vm.username.isEmpty || !vm.newPassword.lowercased().contains(vm.username.lowercased())
        let match = !vm.confirmPassword.isEmpty && vm.newPassword == vm.confirmPassword
        return VStack(alignment: .leading, spacing: 14) {
            Text(l("Choose your own password", "اختر كلمة مرور خاصة بك")).font(Car_Font.display).foregroundStyle(Car_Colors.navy)
            Text(l("Replace the temporary password you were given. Your other phones will be signed out.",
                   "استبدل كلمة المرور المؤقتة. سيتم تسجيل خروجك من الهواتف الأخرى.")).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            Soft_Field(label: l("The password you were given", "كلمة المرور التي استلمتها"), text: $vm.currentPassword, secure: true, identifier: "current_password")
            Soft_Field(label: l("New password", "كلمة المرور الجديدة"), text: $vm.newPassword, placeholder: l("Create a strong password", "أنشئ كلمة مرور قوية"), secure: true, identifier: "new_password")
            Soft_Field(label: l("Confirm new password", "تأكيد كلمة المرور"), text: $vm.confirmPassword, placeholder: l("Type the same password again", "اكتب كلمة المرور نفسها مرة أخرى"), secure: true, identifier: "confirm_password")
            Glass_Card {
                Verify_Row(ok: lengthOk, text: l("At least \(vm.minLength) characters", "\(vm.minLength) أحرف على الأقل"))
                Verify_Row(ok: classes >= 3, text: l("3 of: lower case, UPPER case, number, symbol", "٣ من: حروف صغيرة، كبيرة، أرقام، رموز"))
                Verify_Row(ok: noName, text: l("Does not contain your username", "لا يحتوي على اسم المستخدم"))
                Verify_Row(ok: match, text: l("Both passwords match", "كلمتا المرور متطابقتان"))
            }
            if let error = vm.errorText { Error_Note(text: error) }
            Car_Button(title: l("Save password", "حفظ كلمة المرور"), busy: vm.loading,
                       enabled: lengthOk && classes >= 3 && noName && match && !vm.currentPassword.isEmpty) { Task { await vm.savePassword() } }
        }
    }

    private var introStep: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: "lock.shield.fill").font(.system(size: 44)).foregroundStyle(Car_Colors.teal)
            Text(l("Protect your station", "احمِ محطتك")).font(Car_Font.display).foregroundStyle(Car_Colors.navy)
            Text(l("Turn on 2-step verification", "تفعيل التحقق بخطوتين")).font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
            if vm.emailHint != nil {
                Segmented_Tabs(options: [("email", l("Email me a code", "أرسل الرمز إلى بريدي")), ("totp", l("From your authenticator app", "من تطبيق المصادقة"))],
                               selection: Binding(get: { vm.method }, set: { vm.useMethod($0) }))
                if vm.method == "email", let hint = vm.emailHint {
                    Info_Note(text: "\(tr("code_sent_to")) \(hint)", systemImage: "envelope")
                }
            }
            if let error = vm.errorText { Error_Note(text: error) }
            Car_Button(title: tr("continue"), busy: vm.loading) { Task { await vm.startTwoStep() } }
        }
    }

    private var codeStep: some View {
        VStack(alignment: .leading, spacing: 14) {
            if vm.method == "email" {
                Text(l("Check your email", "تحقق من بريدك")).font(Car_Font.display).foregroundStyle(Car_Colors.navy)
                Text("\(tr("code_sent_to")) \(vm.codeSentTo ?? "")").font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            } else {
                Text(l("1. Add Warshtek to your authenticator", "١. أضف Warshtek إلى تطبيق المصادقة")).font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
                if let uri = vm.otpauthUri, let url = URL(string: uri) {
                    Ghost_Button(title: l("Open authenticator app", "افتح تطبيق المصادقة"), systemImage: "arrow.up.forward.app") { openURL(url) }
                }
                if let secret = vm.secret {
                    One_Time_Secret(title: l("Or type this key in the app", "أو اكتب هذا المفتاح في التطبيق"), lines: [secret])
                }
                Text(l("2. Type the 6-digit code it shows", "٢. اكتب الرمز المكوّن من ٦ أرقام")).font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
            }
            Soft_Field(label: l("6-digit code", "رمز من ٦ أرقام"), text: Binding(get: { vm.code }, set: { vm.onCode($0) }),
                       keyboard: .numberPad, hint: vm.method == "email" ? l("From the email we sent", "من البريد الذي أرسلناه") : l("From your authenticator app", "من تطبيق المصادقة"),
                       identifier: "setup_code")
                .textContentType(.oneTimeCode)
            if let error = vm.errorText { Error_Note(text: error) }
            Car_Button(title: l("Verify and turn on", "تحقق وفعّل"), busy: vm.loading, enabled: vm.code.count == 6) { Task { await vm.enableTwoStep() } }
            if vm.method == "email" {
                Ghost_Button(title: vm.resendIn > 0 ? l("Send a new code in \(vm.resendIn)s", "إرسال رمز جديد بعد \(vm.resendIn) ث") : l("Send a new code", "إرسال رمز جديد"),
                             enabled: vm.resendIn == 0) { Task { await vm.sendEmailCode() } }
                Button(l("Use an authenticator app instead", "استخدم تطبيق مصادقة بدلاً من ذلك")) { vm.useMethod("totp"); Task { await vm.startTwoStep() } }
                    .font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            } else if vm.emailHint != nil {
                Button(l("Get codes by email instead", "استلم الرموز عبر البريد بدلاً من ذلك")) { vm.useMethod("email"); Task { await vm.startTwoStep() } }
                    .font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            }
        }
    }

    private var recoveryStep: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(l("Save your recovery codes", "احفظ رموز الاسترداد")).font(Car_Font.display).foregroundStyle(Car_Colors.navy)
            Text(l("Each code works once if you lose your phone. They are shown only now.",
                   "كل رمز يعمل مرة واحدة إذا فقدت هاتفك. تظهر الآن فقط.")).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            One_Time_Secret(title: l("Copy all", "نسخ الكل"), lines: vm.recoveryCodes)
            Toggle_Row(title: l("I saved them somewhere safe", "حفظتها في مكان آمن"), isOn: $vm.savedCodes)
            Car_Button(title: l("I saved them, continue", "حفظتها، متابعة"), enabled: vm.savedCodes) { vm.finish() }
        }
    }
}

// MARK: - Shared pieces

struct Station_Badge: View {
    let name: String
    let image: UIImage?
    var body: some View {
        HStack(spacing: 10) {
            Group {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
                else { Image(systemName: "wrench.and.screwdriver.fill").foregroundStyle(Car_Colors.teal) }
            }
            .frame(width: 34, height: 34)
            .background(Car_Colors.tealLight)
            .clipShape(Circle())
            Text(name).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy).lineLimit(1)
        }
        .padding(.trailing, 12).padding(.leading, 4).padding(.vertical, 4)
        .background(Car_Colors.surface, in: Capsule())
    }
}

/// Soft teal / navy glow behind the sign-in screens (Android `auroraBackground`).
struct Aurora_Background: View {
    var body: some View {
        ZStack {
            Car_Colors.background
            Circle().fill(Car_Colors.tealGlow.opacity(0.35)).frame(width: 340).blur(radius: 90).offset(x: -140, y: -300)
            Circle().fill(Car_Colors.blueLight.opacity(0.55)).frame(width: 300).blur(radius: 90).offset(x: 150, y: 320)
        }
        .ignoresSafeArea()
    }
}

/* ===================================================================== forgot password (any role) */

/// "Forgot password?": a 6-digit code by SMS or email to the account (only on a phone bound to the station), then the
/// code + a new password. The answer is the same whether or not the account exists.
struct Forgot_Password_Sheet: View {
    @Environment(App_State.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State var username: String
    @State private var channel = "sms"
    @State private var sent: ForgotPasswordSent?
    @State private var code = ""
    @State private var password = ""
    @State private var again = ""
    @State private var busy = false
    @State private var error: UiError?
    @State private var done = false

    private var strong: Bool {
        password.count >= 10 && password.contains(where: \.isLetter) && password.contains(where: \.isNumber) && password.contains(where: { !$0.isLetter && !$0.isNumber })
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if done {
                        Info_Note(text: l("Password changed. Sign in with the new password.", "تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة."), systemImage: "checkmark.circle.fill")
                        Car_Button(title: l("Back to sign in", "العودة لتسجيل الدخول")) { dismiss() }
                    } else if sent == nil {
                        Text(l("We send a 6-digit code to the mobile or email saved on your account.", "سنرسل رمزاً من ٦ أرقام إلى الهاتف أو البريد المسجل في حسابك."))
                            .font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
                        Soft_Field(label: tr("username"), text: $username, placeholder: l("e.g. karim.adel", "مثال: karim.adel"))
                        Segmented_Tabs(options: [("sms", l("SMS", "رسالة نصية")), ("email", l("Email", "البريد"))], selection: $channel)
                        if let error { Error_Note(text: error.text) }
                        Car_Button(title: l("Send code", "أرسل الرمز"), systemImage: "paperplane", busy: busy, enabled: !username.trimmingCharacters(in: .whitespaces).isEmpty) {
                            Task { await send() }
                        }
                    } else {
                        Info_Note(text: channel == "email" ? l("If the account has an email, a code was sent to it. It expires in 10 minutes.", "إذا كان للحساب بريد فقد أُرسل الرمز إليه. ينتهي خلال ١٠ دقائق.")
                                                            : l("If the account has a mobile number, a code was sent to it. It expires in 10 minutes.", "إذا كان للحساب رقم هاتف فقد أُرسل الرمز إليه. ينتهي خلال ١٠ دقائق."))
                        Soft_Field(label: l("6-digit code", "الرمز المكوّن من ٦ أرقام"), text: Binding(get: { code }, set: { code = String(Plate_Key.toWesternDigits($0).filter(\.isNumber).prefix(6)) }),
                                   placeholder: "123456", keyboard: .numberPad)
                        Soft_Field(label: l("New password", "كلمة المرور الجديدة"), text: $password, secure: true,
                                   hint: l("10+ characters with letters, numbers and a symbol", "١٠ أحرف فأكثر مع حروف وأرقام ورمز"))
                        Soft_Field(label: l("New password again", "كلمة المرور الجديدة مرة أخرى"), text: $again, secure: true,
                                   error: !again.isEmpty && again != password ? Ui_Error_Text.text(code: "PASSWORD_MISMATCH", detail: nil, arabic: Language_State.shared.isArabic) : nil)
                        if let error { Error_Note(text: error.text) }
                        Car_Button(title: l("Change password", "تغيير كلمة المرور"), systemImage: "key", busy: busy, enabled: code.count == 6 && strong && password == again) {
                            Task { await reset() }
                        }
                        Ghost_Button(title: l("Send a new code", "أرسل رمزاً جديداً")) { sent = nil; code = "" }
                    }
                }
                .padding(22)
            }
            .navigationTitle(tr("forgot_password"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(tr("cancel")) { dismiss() } } }
        }
    }

    private func send() async {
        guard let station = app.session.stationCode, let device = app.session.deviceId else { error = UiError(code: "DEVICE_NOT_BOUND"); return }
        busy = true; error = nil
        let body = ForgotPasswordRequest(stationCode: station, deviceId: device, username: username.trimmingCharacters(in: .whitespaces).lowercased(), channel: channel)
        let r = await apiCall { try await app.api.forgotPassword(body) }
        busy = false
        sent = r.value
        error = r.error
    }

    private func reset() async {
        guard let station = app.session.stationCode, let device = app.session.deviceId else { error = UiError(code: "DEVICE_NOT_BOUND"); return }
        busy = true; error = nil
        let body = ResetPasswordRequest(stationCode: station, deviceId: device, username: username.trimmingCharacters(in: .whitespaces).lowercased(), code: code, newPassword: password)
        let r = await apiCall { try await app.api.resetPassword(body) }
        busy = false
        done = r.value != nil
        error = r.error
    }
}
