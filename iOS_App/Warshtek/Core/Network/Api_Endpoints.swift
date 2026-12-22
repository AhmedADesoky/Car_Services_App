import Foundation

/// Every Core API call the app makes (Android Car_Services_Api.kt). Paths are relative to the base URL (ends with /v1/).
extension Api_Client {
    private func seg(_ id: String) -> String { id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? id }
    private func bearer(_ token: String) -> [String: String] { ["Authorization": "Bearer \(token)"] }
    private func ifMatch(_ version: String?) -> [String: String] { version.map { ["If-Match": $0] } ?? [:] }
    private func key(_ k: String?) -> [String: String] { k.map { ["Idempotency-Key": $0] } ?? [:] }
    private func str(_ v: Int?) -> String? { v.map(String.init) }
    private func str(_ v: Bool?) -> String? { v.map { $0 ? "true" : "false" } }

    func health() async throws -> HealthResponse { try await send("GET", "health") }

    /* ------------------------------------------------------------------ device + sign-in */

    func bind(_ body: BindRequest) async throws -> BindResponse { try await send("POST", "devices/bind", body: .json(body)) }
    func login(_ body: LoginRequest) async throws -> LoginResponse { try await send("POST", "auth/login", body: .json(body)) }
    func me() async throws -> MeResponse { try await send("GET", "auth/me") }
    /// Second sign-in step: 6-digit authenticator / emailed code, or a recovery code.
    func verifyMfa(_ body: MfaVerifyRequest) async throws -> LoginResponse { try await send("POST", "auth/mfa/verify", body: .json(body)) }
    // Set-up calls carry the restricted token explicitly (it is never stored on the phone).
    func changePassword(bearer token: String, _ body: PasswordChangeRequest) async throws -> SessionResponse {
        try await send("POST", "auth/password", body: .json(body), headers: bearer(token))
    }
    func startMfaSetup(bearer token: String) async throws -> MfaSetupResponse { try await send("POST", "auth/mfa/setup", headers: bearer(token)) }
    func enableMfa(bearer token: String, _ body: MfaEnableRequest) async throws -> SessionResponse {
        try await send("POST", "auth/mfa/enable", body: .json(body), headers: bearer(token))
    }
    /// 2-step by email instead of an authenticator app: sends a code to the account's email.
    func startEmailMfa(bearer token: String) async throws -> EmailCodeSent { try await send("POST", "auth/mfa/email/start", headers: bearer(token)) }
    func enableEmailMfa(bearer token: String, _ body: MfaEnableRequest) async throws -> SessionResponse {
        try await send("POST", "auth/mfa/email/enable", body: .json(body), headers: bearer(token))
    }
    // The same calls for a signed-in user (screen S2 from "My profile"), with the stored token. These are credential
    // paths, so a 401 here means a wrong current password, never a refresh.
    func changeOwnPassword(_ body: PasswordChangeRequest) async throws -> SessionResponse { try await send("POST", "auth/password", body: .json(body)) }
    func startOwnMfaSetup() async throws -> MfaSetupResponse { try await send("POST", "auth/mfa/setup") }
    func enableOwnMfa(_ body: MfaEnableRequest) async throws -> SessionResponse { try await send("POST", "auth/mfa/enable", body: .json(body)) }
    /// A new sign-in code by email (second sign-in step).
    func resendSigninCode(_ body: MfaTokenRequest) async throws -> EmailCodeSent { try await send("POST", "auth/mfa/email/resend", body: .json(body)) }
    /// Sign out on this phone (the server ends the session at once).
    func logout() async throws { let _: EmptyResponse = try await send("POST", "auth/logout") }

    /* ------------------------------------------------------------------ S3 station set-up */

