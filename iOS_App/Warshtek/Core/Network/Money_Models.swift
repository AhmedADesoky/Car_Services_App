import Foundation

// Phase 5 (Android Checkout_Models.kt): checkout (13, 14), receipt (15), refunds. Money in fils; "cash" | "knet" | "card".
// Phase 7 (Android Money_Models.kt): dashboards (16, 23), performance (18), payments list (24), cash drawer (S11).

struct PaymentLine: Codable, Equatable {
    let method: String
    let amountFils: Int
    var tenderedFils: Int? = nil
    var reference: String? = nil
}

struct CheckoutRequest: Codable, Equatable {
    let expectedTotalFils: Int
    let payments: [PaymentLine]
    var sendWhatsapp: Bool? = nil
}

struct ReceiptLine: Codable, Equatable {
    let name: String
    var nameAr: String? = nil
    var qty: Int = 1
    var unitFils: Int = 0
    var lineFils: Int = 0
    var taxFils: Int = 0
}

extension ReceiptLine {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.required(.name)
        nameAr = try c.optional(.nameAr)
        qty = try c.value(.qty, 1)
        unitFils = try c.value(.unitFils, 0)
        lineFils = try c.value(.lineFils, 0)
        taxFils = try c.value(.taxFils, 0)
    }
}

struct ReceiptPayment: Codable, Equatable {
    let method: String
    let amountFils: Int
    var tenderedFils: Int? = nil
    var reference: String? = nil
    var at: String? = nil
}

struct ReceiptRefund: Codable, Equatable {
    let number: String
    let method: String
    let amountFils: Int
    let reason: String
    var at: String? = nil
    var by: String? = nil
}

struct ReceiptPermissions: Codable, Equatable { var refund: Bool = false }

extension ReceiptPermissions {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        refund = try c.value(.refund, false)
    }
}

struct Receipt: Codable, Equatable, Identifiable {
    let id: String
    let number: String
    let issuedAt: String
    let orderId: String
    let orderNumber: String
    let plateKey: String
    var station: String = ""
    var branch: String = ""
    var customer: String? = nil
    var cashier: String? = nil
    var lines: [ReceiptLine] = []
    var subtotalFils: Int = 0
    var taxFils: Int = 0
    var totalFils: Int = 0
    var changeFils: Int = 0
    var payments: [ReceiptPayment] = []
    var refunds: [ReceiptRefund] = []
    var refundedFils: Int = 0
    var refundableFils: Int = 0
    var whatsappQueued: Bool = false
    /// The PDF has been rendered (GET receipts/{id}/pdf gives a 5-minute link).
    var pdfReady: Bool = false
    /// none | sending | sent | failed
    var whatsappStatus: String = "none"
    var permissions: ReceiptPermissions = ReceiptPermissions()
}

extension Receipt {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        number = try c.required(.number)
        issuedAt = try c.required(.issuedAt)
        orderId = try c.required(.orderId)
        orderNumber = try c.required(.orderNumber)
        plateKey = try c.required(.plateKey)
        station = try c.value(.station, "")
        branch = try c.value(.branch, "")
        customer = try c.optional(.customer)
        cashier = try c.optional(.cashier)
        lines = try c.value(.lines, [])
        subtotalFils = try c.value(.subtotalFils, 0)
        taxFils = try c.value(.taxFils, 0)
        totalFils = try c.value(.totalFils, 0)
        changeFils = try c.value(.changeFils, 0)
        payments = try c.value(.payments, [])
        refunds = try c.value(.refunds, [])
        refundedFils = try c.value(.refundedFils, 0)
        refundableFils = try c.value(.refundableFils, 0)
        whatsappQueued = try c.value(.whatsappQueued, false)
        pdfReady = try c.value(.pdfReady, false)
        whatsappStatus = try c.value(.whatsappStatus, "none")
        permissions = try c.value(.permissions, ReceiptPermissions())
    }
}

struct SignedLink: Codable, Equatable {
    let url: String
    var locale: String? = nil
    var expiresInSeconds: Int = 300
}

extension SignedLink {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        url = try c.required(.url)
        locale = try c.optional(.locale)
        expiresInSeconds = try c.value(.expiresInSeconds, 300)
    }
}

struct RefundRequest: Codable, Equatable {
    let amountFils: Int
    let method: String
    let reason: String
    var reference: String? = nil
}

struct Queued: Codable, Equatable { var queued: Bool = true }

extension Queued {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        queued = try c.value(.queued, true)
    }
}

/* ------------------------------------------------------------------------------ phase 7 money */

struct TrendPoint: Codable, Equatable {
    let day: String
    var revenueFils: Int = 0
    var receipts: Int = 0
}

extension TrendPoint {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = try c.required(.day)
        revenueFils = try c.value(.revenueFils, 0)
        receipts = try c.value(.receipts, 0)
    }
}

