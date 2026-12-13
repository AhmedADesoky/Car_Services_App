import Foundation
import UIKit

/// Where sign-in stands after a step (Android `SignInStep`).
enum Sign_In_Step: Equatable {
    /// Full session saved on the phone.
    case signedIn(MeResponse)
    /// Password was right; the 6-digit code is next (authenticator app, or emailed when `code` is set).
    case needsCode(mfaToken: String, user: MeResponse, method: String, code: EmailCodeSent?)
    /// New account: change password and/or turn on 2-step verification first (screen S2).
    case needsSetup(SetupNeeds, MeResponse)
}

extension ApiResult {
    func andThen<R>(_ next: (T) async -> ApiResult<R>) async -> ApiResult<R> {
        switch self {
        case .success(let v): return await next(v)
        case .failure(let p): return .failure(p)
        case .networkError: return .networkError
        }
    }
}

/// Talks to the API for sign-in and keeps the device session in sync.
/// The restricted set-up token is kept in memory only (never written to the phone).
@MainActor
final class Auth_Repository {
    let api: Api_Client
    let sessions: Session_Store
    let appVersion: String
    let stationLogo: Station_Logo_Cache

    private var setupToken: String?
    private var setupUser: MeResponse?
    private(set) var setupNeeds: SetupNeeds?
    var pendingUser: MeResponse? { setupUser }

    init(api: Api_Client, sessions: Session_Store, appVersion: String, stationLogo: Station_Logo_Cache) {
        self.api = api
        self.sessions = sessions
        self.appVersion = appVersion
        self.stationLogo = stationLogo
    }

    func bindDevice(stationCode: String) async -> ApiResult<Void> {
        let request = BindRequest(stationCode: stationCode.trimmingCharacters(in: .whitespaces).uppercased(),
                                  model: Device_Info.model, osVersion: UIDevice.current.systemVersion, appVersion: appVersion)
        let result = await apiCall { try await self.api.bind(request) }
        if case .success(let bound) = result {
            sessions.saveBinding(stationCode: bound.stationCode, stationName: bound.stationName, deviceId: bound.deviceId)
            stationLogo.clear()
            await stationLogo.syncPublic(stationCode: bound.stationCode)
        }
        return result.map { _ in () }
    }

    func login(username: String, password: String) async -> ApiResult<Sign_In_Step> {
        let session = sessions.current
        guard let stationCode = session.stationCode, let deviceId = session.deviceId else { return .failure(Problem(code: "DEVICE_NOT_BOUND")) }
        let request = LoginRequest(stationCode: stationCode, deviceId: deviceId, username: username.trimmingCharacters(in: .whitespaces), password: password)
        return await apiCall { try await self.api.login(request) }.andThen { await self.handle($0) }
    }

    /// 6-digit authenticator code, or a recovery code like ABCD-EF23.
    func verifyCode(mfaToken: String, code: String) async -> ApiResult<Sign_In_Step> {
        let request = MfaVerifyRequest(mfaToken: mfaToken, code: code.trimmingCharacters(in: .whitespaces))
        return await apiCall { try await self.api.verifyMfa(request) }.andThen { await self.handle($0) }
    }

    func resendSigninCode(mfaToken: String) async -> ApiResult<EmailCodeSent> {
        await apiCall { try await self.api.resendSigninCode(MfaTokenRequest(mfaToken: mfaToken)) }
    }

    /// S2 step 1.
    func changePassword(current: String, new: String) async -> ApiResult<SetupNeeds?> {
        guard let token = setupToken else { return .failure(Problem(code: "SETUP_EXPIRED")) }
        let body = PasswordChangeRequest(currentPassword: current, newPassword: new)
        return await apiCall { try await self.api.changePassword(bearer: token, body) }.andThen { self.applySession($0) }
    }

    /// S2 step 2a: secret + otpauth:// link for the authenticator app.
    func startTwoStep() async -> ApiResult<MfaSetupResponse> {
        guard let token = setupToken else { return .failure(Problem(code: "SETUP_EXPIRED")) }
        return await apiCall { try await self.api.startMfaSetup(bearer: token) }
    }

    /// S2 step 2b: confirm with the first code -> recovery codes (shown once).
    func enableTwoStep(code: String) async -> ApiResult<[String]> {
        guard let token = setupToken else { return .failure(Problem(code: "SETUP_EXPIRED")) }
        let body = MfaEnableRequest(code: code.trimmingCharacters(in: .whitespaces))
        return await apiCall { try await self.api.enableMfa(bearer: token, body) }.andThen { resp in
            self.applySession(resp).map { _ in resp.recoveryCodes }
        }
    }

