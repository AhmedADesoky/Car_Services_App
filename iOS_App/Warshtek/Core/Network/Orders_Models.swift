import Foundation

// Phase 4 DTOs (Android Orders_Models.kt): orders (11, 12, Orders tab, worker home), the server plate read (07),
// photos + voice notes, AI consent. Money is always in fils (1 KWD = 1000 fils).

struct OrderVehicle: Codable, Equatable {
    let id: String
    let plateKey: String
    let plateCode: String
    let plateNumber: String
    var make: String? = nil
    var model: String? = nil
    var year: Int? = nil
    var color: String? = nil

    var title: String {
        let t = [make, model, year.map(String.init)].compactMap { $0 }.joined(separator: " ")
        return t.trimmingCharacters(in: .whitespaces).isEmpty ? plateKey : t
    }
}

struct Progress: Codable, Equatable {
    var done: Int = 0
    var total: Int = 0
}

extension Progress {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        done = try c.value(.done, 0)
        total = try c.value(.total, 0)
    }
}

/// One card on the Orders tab / worker home. Status: open, in_progress, ready, closed, cancelled.
struct OrderSummary: Codable, Equatable, Identifiable {
    let id: String
    let number: String
    let status: String
    var problem: String? = nil
    var totalFils: Int = 0
    let openedAt: String
    var startedAt: String? = nil
    var readyAt: String? = nil
    var elapsedSeconds: Int = 0
    var waitingSeconds: Int = 0
    var version: Int = 0
    var branch: Ref? = nil
    let vehicle: OrderVehicle
    var customer: Ref? = nil
    var lead: Ref? = nil
    var services: [String] = []
    var assignees: [String] = []
    var progress: Progress = Progress()
}

extension OrderSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        number = try c.required(.number)
        status = try c.required(.status)
        problem = try c.optional(.problem)
        totalFils = try c.value(.totalFils, 0)
        openedAt = try c.required(.openedAt)
        startedAt = try c.optional(.startedAt)
        readyAt = try c.optional(.readyAt)
        elapsedSeconds = try c.value(.elapsedSeconds, 0)
        waitingSeconds = try c.value(.waitingSeconds, 0)
        version = try c.value(.version, 0)
        branch = try c.optional(.branch)
        vehicle = try c.required(.vehicle)
        customer = try c.optional(.customer)
        lead = try c.optional(.lead)
        services = try c.value(.services, [])
        assignees = try c.value(.assignees, [])
        progress = try c.value(.progress, Progress())
    }
}

struct OrderList: Codable, Equatable {
    var items: [OrderSummary] = []
    var counts: [String: Int] = [:]
    var nextCursor: String? = nil
    var serverTime: String? = nil
}

extension OrderList {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.value(.items, [])
        counts = try c.value(.counts, [:])
        nextCursor = try c.optional(.nextCursor)
        serverTime = try c.optional(.serverTime)
    }
}

struct PartOutcome: Codable, Equatable, Hashable {
    let part: String
    let outcome: String
    var note: String? = nil
    var at: String? = nil
}

/// One job on an order. Status: pending (paused when workedSeconds > 0), working, done, skipped, removed.
struct OrderItem: Codable, Equatable, Identifiable {
    let id: String
    let serviceId: String
    let nameEn: String
    var nameAr: String? = nil
    var qty: Int = 1
    var unitPriceFils: Int = 0
    var lineTotalFils: Int = 0
    var taxFils: Int = 0
    var partIds: [String] = []
    var status: String = "pending"
    var paused: Bool = false
    var assignee: Ref? = nil
    var workedSeconds: Int = 0
    var running: Bool = false
    var startedAt: String? = nil
    var doneAt: String? = nil
    var note: String? = nil
    var version: Int = 0
    var outcomes: [PartOutcome] = []
    /// "service", or "stay_time" = the automatic time-at-station line (never edited by hand).
    var kind: String = "service"
    var stayMinutes: Int? = nil
}

