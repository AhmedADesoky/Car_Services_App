import Foundation
import Observation

/* ===================================================================== 07 typed plate */

/// Every plate goes through POST /plates/scans (typed = "manual", camera = "device" / "server").
@MainActor
@Observable
final class Plate_Entry_View_Model {
    private(set) var busy = false
    private(set) var error: UiError?
    var outcome: PlateScanResult?
    private let api: Api_Client

    init(api: Api_Client) { self.api = api }

    func submit(_ finalText: String) async {
        guard !busy else { return }
        busy = true; error = nil
        let result = await apiCall { try await self.api.plateScan(PlateScanRequest(finalText: finalText, ranOn: "manual")) }
        busy = false
        if case .success(let r) = result { outcome = r } else { error = result.error }
    }
}

/// Where a confirmed plate leads: its open order, the known car, or "new car".
@MainActor
func route(_ r: PlateScanResult, nav: Station_Nav) {
    // second scan of a car that already has an order = the car is leaving (records car-out on the order screen)
    if let open = r.openOrder { nav.openOrder(open.id, .inProgress, replace: true, scanId: r.scanId) }
    else if let v = r.vehicle { nav.openVehicle(v.id, .returning, replace: true, scanId: r.scanId) }
    else { nav.newCar(plate: r.plateKey, scanId: r.scanId) }
}

/* ===================================================================== 08 new car */

@MainActor
@Observable
final class New_Car_View_Model {
    static let bodyTypes = ["sedan", "suv", "hatchback", "pickup"]
    static let makes = ["Toyota", "Nissan", "Lexus", "GMC", "Chevrolet", "Ford", "Hyundai", "Kia", "Mitsubishi", "Honda", "Mercedes-Benz", "BMW", "Land Rover", "Dodge", "Jeep", "Mazda", "Other"]

    var code = "" { didSet { clean(&code, digits: 2, old: oldValue) } }
    var number = "" { didSet { clean(&number, digits: 5, old: oldValue) } }
    var make: String? { didSet { changed() } }
    var model = "" { didSet { if model.count > 40 { model = String(model.prefix(40)) }; if oldValue != model { changed() } } }
    var year = "" { didSet { clean(&year, digits: 4, old: oldValue) } }
    var color = "" { didSet { if color.count > 30 { color = String(color.prefix(30)) }; if oldValue != color { changed() } } }
    var body = 0 { didSet { changed() } }
    var mileage = "" { didSet { clean(&mileage, digits: 7, old: oldValue) } }
    var name = "" { didSet { if name.count > 120 { name = String(name.prefix(120)) }; if oldValue != name { changed() } } }
    var phone = "" {
        didSet {
            let c = String(phone.filter { $0.isNumber || $0 == "+" || $0 == " " }.prefix(16))
            if c != phone { phone = c } else if oldValue != phone { changed() }
        }
    }
    var whatsapp = true { didSet { changed() } }

    private(set) var busy = false
    private(set) var error: UiError?
    /// The phone already belongs to this customer: offer to add the car to them.
    private(set) var existingCustomer: CustomerDetail?
    /// The plate was registered meanwhile: open that car instead.
    private(set) var existingVehicleId: String?
    private(set) var saved: Vehicle?
    private let api: Api_Client
    private(set) var idempotencyKey = UUID().uuidString.lowercased()

    init(api: Api_Client, plateKey: String?) {
        self.api = api
        if let plateKey {
            let parts = Plate_Key.split(plateKey)
            code = parts.code; number = parts.number
        }
    }

    private func clean(_ value: inout String, digits: Int, old: String) {
        let c = String(Plate_Key.toWesternDigits(value).filter(\.isNumber).prefix(digits))
        if c != value { value = c }
        if old != value { changed() }
    }

    /// A different car is a different request.
    private func changed() { error = nil; idempotencyKey = UUID().uuidString.lowercased() }

    var plate: String? { Plate_Key.of(code: code, number: number) }