    /// S2 step 2a (email): send a 6-digit code to the account's email.
    func startEmailTwoStep() async -> ApiResult<EmailCodeSent> {
        guard let token = setupToken else { return .failure(Problem(code: "SETUP_EXPIRED")) }
        return await apiCall { try await self.api.startEmailMfa(bearer: token) }
    }

    /// S2 step 2b (email).
    func enableEmailTwoStep(code: String) async -> ApiResult<[String]> {
        guard let token = setupToken else { return .failure(Problem(code: "SETUP_EXPIRED")) }
        let body = MfaEnableRequest(code: code.trimmingCharacters(in: .whitespaces))
        return await apiCall { try await self.api.enableEmailMfa(bearer: token, body) }.andThen { resp in
            self.applySession(resp).map { _ in resp.recoveryCodes }
        }
    }

    /// S2 for a signed-in user: change the password. New tokens (if the server issues them) replace the stored ones.
    func changeOwnPassword(current: String, new: String) async -> ApiResult<Void> {
        let body = PasswordChangeRequest(currentPassword: current, newPassword: new)
        return await apiCall { try await self.api.changeOwnPassword(body) }.map { resp in self.storeSignedIn(resp) }
    }

    /// S2 for a signed-in user: start authenticator 2-step (secret + otpauth link).
    func startOwnTwoStep() async -> ApiResult<MfaSetupResponse> { await apiCall { try await self.api.startOwnMfaSetup() } }

    /// S2 for a signed-in user: confirm with the first code -> recovery codes (shown once).
    func enableOwnTwoStep(code: String) async -> ApiResult<[String]> {
        let body = MfaEnableRequest(code: code.trimmingCharacters(in: .whitespaces))
        return await apiCall { try await self.api.enableOwnMfa(body) }.map { resp in
            self.storeSignedIn(resp)
            return resp.recoveryCodes
        }
    }

    private func storeSignedIn(_ resp: SessionResponse) {
        if resp.setup == nil, let refresh = resp.refreshToken {
            sessions.saveTokens(access: resp.accessToken, refresh: refresh, displayName: sessions.current.displayName)
        }
    }

    /// Sign out on this phone: the server ends the session, then the phone forgets the tokens.
    func logout() async {
        _ = await apiCall { try await self.api.logout() }
        sessions.signOut()
    }

    func cancelSetup() { setupToken = nil; setupUser = nil; setupNeeds = nil }

    func changeStation() { sessions.unbind(); stationLogo.clear() }

    func refreshStationLogo() async {
        if let code = sessions.current.stationCode { await stationLogo.syncPublic(stationCode: code) }
    }

    func setLanguage(_ code: String) { sessions.setLanguage(code) }

    private func handle(_ resp: LoginResponse) -> ApiResult<Sign_In_Step> {
        if resp.mfaRequired, let token = resp.mfaToken {
            return .success(.needsCode(mfaToken: token, user: resp.user, method: resp.mfaMethod ?? "totp", code: resp.code))
        }
        if let setup = resp.setup, let access = resp.accessToken {
            setupToken = access; setupUser = resp.user; setupNeeds = setup
            return .success(.needsSetup(setup, resp.user))
        }
        if let access = resp.accessToken, let refresh = resp.refreshToken {
            sessions.saveTokens(access: access, refresh: refresh, displayName: resp.user.displayName)
            sessions.savePermissions(resp.user.permissions)
            cancelSetup()
            return .success(.signedIn(resp.user))
        }
        return .failure(Problem(code: "UNEXPECTED_RESPONSE"))
    }

    /// After a set-up step: either more set-up (new restricted token) or the full session is saved.
    private func applySession(_ resp: SessionResponse) -> ApiResult<SetupNeeds?> {
        if resp.setup == nil, let refresh = resp.refreshToken {
            sessions.saveTokens(access: resp.accessToken, refresh: refresh, displayName: setupUser?.displayName)
            cancelSetup()
            return .success(nil)
        }
        setupToken = resp.accessToken
        setupNeeds = resp.setup
        return .success(resp.setup)
    }
}

enum Device_Info {
    /// Hardware id like "iPhone15,2" (not personal data).
    static var model: String {
        var info = utsname()
        uname(&info)
        let mirror = Mirror(reflecting: info.machine)
        let id = mirror.children.reduce(into: "") { acc, element in
            if let v = element.value as? Int8, v != 0 { acc.append(Character(UnicodeScalar(UInt8(v)))) }
        }
        return id.isEmpty ? UIDevice.current.model : id
    }
}
