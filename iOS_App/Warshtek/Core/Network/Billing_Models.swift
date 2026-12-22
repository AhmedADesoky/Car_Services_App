import Foundation

/* --------------------------------------------------------------- subscription: choose a plan, pay, invoices */

struct BillingPlan: Codable, Equatable, Identifiable {
    let code: String
    let name: String
    var nameAr: String? = nil
    var taglineEn: String? = nil
    var taglineAr: String? = nil
    var priceMonthlyFils: Int = 0
    var limits: JSONValue? = nil
    var includedFeatures: [String] = []
    var id: String { code }

    /// limits["fine_tune"] == true etc. (a feature with needsLimit is only offered on plans that enable it)
    func allows(_ limit: String) -> Bool {
        if case .object(let o) = limits, case .bool(true)? = o[limit] { return true }
        return false
    }
}

extension BillingPlan {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.required(.code); name = try c.required(.name); nameAr = try c.optional(.nameAr)
        taglineEn = try c.optional(.taglineEn); taglineAr = try c.optional(.taglineAr)
        priceMonthlyFils = try c.value(.priceMonthlyFils, 0); limits = try c.optional(.limits); includedFeatures = try c.value(.includedFeatures, [])
    }
}

struct BillingFeature: Codable, Equatable, Identifiable {
    let code: String
    let nameEn: String
    let nameAr: String
    var descriptionEn: String = ""
    var descriptionAr: String = ""
    var priceMonthlyFils: Int = 0
    var needsLimit: String? = nil
    var id: String { code }
}

extension BillingFeature {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.required(.code); nameEn = try c.required(.nameEn); nameAr = try c.required(.nameAr)
        descriptionEn = try c.value(.descriptionEn, ""); descriptionAr = try c.value(.descriptionAr, "")
        priceMonthlyFils = try c.value(.priceMonthlyFils, 0); needsLimit = try c.optional(.needsLimit)
    }
}

struct BillingCurrent: Codable, Equatable {
    let planCode: String
    var features: [String] = []
    var status: String = "active"
    var trial: SubscriptionPeriod? = nil
    var paid: SubscriptionPeriod? = nil
}

extension BillingCurrent {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        planCode = try c.required(.planCode); features = try c.value(.features, []); status = try c.value(.status, "active")
        trial = try c.optional(.trial); paid = try c.optional(.paid)
    }
}

struct BillingPayment: Codable, Equatable {
    var provider: String = "test"
    var practice: Bool = false
    var methods: [String] = []
}

extension BillingPayment {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = try c.value(.provider, "test"); practice = try c.value(.practice, false); methods = try c.value(.methods, [])
    }
}

struct InvoiceLine: Codable, Equatable { let code: String; let nameEn: String; let nameAr: String; let amountFils: Int }

struct InvoicePaymentInfo: Codable, Equatable {
    let id: String
    let status: String
    var method: String? = nil
    var cardBrand: String? = nil
    var last4: String? = nil
    var at: String? = nil
}

struct Invoice: Codable, Equatable, Identifiable {
    let id: String
    let number: String
    let kind: String
    let planCode: String
    var features: [String] = []
    var lines: [InvoiceLine] = []
    let amountFils: Int
    var currency: String = "KWD"
    let periodStart: String
    let periodEnd: String
    let status: String
    var dueAt: String? = nil
    let createdAt: String
    var paidAt: String? = nil
    var paidMethod: String? = nil
    var payments: [InvoicePaymentInfo] = []
}

extension Invoice {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id); number = try c.required(.number); kind = try c.required(.kind); planCode = try c.required(.planCode)
        features = try c.value(.features, []); lines = try c.value(.lines, []); amountFils = try c.required(.amountFils)
        currency = try c.value(.currency, "KWD"); periodStart = try c.required(.periodStart); periodEnd = try c.required(.periodEnd)
        status = try c.required(.status); dueAt = try c.optional(.dueAt); createdAt = try c.required(.createdAt)
        paidAt = try c.optional(.paidAt); paidMethod = try c.optional(.paidMethod); payments = try c.value(.payments, [])
    }
}

struct InvoiceList: Codable, Equatable { var items: [Invoice] = [] }

struct BillingOverview: Codable, Equatable {
    let current: BillingCurrent
    var plans: [BillingPlan] = []
    var features: [BillingFeature] = []
    var openInvoices: [Invoice] = []
    var payment: BillingPayment = BillingPayment()
    var currency: String = "KWD"
}

extension BillingOverview {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        current = try c.required(.current); plans = try c.value(.plans, []); features = try c.value(.features, [])
        openInvoices = try c.value(.openInvoices, []); payment = try c.value(.payment, BillingPayment()); currency = try c.value(.currency, "KWD")
    }
}

struct CheckoutPlanRequest: Codable, Equatable { let planCode: String; let features: [String] }

/// switched = the Free plan was applied at once; otherwise open paymentUrl in the browser (the gateway's own page).
struct CheckoutPlanResult: Codable, Equatable {
    var switched: Bool = false
    var planCode: String? = nil
    var invoiceId: String? = nil
    var number: String? = nil
    var amountFils: Int = 0
    var paymentToken: String? = nil
    var paymentUrl: String? = nil
}

extension CheckoutPlanResult {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switched = try c.value(.switched, false); planCode = try c.optional(.planCode); invoiceId = try c.optional(.invoiceId)
        number = try c.optional(.number); amountFils = try c.value(.amountFils, 0); paymentToken = try c.optional(.paymentToken); paymentUrl = try c.optional(.paymentUrl)
    }
}

struct PaymentCheckRequest: Codable, Equatable { let token: String }

/// status: "paid" | "pending" | "failed"
struct PaymentCheckResult: Codable, Equatable { let status: String; var invoiceId: String? = nil; var number: String? = nil }
