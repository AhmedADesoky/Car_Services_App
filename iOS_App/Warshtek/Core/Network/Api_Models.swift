import Foundation

// DTOs mirror Android Core_Network/Api_Models.kt (and Api_Contract/Open_Api.yaml) field for field.
// Kotlin defaults are kept: a missing key or a JSON null decodes to the same default as on Android.
// Requests leave nil fields out of the JSON (like Json.explicitNulls = false) and always send set values.

struct HealthResponse: Codable, Equatable {
    let status: String
    let db: String
    var time: String?
}

struct BindRequest: Codable, Equatable {
    let stationCode: String
    var platform: String = "ios"
    var model: String?
    var osVersion: String?
    var appVersion: String?
}

struct BindResponse: Codable, Equatable {
    let deviceId: String
    let stationCode: String
    let stationName: String
    let defaultLocale: String
}

struct LoginRequest: Codable, Equatable {
    let stationCode: String
    let deviceId: String
    let username: String
    let password: String
}

/// Sign-in result. One of three shapes:
///  - mfaRequired = true  -> mfaToken set, no tokens: ask for the 6-digit code (POST auth/mfa/verify)
///  - setup != nil        -> restricted accessToken, refreshToken = nil: finish set-up first (screen S2)
///  - otherwise           -> full session (accessToken + refreshToken)
struct LoginResponse: Codable, Equatable {
    var accessToken: String? = nil
    var refreshToken: String? = nil
    var expiresIn: Int = 0
    var mustChangePassword: Bool = false
    var mfaRequired: Bool = false
    var mfaToken: String? = nil
    /// "totp" (authenticator app) or "email" (a code was sent to the account's email - see `code`).
    var mfaMethod: String? = nil
    var code: EmailCodeSent? = nil
    var setup: SetupNeeds? = nil
    var recoveryCodeUsed: Bool = false
    let user: MeResponse
}

extension LoginResponse {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accessToken = try c.optional(.accessToken)
        refreshToken = try c.optional(.refreshToken)
        expiresIn = try c.value(.expiresIn, 0)
        mustChangePassword = try c.value(.mustChangePassword, false)
        mfaRequired = try c.value(.mfaRequired, false)
        mfaToken = try c.optional(.mfaToken)
        mfaMethod = try c.optional(.mfaMethod)
        code = try c.optional(.code)
        setup = try c.optional(.setup)
        recoveryCodeUsed = try c.value(.recoveryCodeUsed, false)
        user = try c.required(.user)
    }
}

/// What a new account must still do before it gets a full session.
struct SetupNeeds: Codable, Equatable {
    var password: Bool = false
    var mfa: Bool = false
    /// Where an emailed code would go (masked, like "ow***@gmail.com"); nil = only an authenticator app is possible.
    var emailHint: String? = nil
}

extension SetupNeeds {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        password = try c.value(.password, false)
        mfa = try c.value(.mfa, false)
        emailHint = try c.optional(.emailHint)
    }
}

/// An emailed 6-digit code: sent now, or kept (sent = false) because one went out less than a minute ago.
struct EmailCodeSent: Codable, Equatable {
    var sent: Bool = false
    var sentTo: String = ""
    var resendInSeconds: Int = 0
    var expiresInSeconds: Int = 0
    var error: String? = nil
}

extension EmailCodeSent {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sent = try c.value(.sent, false)
        sentTo = try c.value(.sentTo, "")
        resendInSeconds = try c.value(.resendInSeconds, 0)
        expiresInSeconds = try c.value(.expiresInSeconds, 0)
        error = try c.optional(.error)
    }
}

struct MfaTokenRequest: Codable, Equatable { let mfaToken: String }

/// Session part returned by password change / 2FA enable.
struct SessionResponse: Codable, Equatable {
    let accessToken: String
    var refreshToken: String? = nil
    var expiresIn: Int = 0
    var setup: SetupNeeds? = nil
    var recoveryCodes: [String] = []
}

extension SessionResponse {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accessToken = try c.required(.accessToken)
        refreshToken = try c.optional(.refreshToken)
        expiresIn = try c.value(.expiresIn, 0)
        setup = try c.optional(.setup)
        recoveryCodes = try c.value(.recoveryCodes, [])
    }
}

struct MfaVerifyRequest: Codable, Equatable { let mfaToken: String; let code: String }
struct PasswordChangeRequest: Codable, Equatable { let currentPassword: String; let newPassword: String }
struct MfaSetupResponse: Codable, Equatable { let secret: String; let otpauthUri: String }
struct MfaEnableRequest: Codable, Equatable { let code: String }
struct RefreshRequest: Codable, Equatable { let refreshToken: String }
struct TokenPair: Codable, Equatable { let accessToken: String; let refreshToken: String; let expiresIn: Int }

