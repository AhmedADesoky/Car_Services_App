import Foundation

// Phase 2 DTOs (Android Station_Models.kt): station set-up (S3), branches + geofence (S4), workers (W1-W7), face (W4).
// Optional request fields are left out of the JSON when nil, so a PATCH sends only what changed.

/* ------------------------------------------------------------------------------- S3 set-up */

struct StationInfo: Codable, Equatable {
    let code: String
    let displayName: String
    var currency: String = "KWD"
    var timeZone: String = "Asia/Kuwait"
    var defaultLocale: String = "ar"
}

extension StationInfo {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.required(.code)
        displayName = try c.required(.displayName)
        currency = try c.value(.currency, "KWD")
        timeZone = try c.value(.timeZone, "Asia/Kuwait")
        defaultLocale = try c.value(.defaultLocale, "ar")
    }
}

struct StationProfile: Codable, Equatable {
    var displayNameAr: String? = nil
    var phone: String? = nil
    var address: String? = nil
    var governorate: String? = nil
}

struct TaxSettings: Codable, Equatable {
    var enabled: Bool = false
    var ratePct: Double = 0
    var pricesIncludeTax: Bool = false
}

extension TaxSettings {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.value(.enabled, false)
        ratePct = try c.value(.ratePct, 0)
        pricesIncludeTax = try c.value(.pricesIncludeTax, false)
    }
}

struct SetupSteps: Codable, Equatable {
    var details: Bool = false
    var tax: Bool = false
    var branch: Bool = false
}

extension SetupSteps {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        details = try c.value(.details, false)
        tax = try c.value(.tax, false)
        branch = try c.value(.branch, false)
    }
}

struct SetupState: Codable, Equatable {
    let station: StationInfo
    var profile: StationProfile = StationProfile()
    var tax: TaxSettings = TaxSettings()
    var steps: SetupSteps = SetupSteps()
    var completedAt: String? = nil
    var version: Int = 0
    var nextStep: String? = nil
}

extension SetupState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        station = try c.required(.station)
        profile = try c.value(.profile, StationProfile())
        tax = try c.value(.tax, TaxSettings())
        steps = try c.value(.steps, SetupSteps())
        completedAt = try c.optional(.completedAt)
        version = try c.value(.version, 0)
        nextStep = try c.optional(.nextStep)
    }
}

struct SeatUsage: Codable, Equatable {
    var used: Int = 0
    var limit: Int? = nil
}

extension SeatUsage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        used = try c.value(.used, 0)
        limit = try c.optional(.limit)
    }
}

struct UsageResponse: Codable, Equatable {
    var workers: SeatUsage = SeatUsage()
    var branches: SeatUsage = SeatUsage()
}

extension UsageResponse {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        workers = try c.value(.workers, SeatUsage())
        branches = try c.value(.branches, SeatUsage())
    }
}

/* ------------------------------------------------------------------------------ S4 branches */

struct Geofence: Codable, Equatable {
    var lat: Double
    var lng: Double
    var radiusM: Int = 100
    var polygon: [[Double]]? = nil
}

extension Geofence {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        lat = try c.required(.lat)
        lng = try c.required(.lng)
        radiusM = try c.value(.radiusM, 100)
        polygon = try c.optional(.polygon)
    }
}

struct Branch: Codable, Equatable, Identifiable, Hashable {
    let id: String
    let name: String
    var address: String? = nil
    var phone: String? = nil
    var receiptPrefix: String? = nil
    var isActive: Bool = true
    var version: Int = 0
    var workers: Int = 0
    var geofence: Geofence? = nil
    var warnings: [String] = []

    static func == (a: Branch, b: Branch) -> Bool { a.id == b.id && a.version == b.version && a.name == b.name && a.geofence == b.geofence && a.isActive == b.isActive }
    func hash(into h: inout Hasher) { h.combine(id) }
}

extension Branch {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        name = try c.required(.name)
        address = try c.optional(.address)
        phone = try c.optional(.phone)
        receiptPrefix = try c.optional(.receiptPrefix)
        isActive = try c.value(.isActive, true)
        version = try c.value(.version, 0)
        workers = try c.value(.workers, 0)
        geofence = try c.optional(.geofence)
        warnings = try c.value(.warnings, [])
    }
}

struct BranchList: Codable, Equatable {
    var items: [Branch] = []
    var usage: SeatUsage = SeatUsage()
}

extension BranchList {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.value(.items, [])
        usage = try c.value(.usage, SeatUsage())
    }
}

struct BranchCreateRequest: Codable, Equatable {
    let name: String
    var address: String? = nil
    var phone: String? = nil
    var receiptPrefix: String? = nil
    var geofence: Geofence? = nil
}

