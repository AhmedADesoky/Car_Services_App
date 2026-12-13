import Foundation
import Observation

/* ===================================================================== S3 station set-up */

@MainActor
@Observable
final class Station_Setup_View_Model {
    private let api: Api_Client
    private(set) var loading = true
    private(set) var setup: SetupState?
    private(set) var busy = false
    private(set) var error: UiError?
    private(set) var finished = false

    static let governorates = ["capital", "hawalli", "farwaniya", "mubarak_al_kabeer", "ahmadi", "jahra"]

    init(api: Api_Client) { self.api = api }

    func load() async { await apply(await apiCall { try await self.api.setup() }) }

    func saveProfile(nameAr: String, phone: String, governorate: String, address: String) async {
        let a = address.trimmingCharacters(in: .whitespaces)
        let body = StationProfile(displayNameAr: nameAr.trimmingCharacters(in: .whitespaces),
                                  phone: Plate_Key.toWesternDigits(phone).replacingOccurrences(of: " ", with: ""),
                                  address: a.isEmpty ? nil : a, governorate: governorate)
        let version = setup.map { String($0.version) }
        await run { try await self.api.saveStationProfile(body, version: version) }
    }

    func saveTax(enabled: Bool, ratePct: Double, pricesIncludeTax: Bool) async {
        let body = TaxSettings(enabled: enabled, ratePct: enabled ? ratePct : 0, pricesIncludeTax: enabled && pricesIncludeTax)
        let version = setup.map { String($0.version) }
        await run { try await self.api.saveTax(body, version: version) }
    }

    /// First branch: name + address + centre (radius 100 m); the owner fine-tunes the area in S4.
    func createBranch(name: String, address: String, lat: Double, lng: Double) async {
        busy = true
        error = nil
        let a = address.trimmingCharacters(in: .whitespaces)
        let body = BranchCreateRequest(name: name.trimmingCharacters(in: .whitespaces), address: a.isEmpty ? nil : a,
                                       geofence: Geofence(lat: lat, lng: lng, radiusM: 100))
        let r = await apiCall { try await self.api.createBranch(body) }
        if r.value != nil { await load() } else { busy = false; error = r.error }
    }

    func finish() async {
        busy = true
        error = nil
        let r = await apiCall { try await self.api.completeSetup() }
        await apply(r)
        if r.value != nil { finished = true }
    }

    private func run(_ block: () async throws -> SetupState) async {
        busy = true
        error = nil
        await apply(await apiCall(block))
    }

    private func apply(_ r: ApiResult<SetupState>) async {
        if r.problem?.code == "VERSION_CONFLICT" {      // reload, keep the message
            let fresh = await apiCall { try await self.api.setup() }
            setup = fresh.value ?? setup
        } else if let s = r.value {
            setup = s
        }
        loading = false
        busy = false
        error = r.error
    }
}

/* ===================================================================== S4 branches */

@MainActor
@Observable
final class Branches_View_Model {
    static let kuwaitCity = Geofence(lat: 29.3759, lng: 47.9774, radiusM: 100)
    static let radiusRange = 30...1000

    private let api: Api_Client
    private(set) var loading = true
    private(set) var branches: [Branch] = []
    private(set) var usage = SeatUsage()
    private(set) var selected = 0
    private(set) var draft: Geofence?
    private(set) var busy = false
    private(set) var saved = false
    private(set) var warnings: [String] = []
    private(set) var error: UiError?

    init(api: Api_Client) { self.api = api }

    var branch: Branch? { branches.indices.contains(selected) ? branches[selected] : nil }

    func load(selectId: String? = nil) async {
        let r = await apiCall { try await self.api.branches() }
        loading = false
        guard let list = r.value else { error = r.error; return }
        branches = list.items
        usage = list.usage
        if let selectId, let i = branches.firstIndex(where: { $0.id == selectId }) {
            selected = i
        } else {
            selected = min(max(0, selected), max(0, branches.count - 1))
        }
        draft = branch?.geofence ?? Self.kuwaitCity
    }

    func select(_ index: Int) {
        selected = index
        draft = branch?.geofence ?? Self.kuwaitCity
        saved = false
        warnings = []
    }

    func radius(_ m: Int) {
        var g = draft ?? Self.kuwaitCity
        g.radiusM = min(max(m, Self.radiusRange.lowerBound), Self.radiusRange.upperBound)
        draft = g
        saved = false
    }

    func centre(lat: Double, lng: Double) {
        var g = draft ?? Self.kuwaitCity
        g.lat = lat
        g.lng = lng
        draft = g
        saved = false
    }

    /// Saved with the branch version (If-Match).
    func save() async {
        guard let b = branch else { return }
        busy = true
        error = nil
        let g = draft ?? Self.kuwaitCity
        let r = await apiCall { try await self.api.setGeofence(b.id, g, version: String(b.version)) }
        busy = false
        saved = r.value != nil
        warnings = r.value?.warnings ?? []
        error = r.error
        await load(selectId: b.id)
        if r.value != nil { saved = true }
    }

    func create(name: String) async {
        busy = true
        error = nil
        let body = BranchCreateRequest(name: name.trimmingCharacters(in: .whitespaces), geofence: draft ?? Self.kuwaitCity)
        let r = await apiCall { try await self.api.createBranch(body) }
        busy = false
        error = r.error
        if let b = r.value { await load(selectId: b.id) }
    }
}

/* ===================================================================== 19 worker account + location */

@MainActor
@Observable
final class Worker_Account_View_Model {
    private let api: Api_Client
    let workerId: String
    private let canManageRoles: Bool
    private(set) var worker: WorkerDetail?
    private(set) var branches: [Branch] = []
    private(set) var roles: [StationRole] = []
    var chosen: [String] = []
    var primary: String?
    var roleId: String?
    private(set) var error: UiError?
    private(set) var busy = false
    private(set) var saved = false

