import Foundation
import Observation

/* ===================================================================== W1 list */

@MainActor
@Observable
final class Workers_View_Model {
    private let api: Api_Client
    private(set) var loading = true
    private(set) var items: [WorkerSummary] = []
    private(set) var seats = SeatUsage()
    private(set) var nextCursor: String?
    var query = ""
    private(set) var status: String?
    private(set) var error: UiError?
    private var searchTask: Task<Void, Never>?

    init(api: Api_Client) { self.api = api }

    func refresh() async { await load(reset: true) }

    /// Typing searches after a short pause, so the server is not called on every letter.
    func search(_ text: String) {
        query = text
        searchTask?.cancel()
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 350_000_000)
            if Task.isCancelled { return }
            await load(reset: true)
        }
    }

    func filter(_ status: String?) async { self.status = status; await load(reset: true) }

    func loadMore() async { if nextCursor != nil && !loading { await load(reset: false) } }

    private func load(reset: Bool) async {
        loading = true
        error = nil
        let q = query.trimmingCharacters(in: .whitespaces)
        let status = status
        let cursor = reset ? nil : nextCursor
        let r = await apiCall { try await self.api.workers(q: q.isEmpty ? nil : q, status: status, cursor: cursor) }
        loading = false
        switch r {
        case .success(let page):
            items = reset ? page.items : items + page.items
            nextCursor = page.nextCursor
            seats = page.seats
        default:
            error = r.error
        }
    }
}

/* ===================================================================== W2 add worker */

struct Add_Worker_Form: Equatable {
    var fullNameEn = ""
    var fullNameAr = ""
    var phone = "+965"
    var nationalId = ""
    var jobTitle = ""
    var employmentType = "full_time"
    var branchId: String?
    var role = "worker"
    var username = ""
    var email = ""
    /// Where the one-time activation link goes: "sms" (the mobile above) or "email".
    var inviteBy = "sms"
    var shiftStart = "08:00"
    var shiftEnd = "16:00"
    /// Sun-Thu + Sat; Friday off (0 = Sunday).
    var workDays: Set<Int> = [0, 1, 2, 3, 4, 6]

    static let phoneRule = try! NSRegularExpression(pattern: "^\\+965[4569]\\d{7}$|^\\+[1-9]\\d{7,14}$")
    static let civilIdRule = try! NSRegularExpression(pattern: "^\\d{12}$")