    func setup() async throws -> SetupState { try await send("GET", "station/setup") }
    func saveStationProfile(_ body: StationProfile, version: String? = nil) async throws -> SetupState {
        try await send("PUT", "station/setup/profile", body: .json(body), headers: ifMatch(version))
    }
    func saveTax(_ body: TaxSettings, version: String? = nil) async throws -> SetupState {
        try await send("PUT", "station/setup/tax", body: .json(body), headers: ifMatch(version))
    }
    func completeSetup() async throws -> SetupState { try await send("POST", "station/setup/complete") }
    func usage() async throws -> UsageResponse { try await send("GET", "station/usage") }

    /* ------------------------------------------------------------------------ S4 branches */

    func branches() async throws -> BranchList { try await send("GET", "branches") }
    func createBranch(_ body: BranchCreateRequest) async throws -> Branch { try await send("POST", "branches", body: .json(body)) }
    func updateBranch(_ id: String, _ body: BranchPatchRequest, version: String? = nil) async throws -> Branch {
        try await send("PATCH", "branches/\(seg(id))", body: .json(body), headers: ifMatch(version))
    }
    func setGeofence(_ id: String, _ body: Geofence, version: String? = nil) async throws -> Branch {
        try await send("PUT", "branches/\(seg(id))/geofence", body: .json(body), headers: ifMatch(version))
    }

    /* --------------------------------------------------------------------------- workers */

    func workers(q: String? = nil, status: String? = nil, branchId: String? = nil, cursor: String? = nil, limit: Int = 30) async throws -> WorkerPage {
        try await send("GET", "workers", query: ["q": q, "status": status, "branchId": branchId, "cursor": cursor, "limit": String(limit)])
    }
    func suggestUsername(name: String) async throws -> UsernameSuggestion { try await send("GET", "workers/suggest-username", query: ["name": name]) }
    /// Pass the same key to retry the SAME add safely.
    func createWorker(_ body: WorkerCreateRequest, idempotencyKey: String? = nil) async throws -> WorkerCreated {
        try await send("POST", "workers", body: .json(body), headers: key(idempotencyKey))
    }
    func worker(_ id: String) async throws -> WorkerDetail { try await send("GET", "workers/\(seg(id))") }
    func updateWorker(_ id: String, _ body: WorkerPatchRequest, version: String? = nil) async throws -> WorkerDetail {
        try await send("PATCH", "workers/\(seg(id))", body: .json(body), headers: ifMatch(version))
    }
    /// Sends the worker a one-time link (SMS or email) to choose a new password; nobody else ever sees it.
    func resetWorkerPassword(_ id: String, by: String? = nil) async throws -> AccountLinkSent {
        try await send("POST", "workers/\(seg(id))/reset-password", body: .json(LinkRequest(by: by)))
    }
    func suspendWorker(_ id: String, _ body: ReasonRequest) async throws -> WorkerDetail { try await send("POST", "workers/\(seg(id))/suspend", body: .json(body)) }
    func reactivateWorker(_ id: String) async throws -> WorkerDetail { try await send("POST", "workers/\(seg(id))/reactivate") }
    func deactivateWorker(_ id: String, _ body: DeactivateRequest) async throws -> WorkerDetail { try await send("POST", "workers/\(seg(id))/deactivate", body: .json(body)) }
    func workerDevices(_ id: String) async throws -> [WorkerDevice] { try await send("GET", "workers/\(seg(id))/devices") }
    func signOutWorkerDevice(_ id: String, deviceId: String) async throws -> SignedOutResponse {
        try await send("DELETE", "workers/\(seg(id))/devices/\(seg(deviceId))")
    }
    func faceStatus(_ id: String) async throws -> FaceStatus { try await send("GET", "workers/\(seg(id))/face") }
    func enrolFace(_ id: String, _ body: FaceEnrolRequest) async throws -> FaceStatus { try await send("POST", "workers/\(seg(id))/face/enrollments", body: .json(body)) }
    func removeFace(_ id: String, _ body: ReasonRequest) async throws -> FaceStatus { try await send("DELETE", "workers/\(seg(id))/face", body: .json(body)) }
    /// W4 with the real face model: consent + 3-5 frontal JPEGs; the server measures them and keeps only the template.
    func enrolFaceFrames(_ id: String, meta: FaceFramesMeta, frames: [Data]) async throws -> FaceStatus {
        try await send("POST", "workers/\(seg(id))/face/enrollments/frames", body: .multipart(Self.framesParts(meta: meta, frames: frames)))
    }

