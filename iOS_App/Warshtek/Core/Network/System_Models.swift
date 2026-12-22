import Foundation

/* Phase 8 (Android System_Models.kt) - notifications (S5), settings (S6), plan (S7), support access (S9),
   activity log (26), roles (S12), tax (21), station branding / logo. */

struct AppNotification: Codable, Equatable, Identifiable {
    let id: String
    let kind: String
    let titleEn: String
    let titleAr: String
    var data: [String: String] = [:]
    let createdAt: String
    var readAt: String? = nil
}

extension AppNotification {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        kind = try c.required(.kind)
        titleEn = try c.required(.titleEn)
        titleAr = try c.required(.titleAr)
        data = try c.value(.data, [:])
        createdAt = try c.required(.createdAt)
        readAt = try c.optional(.readAt)
    }
}

struct NotificationPage: Codable, Equatable {
    var unread: Int = 0
    var items: [AppNotification] = []
    var nextCursor: String? = nil
}

extension NotificationPage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        unread = try c.value(.unread, 0)
        items = try c.value(.items, [])
        nextCursor = try c.optional(.nextCursor)
    }
}

struct UnreadCount: Codable, Equatable { var unread: Int = 0 }

extension UnreadCount {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        unread = try c.value(.unread, 0)
    }
}

struct ReadRequest: Codable, Equatable {
    var ids: [String]? = nil
    var all: Bool? = nil
}

struct Marked: Codable, Equatable { var marked: Int = 0 }

extension Marked {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        marked = try c.value(.marked, 0)
    }
}

struct PushTokenRequest: Codable, Equatable { let platform: String; let token: String }

struct NotifyPrefs: Codable, Equatable {
    var orderReady: Bool = true
    var lateCheckIn: Bool = true
    var refunds: Bool = true
    var drawerReminder: Bool = true
    var aiModels: Bool = true
}

extension NotifyPrefs {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        orderReady = try c.value(.orderReady, true)
        lateCheckIn = try c.value(.lateCheckIn, true)
        refunds = try c.value(.refunds, true)
        drawerReminder = try c.value(.drawerReminder, true)
        aiModels = try c.value(.aiModels, true)
    }
}

struct Configured: Codable, Equatable { var configured: Bool = false }

extension Configured {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        configured = try c.value(.configured, false)
    }
}

struct KnetMode: Codable, Equatable { var mode: String = "manual_reference" }

extension KnetMode {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = try c.value(.mode, "manual_reference")
    }
}

struct PushFlags: Codable, Equatable {
    var android: Bool = false
    var ios: Bool = false
}

extension PushFlags {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        android = try c.value(.android, false)
        ios = try c.value(.ios, false)
    }
}

struct StationSettings: Codable, Equatable {
    var receiptLogo: Bool = true
    var askRating: Bool = false
    var notify: NotifyPrefs = NotifyPrefs()
    var version: Int = 0
    var whatsapp: Configured = Configured()
    var knet: KnetMode = KnetMode()
    var push: PushFlags = PushFlags()
    var stayPricing: StayPricing = StayPricing()
}

/// Charge for the time the car stays at the station: KWD per started hour (in fils) after some free minutes.
struct StayPricing: Codable, Equatable {
    var enabled: Bool = false
    var hourlyFils: Int = 0
    var freeMinutes: Int = 60
}

extension StayPricing {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.value(.enabled, false); hourlyFils = try c.value(.hourlyFils, 0); freeMinutes = try c.value(.freeMinutes, 60)
    }
}

extension StationSettings {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        receiptLogo = try c.value(.receiptLogo, true)
        askRating = try c.value(.askRating, false)
        notify = try c.value(.notify, NotifyPrefs())
        version = try c.value(.version, 0)
        whatsapp = try c.value(.whatsapp, Configured())
        knet = try c.value(.knet, KnetMode())
        push = try c.value(.push, PushFlags())
        stayPricing = try c.value(.stayPricing, StayPricing())
    }
}

struct SettingsPatch: Codable, Equatable {
    var receiptLogo: Bool? = nil
    var askRating: Bool? = nil
    var notify: NotifyPrefs? = nil
    var version: Int? = nil
    var stayPricing: StayPricing? = nil
}

struct PlanInfo: Codable, Equatable {
    let code: String
    let name: String
    var priceMonthly: Double = 0
    var currency: String = "KWD"
}

extension PlanInfo {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.required(.code)
        name = try c.required(.name)
        priceMonthly = try c.value(.priceMonthly, 0)
        currency = try c.value(.currency, "KWD")
    }
}

struct UsageCount: Codable, Equatable {
    var used: Int = 0
    var limit: Int? = nil
}

extension UsageCount {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        used = try c.value(.used, 0)
        limit = try c.optional(.limit)
    }
}

struct PlanUsage: Codable, Equatable {
    var workers: UsageCount = UsageCount()
    var branches: UsageCount = UsageCount()
    var plateScansThisMonth: UsageCount = UsageCount()
}

extension PlanUsage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        workers = try c.value(.workers, UsageCount())
        branches = try c.value(.branches, UsageCount())
        plateScansThisMonth = try c.value(.plateScansThisMonth, UsageCount())
    }
}

/// A subscribed feature (plate scan, face check-in, ...): the station's app shows only these.
struct PlanFeature: Codable, Equatable, Identifiable {
    let code: String
    let nameEn: String
    let nameAr: String
    var priceMonthly: Double = 0
    var id: String { code }