    static func matches(_ rule: NSRegularExpression, _ text: String) -> Bool {
        rule.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    var cleanPhone: String { Plate_Key.toWesternDigits(phone).replacingOccurrences(of: " ", with: "") }
    var phoneOk: Bool { Self.matches(Self.phoneRule, cleanPhone) }
    var civilIdOk: Bool { nationalId.isEmpty || Self.matches(Self.civilIdRule, nationalId) }
    var cleanEmail: String { email.trimmingCharacters(in: .whitespaces).lowercased() }
    var emailOk: Bool { cleanEmail.isEmpty ? inviteBy != "email" : cleanEmail.range(of: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", options: .regularExpression) != nil }

    func stepOk(_ step: Int) -> Bool {
        switch step {
        case 0: return fullNameEn.trimmingCharacters(in: .whitespaces).count >= 2 && phoneOk && civilIdOk
        case 1: return branchId != nil
        case 2: return emailOk
        case 3: return !workDays.isEmpty && shiftEnd > shiftStart
        default: return true
        }
    }

    func request() -> WorkerCreateRequest? {
        guard let branch = branchId else { return nil }
        func opt(_ s: String) -> String? { let t = s.trimmingCharacters(in: .whitespaces); return t.isEmpty ? nil : t }
        return WorkerCreateRequest(fullNameEn: fullNameEn.trimmingCharacters(in: .whitespaces), fullNameAr: opt(fullNameAr), phone: cleanPhone,
                                   nationalId: opt(nationalId), jobTitle: opt(jobTitle), employmentType: employmentType, hireDate: nil,
                                   branchIds: [branch], primaryBranchId: branch, role: role, username: opt(username),
                                   schedule: workDays.sorted().map { Shift(weekday: $0, start: shiftStart, end: shiftEnd) },
                                   email: cleanEmail.isEmpty ? nil : cleanEmail, inviteBy: inviteBy)
    }
}

@MainActor
@Observable
final class Add_Worker_View_Model {
    private let api: Api_Client
    var form = Add_Worker_Form() {
        didSet { if form != oldValue { error = nil; idempotencyKey = UUID().uuidString.lowercased() } }
    }
    private(set) var branches: [Branch] = []
    private(set) var busy = false
    private(set) var error: UiError?
    private(set) var created: WorkerCreated?
    /// One key per "Send invite": a retry after a timeout re-sends the SAME key, so the worker is never added twice.
    private(set) var idempotencyKey = UUID().uuidString.lowercased()

    init(api: Api_Client) { self.api = api }

    func load() async {
        let r = await apiCall { try await self.api.branches() }
        if let list = r.value {
            branches = list.items.filter(\.isActive)
            if form.branchId == nil { form.branchId = branches.first?.id }
        } else { error = r.error }
    }

    func suggestUsername() async {
        let name = form.fullNameEn.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, form.username.isEmpty else { return }
        if let s = await apiCall({ try await self.api.suggestUsername(name: name) }).value { form.username = s.username }
    }

    func submit() async {
        guard let body = form.request() else { return }
        busy = true
        error = nil
        let key = idempotencyKey
        let r = await apiCall { try await self.api.createWorker(body, idempotencyKey: key) }
        busy = false
        created = r.value
        error = r.error
    }
}

/* ===================================================================== W3 / W4 / W5 / W6 one worker */

@MainActor
@Observable
final class Worker_View_Model {
    private let api: Api_Client
    let workerId: String
    private(set) var loading = true
    private(set) var worker: WorkerDetail?
    private(set) var devices: [WorkerDevice] = []
    private(set) var face: FaceStatus?
    private(set) var busy = false
    private(set) var error: UiError?
    /// The new-password link that was just sent (never the link itself, never a password).
    private(set) var linkSent: AccountLinkSent?
    private(set) var done = false

    init(api: Api_Client, workerId: String) { self.api = api; self.workerId = workerId }

    func load() async {
        loading = true
        error = nil
        let id = workerId
        async let w = apiCall { try await self.api.worker(id) }
        async let d = apiCall { try await self.api.workerDevices(id) }
        async let f = apiCall { try await self.api.faceStatus(id) }
        let (wr, dr, fr) = await (w, d, f)
        loading = false
        worker = wr.value ?? worker
        devices = dr.value ?? []
        face = fr.value
        error = wr.error
    }

    /// Edits send If-Match with the worker's current version (a stale edit gets VERSION_CONFLICT).
    func saveJob(_ jobTitle: String) async {
        let id = workerId
        await act {
            let current = try await self.api.worker(id)
            return try await self.api.updateWorker(id, WorkerPatchRequest(jobTitle: jobTitle), version: String(current.version))
        }
    }

    func suspend(_ reason: String) async { let id = workerId; await act { try await self.api.suspendWorker(id, ReasonRequest(reason: reason)) } }
    func reactivate() async { let id = workerId; await act { try await self.api.reactivateWorker(id) } }

    /// Sends the worker a one-time link (SMS or email) to choose a new password; they are signed out everywhere.
    func resetPassword(by: String) async {
        busy = true
        error = nil
        let id = workerId
        let r = await apiCall { try await self.api.resetWorkerPassword(id, by: by) }
        busy = false
        linkSent = r.value
        error = r.error
        await load()
    }

    func dismissLink() { linkSent = nil }

    func signOutDevice(_ deviceId: String) async {
        let id = workerId
        let r = await apiCall { try await self.api.signOutWorkerDevice(id, deviceId: deviceId) }
        error = r.error
        await load()
    }

    func deactivate(endDate: String, reason: String) async {
        busy = true
        error = nil
        let id = workerId
        let r = await apiCall { try await self.api.deactivateWorker(id, DeactivateRequest(endDate: endDate, reason: reason)) }
        busy = false
        if let w = r.value { worker = w }
        done = r.value != nil
        error = r.error
    }

    /// W4 with the real face model: 3-5 frontal JPEGs go to the server, which keeps only the encrypted template.
    func enrolFace(_ frames: [Data]) async {
        busy = true
        error = nil
        let id = workerId
        let meta = FaceFramesMeta(consent: FaceConsent(textVersion: FaceConsent.currentTextVersion))
        let r = await apiCall { try await self.api.enrolFaceFrames(id, meta: meta, frames: frames) }
        busy = false
        if let f = r.value { face = f }
        done = r.value != nil
        error = r.error
    }

    func removeFace() async {
        let id = workerId
        let r = await apiCall { try await self.api.removeFace(id, ReasonRequest(reason: "reset by manager")) }
        if let f = r.value { face = f }
        error = r.error
    }

    private func act(_ block: @escaping () async throws -> WorkerDetail) async {
        busy = true
        error = nil
        let r = await apiCall(block)
        busy = false
        if let w = r.value { worker = w }
        error = r.error
    }
}

/* ===================================================================== W7 my profile */

@MainActor
@Observable
final class My_Profile_View_Model {
    private let api: Api_Client
    private(set) var loading = true
    private(set) var profile: WorkerDetail?
    private(set) var busy = false
    private(set) var saved = false
    private(set) var error: UiError?

    init(api: Api_Client) { self.api = api }

    func load() async {
        let r = await apiCall { try await self.api.myProfile() }
        loading = false
        profile = r.value
        error = r.error
    }

    func save(phone: String?, locale: String?) async {
        busy = true
        error = nil
        saved = false
        let body = MyProfilePatch(phone: phone.map { Plate_Key.toWesternDigits($0).replacingOccurrences(of: " ", with: "") }, locale: locale)
        let r = await apiCall { try await self.api.updateMyProfile(body) }
        busy = false
        saved = r.value != nil
        if let p = r.value { profile = p }
        error = r.error
    }
}

/* ===================================================================== labels */

func workerStatusLabel(_ status: String) -> (String, Color_Token) {
    switch status {
    case "active": return (l("Active", "نشط"), .teal)
    case "suspended": return (l("Suspended", "موقوف مؤقتاً"), .orange)
    case "deactivated": return (l("Deactivated", "غير مفعل"), .muted)
    default: return (status, .muted)
    }
}

/// Colour without importing SwiftUI into view models (the view maps it).
enum Color_Token { case teal, orange, amber, navy, muted }

func roleLabel(_ role: String) -> String {
    switch role {
    case "worker": return l("Worker", "عامل")
    case "branch_manager": return l("Branch manager", "مدير فرع")
    case "accountant": return l("Accountant", "محاسب")
    case "owner": return l("Owner", "مالك")
    case "cashier": return l("Cashier", "كاشير")
    default: return role
    }
}

func dayName(_ weekday: Int) -> String {
    let names = [l("Sunday", "الأحد"), l("Monday", "الاثنين"), l("Tuesday", "الثلاثاء"), l("Wednesday", "الأربعاء"), l("Thursday", "الخميس"), l("Friday", "الجمعة"), l("Saturday", "السبت")]
    return names.indices.contains(weekday) ? names[weekday] : "\(weekday)"
}