struct MeResponse: Codable, Equatable {
    let id: String
    let username: String
    let displayName: String
    var roles: [String] = []
    var permissions: [String] = []
    /// The station's subscribed features; each also appears in permissions as "feature.<code>".
    var features: [String] = []
    let stationName: String
    var locale: String = "en"
    /// Trial / paid month: the app shows the banner, the "choose a plan" screen and the friendly lock screen from it.
    var subscription: Subscription? = nil
    /// 2-step verification: on/off and "totp" (authenticator app) or "email".
    var mfaEnabled: Bool = false
    var mfaMethod: String? = nil
}

struct SubscriptionPlan: Codable, Equatable { let code: String; let name: String; var nameAr: String? = nil }

/// phase: trial = "active" | "grace" | "ended"; paid month = "active" | "due" | "grace" | "ended".
struct SubscriptionPeriod: Codable, Equatable {
    let phase: String
    var endsAt: String? = nil
    var paidUntil: String? = nil
    var daysLeft: Int? = nil
    var graceEndsAt: String? = nil
}

struct Subscription: Codable, Equatable {
    let plan: SubscriptionPlan
    var trial: SubscriptionPeriod? = nil
    var paid: SubscriptionPeriod? = nil
}

/// "Forgot password?" (any role): a 6-digit code by SMS or email to the account; then the code + a new password.
struct ForgotPasswordRequest: Codable, Equatable { let stationCode: String; let deviceId: String; let username: String; var channel: String = "sms" }
struct ForgotPasswordSent: Codable, Equatable {
    var sent: Bool = true
    var channel: String = "sms"
    var expiresInSeconds: Int = 600
}
extension ForgotPasswordSent {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sent = try c.value(.sent, true); channel = try c.value(.channel, "sms"); expiresInSeconds = try c.value(.expiresInSeconds, 600)
    }
}
struct ResetPasswordRequest: Codable, Equatable { let stationCode: String; let deviceId: String; let username: String; let code: String; let newPassword: String }
struct ResetPasswordDone: Codable, Equatable { var reset: Bool = true }

extension MeResponse {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        username = try c.required(.username)
        displayName = try c.required(.displayName)
        roles = try c.value(.roles, [])
        permissions = try c.value(.permissions, [])
        features = try c.value(.features, [])
        stationName = try c.required(.stationName)
        locale = try c.value(.locale, "en")
        subscription = try c.optional(.subscription)
        mfaEnabled = try c.value(.mfaEnabled, false)
        mfaMethod = try c.optional(.mfaMethod)
    }
}

/// RFC 9457 problem+json returned by the backend for every error.
struct Problem: Codable, Equatable, Error {
    var code: String = "UNKNOWN"
    var detail: String? = nil
    var status: Int = 0
    /// Extra detail, e.g. which fields failed or the plan seats; shape depends on the code.
    var errors: JSONValue? = nil

    /// One field of the first entry of `errors`, e.g. "customerId" of CUSTOMER_EXISTS (Android `firstError`).
    func firstError(_ field: String) -> String? { errors?.first?[field]?.text }
}

extension Problem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.value(.code, "UNKNOWN")
        detail = try c.optional(.detail)
        status = try c.value(.status, 0)
        errors = try c.optional(.errors)
    }
}

/* ------------------------------------------------------------------------- attendance (phase 6) */

struct ChallengeRequest: Codable, Equatable { let kind: String }

struct AttendanceChallenge: Codable, Equatable {
    let challengeId: String
    let nonce: String
    let kind: String
    let direction: String
    let expiresAt: String
}

struct CheckLocation: Codable, Equatable {
    let lat: Double
    let lng: Double
    let accuracyM: Double
    let mock: Bool
}

struct CheckIntegrity: Codable, Equatable {
    var rooted: Bool? = nil
    var verdict: String? = nil
}

struct CheckMeta: Codable, Equatable {
    let challengeId: String
    let nonce: String
    let location: CheckLocation
    var integrity: CheckIntegrity? = nil
}

struct AttendanceRecord: Codable, Equatable, Identifiable {
    let id: String
    let userId: String
    var branchId: String? = nil
    var workDate: String? = nil
    var checkInAt: String? = nil
    var checkOutAt: String? = nil
    var methodIn: String? = nil
    var methodOut: String? = nil
    var scheduledStart: String? = nil
    var scheduledEnd: String? = nil
    var lateMinutes: Int = 0
    var earlyMinutes: Int = 0
    var minutesWorked: Int? = nil
    var status: String = "open"
}

extension AttendanceRecord {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        userId = try c.required(.userId)
        branchId = try c.optional(.branchId)
        workDate = try c.optional(.workDate)
        checkInAt = try c.optional(.checkInAt)
        checkOutAt = try c.optional(.checkOutAt)
        methodIn = try c.optional(.methodIn)
        methodOut = try c.optional(.methodOut)
        scheduledStart = try c.optional(.scheduledStart)
        scheduledEnd = try c.optional(.scheduledEnd)
        lateMinutes = try c.value(.lateMinutes, 0)
        earlyMinutes = try c.value(.earlyMinutes, 0)
        minutesWorked = try c.optional(.minutesWorked)
        status = try c.value(.status, "open")
    }
}

