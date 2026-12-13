import Foundation
import Observation

/// Screen S1 - station code binding.
@MainActor
@Observable
final class Bind_View_Model {
    var stationCode: String = "" { didSet { if stationCode.count > 12 { stationCode = String(stationCode.prefix(12)) }; if oldValue != stationCode { errorCode = nil } } }
    private(set) var loading = false
    private(set) var errorCode: String?
    private(set) var bound = false
    private let repository: Auth_Repository

    init(repository: Auth_Repository) { self.repository = repository }

    var errorText: String? { Ui_Error_Text.authText(code: errorCode, arabic: Language_State.shared.isArabic) }

    func bind() async {
        if stationCode.trimmingCharacters(in: .whitespaces).count < 4 { errorCode = "VALIDATION_FAILED"; return }
        loading = true; errorCode = nil
        let result = await repository.bindDevice(stationCode: stationCode)
        loading = false
        switch result {
        case .success: bound = true
        case .failure(let p): errorCode = p.code
        case .networkError: errorCode = "NETWORK"
        }
    }
}

/// Screen 01 - Sign in, with the 2-step verification code step.
@MainActor
@Observable
final class Login_View_Model {
    var username = "" { didSet { if oldValue != username { errorCode = nil } } }
    var password = "" { didSet { if oldValue != password { errorCode = nil } } }
    private(set) var code = ""
    private(set) var mfaToken: String?           // set -> show the code step
    private(set) var mfaMethod = "totp"          // "email": the code was sent to codeSentTo
    private(set) var codeSentTo: String?
    private(set) var resendIn = 0
    private(set) var loading = false
    private(set) var errorCode: String?
    private(set) var signedIn = false
    var needsSetup = false                       // -> screen S2
    private let repository: Auth_Repository
    private var ticker: Task<Void, Never>?

    init(repository: Auth_Repository) { self.repository = repository }

    var errorText: String? { Ui_Error_Text.authText(code: errorCode, arabic: Language_State.shared.isArabic) }

    func onCodeChange(_ value: String) {
        code = String(value.uppercased().filter { $0.isLetter || $0.isNumber || $0 == "-" }.prefix(9))
        errorCode = nil
    }

    func signIn() async {
        if username.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty { errorCode = "VALIDATION_FAILED"; return }
        await runStep { await self.repository.login(username: self.username, password: self.password) }
    }

    func verifyCode() async {
        guard let token = mfaToken else { return }
        if code.count < 6 { errorCode = "VALIDATION_FAILED"; return }
        await runStep { await self.repository.verifyCode(mfaToken: token, code: self.code) }
    }

    /// Back from the code step to username + password.
    func cancelCode() { mfaToken = nil; code = ""; errorCode = nil; password = ""; resendIn = 0; ticker?.cancel() }

    /// Email accounts: a new sign-in code (one a minute).
    func resendCode() async {
        guard let token = mfaToken, resendIn <= 0 else { return }
        switch await repository.resendSigninCode(mfaToken: token) {
        case .success(let sent): codeSentTo = sent.sentTo; errorCode = nil; code = ""; countdown(sent.resendInSeconds)
        case .failure(let p): errorCode = p.code
        case .networkError: errorCode = "NETWORK"
        }
    }

    private func countdown(_ seconds: Int) {
        ticker?.cancel()
        resendIn = seconds
        ticker = Task { [weak self] in
            while let self, self.resendIn > 0, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                self.resendIn = max(0, self.resendIn - 1)
            }
        }
    }

    private func runStep(_ call: @escaping () async -> ApiResult<Sign_In_Step>) async {
        loading = true; errorCode = nil
        let result = await call()
        loading = false
        switch result {
        case .success(.signedIn):
            signedIn = true; password = ""; code = ""; mfaToken = nil
        case .success(.needsCode(let token, _, let method, let sent)):
            mfaToken = token; code = ""; mfaMethod = method; codeSentTo = sent?.sentTo
            errorCode = sent?.error != nil ? "EMAIL_NOT_SENT" : nil
            if method == "email" { countdown(sent?.resendInSeconds ?? 0) }
        case .success(.needsSetup):
            needsSetup = true; password = ""; code = ""; mfaToken = nil
        case .failure(let p):
            if p.code == "MFA_EXPIRED" { errorCode = "MFA_EXPIRED"; mfaToken = nil; code = ""; password = "" }
            else { errorCode = p.code; if mfaToken != nil { code = "" } }
        case .networkError:
            errorCode = "NETWORK"
        }
    }

    func changeStation() { repository.changeStation() }
}