    /// customerId = add the car to an existing customer (after CUSTOMER_EXISTS), else a new customer from the form.
    func save(customerId: String? = nil) async {
        guard let plate else { error = UiError(code: "PLATE_INVALID"); return }
        let n = name.trimmingCharacters(in: .whitespaces), p = phone.trimmingCharacters(in: .whitespaces)
        if customerId == nil && n.isEmpty && !p.isEmpty { error = UiError(code: "NAME_REQUIRED"); return }
        let m = model.trimmingCharacters(in: .whitespaces), c = color.trimmingCharacters(in: .whitespaces)
        let request = VehicleCreateRequest(plate: plate, make: make, model: m.isEmpty ? nil : m, year: Int(year), color: c.isEmpty ? nil : c,
                                           bodyType: Self.bodyTypes[body], mileage: Int(mileage), customerId: customerId,
                                           newCustomer: (customerId == nil && !n.isEmpty) ? CustomerInput(name: n, phone: p.isEmpty ? nil : p, whatsappOptIn: whatsapp && !p.isEmpty) : nil)
        busy = true; error = nil
        let key = idempotencyKey
        let result = await apiCall { try await self.api.createVehicle(request, idempotencyKey: key) }
        switch result {
        case .success(let v):
            busy = false; saved = v
        case .failure(let problem) where problem.code == "CUSTOMER_EXISTS":
            var found: CustomerDetail?
            if let id = problem.firstError("customerId") { found = await apiCall { try await self.api.customer(id) }.value }
            busy = false
            existingCustomer = found
            error = found == nil ? result.error : nil
            idempotencyKey = UUID().uuidString.lowercased()
        case .failure(let problem) where problem.code == "PLATE_EXISTS":
            busy = false
            existingVehicleId = problem.firstError("vehicleId")
            error = result.error
        default:
            busy = false; error = result.error
        }
    }

    func dismissExisting() { existingCustomer = nil }
}

/* ===================================================================== 09 / 10 a car */

@MainActor
@Observable
final class Vehicle_View_Model {
    private(set) var loading = true
    private(set) var vehicle: Vehicle?
    private(set) var customer: CustomerDetail?
    private(set) var history = VehicleHistory(items: [], hasPendingFollowUp: false)
    private(set) var error: UiError?
    private let api: Api_Client
    private let vehicleId: String

    init(api: Api_Client, vehicleId: String) { self.api = api; self.vehicleId = vehicleId }

    func refresh() async {
        loading = true; error = nil
        async let h = apiCall { try await self.api.vehicleHistory(self.vehicleId) }
        let v = await apiCall { try await self.api.vehicle(self.vehicleId) }
        let hist = await h
        if case .success(let car) = v {
            var c: CustomerDetail?
            if let ref = car.customer { c = await apiCall { try await self.api.customer(ref.id) }.value }
            vehicle = car; customer = c
            history = hist.value ?? VehicleHistory(items: [], hasPendingFollowUp: false)
            error = hist.error
        } else {
            error = v.error
        }
        loading = false
    }
}

/* ===================================================================== Cars tab search */

@MainActor
@Observable
final class Customers_View_Model {
    private(set) var loading = true
    var query = ""
    private(set) var mode = "recent"
    private(set) var items: [CustomerSummary] = []
    private(set) var error: UiError?
    private let api: Api_Client
    private var job: Task<Void, Never>?

    init(api: Api_Client) { self.api = api }

    /// 300 ms debounce, like Android.
    func search(_ q: String) {
        query = q
        job?.cancel()
        job = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            await self?.load()
        }
    }

    func load() async {
        loading = true; error = nil
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        let q: String? = trimmed.isEmpty ? nil : trimmed
        let result = await apiCall { try await self.api.customers(q: q) }
        let now = query.trimmingCharacters(in: .whitespaces)
        guard (now.isEmpty ? nil : now) == q else { return }
        loading = false
        if case .success(let page) = result { mode = page.mode; items = page.items } else { error = result.error }
    }
}

/* ===================================================================== 22 customer */

@MainActor
@Observable
final class Customer_View_Model {
    private(set) var loading = true
    private(set) var customer: CustomerDetail?
    private(set) var selectedVehicle = 0
    private(set) var map = PartsMap(parts: [])
    private(set) var history = VehicleHistory(items: [], hasPendingFollowUp: false)
    private(set) var error: UiError?
    private let api: Api_Client
    private let customerId: String
    private let vehicleId: String?

    init(api: Api_Client, customerId: String, vehicleId: String?) { self.api = api; self.customerId = customerId; self.vehicleId = vehicleId }