struct BranchPatchRequest: Codable, Equatable {
    var name: String? = nil
    var address: String? = nil
    var phone: String? = nil
    var isActive: Bool? = nil
}

/* ------------------------------------------------------------------------------- workers */

struct BranchRef: Codable, Equatable {
    let id: String
    var name: String? = nil
}

struct WorkerSummary: Codable, Equatable, Identifiable {
    let id: String
    let username: String
    let employeeCode: String
    let fullNameEn: String
    var fullNameAr: String? = nil
    var jobTitle: String? = nil
    let status: String
    var roles: [String] = []
    var primaryBranch: BranchRef? = nil
    var faceEnrolled: Bool = false
    var lastLoginAt: String? = nil
}

extension WorkerSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        username = try c.required(.username)
        employeeCode = try c.required(.employeeCode)
        fullNameEn = try c.required(.fullNameEn)
        fullNameAr = try c.optional(.fullNameAr)
        jobTitle = try c.optional(.jobTitle)
        status = try c.required(.status)
        roles = try c.value(.roles, [])
        primaryBranch = try c.optional(.primaryBranch)
        faceEnrolled = try c.value(.faceEnrolled, false)
        lastLoginAt = try c.optional(.lastLoginAt)
    }
}

struct WorkerPage: Codable, Equatable {
    var items: [WorkerSummary] = []
    var nextCursor: String? = nil
    var seats: SeatUsage = SeatUsage()
}

extension WorkerPage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.value(.items, [])
        nextCursor = try c.optional(.nextCursor)
        seats = try c.value(.seats, SeatUsage())
    }
}

struct Shift: Codable, Equatable {
    let weekday: Int
    let start: String
    let end: String
    var validFrom: String? = nil
}

struct EmergencyContact: Codable, Equatable {
    let name: String
    let phone: String
    var relation: String? = nil
}

/// Only present for the owner / accountant (national ID and pay).
struct WorkerConfidential: Codable, Equatable {
    var nationalId: String? = nil
    var payBase: Double? = nil
    var payHourly: Double? = nil
    var commissionPct: Double? = nil
}

struct WorkerBranch: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    var isPrimary: Bool = false
}

extension WorkerBranch {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        name = try c.required(.name)
        isPrimary = try c.value(.isPrimary, false)
    }
}

struct WorkerDetail: Codable, Equatable, Identifiable {
    let id: String
    let username: String
    var employeeCode: String = ""
    let fullNameEn: String
    var fullNameAr: String? = nil
    var jobTitle: String? = nil
    var status: String = "active"
    var roles: [String] = []
    var primaryBranch: BranchRef? = nil
    var faceEnrolled: Bool = false
    var lastLoginAt: String? = nil
    var version: Int = 0
    var mustChangePassword: Bool = false
    var locale: String = "ar"
    var phone: String? = nil
    var whatsapp: String? = nil
    var emergencyContact: EmergencyContact? = nil
    var employmentType: String = "full_time"
    var hireDate: String? = nil
    var endDate: String? = nil
    var deactivationReason: String? = nil
    var assignedHoursPerDay: Double = 8
    var branches: [WorkerBranch] = []
    var schedule: [Shift] = []
    var confidential: WorkerConfidential? = nil
    var hasWorkerProfile: Bool = true
}

extension WorkerDetail {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        username = try c.required(.username)
        employeeCode = try c.value(.employeeCode, "")
        fullNameEn = try c.required(.fullNameEn)
        fullNameAr = try c.optional(.fullNameAr)
        jobTitle = try c.optional(.jobTitle)
        status = try c.value(.status, "active")
        roles = try c.value(.roles, [])
        primaryBranch = try c.optional(.primaryBranch)
        faceEnrolled = try c.value(.faceEnrolled, false)
        lastLoginAt = try c.optional(.lastLoginAt)
        version = try c.value(.version, 0)
        mustChangePassword = try c.value(.mustChangePassword, false)
        locale = try c.value(.locale, "ar")
        phone = try c.optional(.phone)
        whatsapp = try c.optional(.whatsapp)
        emergencyContact = try c.optional(.emergencyContact)
        employmentType = try c.value(.employmentType, "full_time")
        hireDate = try c.optional(.hireDate)
        endDate = try c.optional(.endDate)
        deactivationReason = try c.optional(.deactivationReason)
        assignedHoursPerDay = try c.value(.assignedHoursPerDay, 8)
        branches = try c.value(.branches, [])
        schedule = try c.value(.schedule, [])
        confidential = try c.optional(.confidential)
        hasWorkerProfile = try c.value(.hasWorkerProfile, true)
    }
}