enum Setup_Step: Equatable { case password, twoStepIntro, twoStepCode, recoveryCodes, done }

/// Screen S2 - first sign-in set-up: new password, then 2-step verification with recovery codes.
@MainActor
@Observable
final class Setup_View_Model {
    private(set) var step: Setup_Step
    var currentPassword = "" { didSet { errorCode = nil } }
    var newPassword = "" { didSet { errorCode = nil } }
    var confirmPassword = "" { didSet { errorCode = nil } }
    private(set) var secret: String?
    private(set) var otpauthUri: String?
    private(set) var code = ""
    private(set) var method: String
    private(set) var codeSentTo: String?
    private(set) var resendIn = 0
    private(set) var recoveryCodes: [String] = []
    var savedCodes = false
    private(set) var loading = false
    private(set) var errorCode: String?

    let emailHint: String?
    let username: String
    let displayName: String
    let minLength: Int
    let needsTwoStep: Bool
    let hadPasswordStep: Bool
    let expired: Bool
    private let repository: Auth_Repository
    private var ticker: Task<Void, Never>?

    init(repository: Auth_Repository) {
        self.repository = repository
        let needs = repository.setupNeeds
        emailHint = needs?.emailHint
        step = needs?.password == true ? .password : .twoStepIntro
        method = needs?.emailHint != nil ? "email" : "totp"
        username = repository.pendingUser?.username ?? ""
        displayName = repository.pendingUser?.displayName ?? ""
        minLength = (repository.pendingUser?.roles ?? []).contains { $0 == "owner" || $0 == "accountant" } ? 10 : 8
        needsTwoStep = needs?.mfa == true
        hadPasswordStep = needs?.password == true
        expired = needs == nil
    }

    var errorText: String? { Ui_Error_Text.authText(code: errorCode, arabic: Language_State.shared.isArabic) }

    func onCode(_ value: String) { code = String(value.filter(\.isNumber).prefix(6)); errorCode = nil }

    func savePassword() async {
        if newPassword != confirmPassword { errorCode = "PASSWORD_MISMATCH"; return }
        loading = true; errorCode = nil
        let result = await repository.changePassword(current: currentPassword, new: newPassword)
        loading = false
        switch result {
        case .success(let needs):
            currentPassword = ""; newPassword = ""; confirmPassword = ""
            step = needs?.mfa == true ? .twoStepIntro : .done
        case .failure(let p): errorCode = p.code
        case .networkError: errorCode = "NETWORK"
        }
    }

    func useMethod(_ m: String) { method = (m == "email" && emailHint == nil) ? "totp" : m; errorCode = nil; code = "" }

    func startTwoStep() async {
        if method == "email" { await sendEmailCode(); return }
        loading = true; errorCode = nil
        let result = await repository.startTwoStep()
        loading = false
        switch result {
        case .success(let s): secret = s.secret; otpauthUri = s.otpauthUri; step = .twoStepCode
        case .failure(let p): errorCode = p.code
        case .networkError: errorCode = "NETWORK"
        }
    }

    /// Email method: send (or re-send) the set-up code.
    func sendEmailCode() async {
        guard resendIn <= 0 else { return }
        loading = true; errorCode = nil
        let result = await repository.startEmailTwoStep()
        loading = false
        switch result {
        case .success(let sent): codeSentTo = sent.sentTo; code = ""; step = .twoStepCode; countdown(sent.resendInSeconds)
        case .failure(let p): errorCode = p.code
        case .networkError: errorCode = "NETWORK"
        }
    }

    private func countdown(_ seconds: Int) {
        ticker?.cancel()
        resendIn = seconds
        ticker = Task { [weak self] in
            while let self, self.resendIn > 0, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                self.resendIn = max(0, self.resendIn - 1)
            }
        }
    }

    func enableTwoStep() async {
        if code.count != 6 { errorCode = "VALIDATION_FAILED"; return }
        loading = true; errorCode = nil
        let result = method == "email" ? await repository.enableEmailTwoStep(code: code) : await repository.enableTwoStep(code: code)
        loading = false
        switch result {
        case .success(let codes): recoveryCodes = codes; code = ""; step = .recoveryCodes
        case .failure(let p): errorCode = p.code; code = ""
        case .networkError: errorCode = "NETWORK"
        }
    }

    func finish() { step = .done; recoveryCodes = [] }
    func cancel() { repository.cancelSetup() }
}
