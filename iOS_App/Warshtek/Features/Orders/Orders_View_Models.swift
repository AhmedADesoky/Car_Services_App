import Foundation
import Observation

/* ===================================================================== Orders tab + home */

/// filter: "active" (all active), "in_progress", "ready", "open", "today" (every order today incl. paid / cancelled).
@MainActor
@Observable
final class Orders_View_Model {
    private(set) var loading = true
    private(set) var items: [OrderSummary] = []
    private(set) var counts: [String: Int] = [:]
    private(set) var error: UiError?
    private(set) var loadedAt = Date()
    private(set) var filter = "active"
    private let api: Api_Client
    private let mine: Bool
    private var job: Task<Void, Never>?

    init(api: Api_Client, mine: Bool = false) { self.api = api; self.mine = mine }

    /// Loads now and every 30 s while the view is on screen (call from `.task`).
    func run() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(nanoseconds: 30_000_000_000)
        }
    }

    func setFilter(_ f: String) { filter = f; Task { await load() } }

    func load() async {
        let f = filter
        let mineFlag: Bool? = mine ? true : nil
        let result = await apiCall { () async throws -> OrderList in
            switch f {
            case "today": return try await self.api.orders(scope: "today", mine: mineFlag)
            case "active": return try await self.api.orders(scope: "active", mine: mineFlag)
            default: return try await self.api.orders(scope: "active", status: f, mine: mineFlag)
            }
        }
        guard f == filter else { return }
        loading = false
        switch result {
        case .success(let list):
            items = list.items
            if f == "active" || f == "today" { counts = list.counts }
            error = nil
            loadedAt = Date()
        default:
            error = result.error
        }
    }
}

/* ===================================================================== 11 new order (repairs) */

@MainActor
@Observable
final class New_Order_View_Model {
    private(set) var loading = true
    private(set) var vehicle: Vehicle?
    private(set) var services: [ServiceItem] = []
    private(set) var assignees: [Assignee] = []
    private(set) var picked: [String] = []
    var assignee: Assignee?
    var problem = "" { didSet { if problem.count > 2000 { problem = String(problem.prefix(2000)) } } }
    var mileage = "" { didSet { let d = String(mileage.filter(\.isNumber).prefix(7)); if d != mileage { mileage = d } } }
    var query = ""
    private(set) var busy = false
    private(set) var error: UiError?
    private(set) var created: OrderDetail?
    /// The car already has an order: open it instead.
    private(set) var existingOrderId: String?
    private let api: Api_Client
    private let vehicleId: String
    private let plateScanId: String?
    /// One key per screen: double taps / retries = one order.
    let idempotencyKey = UUID().uuidString.lowercased()

    init(api: Api_Client, vehicleId: String, plateScanId: String?) {
        self.api = api; self.vehicleId = vehicleId; self.plateScanId = plateScanId
    }

    var filteredServices: [ServiceItem] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        if q.isEmpty { return services }
        return services.filter { $0.nameEn.lowercased().contains(q) || ($0.nameAr ?? "").contains(q) || $0.code.lowercased().contains(q) }
    }

    var totalFils: Int { services.filter { picked.contains($0.id) }.reduce(0) { $0 + ($1.priceFils ?? 0) } }

    func load() async {
        async let v = apiCall { try await self.api.vehicle(self.vehicleId) }
        async let s = apiCall { try await self.api.services() }
        async let a = apiCall { try await self.api.assignees() }
        let (vr, sr, ar) = await (v, s, a)
        loading = false
        vehicle = vr.value
        services = (sr.value ?? []).filter { $0.priceFils != nil }
        assignees = ar.value ?? []
        assignee = assignees.first { $0.isMe } ?? assignees.first
        mileage = vr.value?.mileage.map(String.init) ?? ""
        error = vr.error ?? sr.error
    }

    func toggle(_ serviceId: String) {
        if let i = picked.firstIndex(of: serviceId) { picked.remove(at: i) } else { picked.append(serviceId) }
    }

    func create() async {
        guard !busy else { return }
        busy = true; error = nil
        let trimmed = problem.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = OrderCreateRequest(vehicleId: vehicleId, items: picked.map { ItemInput(serviceId: $0) }, problem: trimmed.isEmpty ? nil : trimmed,
                                      mileage: Int(mileage), assigneeId: assignee?.id, plateScanId: plateScanId)
        let result = await apiCall { try await self.api.createOrder(body, idempotencyKey: self.idempotencyKey) }
        busy = false
        switch result {
        case .success(let order): created = order
        case .failure(let p):
            error = result.error
            existingOrderId = p.code == "ORDER_ALREADY_OPEN" ? p.firstError("orderId") : nil
        case .networkError: error = result.error
        }
    }
}