    /* ------------------------------------------------------------------------- W7 my profile */

    func myProfile() async throws -> WorkerDetail { try await send("GET", "me/profile") }
    func updateMyProfile(_ body: MyProfilePatch) async throws -> WorkerDetail { try await send("PATCH", "me/profile", body: .json(body)) }

    /* ------------------------------------------------------------------- 20 services + prices */

    func services(q: String? = nil, branchId: String? = nil, includeRetired: Bool? = nil) async throws -> [ServiceItem] {
        try await send("GET", "services", query: ["q": q, "branchId": branchId, "includeRetired": str(includeRetired)])
    }
    func createService(_ body: ServiceCreateRequest) async throws -> ServiceItem { try await send("POST", "services", body: .json(body)) }
    func setServicePrice(_ id: String, _ body: PriceRequest) async throws -> ServiceItem { try await send("PUT", "services/\(seg(id))/price", body: .json(body)) }
    func servicePrices(_ id: String) async throws -> [PriceEntry] { try await send("GET", "services/\(seg(id))/prices") }
    func retireService(_ id: String) async throws -> ServiceItem { try await send("POST", "services/\(seg(id))/retire") }
    func unretireService(_ id: String) async throws -> ServiceItem { try await send("POST", "services/\(seg(id))/unretire") }

    /* ------------------------------------------------------------------- customers + vehicles */

    /// q = full phone, last 4 digits, plate ("12-345") or name. Empty = most recent.
    func customers(q: String? = nil, limit: Int = 30) async throws -> CustomerSearch {
        try await send("GET", "customers", query: ["q": q, "limit": String(limit)])
    }
    func customer(_ id: String) async throws -> CustomerDetail { try await send("GET", "customers/\(seg(id))") }
    func setConsent(_ id: String, _ body: ConsentRequest) async throws -> CustomerSummary { try await send("POST", "customers/\(seg(id))/consent", body: .json(body)) }
    func createVehicle(_ body: VehicleCreateRequest, idempotencyKey: String? = nil) async throws -> Vehicle {
        try await send("POST", "vehicles", body: .json(body), headers: key(idempotencyKey))
    }
    func vehicle(_ id: String) async throws -> Vehicle { try await send("GET", "vehicles/\(seg(id))") }
    func vehicleHistory(_ id: String) async throws -> VehicleHistory { try await send("GET", "vehicles/\(seg(id))/history") }
    func partsMap(_ id: String) async throws -> PartsMap { try await send("GET", "vehicles/\(seg(id))/parts-map") }
    /// Logs the scan (AI or typed) and answers with the car when it is known.
    func plateScan(_ body: PlateScanRequest) async throws -> PlateScanResult { try await send("POST", "plates/scans", body: .json(body)) }
    /// Server fallback: the photo goes to the private Inference Service (max 5 MB, JPEG).
    func recognizePlate(jpeg: Data) async throws -> PlateRecognition {
        try await send("POST", "plates/recognize", body: .multipart([Multipart_Part(name: "image", filename: "plate.jpg", contentType: "image/jpeg", data: jpeg)]))
    }

    /* ------------------------------------------------------------------------------- orders */