struct TopService: Codable, Equatable {
    let serviceId: String
    let nameEn: String
    var nameAr: String? = nil
    var qty: Int = 0
    var revenueFils: Int = 0
}

extension TopService {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        serviceId = try c.required(.serviceId)
        nameEn = try c.required(.nameEn)
        nameAr = try c.optional(.nameAr)
        qty = try c.value(.qty, 0)
        revenueFils = try c.value(.revenueFils, 0)
    }
}

struct LiveOrders: Codable, Equatable {
    var open: Int = 0
    var working: Int = 0
    var ready: Int = 0
}

extension LiveOrders {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        open = try c.value(.open, 0)
        working = try c.value(.working, 0)
        ready = try c.value(.ready, 0)
    }
}

struct DashAttendance: Codable, Equatable {
    var present: Int = 0
    var late: Int = 0
    var team: Int = 0
}

extension DashAttendance {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        present = try c.value(.present, 0)
        late = try c.value(.late, 0)
        team = try c.value(.team, 0)
    }
}

struct OwnerDashboard: Codable, Equatable {
    let range: String
    let from: String
    let to: String
    var revenueFils: Int = 0
    var receipts: Int = 0
    var averageTicketFils: Int = 0
    var refundsFils: Int = 0
    var previousRevenueFils: Int = 0
    var changePct: Double? = nil
    var trend: [TrendPoint] = []
    var topServices: [TopService] = []
    var orders: LiveOrders = LiveOrders()
    var attendance: DashAttendance = DashAttendance()
    var averageOrderMinutes: Int? = nil
}

extension OwnerDashboard {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        range = try c.required(.range)
        from = try c.required(.from)
        to = try c.required(.to)
        revenueFils = try c.value(.revenueFils, 0)
        receipts = try c.value(.receipts, 0)
        averageTicketFils = try c.value(.averageTicketFils, 0)
        refundsFils = try c.value(.refundsFils, 0)
        previousRevenueFils = try c.value(.previousRevenueFils, 0)
        changePct = try c.optional(.changePct)
        trend = try c.value(.trend, [])
        topServices = try c.value(.topServices, [])
        orders = try c.value(.orders, LiveOrders())
        attendance = try c.value(.attendance, DashAttendance())
        averageOrderMinutes = try c.optional(.averageOrderMinutes)
    }
}

struct FinanceByMethod: Codable, Equatable {
    var cashFils: Int = 0
    var knetFils: Int = 0
    var cardFils: Int = 0
    var cashRefundsFils: Int = 0
}

extension FinanceByMethod {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cashFils = try c.value(.cashFils, 0)
        knetFils = try c.value(.knetFils, 0)
        cardFils = try c.value(.cardFils, 0)
        cashRefundsFils = try c.value(.cashRefundsFils, 0)
    }
}

struct FinanceBranch: Codable, Equatable {
    let branchId: String
    let branch: String
    var revenueFils: Int = 0
    var receipts: Int = 0
    var refundsFils: Int = 0
}

extension FinanceBranch {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        branchId = try c.required(.branchId)
        branch = try c.required(.branch)
        revenueFils = try c.value(.revenueFils, 0)
        receipts = try c.value(.receipts, 0)
        refundsFils = try c.value(.refundsFils, 0)
    }
}

struct FinanceMonth: Codable, Equatable {
    let period: String
    var revenueFils: Int = 0
    var refundsFils: Int = 0
}

extension FinanceMonth {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        period = try c.required(.period)
        revenueFils = try c.value(.revenueFils, 0)
        refundsFils = try c.value(.refundsFils, 0)
    }
}

struct DrawerSummary: Codable, Equatable {
    var closes: Int = 0
    var differenceFils: Int = 0
    var shortFils: Int = 0
    var overFils: Int = 0
}

extension DrawerSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        closes = try c.value(.closes, 0)
        differenceFils = try c.value(.differenceFils, 0)
        shortFils = try c.value(.shortFils, 0)
        overFils = try c.value(.overFils, 0)
    }
}

struct FinanceDashboard: Codable, Equatable {
    let from: String
    let to: String
    var receipts: Int = 0
    var grossFils: Int = 0
    var taxFils: Int = 0
    var netSalesFils: Int = 0
    var refunds: Int = 0
    var refundsFils: Int = 0
    var netAfterRefundsFils: Int = 0
    var byMethod: FinanceByMethod = FinanceByMethod()
    var byBranch: [FinanceBranch] = []
    var byMonth: [FinanceMonth] = []
    var drawer: DrawerSummary = DrawerSummary()
}

extension FinanceDashboard {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        from = try c.required(.from)
        to = try c.required(.to)
        receipts = try c.value(.receipts, 0)
        grossFils = try c.value(.grossFils, 0)
        taxFils = try c.value(.taxFils, 0)
        netSalesFils = try c.value(.netSalesFils, 0)
        refunds = try c.value(.refunds, 0)
        refundsFils = try c.value(.refundsFils, 0)
        netAfterRefundsFils = try c.value(.netAfterRefundsFils, 0)
        byMethod = try c.value(.byMethod, FinanceByMethod())
        byBranch = try c.value(.byBranch, [])
        byMonth = try c.value(.byMonth, [])
        drawer = try c.value(.drawer, DrawerSummary())
    }
}