    init(api: Api_Client, workerId: String, canManageRoles: Bool) {
        self.api = api
        self.workerId = workerId
        self.canManageRoles = canManageRoles
    }

    func load() async {
        let id = workerId
        let w = await apiCall { try await self.api.worker(id) }
        if let d = w.value {
            worker = d
            chosen = d.branches.map(\.id)
            primary = d.branches.first(where: \.isPrimary)?.id ?? d.branches.first?.id
        }
        if let list = await apiCall({ try await self.api.branches() }).value { branches = list.items.filter(\.isActive) }
        if canManageRoles, let list = await apiCall({ try await self.api.roles() }).value {
            roles = list
            roleId = list.first { worker?.roles.contains($0.name) == true }?.id
        }
        error = w.error
    }

    func toggle(_ branchId: String) {
        saved = false
        if let i = chosen.firstIndex(of: branchId) {
            chosen.remove(at: i)
            if primary == branchId { primary = chosen.first }
        } else {
            chosen.append(branchId)
            if primary == nil { primary = branchId }
        }
    }

    var canSave: Bool { !busy && worker != nil && !chosen.isEmpty && primary.map(chosen.contains) == true }

    /// Branches first (PUT /workers/{id}/branches), then the role (PUT /users/{id}/roles) when it changed.
    func save() async {
        guard let p = primary else { return }
        busy = true
        saved = false
        let id = workerId
        let body = WorkerBranchesRequest(branchIds: chosen, primaryBranchId: p)
        let b = await apiCall { try await self.api.setWorkerBranches(id, body) }
        var err = b.error
        if let w = b.value {
            worker = w
            if let wanted = roles.first(where: { $0.id == roleId }), w.roles != [wanted.name] {
                let r = await apiCall { try await self.api.setUserRoles(id, UserRolesRequest(roleIds: [wanted.id])) }
                err = r.error
                if r.value != nil, let fresh = await apiCall({ try await self.api.worker(id) }).value { worker = fresh }
            }
        }
        error = err
        saved = err == nil
        busy = false
    }
}

/* ===================================================================== 21 tax */

@MainActor
@Observable
final class Tax_View_Model {
    private let api: Api_Client
    private(set) var rates: [TaxRate] = []
    private(set) var roles: [StationRole] = []
    private(set) var error: UiError?
    private(set) var busy = false
    private(set) var saved = false
    var taxOn = false { didSet { saved = false } }
    var input = "5" { didSet { saved = false } }
    var included = false { didSet { saved = false } }

    init(api: Api_Client) { self.api = api }

    var history: [TaxRate] { rates.filter { $0.taxCode == "standard" } }
    var current: TaxRate? { history.first { $0.effectiveTo == nil } }
    var pct: Double { current?.ratePct ?? 0 }
    var typed: Double? { Tax_Math.parseRate(input) }
    var newRate: Double? { taxOn ? typed : 0 }
    var valid: Bool { Tax_Math.isValidRate(newRate, taxOn: taxOn) }
    var changed: Bool { valid && (newRate != pct || (taxOn && included != (current?.pricesIncludeTax ?? false))) }

    func load(withRoles: Bool) async {
        let r = await apiCall { try await self.api.taxRates() }
        if let v = r.value { rates = v; resetForm() }
        error = r.error
        if withRoles, let list = await apiCall({ try await self.api.roles() }).value { roles = list }
    }

    private func resetForm() {
        taxOn = pct > 0
        input = pct > 0 ? Tax_Math.pctText(pct) : "5"
        included = current?.pricesIncludeTax ?? false
        saved = false
    }

    /// PUT tax-rates/standard: applies to new orders from now; open orders keep their tax.
    func apply() async {
        busy = true
        let body = TaxRateRequest(ratePct: newRate ?? 0, pricesIncludeTax: taxOn && included)
        let r = await apiCall { try await self.api.setTaxRate(code: "standard", body) }
        if let v = r.value { rates = v; resetForm(); saved = true }
        error = r.error
        busy = false
    }
}

/* ===================================================================== S12 roles */

@MainActor
@Observable
final class Roles_View_Model {
    private let api: Api_Client
    private(set) var roles: [StationRole] = []
    private(set) var catalogue: [PermissionDef] = []
    /// Role id being edited, "new" for a new role.
    var open: String?
    var picked: Set<String> = []
    var name = ""
    private(set) var error: UiError?
    private(set) var busy = false

    init(api: Api_Client) { self.api = api }

    func load() async {
        await reload()
        if let c = await apiCall({ try await self.api.permissionCatalogue() }).value { catalogue = c }
    }

    func reload() async {
        let r = await apiCall { try await self.api.roles() }
        if let v = r.value { roles = v }
        error = r.error
    }

    func edit(_ id: String?, permissions: [String]) {
        open = id
        picked = Set(permissions)
        name = ""
        error = nil
    }

    var canSave: Bool { !busy && !picked.isEmpty && (open != "new" || name.trimmingCharacters(in: .whitespaces).count >= 2) }

    func save() async {
        guard let id = open else { return }
        let perms = picked.sorted()
        if id == "new" {
            let body = RoleCreateRequest(name: name.trimmingCharacters(in: .whitespaces), permissions: perms)
            await run { _ = try await self.api.createRole(body) }
        } else {
            await run { _ = try await self.api.setRolePermissions(id, RolePermissionsRequest(permissions: perms)) }
        }
    }

    func delete(_ id: String) async { await run { try await self.api.deleteRole(id) } }

    private func run(_ block: () async throws -> Void) async {
        busy = true
        let r = await apiCall(block)
        error = r.error
        if case .success = r { open = nil; await reload() }
        busy = false
    }
}