    /// scope = active | today | all; status = comma list; mine = my jobs only.
    func orders(scope: String = "active", status: String? = nil, mine: Bool? = nil, cursor: String? = nil, limit: Int = 30) async throws -> OrderList {
        try await send("GET", "orders", query: ["scope": scope, "status": status, "mine": str(mine), "cursor": cursor, "limit": String(limit)])
    }
    func assignees(branchId: String? = nil) async throws -> [Assignee] { try await send("GET", "orders/assignees", query: ["branchId": branchId]) }
    func createOrder(_ body: OrderCreateRequest, idempotencyKey: String? = nil) async throws -> OrderDetail {
        try await send("POST", "orders", body: .json(body), headers: key(idempotencyKey))
    }
    func order(_ id: String) async throws -> OrderDetail { try await send("GET", "orders/\(seg(id))") }
    func startOrder(_ id: String) async throws -> OrderDetail { try await send("POST", "orders/\(seg(id))/start") }
    func readyOrder(_ id: String) async throws -> OrderDetail { try await send("POST", "orders/\(seg(id))/ready") }
    func reopenOrder(_ id: String) async throws -> OrderDetail { try await send("POST", "orders/\(seg(id))/reopen") }
    func cancelOrder(_ id: String, _ body: ReasonRequest) async throws -> OrderDetail { try await send("POST", "orders/\(seg(id))/cancel", body: .json(body)) }
    func addOrderItem(_ id: String, _ body: ItemInput, idempotencyKey: String? = nil) async throws -> OrderDetail {
        try await send("POST", "orders/\(seg(id))/items", body: .json(body), headers: key(idempotencyKey))
    }
    func updateOrderItem(_ id: String, itemId: String, _ body: ItemPatch) async throws -> OrderDetail {
        try await send("PATCH", "orders/\(seg(id))/items/\(seg(itemId))", body: .json(body))
    }
    func removeOrderItem(_ id: String, itemId: String) async throws -> OrderDetail { try await send("DELETE", "orders/\(seg(id))/items/\(seg(itemId))") }
    func startItem(_ id: String, itemId: String, idempotencyKey: String? = nil) async throws -> OrderDetail {
        try await send("POST", "orders/\(seg(id))/items/\(seg(itemId))/start", headers: key(idempotencyKey))
    }
    func pauseItem(_ id: String, itemId: String, idempotencyKey: String? = nil) async throws -> OrderDetail {
        try await send("POST", "orders/\(seg(id))/items/\(seg(itemId))/pause", headers: key(idempotencyKey))
    }
    func doneItem(_ id: String, itemId: String, _ body: DoneRequest, idempotencyKey: String? = nil) async throws -> OrderDetail {
        try await send("POST", "orders/\(seg(id))/items/\(seg(itemId))/done", body: .json(body), headers: key(idempotencyKey))
    }
    func skipItem(_ id: String, itemId: String, _ body: ReasonRequest, idempotencyKey: String? = nil) async throws -> OrderDetail {
        try await send("POST", "orders/\(seg(id))/items/\(seg(itemId))/skip", body: .json(body), headers: key(idempotencyKey))
    }

    /* -------------------------------------------------------- photos + voice notes (signed uploads) */

    func startAttachment(_ id: String, _ body: AttachmentStart) async throws -> AttachmentUpload { try await send("POST", "orders/\(seg(id))/attachments", body: .json(body)) }
    func confirmAttachment(_ id: String, fileId: String) async throws -> Attachment { try await send("POST", "orders/\(seg(id))/attachments/\(seg(fileId))/confirm") }
    func attachments(_ id: String) async throws -> [Attachment] { try await send("GET", "orders/\(seg(id))/attachments") }
    func removeAttachment(_ id: String, fileId: String) async throws -> DeletedResponse { try await send("DELETE", "orders/\(seg(id))/attachments/\(seg(fileId))") }

    /* ---------------------------------------------------------------------- station AI (S8) */