struct WorkerPerformance: Codable, Equatable, Identifiable {
    let userId: String
    let name: String
    var servicesDone: Int = 0
    var ordersTouched: Int = 0
    var serviceRevenueFils: Int = 0
    var workedServiceMinutes: Int = 0
    var averageServiceMinutes: Int? = nil
    var daysPresent: Int = 0
    var lateDays: Int = 0
    var lateMinutes: Int = 0
    var minutesOnSite: Int = 0
    var id: String { userId }

    enum CodingKeys: String, CodingKey {
        case userId, name, servicesDone, ordersTouched, serviceRevenueFils, workedServiceMinutes, averageServiceMinutes,
             daysPresent, lateDays, lateMinutes, minutesOnSite
    }
}

extension WorkerPerformance {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        userId = try c.required(.userId)
        name = try c.required(.name)
        servicesDone = try c.value(.servicesDone, 0)
        ordersTouched = try c.value(.ordersTouched, 0)
        serviceRevenueFils = try c.value(.serviceRevenueFils, 0)
        workedServiceMinutes = try c.value(.workedServiceMinutes, 0)
        averageServiceMinutes = try c.optional(.averageServiceMinutes)
        daysPresent = try c.value(.daysPresent, 0)
        lateDays = try c.value(.lateDays, 0)
        lateMinutes = try c.value(.lateMinutes, 0)
        minutesOnSite = try c.value(.minutesOnSite, 0)
    }
}

struct PerformanceReport: Codable, Equatable {
    let from: String
    let to: String
    var workers: [WorkerPerformance] = []
}

extension PerformanceReport {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        from = try c.required(.from)
        to = try c.required(.to)
        workers = try c.value(.workers, [])
    }
}

struct Movement: Codable, Equatable, Identifiable {
    let id: String
    let kind: String
    let method: String
    let amountFils: Int
    let at: String
    let receiptId: String
    let receipt: String
    var refundNumber: String? = nil
    var reason: String? = nil
    var by: String? = nil
    var branch: String = ""
    var plateKey: String = ""
}

extension Movement {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.required(.id)
        kind = try c.required(.kind)
        method = try c.required(.method)
        amountFils = try c.required(.amountFils)
        at = try c.required(.at)
        receiptId = try c.required(.receiptId)
        receipt = try c.required(.receipt)
        refundNumber = try c.optional(.refundNumber)
        reason = try c.optional(.reason)
        by = try c.optional(.by)
        branch = try c.value(.branch, "")
        plateKey = try c.value(.plateKey, "")
    }
}

struct MovementPage: Codable, Equatable {
    var items: [Movement] = []
    var nextCursor: String? = nil
}

extension MovementPage {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.value(.items, [])
        nextCursor = try c.optional(.nextCursor)
    }
}

struct CashDrawer: Codable, Equatable {
    let status: String
    let branchId: String
    let date: String
    var openingFloatFils: Int = 0
    var cashSalesFils: Int = 0
    var cashRefundsFils: Int = 0
    var expectedFils: Int = 0
    var knetFils: Int = 0
    var cardFils: Int = 0
    var receipts: Int = 0
    var previousLeftFils: Int? = nil
    var countedFils: Int? = nil
    var differenceFils: Int? = nil
    var leftFils: Int? = nil
    var note: String? = nil
    var closedBy: String? = nil
    var closedAt: String? = nil
    var noteAboveFils: Int = 1000
}

extension CashDrawer {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = try c.required(.status)
        branchId = try c.required(.branchId)
        date = try c.required(.date)
        openingFloatFils = try c.value(.openingFloatFils, 0)
        cashSalesFils = try c.value(.cashSalesFils, 0)
        cashRefundsFils = try c.value(.cashRefundsFils, 0)
        expectedFils = try c.value(.expectedFils, 0)
        knetFils = try c.value(.knetFils, 0)
        cardFils = try c.value(.cardFils, 0)
        receipts = try c.value(.receipts, 0)
        previousLeftFils = try c.optional(.previousLeftFils)
        countedFils = try c.optional(.countedFils)
        differenceFils = try c.optional(.differenceFils)
        leftFils = try c.optional(.leftFils)
        note = try c.optional(.note)
        closedBy = try c.optional(.closedBy)
        closedAt = try c.optional(.closedAt)
        noteAboveFils = try c.value(.noteAboveFils, 1000)
    }
}

struct DrawerCloseRequest: Codable, Equatable {
    let branchId: String
    let countedFils: Int
    var leftFils: Int? = nil
    var openingFloatFils: Int? = nil
    var note: String? = nil
}