struct CheckPlace: Codable, Equatable {
    var inside: Bool = false
    var branchId: String? = nil
    var branchName: String? = nil
    var distanceM: Int? = nil
}

extension CheckPlace {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        inside = try c.value(.inside, false)
        branchId = try c.optional(.branchId)
        branchName = try c.optional(.branchName)
        distanceM = try c.optional(.distanceM)
    }
}

struct CheckSteps: Codable, Equatable {
    var integrity: String? = nil
    var location: CheckPlace? = nil
    var challenge: Bool? = nil
    var liveness: String? = nil
    var faceMatched: Bool? = nil
}

struct CheckModels: Codable, Equatable {
    let face: String
    let liveness: String
    var livenessReleaseReady: Bool = false
    var livenessApproved: Bool = false
}

extension CheckModels {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        face = try c.required(.face)
        liveness = try c.required(.liveness)
        livenessReleaseReady = try c.value(.livenessReleaseReady, false)
        livenessApproved = try c.value(.livenessApproved, false)
    }
}

/// result = accepted | retry | rejected. Scores are never sent to the phone.
struct CheckResult: Codable, Equatable {
    let result: String
    var reason: String? = nil
    var message: String? = nil
    var attemptId: String? = nil
    var record: AttendanceRecord? = nil
    var checks: CheckSteps? = nil
    var models: CheckModels? = nil
    var ms: Int? = nil
}

struct AttendanceBranch: Codable, Equatable, Identifiable { let id: String; let name: String }

struct AttendanceMe: Codable, Equatable {
    let today: String
    let checkedIn: Bool
    var open: AttendanceRecord? = nil
    var faceEnrolled: Bool = false
    var faceReenrolRequired: Bool = false
    var pingMinutes: Int = 10
    var branches: [AttendanceBranch] = []
    var recent: [AttendanceRecord] = []
}

extension AttendanceMe {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        today = try c.required(.today)
        checkedIn = try c.required(.checkedIn)
        open = try c.optional(.open)
        faceEnrolled = try c.value(.faceEnrolled, false)
        faceReenrolRequired = try c.value(.faceReenrolRequired, false)
        pingMinutes = try c.value(.pingMinutes, 10)
        branches = try c.value(.branches, [])
        recent = try c.value(.recent, [])
    }
}

struct LocationPing: Codable, Equatable {
    let at: String
    let lat: Double
    let lng: Double
    let accuracyM: Double
}

struct PingBatch: Codable, Equatable { let pings: [LocationPing] }

struct PingResult: Codable, Equatable {
    var stored: Int = 0
    var insideNow: Bool? = nil
    var recordId: String? = nil
}

extension PingResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stored = try c.value(.stored, 0)
        insideNow = try c.optional(.insideNow)
        recordId = try c.optional(.recordId)
    }
}

struct BoardShift: Codable, Equatable { let start: String; let end: String }

/// state = in | in_late | out | absent | not_yet | off
struct BoardWorker: Codable, Equatable, Identifiable {
    let userId: String
    let name: String
    var employeeCode: String? = nil
    let state: String
    var shifts: [BoardShift] = []
    var records: [AttendanceRecord] = []
    var minutesWorked: Int = 0
    var id: String { userId }

    enum CodingKeys: String, CodingKey { case userId, name, employeeCode, state, shifts, records, minutesWorked }
}

extension BoardWorker {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        userId = try c.required(.userId)
        name = try c.required(.name)
        employeeCode = try c.optional(.employeeCode)
        state = try c.required(.state)
        shifts = try c.value(.shifts, [])
        records = try c.value(.records, [])
        minutesWorked = try c.value(.minutesWorked, 0)
    }
}

/// `in` is a Swift keyword, so the field is called `inside` here and mapped to "in" on the wire.
struct BoardTotals: Codable, Equatable {
    var workers: Int = 0
    var inside: Int = 0
    var late: Int = 0
    var out: Int = 0
    var absent: Int = 0
    var notYet: Int = 0
    var off: Int = 0

    enum CodingKeys: String, CodingKey { case workers, inside = "in", late, out, absent, notYet, off }
}

extension BoardTotals {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        workers = try c.value(.workers, 0)
        inside = try c.value(.inside, 0)
        late = try c.value(.late, 0)
        out = try c.value(.out, 0)
        absent = try c.value(.absent, 0)
        notYet = try c.value(.notYet, 0)
        off = try c.value(.off, 0)
    }
}

struct AttendanceBoard: Codable, Equatable {
    let date: String
    let totals: BoardTotals
    let workers: [BoardWorker]
}

struct ManualAttendanceRequest: Codable, Equatable {
    let userId: String
    let kind: String
    let reason: String
    var branchId: String? = nil
}

struct FaceFramesMeta: Codable, Equatable { let consent: FaceConsent }