/* ===================================================================== 12 order in progress */

@MainActor
@Observable
final class Order_View_Model {
    private(set) var loading = true
    private(set) var order: OrderDetail?
    /// phone clock - server clock, so the timers tick from the server's numbers.
    private(set) var clockSkew: TimeInterval = 0
    private(set) var loadedAt = Date()
    private(set) var busy: String?            // id of the item (or "order") being changed
    private(set) var error: UiError?
    var doneFor: String?                      // item whose "what was done" panel is open
    private(set) var adding = false
    private(set) var services: [ServiceItem] = []
    private let api: Api_Client
    private let queue: Offline_Queue?
    let orderId: String
    private var addKey = UUID().uuidString.lowercased()

    init(api: Api_Client, queue: Offline_Queue?, orderId: String) { self.api = api; self.queue = queue; self.orderId = orderId }

    /// Other phones change the same order: refresh every 20 s while the screen is open (call from `.task`).
    func run() async {
        await refresh()
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            if busy == nil { await refresh() }
        }
    }

    func refresh() async {
        let result = await apiCall { try await self.api.order(self.orderId) }
        if case .success(let o) = result { apply(o) } else { loading = false; error = result.error }
    }

    private func apply(_ o: OrderDetail) {
        loading = false; order = o; busy = nil; loadedAt = Date()
        clockSkew = Date_Format.parse(o.serverTime).map { Date().timeIntervalSince($0) } ?? 0
    }

    /// Seconds the order / item has run, ticking from the server's numbers.
    func elapsed(_ base: Int, running: Bool, now: Date) -> Int {
        running ? base + max(0, Int(now.timeIntervalSince(loadedAt))) : base
    }

    private func act(_ busyId: String, offline: (() -> Void)? = nil, _ block: @escaping () async throws -> OrderDetail) async {
        guard busy == nil else { return }
        busy = busyId; error = nil
        let result = await apiCall(block)
        switch result {
        case .success(let o):
            apply(o); doneFor = nil; adding = false
        case .networkError where offline != nil:
            offline?(); busy = nil; doneFor = nil; error = UiError(code: "QUEUED")
        case .failure(let p):
            busy = nil; error = result.error
            if p.status == 409 || p.status == 412 { await refresh() }
        case .networkError:
            busy = nil; error = result.error
        }
    }

    /// Job steps work without internet: kept on the phone with their own Idempotency-Key and sent when the connection is back.
    private func step(_ itemId: String, kind: String, reason: String? = nil, done: DoneRequest? = nil) async {
        let key = UUID().uuidString.lowercased()
        let item = order?.items.first { $0.id == itemId }
        await act(itemId, offline: { [weak self] in
            guard let self else { return }
            self.queue?.add(kind: kind, orderId: self.orderId, itemId: itemId, label: "\(item?.nameEn ?? "") · \(kind)", reason: reason, done: done)
            guard var o = self.order else { return }
            o.items = o.items.map { it in
                guard it.id == itemId else { return it }
                var x = it
                switch kind {
                case "start": x.status = "working"; x.running = true; x.paused = false
                case "pause": x.status = "pending"; x.running = false; x.paused = true
                case "done": x.status = "done"; x.running = false
                default: x.status = "skipped"; x.running = false
                }
                return x
            }
            self.order = o
        }) {
            switch kind {
            case "start": return try await self.api.startItem(self.orderId, itemId: itemId, idempotencyKey: key)
            case "pause": return try await self.api.pauseItem(self.orderId, itemId: itemId, idempotencyKey: key)
            case "done": return try await self.api.doneItem(self.orderId, itemId: itemId, done ?? DoneRequest(outcomes: [], note: nil), idempotencyKey: key)
            default: return try await self.api.skipItem(self.orderId, itemId: itemId, ReasonRequest(reason: reason ?? "-"), idempotencyKey: key)
            }
        }
    }

    func start() async { await act("order") { try await self.api.startOrder(self.orderId) } }
    func ready() async { await act("order") { try await self.api.readyOrder(self.orderId) } }
    /// The car leaves: records car-out (and the time charge, if the owner set one) from the second plate scan.
    func carOut(scanId: String?) async { await act("order") { try await self.api.carOut(self.orderId, CarOutRequest(scanId: scanId)) } }
    func reopen() async { await act("order") { try await self.api.reopenOrder(self.orderId) } }
    func cancel(reason: String) async { await act("order") { try await self.api.cancelOrder(self.orderId, ReasonRequest(reason: reason)) } }
    func startItem(_ id: String) async { await step(id, kind: "start") }
    func pauseItem(_ id: String) async { await step(id, kind: "pause") }
    func skipItem(_ id: String, reason: String) async { await step(id, kind: "skip", reason: reason) }
    func removeItem(_ id: String) async { await act(id) { try await self.api.removeOrderItem(self.orderId, itemId: id) } }
    func doneItem(_ id: String, outcomes: [PartOutcome], note: String?) async { await step(id, kind: "done", done: DoneRequest(outcomes: outcomes, note: note)) }

    func openAdd(_ open: Bool) async {
        adding = open
        if open && services.isEmpty, case .success(let list) = await apiCall({ try await self.api.services() }) {
            services = list.filter { $0.priceFils != nil }
        }
    }

    func addService(_ serviceId: String) async {
        let k = addKey
        await act("add") { try await self.api.addOrderItem(self.orderId, ItemInput(serviceId: serviceId), idempotencyKey: k) }
        addKey = UUID().uuidString.lowercased()
    }
}