extension OrderItem {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        serviceId = try c.required(.serviceId)
        nameEn = try c.required(.nameEn)
        nameAr = try c.optional(.nameAr)
        qty = try c.value(.qty, 1)
        unitPriceFils = try c.value(.unitPriceFils, 0)
        lineTotalFils = try c.value(.lineTotalFils, 0)
        taxFils = try c.value(.taxFils, 0)
        partIds = try c.value(.partIds, [])
        status = try c.value(.status, "pending")
        paused = try c.value(.paused, false)
        assignee = try c.optional(.assignee)
        workedSeconds = try c.value(.workedSeconds, 0)
        running = try c.value(.running, false)
        startedAt = try c.optional(.startedAt)
        doneAt = try c.optional(.doneAt)
        note = try c.optional(.note)
        version = try c.value(.version, 0)
        outcomes = try c.value(.outcomes, [])
        kind = try c.value(.kind, "service")
        stayMinutes = try c.optional(.stayMinutes)
    }
}

struct OrderEvent: Codable, Equatable {
    let kind: String
    var itemId: String? = nil
    let at: String
    var by: String? = nil
}

struct OrderPermissions: Codable, Equatable {
    var cancel: Bool = false
}

extension OrderPermissions {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cancel = try c.value(.cancel, false)
    }
}

struct OrderDetail: Codable, Equatable, Identifiable {
    let id: String
    let number: String
    var status: String
    var problem: String? = nil
    var mileage: Int? = nil
    var subtotalFils: Int = 0
    var taxFils: Int = 0
    var totalFils: Int = 0
    let openedAt: String
    var startedAt: String? = nil
    var readyAt: String? = nil
    var cancelReason: String? = nil
    var elapsedSeconds: Int = 0
    var version: Int = 0
    var branch: Ref? = nil
    var lead: Ref? = nil
    let vehicle: OrderVehicle
    var customer: Ref? = nil
    var items: [OrderItem] = []
    var progress: Progress = Progress()
    var canMarkReady: Bool = false
    var events: [OrderEvent] = []
    var serverTime: String? = nil
    var permissions: OrderPermissions = OrderPermissions()
    /// Car in = the plate scan that opened the order; car out = the second scan when it leaves.
    var carInAt: String? = nil
    var carOutAt: String? = nil
    var stationSeconds: Int? = nil
    var repairSeconds: Int? = nil
    var stay: StayCharge? = nil
}

extension OrderDetail {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        number = try c.required(.number)
        status = try c.required(.status)
        problem = try c.optional(.problem)
        mileage = try c.optional(.mileage)
        subtotalFils = try c.value(.subtotalFils, 0)
        taxFils = try c.value(.taxFils, 0)
        totalFils = try c.value(.totalFils, 0)
        openedAt = try c.required(.openedAt)
        startedAt = try c.optional(.startedAt)
        readyAt = try c.optional(.readyAt)
        cancelReason = try c.optional(.cancelReason)
        elapsedSeconds = try c.value(.elapsedSeconds, 0)
        version = try c.value(.version, 0)
        branch = try c.optional(.branch)
        lead = try c.optional(.lead)
        vehicle = try c.required(.vehicle)
        customer = try c.optional(.customer)
        items = try c.value(.items, [])
        progress = try c.value(.progress, Progress())
        canMarkReady = try c.value(.canMarkReady, false)
        events = try c.value(.events, [])
        serverTime = try c.optional(.serverTime)
        permissions = try c.value(.permissions, OrderPermissions())
        carInAt = try c.optional(.carInAt)
        carOutAt = try c.optional(.carOutAt)
        stationSeconds = try c.optional(.stationSeconds)
        repairSeconds = try c.optional(.repairSeconds)
        stay = try c.optional(.stay)
    }
}

struct StayCharge: Codable, Equatable {
    var minutes: Int = 0
    var hours: Int = 0
    var hourlyFils: Int = 0
    var amountFils: Int = 0
}

struct CarOutRequest: Codable, Equatable { var scanId: String? = nil }

struct ItemInput: Codable, Equatable {
    let serviceId: String
    var qty: Int? = nil
    var assigneeId: String? = nil
}

struct OrderCreateRequest: Codable, Equatable {
    let vehicleId: String
    let items: [ItemInput]
    var problem: String? = nil
    var mileage: Int? = nil
    var assigneeId: String? = nil
    var plateScanId: String? = nil
}

struct ItemPatch: Codable, Equatable {
    var qty: Int? = nil
    var assigneeId: String? = nil
    var note: String? = nil
}

struct DoneRequest: Codable, Equatable {
    var outcomes: [PartOutcome] = []
    var note: String? = nil
}

struct Assignee: Codable, Equatable, Identifiable, Hashable {
    let id: String
    let name: String
    var jobTitle: String? = nil
    var roles: [String] = []
    var openJobs: Int = 0
    var isMe: Bool = false
}