    func aiConsent() async throws -> AiConsent { try await send("GET", "station/ai-consent") }
    func setAiConsent(_ body: AiConsentRequest) async throws -> AiConsent { try await send("PUT", "station/ai-consent", body: .json(body)) }
    func stationAi() async throws -> StationAi { try await send("GET", "station/ai") }
    /// The server requires an Idempotency-Key (added for every POST): a retry never queues two jobs.
    func requestTraining() async throws -> StationAi { try await send("POST", "station/ai/training") }
    func cancelTraining(_ id: String) async throws -> StationAi { try await send("POST", "station/ai/training/\(seg(id))/cancel") }
    func promoteModel(_ id: String) async throws -> StationAi { try await send("POST", "station/ai/models/\(seg(id))/promote") }
    func rejectModel(_ id: String) async throws -> StationAi { try await send("POST", "station/ai/models/\(seg(id))/reject") }
    func rollbackModel() async throws -> StationAi { try await send("POST", "station/ai/rollback") }

    /* ------------------------------------------------------------------ 13-15 checkout + receipts */

    /// Idempotency-Key: one per "Confirm payment" screen, so a retry never charges twice.
    func checkout(_ id: String, _ body: CheckoutRequest, idempotencyKey: String) async throws -> Receipt {
        try await send("POST", "orders/\(seg(id))/checkout", body: .json(body), headers: key(idempotencyKey))
    }
    func orderReceipt(_ id: String) async throws -> Receipt { try await send("GET", "orders/\(seg(id))/receipt") }
    func receipt(_ id: String) async throws -> Receipt { try await send("GET", "receipts/\(seg(id))") }
    func refund(_ id: String, _ body: RefundRequest, idempotencyKey: String) async throws -> Receipt {
        try await send("POST", "receipts/\(seg(id))/refunds", body: .json(body), headers: key(idempotencyKey))
    }
    /// 409 PDF_NOT_READY while it is being rendered.
    func receiptPdf(_ id: String) async throws -> SignedLink { try await send("GET", "receipts/\(seg(id))/pdf") }
    func resendReceipt(_ id: String) async throws -> Queued { try await send("POST", "receipts/\(seg(id))/whatsapp") }

    /* ----------------------------------------------------------------------- attendance (phase 6) */

    func attendanceMe() async throws -> AttendanceMe { try await send("GET", "attendance/me") }
    func faceDataConsent() async throws -> FaceDataConsent { try await send("GET", "attendance/face-data-consent") }
    func setFaceDataConsent(_ body: FaceDataConsentRequest) async throws -> FaceDataConsent { try await send("PUT", "attendance/face-data-consent", body: .json(body)) }
    func attendanceChallenge(_ body: ChallengeRequest) async throws -> AttendanceChallenge { try await send("POST", "attendance/challenges", body: .json(body)) }
    /// "meta" = CheckMeta JSON, "frames" = 3-5 upright JPEGs in the order they were taken. Frames are never stored.
    func checkIn(meta: CheckMeta, frames: [Data]) async throws -> CheckResult {
        try await send("POST", "attendance/check-in", body: .multipart(Self.framesParts(meta: meta, frames: frames)))
    }
    func checkOut(meta: CheckMeta, frames: [Data]) async throws -> CheckResult {
        try await send("POST", "attendance/check-out", body: .multipart(Self.framesParts(meta: meta, frames: frames)))
    }
    func attendancePings(_ body: PingBatch) async throws -> PingResult { try await send("POST", "attendance/pings", body: .json(body)) }
    func attendanceBoard(date: String? = nil, branchId: String? = nil) async throws -> AttendanceBoard {
        try await send("GET", "attendance/board", query: ["date": date, "branchId": branchId])
    }
    func manualAttendance(_ body: ManualAttendanceRequest) async throws -> AttendanceRecord { try await send("POST", "attendance/manual", body: .json(body)) }