/* ===================================================================== photos + voice notes */

@MainActor
@Observable
final class Attachments_View_Model {
    private(set) var items: [Attachment] = []
    private(set) var uploading = 0
    private(set) var error: UiError?
    private let api: Api_Client
    private let orderId: String
    static let maxBytes = 5 * 1024 * 1024

    init(api: Api_Client, orderId: String) { self.api = api; self.orderId = orderId }

    func refresh() async {
        let result = await apiCall { try await self.api.attachments(self.orderId) }
        if case .success(let list) = result { items = list; error = nil } else { error = result.error }
    }

    func addPhoto(jpeg: Data) async { await upload(kind: "photo", type: "image/jpeg", data: jpeg, durationMs: nil) }
    func addVoice(m4a: Data, durationMs: Int) async { await upload(kind: "voice", type: "audio/mp4", data: m4a, durationMs: durationMs) }

    /// reserve -> PUT to the signed URL -> confirm (the server checks the stored file again).
    private func upload(kind: String, type: String, data: Data, durationMs: Int?) async {
        if data.count > Self.maxBytes { error = UiError(code: "FILE_TOO_LARGE"); return }
        uploading += 1; error = nil
        let started = await apiCall { try await self.api.startAttachment(self.orderId, AttachmentStart(kind: kind, contentType: type, sizeBytes: data.count, durationMs: durationMs)) }
        var failure: UiError?
        switch started {
        case .success(let slot):
            if await Signed_Uploader.put(slot.uploadUrl, data: data, contentType: type) {
                failure = await apiCall { try await self.api.confirmAttachment(self.orderId, fileId: slot.id) }.error
            } else {
                failure = UiError(code: "NETWORK")
            }
        default:
            failure = started.error
        }
        uploading -= 1
        error = failure
        await refresh()
    }

    func remove(_ id: String) async {
        error = await apiCall { try await self.api.removeAttachment(self.orderId, fileId: id) }.error
        await refresh()
    }
}

/* ===================================================================== 13 / 14 checkout */

/// method: 0 = cash, 1 = KNET, 2 = card, 3 = split (cash + KNET).
@MainActor
@Observable
final class Checkout_View_Model {
    private(set) var loading = true
    private(set) var order: OrderDetail?
    private(set) var whatsappAvailable = false
    var sendWhatsapp = true { didSet { error = nil } }
    var method = 0 { didSet { error = nil } }
    var tendered = "" { didSet { if tendered.count > 10 { tendered = String(tendered.prefix(10)) }; error = nil } }
    var reference = "" {
        didSet {
            let clean = String(reference.filter { $0.isLetter || $0.isNumber || $0 == "-" }.prefix(40))
            if clean != reference { reference = clean }
            error = nil
        }
    }
    var splitCash = "" { didSet { if splitCash.count > 10 { splitCash = String(splitCash.prefix(10)) }; if oldValue != splitCash { tendered = splitCash }; error = nil } }
    private(set) var busy = false
    var error: UiError?
    private(set) var receipt: Receipt?
    private let api: Api_Client
    let orderId: String
    /// One key for this payment: "Confirm" pressed twice, or retried after a timeout, charges once.
    let idempotencyKey = UUID().uuidString.lowercased()

    init(api: Api_Client, orderId: String) { self.api = api; self.orderId = orderId }

    func load() async {
        let result = await apiCall { try await self.api.order(self.orderId) }
        switch result {
        case .success(let o):
            var customer: CustomerDetail?
            if let id = o.customer?.id { customer = await apiCall { try await self.api.customer(id) }.value }
            order = o
            whatsappAvailable = customer?.whatsappOptIn == true && customer?.phone != nil
            tendered = Money.plain(o.totalFils)
            loading = false
        default:
            loading = false; error = result.error
        }
    }

    var total: Int { order?.totalFils ?? 0 }