    func refresh() async {
        loading = true; error = nil
        let result = await apiCall { try await self.api.customer(self.customerId) }
        if case .success(let c) = result {
            customer = c
            selectedVehicle = max(0, c.vehicles.firstIndex { $0.id == vehicleId } ?? 0)
            await loadVehicle(selectedVehicle)
        } else {
            loading = false; error = result.error
        }
    }

    func selectVehicle(_ index: Int) { selectedVehicle = index; Task { await loadVehicle(index) } }

    private func loadVehicle(_ index: Int) async {
        guard let vehicles = customer?.vehicles, vehicles.indices.contains(index) else {
            loading = false; map = PartsMap(parts: []); history = VehicleHistory(items: [], hasPendingFollowUp: false); return
        }
        let id = vehicles[index].id
        async let m = apiCall { try await self.api.partsMap(id) }
        async let h = apiCall { try await self.api.vehicleHistory(id) }
        let (mr, hr) = await (m, h)
        loading = false
        map = mr.value ?? PartsMap(parts: [])
        history = hr.value ?? VehicleHistory(items: [], hasPendingFollowUp: false)
        error = mr.error ?? hr.error
    }

    func setWhatsapp(_ on: Bool) async {
        guard var c = customer else { return }
        let result = await apiCall { try await self.api.setConsent(c.id, ConsentRequest(whatsappOptIn: on)) }
        if case .success(let s) = result { c.whatsappOptIn = s.whatsappOptIn; customer = c } else { error = result.error }
    }
}

/* ===================================================================== 20 services */

@MainActor
@Observable
final class Services_View_Model {
    private(set) var loading = true
    private(set) var items: [ServiceItem] = []
    private(set) var query = ""
    private(set) var showRetired = false
    var editing: ServiceItem?
    /// true = the "new service" form is open.
    var creating = false
    private(set) var prices: [PriceEntry] = []
    private(set) var busy = false
    var error: UiError?
    private let api: Api_Client
    private var job: Task<Void, Never>?

    init(api: Api_Client) { self.api = api }

    func search(_ q: String) {
        query = q
        job?.cancel()
        job = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            await self?.load()
        }
    }

    func toggleRetired() { showRetired.toggle(); Task { await load() } }

    func load() async {
        loading = true; error = nil
        let q = query.trimmingCharacters(in: .whitespaces)
        let retired: Bool? = showRetired ? true : nil
        let result = await apiCall { try await self.api.services(q: q.isEmpty ? nil : q, includeRetired: retired) }
        loading = false
        if case .success(let list) = result { items = list } else { error = result.error }
    }

    func open(_ service: ServiceItem?) async {
        editing = service; prices = []; error = nil
        guard let service else { return }
        if case .success(let list) = await apiCall({ try await self.api.servicePrices(service.id) }) { prices = list }
    }

    func close() { editing = nil; creating = false; prices = [] }

    func create(nameEn: String, nameAr: String, price: String, minutes: String) async {
        guard let fils = Money.parseKwd(price) else { error = UiError(code: "PRICE_INVALID"); return }
        busy = true; error = nil
        let ar = nameAr.trimmingCharacters(in: .whitespaces)
        let body = ServiceCreateRequest(nameEn: nameEn.trimmingCharacters(in: .whitespaces), nameAr: ar.isEmpty ? nil : ar, durationMin: Int(minutes), priceFils: fils)
        let result = await apiCall { try await self.api.createService(body) }
        busy = false
        if result.value != nil { creating = false; await load() } else { error = result.error }
    }

    func setPrice(_ service: ServiceItem, price: String) async {
        guard let fils = Money.parseKwd(price) else { error = UiError(code: "PRICE_INVALID"); return }
        busy = true; error = nil
        let result = await apiCall { try await self.api.setServicePrice(service.id, PriceRequest(priceFils: fils)) }
        busy = false
        if case .success(let updated) = result { await open(updated); await load() } else { error = result.error }
    }

    func setRetired(_ service: ServiceItem, retired: Bool) async {
        busy = true; error = nil
        let result = await apiCall { () async throws -> ServiceItem in
            if retired { return try await self.api.retireService(service.id) }
            return try await self.api.unretireService(service.id)
        }
        busy = false
        if result.value != nil { editing = nil; await load() } else { error = result.error }
    }
}
