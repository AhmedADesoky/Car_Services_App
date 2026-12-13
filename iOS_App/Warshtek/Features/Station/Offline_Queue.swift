import Foundation
import Observation

/// One job step waiting to be sent (Android `PendingAction`). `id` is also the Idempotency-Key.
struct Pending_Action: Codable, Equatable, Identifiable {
    let id: String
    let kind: String            // start | pause | done | skip
    let orderId: String
    let itemId: String
    let label: String           // what the worker sees, e.g. "Oil change · done"
    var reason: String? = nil
    var note: String? = nil
    var outcomes: [PartOutcome] = []
    var createdAt: Date = Date()
    var failed: String? = nil   // server's error code when it refused
}

/// Offline & sync (S10). Same rules as Android:
///  - Only job steps are queued (start / pause / done / skip on an order item); each carries its own Idempotency-Key.
///  - Check-in / out, payments, refunds, drawer close, new orders and anything about people or money are online only.
///  - Sent oldest first. No connection -> stop, try later. Refused by the server -> kept as "not sent" with the reason.
///  - Kept in a file in Application Support; cleared on sign-out together with the session.
@MainActor
@Observable
final class Offline_Queue {
    private(set) var items: [Pending_Action] = []
    private(set) var lastSync: Date?
    private let api: Api_Client
    private let file: URL
    private var flushing = false
    private var loop: Task<Void, Never>?

    init(api: Api_Client, file: URL? = nil) {
        self.api = api
        if let file {
            self.file = file
        } else {
            let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            self.file = dir.appendingPathComponent("offline_queue.json")
        }
        items = (try? JSONDecoder().decode([Pending_Action].self, from: Data(contentsOf: self.file))) ?? []
    }

    var waiting: [Pending_Action] { items.filter { $0.failed == nil } }
    var refused: [Pending_Action] { items.filter { $0.failed != nil } }

    func add(kind: String, orderId: String, itemId: String, label: String, reason: String? = nil, done: DoneRequest? = nil) {
        items.append(Pending_Action(id: UUID().uuidString.lowercased(), kind: kind, orderId: orderId, itemId: itemId, label: label,
                                    reason: reason, note: done?.note, outcomes: done?.outcomes ?? []))
        save()
    }

    func discard(_ id: String) { items.removeAll { $0.id == id }; save() }

    func clear() { items = []; save() }

    /// Every 15 s while signed in (started by the station shell).
    func startLoop() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                if let self, !self.waiting.isEmpty { _ = await self.flush() }
                try? await Task.sleep(nanoseconds: 15_000_000_000)
            }
        }
    }

    func stopLoop() { loop?.cancel(); loop = nil }

    func flushSoon() { Task { _ = await flush() } }

    /// Sends what is waiting, oldest first. Returns how many went through.
    @discardableResult
    func flush() async -> Int {
        guard !flushing else { return 0 }
        flushing = true
        defer { flushing = false }
        var sent = 0
        for action in waiting {
            let result: ApiResult<OrderDetail> = await apiCall {
                switch action.kind {
                case "start": return try await self.api.startItem(action.orderId, itemId: action.itemId, idempotencyKey: action.id)
                case "pause": return try await self.api.pauseItem(action.orderId, itemId: action.itemId, idempotencyKey: action.id)
                case "done": return try await self.api.doneItem(action.orderId, itemId: action.itemId, DoneRequest(outcomes: action.outcomes, note: action.note), idempotencyKey: action.id)
                default: return try await self.api.skipItem(action.orderId, itemId: action.itemId, ReasonRequest(reason: action.reason ?? "-"), idempotencyKey: action.id)
                }
            }
            if case .networkError = result { break }
            if let problem = result.problem {
                if let i = items.firstIndex(where: { $0.id == action.id }) { items[i].failed = problem.code }
            } else {
                items.removeAll { $0.id == action.id }
                sent += 1
            }
        }
        if waiting.isEmpty { lastSync = Date() }
        save()
        return sent
    }

    private func save() {
        if let data = try? JSONEncoder().encode(items) {
            try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }
}