    enum CodingKeys: String, CodingKey { case code, nameEn, nameAr, priceMonthly }
}

extension PlanFeature {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.required(.code)
        nameEn = try c.required(.nameEn)
        nameAr = try c.required(.nameAr)
        priceMonthly = try c.value(.priceMonthly, 0)
    }
}

struct StationPlan: Codable, Equatable {
    let plan: PlanInfo
    var status: String = "active"
    var customRoles: Bool = false
    var usage: PlanUsage = PlanUsage()
    var features: [PlanFeature] = []
    var totalMonthly: Double = 0
}

extension StationPlan {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plan = try c.required(.plan)
        status = try c.value(.status, "active")
        customRoles = try c.value(.customRoles, false)
        usage = try c.value(.usage, PlanUsage())
        features = try c.value(.features, [])
        totalMonthly = try c.value(.totalMonthly, 0)
    }
}

struct SupportGrant: Codable, Equatable, Identifiable {
    let id: String
    let grantedAt: String
    let expiresAt: String
    var readOnly: Bool = true
    var includeMoney: Bool = false
    var revokedAt: String? = nil
    var grantedBy: String? = nil
}

extension SupportGrant {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        grantedAt = try c.required(.grantedAt)
        expiresAt = try c.required(.expiresAt)
        readOnly = try c.value(.readOnly, true)
        includeMoney = try c.value(.includeMoney, false)
        revokedAt = try c.optional(.revokedAt)
        grantedBy = try c.optional(.grantedBy)
    }
}

struct SupportAccess: Codable, Equatable {
    var active: SupportGrant? = nil
    var history: [SupportGrant] = []
}

extension SupportAccess {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        active = try c.optional(.active)
        history = try c.value(.history, [])
    }
}

struct SupportGrantRequest: Codable, Equatable {
    let minutes: Int
    let readOnly: Bool
    let includeMoney: Bool
}

struct AuditEntry: Codable, Equatable, Identifiable {
    let seq: Int
    var actorKind: String? = nil
    var actorName: String? = nil
    let action: String
    var targetType: String? = nil
    var targetId: String? = nil
    var details: [String: JSONValue]? = nil
    let at: String
    /// Readable sentence + "label: value" lines from the backend; shown instead of the action code and raw details.
    var text: AuditText? = nil
    var id: Int { seq }

    enum CodingKeys: String, CodingKey { case seq, actorKind, actorName, action, targetType, targetId, details, at, text }
}

struct BiText: Codable, Equatable {
    var en: String = ""
    var ar: String = ""
    /// The text in the app's language (falls back to English when the Arabic is missing).
    var localized: String { l(en, ar.isEmpty ? en : ar) }
}

struct AuditLine: Codable, Equatable {
    var label = BiText()
    var value = BiText()
}

struct AuditText: Codable, Equatable {
    var title = BiText()
    var lines: [AuditLine] = []
}

extension AuditText {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try c.value(.title, BiText())
        lines = try c.value(.lines, [])
    }
}

struct AuditPage: Codable, Equatable {
    var items: [AuditEntry] = []
    var nextBeforeSeq: Int? = nil
}

extension AuditPage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.value(.items, [])
        nextBeforeSeq = try c.optional(.nextBeforeSeq)
    }
}

struct StationRole: Codable, Equatable, Identifiable, Hashable {
    let id: String
    let name: String
    var isSystem: Bool = false
    var description: String? = nil
    var permissions: [String] = []
    var users: Int = 0
}

extension StationRole {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        name = try c.required(.name)
        isSystem = try c.value(.isSystem, false)
        description = try c.optional(.description)
        permissions = try c.value(.permissions, [])
        users = try c.value(.users, 0)
    }
}

struct PermissionDef: Codable, Equatable, Identifiable {
    let code: String
    let description: String
    var id: String { code }

    enum CodingKeys: String, CodingKey { case code, description }
}

struct RoleCreateRequest: Codable, Equatable {
    let name: String
    let permissions: [String]
    var description: String? = nil
}

struct RolePermissionsRequest: Codable, Equatable { let permissions: [String] }
struct UserRolesRequest: Codable, Equatable { let roleIds: [String] }

struct TaxRate: Codable, Equatable {
    let taxCode: String
    let ratePct: Double
    let effectiveFrom: String
    var effectiveTo: String? = nil
    var pricesIncludeTax: Bool = false
}

extension TaxRate {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        taxCode = try c.required(.taxCode)
        ratePct = try c.required(.ratePct)
        effectiveFrom = try c.required(.effectiveFrom)
        effectiveTo = try c.optional(.effectiveTo)
        pricesIncludeTax = try c.value(.pricesIncludeTax, false)
    }
}

struct TaxRateRequest: Codable, Equatable {
    let ratePct: Double
    var pricesIncludeTax: Bool? = nil
}

struct WorkerBranchesRequest: Codable, Equatable {
    let branchIds: [String]
    let primaryBranchId: String
}

/* --------------------------------------------------------------------------------- branding */

struct StationBranding: Codable, Equatable {
    let stationName: String
    var logoUrl: String? = nil
    var logoUpdatedAt: String? = nil
}

struct StationLogo: Codable, Equatable {
    var logoUrl: String? = nil
    var updatedAt: String? = nil
}

/// Body of an empty 204 / `Unit` answer (logout, push token, delete role).
struct EmptyResponse: Codable, Equatable {}