extension Assignee {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        name = try c.required(.name)
        jobTitle = try c.optional(.jobTitle)
        roles = try c.value(.roles, [])
        openJobs = try c.value(.openJobs, 0)
        isMe = try c.value(.isMe, false)
    }
}

/* ------------------------------------------------------------------------- server plate read */

struct PlateRecognition: Codable, Equatable {
    var found: Bool = false
    var plateKey: String? = nil
    var confidence: Double = 0
    var layout: String? = nil
    var modelVersion: String? = nil
    var ms: Double = 0
    var quota: Quota? = nil
}

extension PlateRecognition {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        found = try c.value(.found, false)
        plateKey = try c.optional(.plateKey)
        confidence = try c.value(.confidence, 0)
        layout = try c.optional(.layout)
        modelVersion = try c.optional(.modelVersion)
        ms = try c.value(.ms, 0)
        quota = try c.optional(.quota)
    }
}

/* ------------------------------------------------------------- photos + voice notes (orders) */

struct AttachmentStart: Codable, Equatable {
    let kind: String
    let contentType: String
    let sizeBytes: Int
    var durationMs: Int? = nil
}

struct AttachmentUpload: Codable, Equatable {
    let id: String
    let uploadUrl: String
    var method: String = "PUT"
    var headers: [String: String] = [:]
}

extension AttachmentUpload {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        uploadUrl = try c.required(.uploadUrl)
        method = try c.value(.method, "PUT")
        headers = try c.value(.headers, [:])
    }
}

struct Attachment: Codable, Equatable, Identifiable {
    let id: String
    let kind: String
    let contentType: String
    var sizeBytes: Int = 0
    var durationMs: Int? = nil
    var status: String = "ready"
    var createdAt: String? = nil
    var by: String? = nil
    /// Signed download URL, valid ~5 minutes.
    var url: String? = nil
}

extension Attachment {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        kind = try c.required(.kind)
        contentType = try c.required(.contentType)
        sizeBytes = try c.value(.sizeBytes, 0)
        durationMs = try c.optional(.durationMs)
        status = try c.value(.status, "ready")
        createdAt = try c.optional(.createdAt)
        by = try c.optional(.by)
        url = try c.optional(.url)
    }
}

struct DeletedResponse: Codable, Equatable {
    let id: String
    var deleted: Bool = true
}

extension DeletedResponse {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        deleted = try c.value(.deleted, true)
    }
}

/* ------------------------------------------------------------------ pilot plate photos / donation */

struct AiConsent: Codable, Equatable {
    var plateTraining: Bool = false
    var textVersion: String = "plate-training-v1"
    var setAt: String? = nil
    /// Donation to Warshtek's anonymised training pool (plates + face crops of workers who agree themselves).
    var dataDonation: Bool = false
    var donationTextVersion: String = "ai-data-v1"
    var donationSetAt: String? = nil
}

extension AiConsent {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plateTraining = try c.value(.plateTraining, false)
        textVersion = try c.value(.textVersion, "plate-training-v1")
        setAt = try c.optional(.setAt)
        dataDonation = try c.value(.dataDonation, false)
        donationTextVersion = try c.value(.donationTextVersion, "ai-data-v1")
        donationSetAt = try c.optional(.donationSetAt)
    }
}

struct AiConsentRequest: Codable, Equatable {
    let plateTraining: Bool
    var acceptText: String? = nil
    var dataDonation: Bool? = nil
    var acceptDonationText: String? = nil
}

/// The worker's OWN choice to donate check-in face crops (only when the station donates).
struct FaceDataConsent: Codable, Equatable {
    var granted: Bool = false
    var setAt: String? = nil
    var textVersion: String = "face-data-v1"
    var stationDonates: Bool = false
}

extension FaceDataConsent {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        granted = try c.value(.granted, false)
        setAt = try c.optional(.setAt)
        textVersion = try c.value(.textVersion, "face-data-v1")
        stationDonates = try c.value(.stationDonates, false)
    }
}

struct FaceDataConsentRequest: Codable, Equatable {
    let granted: Bool
    var acceptText: String? = nil
}

struct TrainingUpload: Codable, Equatable {
    let sampleId: String
    let uploadUrl: String
    var contentType: String = "image/jpeg"
}

extension TrainingUpload {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sampleId = try c.required(.sampleId)
        uploadUrl = try c.required(.uploadUrl)
        contentType = try c.value(.contentType, "image/jpeg")
    }
}
