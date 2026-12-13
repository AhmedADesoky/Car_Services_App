import Foundation

// Phase 3 DTOs (Android Cars_Models.kt): services + prices (20), customers (Cars tab, 22), vehicles (08, 09, 10, 22),
// plate scan log (07). Money is always in fils (1 KWD = 1000 fils), shown with 3 decimals.

struct Ref: Codable, Equatable, Hashable {
    let id: String
    var name: String? = nil
}

/* ------------------------------------------------------------------------------- services */

struct ServiceItem: Codable, Equatable, Identifiable {
    let id: String
    let code: String
    let nameEn: String
    var nameAr: String? = nil
    var description: String? = nil
    var category: Ref? = nil
    var durationMin: Int = 30
    var taxCode: String = "standard"
    var partIds: [String] = []
    var retired: Bool = false
    var version: Int = 0
    /// Price for the asked branch (branch price wins), nil = no price yet.
    var priceFils: Int? = nil
    var generalPriceFils: Int? = nil
    var branchPriceFils: Int? = nil
    var priceSince: String? = nil
}

extension ServiceItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        code = try c.required(.code)
        nameEn = try c.required(.nameEn)
        nameAr = try c.optional(.nameAr)
        description = try c.optional(.description)
        category = try c.optional(.category)
        durationMin = try c.value(.durationMin, 30)
        taxCode = try c.value(.taxCode, "standard")
        partIds = try c.value(.partIds, [])
        retired = try c.value(.retired, false)
        version = try c.value(.version, 0)
        priceFils = try c.optional(.priceFils)
        generalPriceFils = try c.optional(.generalPriceFils)
        branchPriceFils = try c.optional(.branchPriceFils)
        priceSince = try c.optional(.priceSince)
    }
}

struct ServiceCreateRequest: Codable, Equatable {
    let nameEn: String
    var nameAr: String? = nil
    var durationMin: Int? = nil
    var priceFils: Int? = nil
    var partIds: [String]? = nil
}

struct PriceRequest: Codable, Equatable {
    let priceFils: Int
    var branchId: String? = nil
    var effectiveFrom: String? = nil
}

struct PriceEntry: Codable, Equatable, Identifiable {
    let id: String
    var branchId: String? = nil
    var branchName: String? = nil
    let priceFils: Int
    let effectiveFrom: String
    var effectiveTo: String? = nil
}

/* ------------------------------------------------------------------------------ customers */

struct CustomerInput: Codable, Equatable {
    let name: String
    var phone: String? = nil
    var preferredLocale: String? = nil
    var whatsappOptIn: Bool? = nil
}

struct CustomerSummary: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    var phone: String? = nil
    var preferredLocale: String = "ar"
    var whatsappOptIn: Bool = false
    var vehicles: Int = 0
    var version: Int = 0
    var createdAt: String? = nil
    /// Up to 3 plate keys "CODE-NUMBER" (search results only).
    var plates: [String] = []
}

extension CustomerSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        name = try c.required(.name)
        phone = try c.optional(.phone)
        preferredLocale = try c.value(.preferredLocale, "ar")
        whatsappOptIn = try c.value(.whatsappOptIn, false)
        vehicles = try c.value(.vehicles, 0)
        version = try c.value(.version, 0)
        createdAt = try c.optional(.createdAt)
        plates = try c.value(.plates, [])
    }
}

struct CustomerSearch: Codable, Equatable {
    var mode: String = "recent"
    var items: [CustomerSummary] = []
}

extension CustomerSearch {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = try c.value(.mode, "recent")
        items = try c.value(.items, [])
    }
}

struct CustomerStats: Codable, Equatable {
    var visits: Int = 0
    var totalSpendFils: Int = 0
    var lastVisitAt: String? = nil
    var favouriteService: String? = nil
}

extension CustomerStats {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        visits = try c.value(.visits, 0)
        totalSpendFils = try c.value(.totalSpendFils, 0)
        lastVisitAt = try c.optional(.lastVisitAt)
        favouriteService = try c.optional(.favouriteService)
    }
}

struct CustomerDetail: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    var phone: String? = nil
    var preferredLocale: String = "ar"
    var whatsappOptIn: Bool = false
    var notes: String? = nil
    var anonymized: Bool = false
    var version: Int = 0
    var createdAt: String? = nil
    var vehicles: [Vehicle] = []
    var stats: CustomerStats = CustomerStats()
}

extension CustomerDetail {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        name = try c.required(.name)
        phone = try c.optional(.phone)
        preferredLocale = try c.value(.preferredLocale, "ar")
        whatsappOptIn = try c.value(.whatsappOptIn, false)
        notes = try c.optional(.notes)
        anonymized = try c.value(.anonymized, false)
        version = try c.value(.version, 0)
        createdAt = try c.optional(.createdAt)
        vehicles = try c.value(.vehicles, [])
        stats = try c.value(.stats, CustomerStats())
    }
}

struct ConsentRequest: Codable, Equatable { let whatsappOptIn: Bool }

/* ------------------------------------------------------------------------------- vehicles */

struct Owner: Codable, Equatable {
    let customerId: String
    let name: String
    var from: String? = nil
    var to: String? = nil
}