    /// meta as a JSON text part (like Android's `jsonPart`), then the JPEG frames, all named "frames".
    static func framesParts<M: Encodable>(meta: M, frames: [Data]) -> [Multipart_Part] {
        let json = (try? encoder.encode(meta)) ?? Data("{}".utf8)
        var parts = [Multipart_Part(name: "meta", contentType: "text/plain", data: json)]
        for (i, frame) in frames.enumerated() {
            parts.append(Multipart_Part(name: "frames", filename: "frame\(i).jpg", contentType: "image/jpeg", data: frame))
        }
        return parts
    }

    /* ------------------------------------------------------------------- phase 7: money & dashboards */

    func ownerDashboard(range: String, branchId: String? = nil) async throws -> OwnerDashboard {
        try await send("GET", "dashboard/owner", query: ["range": range, "branchId": branchId])
    }
    func financeDashboard(from: String, to: String, branchId: String? = nil) async throws -> FinanceDashboard {
        try await send("GET", "dashboard/finance", query: ["from": from, "to": to, "branchId": branchId])
    }
    func performance(from: String, to: String, branchId: String? = nil) async throws -> PerformanceReport {
        try await send("GET", "reports/performance", query: ["from": from, "to": to, "branchId": branchId])
    }
    func movements(kind: String, branchId: String? = nil, cursor: String? = nil) async throws -> MovementPage {
        try await send("GET", "money/movements", query: ["kind": kind, "branchId": branchId, "cursor": cursor])
    }
    func cashDrawer(branchId: String, date: String? = nil) async throws -> CashDrawer {
        try await send("GET", "cash-drawer", query: ["branchId": branchId, "date": date])
    }
    /// One Idempotency-Key per close screen: a retry after a timeout returns the same close, never a second one.
    func closeDrawer(_ body: DrawerCloseRequest, idempotencyKey: String) async throws -> CashDrawer {
        try await send("POST", "cash-drawer/close", body: .json(body), headers: key(idempotencyKey))
    }

    /* ------------------------------------------------------------------- Phase 8: data & system */

