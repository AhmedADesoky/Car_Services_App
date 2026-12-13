import Foundation

/* Phase 9 (Android Ai_Models.kt) - the station's own plate model (S8). Server reader only: phones keep the platform model. */

struct StationAi: Codable, Equatable {
    var consent: Bool = false
    var plan: String? = nil
    /// "quarterly" | "monthly" | nil (not in the plan)
    var fineTune: String? = nil
    var samples: AiSamples = AiSamples()
    var nextAllowedAt: String? = nil
    var canRequest: Bool = false
    /// CONSENT_OFF, PLAN_NO_FINE_TUNE, NOT_ENOUGH_SAMPLES, JOB_OPEN, TOO_SOON
    var blockers: [String] = []
    var platformVersion: String = ""
    var activeVersion: String? = nil
    var openJob: AiJob? = nil
    var jobs: [AiJob] = []
    var models: [AiModel] = []
    var accuracy: AiAccuracy = AiAccuracy()
}

extension StationAi {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        consent = try c.value(.consent, false)
        plan = try c.optional(.plan)
        fineTune = try c.optional(.fineTune)
        samples = try c.value(.samples, AiSamples())
        nextAllowedAt = try c.optional(.nextAllowedAt)
        canRequest = try c.value(.canRequest, false)
        blockers = try c.value(.blockers, [])
        platformVersion = try c.value(.platformVersion, "")
        activeVersion = try c.optional(.activeVersion)
        openJob = try c.optional(.openJob)
        jobs = try c.value(.jobs, [])
        models = try c.value(.models, [])
        accuracy = try c.value(.accuracy, AiAccuracy())
    }
}

struct AiSamples: Codable, Equatable {
    var total: Int = 0
    var new: Int = 0
    var needed: Int = 300
}

extension AiSamples {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        total = try c.value(.total, 0)
        new = try c.value(.new, 0)
        needed = try c.value(.needed, 300)
    }
}

struct AiSplit: Codable, Equatable {
    var train: Int = 0
    var validation: Int = 0
    var test: Int = 0

    enum CodingKeys: String, CodingKey { case train, validation = "val", test }
}

extension AiSplit {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        train = try c.value(.train, 0)
        validation = try c.value(.validation, 0)
        test = try c.value(.test, 0)
    }
}

struct AiJob: Codable, Equatable, Identifiable {
    let id: String
    /// queued | exported | succeeded | failed | cancelled
    let status: String
    let baseVersion: String
    let samples: Int
    var split: AiSplit = AiSplit()
    let createdAt: String
    var exportedAt: String? = nil
    var finishedAt: String? = nil
    var error: String? = nil
    var modelId: String? = nil
}

extension AiJob {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        status = try c.required(.status)
        baseVersion = try c.required(.baseVersion)
        samples = try c.required(.samples)
        split = try c.value(.split, AiSplit())
        createdAt = try c.required(.createdAt)
        exportedAt = try c.optional(.exportedAt)
        finishedAt = try c.optional(.finishedAt)
        error = try c.optional(.error)
        modelId = try c.optional(.modelId)
    }
}

struct AiScore: Codable, Equatable {
    var n: Int = 0
    var baseExact: Double = 0
    var newExact: Double = 0

    enum CodingKeys: String, CodingKey { case n, baseExact = "base_exact", newExact = "new_exact" }
}

extension AiScore {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        n = try c.value(.n, 0)
        baseExact = try c.value(.baseExact, 0)
        newExact = try c.value(.newExact, 0)
    }
}

struct AiMetrics: Codable, Equatable {
    var stationTest: AiScore? = nil
    var platformTest: AiScore? = nil
    var eligibility: [String] = []

    enum CodingKeys: String, CodingKey { case stationTest = "station_test", platformTest = "platform_test", eligibility }
}

extension AiMetrics {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stationTest = try c.optional(.stationTest)
        platformTest = try c.optional(.platformTest)
        eligibility = try c.value(.eligibility, [])
    }
}

struct AiModel: Codable, Equatable, Identifiable {
    let id: String
    let version: String
    let baseVersion: String
    let jobId: String
    /// candidate | active | previous | retired | rejected
    let status: String
    let eligible: Bool
    var metrics: AiMetrics = AiMetrics()
    let createdAt: String
    var promotedAt: String? = nil
    var retiredAt: String? = nil
}

extension AiModel {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        version = try c.required(.version)
        baseVersion = try c.required(.baseVersion)
        jobId = try c.required(.jobId)
        status = try c.required(.status)
        eligible = try c.required(.eligible)
        metrics = try c.value(.metrics, AiMetrics())
        createdAt = try c.required(.createdAt)
        promotedAt = try c.optional(.promotedAt)
        retiredAt = try c.optional(.retiredAt)
    }
}

struct AiAccuracy: Codable, Equatable {
    var byVersion: [AiVersionAccuracy] = []
    var weekly: [AiWeek] = []
}

extension AiAccuracy {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        byVersion = try c.value(.byVersion, [])
        weekly = try c.value(.weekly, [])
    }
}

struct AiVersionAccuracy: Codable, Equatable {
    let version: String
    let scans: Int
    var accuracy: Double? = nil
    var firstAt: String? = nil
    var lastAt: String? = nil
}

struct AiWeek: Codable, Equatable {
    let week: String
    let scans: Int
    var serverScans: Int = 0
    var accuracy: Double? = nil
}

extension AiWeek {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        week = try c.required(.week)
        scans = try c.required(.scans)
        serverScans = try c.value(.serverScans, 0)
        accuracy = try c.optional(.accuracy)
    }
}