struct Vehicle: Codable, Equatable, Identifiable {
    let id: String
    let plateKey: String
    let plateCode: String
    let plateNumber: String
    var plateType: String = "private"
    var make: String? = nil
    var model: String? = nil
    var year: Int? = nil
    var color: String? = nil
    var bodyType: String? = nil
    var vin: String? = nil
    var mileage: Int? = nil
    var notes: String? = nil
    var version: Int = 0
    var createdAt: String? = nil
    var customer: Ref? = nil
    var owners: [Owner] = []

    var title: String {
        let t = [make, model, year.map(String.init)].compactMap { $0 }.joined(separator: " ")
        return t.trimmingCharacters(in: .whitespaces).isEmpty ? plateKey : t
    }
}

extension Vehicle {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        plateKey = try c.required(.plateKey)
        plateCode = try c.required(.plateCode)
        plateNumber = try c.required(.plateNumber)
        plateType = try c.value(.plateType, "private")
        make = try c.optional(.make)
        model = try c.optional(.model)
        year = try c.optional(.year)
        color = try c.optional(.color)
        bodyType = try c.optional(.bodyType)
        vin = try c.optional(.vin)
        mileage = try c.optional(.mileage)
        notes = try c.optional(.notes)
        version = try c.value(.version, 0)
        createdAt = try c.optional(.createdAt)
        customer = try c.optional(.customer)
        owners = try c.value(.owners, [])
    }
}

struct VehicleCreateRequest: Codable, Equatable {
    let plate: String
    var make: String? = nil
    var model: String? = nil
    var year: Int? = nil
    var color: String? = nil
    var bodyType: String? = nil
    var mileage: Int? = nil
    var customerId: String? = nil
    var newCustomer: CustomerInput? = nil
}

/// One visit on the car history (10). Filled from orders.
struct Visit: Codable, Equatable, Identifiable {
    let orderId: String
    let number: String
    let status: String
    let openedAt: String
    var closedAt: String? = nil
    var totalFils: Int = 0
    var mileage: Int? = nil
    var services: [String] = []
    var workers: [String] = []
    var followUps: [String] = []
    var id: String { orderId }

    enum CodingKeys: String, CodingKey { case orderId, number, status, openedAt, closedAt, totalFils, mileage, services, workers, followUps }
}

extension Visit {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        orderId = try c.required(.orderId)
        number = try c.required(.number)
        status = try c.required(.status)
        openedAt = try c.required(.openedAt)
        closedAt = try c.optional(.closedAt)
        totalFils = try c.value(.totalFils, 0)
        mileage = try c.optional(.mileage)
        services = try c.value(.services, [])
        workers = try c.value(.workers, [])
        followUps = try c.value(.followUps, [])
    }
}

struct VehicleHistory: Codable, Equatable {
    var items: [Visit] = []
    var hasPendingFollowUp: Bool = false
}

extension VehicleHistory {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.value(.items, [])
        hasPendingFollowUp = try c.value(.hasPendingFollowUp, false)
    }
}

struct PartEvent: Codable, Equatable {
    let at: String
    let outcome: String
    var service: String? = nil
    var note: String? = nil
    var worker: String? = nil
    var orderNumber: String? = nil
}

/// One part of the 2D car map (22). part = fb, hood, eng, roof, dfl, drl, dfr, drr, trunk, rb, wfl, wfr, wrl, wrr.
struct PartStatus: Codable, Equatable {
    let part: String
    var lastOutcome: String? = nil
    var lastAt: String? = nil
    var history: [PartEvent] = []
}

extension PartStatus {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        part = try c.required(.part)
        lastOutcome = try c.optional(.lastOutcome)
        lastAt = try c.optional(.lastAt)
        history = try c.value(.history, [])
    }
}

struct PartsMap: Codable, Equatable { var parts: [PartStatus] = [] }

extension PartsMap {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        parts = try c.value(.parts, [])
    }
}

/* ---------------------------------------------------------------------------- plate scans */

struct PlateScanRequest: Codable, Equatable {
    let finalText: String
    /// "device" (AI on the phone), "server" (Inference Service) or "manual" (typed).
    let ranOn: String
    var predictedText: String? = nil
    var confidence: Double? = nil
    var modelVersion: String? = nil
    var branchId: String? = nil
    /// The phone holds the photo: with the station's consent the server offers a training upload.
    var hasPhoto: Bool? = nil
}

struct Quota: Codable, Equatable {
    var used: Int = 0
    var limit: Int? = nil
}

extension Quota {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        used = try c.value(.used, 0)
        limit = try c.optional(.limit)
    }
}

struct OpenOrderRef: Codable, Equatable { let id: String; let number: String; let status: String }

struct PlateScanResult: Codable, Equatable {
    var scanId: String? = nil
    let plateKey: String
    var wasCorrected: Bool = false
    var vehicle: Vehicle? = nil
    /// The car already has an active order: continue it instead of opening a second one.
    var openOrder: OpenOrderRef? = nil
    var quota: Quota? = nil
    var trainingUpload: TrainingUpload? = nil
}

extension PlateScanResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        scanId = try c.optional(.scanId)
        plateKey = try c.required(.plateKey)
        wasCorrected = try c.value(.wasCorrected, false)
        vehicle = try c.optional(.vehicle)
        openOrder = try c.optional(.openOrder)
        quota = try c.optional(.quota)
        trainingUpload = try c.optional(.trainingUpload)
    }
}