    func notifications(cursor: String? = nil, limit: Int = 30) async throws -> NotificationPage {
        try await send("GET", "notifications", query: ["cursor": cursor, "limit": String(limit)])
    }
    func unreadCount() async throws -> UnreadCount { try await send("GET", "notifications/unread-count") }
    func markRead(_ body: ReadRequest) async throws -> Marked { try await send("POST", "notifications/read", body: .json(body)) }
    func setPushToken(_ body: PushTokenRequest) async throws { let _: EmptyResponse = try await send("PUT", "me/push-token", body: .json(body)) }
    func stationSettings() async throws -> StationSettings { try await send("GET", "station/settings") }
    /// Public (before sign-in): the bound station's name and a short-lived logo link.
    func stationBranding(stationCode: String) async throws -> StationBranding { try await send("GET", "devices/branding", query: ["stationCode": stationCode]) }
    func stationLogo() async throws -> StationLogo { try await send("GET", "station/logo") }
    /// Raw PNG/JPEG body, 1 MB max (settings.manage).
    func uploadStationLogo(png: Data) async throws -> StationLogo { try await send("PUT", "station/logo", body: .raw(png, contentType: "image/png")) }
    func removeStationLogo() async throws -> StationLogo { try await send("DELETE", "station/logo") }
    func updateStationSettings(_ body: SettingsPatch) async throws -> StationSettings { try await send("PATCH", "station/settings", body: .json(body)) }
    func stationPlan() async throws -> StationPlan { try await send("GET", "station/plan") }
    func supportAccess() async throws -> SupportAccess { try await send("GET", "station/support-access") }
    func grantSupport(_ body: SupportGrantRequest) async throws -> SupportAccess { try await send("POST", "station/support-access", body: .json(body)) }
    func revokeSupport() async throws -> SupportAccess { try await send("DELETE", "station/support-access") }
    /// Activity log (26). category: money | team | sign_ins | settings.
    func audit(category: String? = nil, beforeSeq: Int? = nil, limit: Int = 40) async throws -> AuditPage {
        try await send("GET", "audit", query: ["category": category, "beforeSeq": str(beforeSeq), "limit": String(limit)])
    }
    func roles() async throws -> [StationRole] { try await send("GET", "roles") }
    func permissionCatalogue() async throws -> [PermissionDef] { try await send("GET", "permissions") }
    func createRole(_ body: RoleCreateRequest) async throws -> StationRole { try await send("POST", "roles", body: .json(body)) }
    func setRolePermissions(_ id: String, _ body: RolePermissionsRequest) async throws -> StationRole { try await send("PUT", "roles/\(seg(id))/permissions", body: .json(body)) }
    func deleteRole(_ id: String) async throws { let _: EmptyResponse = try await send("DELETE", "roles/\(seg(id))") }
    func setUserRoles(_ id: String, _ body: UserRolesRequest) async throws -> JSONValue { try await send("PUT", "users/\(seg(id))/roles", body: .json(body)) }
    func taxRates() async throws -> [TaxRate] { try await send("GET", "tax-rates") }
    func setTaxRate(code: String, _ body: TaxRateRequest) async throws -> [TaxRate] { try await send("PUT", "tax-rates/\(seg(code))", body: .json(body)) }
    func setWorkerBranches(_ id: String, _ body: WorkerBranchesRequest) async throws -> WorkerDetail { try await send("PUT", "workers/\(seg(id))/branches", body: .json(body)) }
    /// Excel (xlsx) / csv export; the body is the file.
    func export(dataset: String, format: String = "xlsx", from: String? = nil, to: String? = nil, lang: String? = nil) async throws -> Data {
        try await sendRaw("GET", "exports/\(seg(dataset))", query: ["format": format, "from": from, "to": to, "lang": lang]).0
    }
    func financePdf(from: String? = nil, to: String? = nil, lang: String? = nil) async throws -> Data {
        try await sendRaw("GET", "exports/finance-summary.pdf", query: ["from": from, "to": to, "lang": lang]).0
    }
    /// Accounting reports: financial-statements (pdf | xlsx | xbrl), sales-summary, trial-balance, journal, payments, orders (pdf | xlsx).
    func report(_ report: String, format: String, from: String, to: String, lang: String? = nil) async throws -> Data {
        try await sendRaw("GET", "exports/reports/\(seg(report))", query: ["format": format, "from": from, "to": to, "lang": lang]).0
    }

    /* --------------------------------------------------------------- subscription (owner) */

    func billing() async throws -> BillingOverview { try await send("GET", "billing") }
    func checkoutPlan(_ body: CheckoutPlanRequest) async throws -> CheckoutPlanResult { try await send("POST", "billing/checkout", body: .json(body)) }
    func payInvoice(_ id: String) async throws -> CheckoutPlanResult { try await send("POST", "billing/invoices/\(seg(id))/pay") }
    func checkPayment(_ body: PaymentCheckRequest) async throws -> PaymentCheckResult { try await send("POST", "billing/payments/check", body: .json(body)) }
    func invoices() async throws -> InvoiceList { try await send("GET", "billing/invoices") }
    func invoicePdf(_ id: String, lang: String? = nil) async throws -> Data {
        try await sendRaw("GET", "billing/invoices/\(seg(id))/pdf", query: ["lang": lang]).0
    }

    /// The second plate scan when the car leaves: records car-out (and marks the order ready if every job is done).
    func carOut(_ id: String, _ body: CarOutRequest) async throws -> OrderDetail { try await send("POST", "orders/\(seg(id))/car-out", body: .json(body)) }

    /// "Forgot password?" for any role (on a phone bound to the station).
    func forgotPassword(_ body: ForgotPasswordRequest) async throws -> ForgotPasswordSent { try await send("POST", "auth/password/forgot", body: .json(body)) }
    func resetPassword(_ body: ResetPasswordRequest) async throws -> ResetPasswordDone { try await send("POST", "auth/password/reset", body: .json(body)) }
}