    /// Cash given minus cash due (only for cash / split).
    func change() -> Int? {
        let cashDue: Int
        switch method {
        case 0: cashDue = total
        case 3: guard let c = Money.parseKwd(splitCash) else { return nil }; cashDue = c
        default: return 0
        }
        guard let given = Money.parseKwd(tendered) else { return nil }
        return given - cashDue
    }

    func payments() -> [PaymentLine]? {
        let trimmed = reference.trimmingCharacters(in: .whitespaces)
        let ref: String? = trimmed.isEmpty ? nil : trimmed
        switch method {
        case 0:
            guard let given = Money.parseKwd(tendered) else { return nil }
            return [PaymentLine(method: "cash", amountFils: total, tenderedFils: given)]
        case 1:
            guard let ref else { return nil }
            return [PaymentLine(method: "knet", amountFils: total, reference: ref)]
        case 2:
            guard let ref else { return nil }
            return [PaymentLine(method: "card", amountFils: total, reference: ref)]
        default:
            guard let cash = Money.parseKwd(splitCash), cash > 0, cash < total, let ref else { return nil }
            return [PaymentLine(method: "cash", amountFils: cash, tenderedFils: Money.parseKwd(tendered) ?? cash),
                    PaymentLine(method: "knet", amountFils: total - cash, reference: ref)]
        }
    }

    func pay() async {
        guard let lines = payments() else { error = UiError(code: "PAYMENT_INCOMPLETE"); return }
        if (change() ?? 0) < 0 { error = UiError(code: "TENDERED_TOO_LOW"); return }
        busy = true; error = nil
        let body = CheckoutRequest(expectedTotalFils: total, payments: lines, sendWhatsapp: whatsappAvailable && sendWhatsapp)
        let result = await apiCall { try await self.api.checkout(self.orderId, body, idempotencyKey: self.idempotencyKey) }
        busy = false
        if case .success(let r) = result { receipt = r } else { error = result.error }
    }
}

/* ===================================================================== 15 receipt */

@MainActor
@Observable
final class Receipt_View_Model {
    private(set) var loading = true
    private(set) var receipt: Receipt?
    private(set) var busy = false
    private(set) var error: UiError?
    private(set) var message: String?
    var pdfUrl: URL?
    private let api: Api_Client
    private let orderId: String
    private var refundKey = UUID().uuidString.lowercased()

    init(api: Api_Client, orderId: String) { self.api = api; self.orderId = orderId }

    /// The PDF is rendered and WhatsApp sent a few seconds after payment: follow them while the screen is open.
    func run() async {
        await refresh()
        for _ in 0..<15 {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if Task.isCancelled { return }
            if let r = receipt, r.pdfReady, r.whatsappStatus != "sending" { return }
            await refresh()
        }
    }

    func refresh() async {
        let result = await apiCall { try await self.api.orderReceipt(self.orderId) }
        loading = false
        if case .success(let r) = result { receipt = r } else { error = result.error }
    }

    /// A fresh 5-minute link, opened right away.
    func openPdf() async {
        guard let r = receipt else { return }
        let result = await apiCall { try await self.api.receiptPdf(r.id) }
        if case .success(let link) = result { pdfUrl = URL(string: link.url); error = nil } else { error = result.error }
    }

    func refund(amount: String, method: String, reason: String, reference: String) async {
        guard let r = receipt else { return }
        guard let fils = Money.parseKwd(amount) else { error = UiError(code: "PRICE_INVALID"); return }
        busy = true; error = nil
        let ref = reference.trimmingCharacters(in: .whitespaces)
        let body = RefundRequest(amountFils: fils, method: method, reason: reason.trimmingCharacters(in: .whitespaces), reference: ref.isEmpty ? nil : ref)
        let result = await apiCall { try await self.api.refund(r.id, body, idempotencyKey: self.refundKey) }
        busy = false
        if case .success(let updated) = result { refundKey = UUID().uuidString.lowercased(); receipt = updated; message = "REFUNDED" }
        else { error = result.error }
    }

    func resend() async {
        guard let r = receipt else { return }
        let result = await apiCall { try await self.api.resendReceipt(r.id) }
        error = result.error
        message = result.value != nil ? "RESENT" : nil
    }

    /// Plain-text receipt for "Share".
    static func text(_ r: Receipt) -> String {
        var lines = ["\(r.station) · \(r.branch)", "\(r.number) · \(r.plateKey)"]
        for line in r.lines { lines.append("\(line.name)\(line.qty > 1 ? " x\(line.qty)" : "")  \(Money.kwd(line.lineFils))") }
        if r.taxFils > 0 { lines.append("Tax \(Money.kwd(r.taxFils))") }
        lines.append("Total \(Money.kwd(r.totalFils))")
        return lines.joined(separator: "\n")
    }
}