struct WorkerCreateRequest: Codable, Equatable {
    let fullNameEn: String
    var fullNameAr: String? = nil
    let phone: String
    var nationalId: String? = nil
    var jobTitle: String? = nil
    var employmentType: String? = nil
    var hireDate: String? = nil
    let branchIds: [String]
    let primaryBranchId: String
    var role: String = "worker"
    var username: String? = nil
    var schedule: [Shift]? = nil
    var email: String? = nil
    /// "sms" or "email": where the one-time activation link goes. The worker chooses their own password from it.
    var inviteBy: String = "sms"
}

/// A one-time account link that was sent (activation or new password). Never contains the password or the link itself.
struct AccountLinkSent: Codable, Equatable {
    let sentBy: String
    let expiresAt: String
    var purpose: String = "activate"
}

extension AccountLinkSent {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sentBy = try c.required(.sentBy); expiresAt = try c.required(.expiresAt); purpose = try c.value(.purpose, "activate")
    }
}

struct LinkRequest: Codable, Equatable { var by: String? = nil }

struct WorkerCreated: Codable, Equatable {
    let worker: WorkerDetail
    let invitation: AccountLinkSent
    var seats: SeatUsage = SeatUsage()
}

extension WorkerCreated {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        worker = try c.required(.worker)
        invitation = try c.required(.invitation)
        seats = try c.value(.seats, SeatUsage())
    }
}

struct WorkerPatchRequest: Codable, Equatable {
    var fullNameEn: String? = nil
    var fullNameAr: String? = nil
    var phone: String? = nil
    var jobTitle: String? = nil
    var employmentType: String? = nil
}

struct UsernameSuggestion: Codable, Equatable { let username: String }
struct ReasonRequest: Codable, Equatable { var reason: String? = nil }
struct Reassign: Codable, Equatable { let itemId: String; let toWorkerId: String }

struct DeactivateRequest: Codable, Equatable {
    let endDate: String
    let reason: String
    var reassign: [Reassign] = []
}

struct WorkerDevice: Codable, Equatable, Identifiable {
    let deviceId: String
    let platform: String
    var model: String? = nil
    var appVersion: String? = nil
    var signedIn: Bool = false
    var revoked: Bool = false
    var lastSeen: String? = nil
    var id: String { deviceId }

    enum CodingKeys: String, CodingKey { case deviceId, platform, model, appVersion, signedIn, revoked, lastSeen }
}

extension WorkerDevice {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        deviceId = try c.required(.deviceId)
        platform = try c.required(.platform)
        model = try c.optional(.model)
        appVersion = try c.optional(.appVersion)
        signedIn = try c.value(.signedIn, false)
        revoked = try c.value(.revoked, false)
        lastSeen = try c.optional(.lastSeen)
    }
}

struct SignedOutResponse: Codable, Equatable { var signedOut: Bool = true }

extension SignedOutResponse {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        signedOut = try c.value(.signedOut, true)
    }
}

/* --------------------------------------------------------------------------------- face (W4) */

struct FaceStatus: Codable, Equatable {
    var enrolled: Bool = false
    var enrolledAt: String? = nil
    var engine: String? = nil
    var modelVersion: String? = nil
    var quality: Double? = nil
    var frames: Int? = nil
    var consentTextVersion: String? = nil
}

extension FaceStatus {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enrolled = try c.value(.enrolled, false)
        enrolledAt = try c.optional(.enrolledAt)
        engine = try c.optional(.engine)
        modelVersion = try c.optional(.modelVersion)
        quality = try c.optional(.quality)
        frames = try c.optional(.frames)
        consentTextVersion = try c.optional(.consentTextVersion)
    }
}

struct FaceFrame: Codable, Equatable {
    let embedding: [Float]
    let quality: Double
    let liveness: Double
}

/// Consent shown to the worker on screen W4 (text version must match the backend's FACE consent text).
struct FaceConsent: Codable, Equatable {
    var accepted: Bool = true
    let textVersion: String
    var method: String = "in_app_signature"

    /// Same constant as Android's FakeFaceEngine.CONSENT_TEXT_VERSION and Backend Face_Service.CONSENT_TEXT_VERSION.
    static let currentTextVersion = "face-consent-2026-11"
}

struct FaceEnrolRequest: Codable, Equatable {
    let engine: String
    let frames: [FaceFrame]
    let consent: FaceConsent
}

/* ------------------------------------------------------------------------------- W7 my profile */

struct MyProfilePatch: Codable, Equatable {
    var phone: String? = nil
    var emergencyContact: EmergencyContact? = nil
    var locale: String? = nil
}
