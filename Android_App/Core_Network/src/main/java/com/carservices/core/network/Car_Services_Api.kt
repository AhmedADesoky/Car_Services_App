package com.carservices.core.network

import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.HTTP
import retrofit2.http.Header
import retrofit2.http.Multipart
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Part
import retrofit2.http.Path
import retrofit2.http.Query

/** Retrofit view of the Core API. Paths are relative to BuildConfig.BASE_URL (ends with /v1/). */
interface Car_Services_Api {
    @GET("health")
    suspend fun health(): HealthResponse

    @POST("devices/bind")
    suspend fun bind(@Body body: BindRequest): BindResponse

    @POST("auth/login")
    suspend fun login(@Body body: LoginRequest): LoginResponse

    @GET("auth/me")
    suspend fun me(): MeResponse

    /** Forgot password (any role): a code by SMS or email; then the code + a new password. */
    @POST("auth/password/forgot")
    suspend fun forgotPassword(@Body body: ForgotPasswordRequest): ForgotPasswordSent

    @POST("auth/password/reset")
    suspend fun resetPassword(@Body body: ResetPasswordRequest): ResetPasswordDone

    /** Second sign-in step: 6-digit authenticator code or a recovery code. */
    @POST("auth/mfa/verify")
    suspend fun verifyMfa(@Body body: MfaVerifyRequest): LoginResponse

    // Set-up calls carry the restricted token explicitly (it is never stored on the phone).
    @POST("auth/password")
    suspend fun changePassword(@Header("Authorization") bearer: String, @Body body: PasswordChangeRequest): SessionResponse

    @POST("auth/mfa/setup")
    suspend fun startMfaSetup(@Header("Authorization") bearer: String): MfaSetupResponse

    @POST("auth/mfa/enable")
    suspend fun enableMfa(@Header("Authorization") bearer: String, @Body body: MfaEnableRequest): SessionResponse

    /** 2-step by email instead of an authenticator app: sends a code to the account's email. */
    @POST("auth/mfa/email/start")
    suspend fun startEmailMfa(@Header("Authorization") bearer: String): EmailCodeSent

    @POST("auth/mfa/email/enable")
    suspend fun enableEmailMfa(@Header("Authorization") bearer: String, @Body body: MfaEnableRequest): SessionResponse

    /** A new sign-in code by email (second sign-in step). */
    @POST("auth/mfa/email/resend")
    suspend fun resendSigninCode(@Body body: MfaTokenRequest): EmailCodeSent

    /** Sign out on this phone (the server ends the session at once). */
    @POST("auth/logout")
    suspend fun logout(): Unit

    /* ---------------------------------------------------------------- S3 station set-up */

    @GET("station/setup")
    suspend fun setup(): SetupState

    @PUT("station/setup/profile")
    suspend fun saveStationProfile(@Body body: StationProfile, @Header("If-Match") version: String? = null): SetupState

    @PUT("station/setup/tax")
    suspend fun saveTax(@Body body: TaxSettings, @Header("If-Match") version: String? = null): SetupState

    @POST("station/setup/complete")
    suspend fun completeSetup(): SetupState

    @GET("station/usage")
    suspend fun usage(): UsageResponse

    /* ------------------------------------------------------------------- S4 branches */

    @GET("branches")
    suspend fun branches(): BranchList

    @POST("branches")
    suspend fun createBranch(@Body body: BranchCreateRequest): Branch

    @PATCH("branches/{id}")
    suspend fun updateBranch(@Path("id") id: String, @Body body: BranchPatchRequest, @Header("If-Match") version: String? = null): Branch

    @PUT("branches/{id}/geofence")
    suspend fun setGeofence(@Path("id") id: String, @Body body: Geofence, @Header("If-Match") version: String? = null): Branch

    /* ---------------------------------------------------------------------- workers */

    @GET("workers")
    suspend fun workers(
        @Query("q") q: String? = null,
        @Query("status") status: String? = null,
        @Query("branchId") branchId: String? = null,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 30,
    ): WorkerPage

    @GET("workers/suggest-username")
    suspend fun suggestUsername(@Query("name") name: String): UsernameSuggestion

    /** The Idempotency-Key is added by IdempotencyInterceptor; pass one to retry the SAME add safely. */
    @POST("workers")
    suspend fun createWorker(@Body body: WorkerCreateRequest, @Header("Idempotency-Key") key: String? = null): WorkerCreated

    @GET("workers/{id}")
    suspend fun worker(@Path("id") id: String): WorkerDetail

    @PATCH("workers/{id}")
    suspend fun updateWorker(@Path("id") id: String, @Body body: WorkerPatchRequest, @Header("If-Match") version: String? = null): WorkerDetail

    @POST("workers/{id}/reset-password")
    suspend fun resetWorkerPassword(@Path("id") id: String, @Body body: LinkRequest = LinkRequest()): AccountLinkSent

    @POST("workers/{id}/suspend")
    suspend fun suspendWorker(@Path("id") id: String, @Body body: ReasonRequest): WorkerDetail

    @POST("workers/{id}/reactivate")
    suspend fun reactivateWorker(@Path("id") id: String): WorkerDetail

    @POST("workers/{id}/deactivate")
    suspend fun deactivateWorker(@Path("id") id: String, @Body body: DeactivateRequest): WorkerDetail

    @GET("workers/{id}/devices")
    suspend fun workerDevices(@Path("id") id: String): List<WorkerDevice>

    @DELETE("workers/{id}/devices/{deviceId}")
    suspend fun signOutWorkerDevice(@Path("id") id: String, @Path("deviceId") deviceId: String): SignedOutResponse

    @GET("workers/{id}/face")
    suspend fun faceStatus(@Path("id") id: String): FaceStatus

    @POST("workers/{id}/face/enrollments")
    suspend fun enrolFace(@Path("id") id: String, @Body body: FaceEnrolRequest): FaceStatus

    @HTTP(method = "DELETE", path = "workers/{id}/face", hasBody = true)
    suspend fun removeFace(@Path("id") id: String, @Body body: ReasonRequest): FaceStatus

    /* ------------------------------------------------------------------- W7 my profile */

    @GET("me/profile")
    suspend fun myProfile(): WorkerDetail

    @PATCH("me/profile")
    suspend fun updateMyProfile(@Body body: MyProfilePatch): WorkerDetail

    /* -------------------------------------------------------------- 20 services + prices */

    @GET("services")
    suspend fun services(@Query("q") q: String? = null, @Query("branchId") branchId: String? = null, @Query("includeRetired") includeRetired: Boolean? = null): List<ServiceItem>

    @POST("services")
    suspend fun createService(@Body body: ServiceCreateRequest): ServiceItem

    @PUT("services/{id}/price")
    suspend fun setServicePrice(@Path("id") id: String, @Body body: PriceRequest): ServiceItem

    @GET("services/{id}/prices")
    suspend fun servicePrices(@Path("id") id: String): List<PriceEntry>

    @POST("services/{id}/retire")
    suspend fun retireService(@Path("id") id: String): ServiceItem

    @POST("services/{id}/unretire")
    suspend fun unretireService(@Path("id") id: String): ServiceItem

    /* ----------------------------------------------------------- customers + vehicles */

    /** q = full phone, last 4 digits, plate ("12-345") or name. Empty = most recent. */
    @GET("customers")
    suspend fun customers(@Query("q") q: String? = null, @Query("limit") limit: Int = 30): CustomerSearch

    @GET("customers/{id}")
    suspend fun customer(@Path("id") id: String): CustomerDetail

    @POST("customers/{id}/consent")
    suspend fun setConsent(@Path("id") id: String, @Body body: ConsentRequest): CustomerSummary

    @POST("vehicles")
    suspend fun createVehicle(@Body body: VehicleCreateRequest, @Header("Idempotency-Key") key: String? = null): Vehicle

    @GET("vehicles/{id}")
    suspend fun vehicle(@Path("id") id: String): Vehicle

    @GET("vehicles/{id}/history")
    suspend fun vehicleHistory(@Path("id") id: String): VehicleHistory

    @GET("vehicles/{id}/parts-map")
    suspend fun partsMap(@Path("id") id: String): PartsMap

    /** Logs the scan (AI or typed) and answers with the car when it is known. */
    @POST("plates/scans")
    suspend fun plateScan(@Body body: PlateScanRequest): PlateScanResult

    /** Server fallback: the photo goes to the private Inference Service (max 5 MB, JPEG). */
    @Multipart
    @POST("plates/recognize")
    suspend fun recognizePlate(@Part image: okhttp3.MultipartBody.Part): PlateRecognition

    /* ------------------------------------------------------------------------- orders */

    /** scope = active | today | all; status = comma list; mine = my jobs only. */
    @GET("orders")
    suspend fun orders(
        @Query("scope") scope: String = "active",
        @Query("status") status: String? = null,
        @Query("mine") mine: Boolean? = null,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 30,
    ): OrderList

    @GET("orders/assignees")
    suspend fun assignees(@Query("branchId") branchId: String? = null): List<Assignee>

    @POST("orders")
    suspend fun createOrder(@Body body: OrderCreateRequest, @Header("Idempotency-Key") key: String? = null): OrderDetail

    @GET("orders/{id}")
    suspend fun order(@Path("id") id: String): OrderDetail

    @POST("orders/{id}/start")
    suspend fun startOrder(@Path("id") id: String): OrderDetail

    @POST("orders/{id}/ready")
    suspend fun readyOrder(@Path("id") id: String): OrderDetail

    @POST("orders/{id}/reopen")
    suspend fun reopenOrder(@Path("id") id: String): OrderDetail

    @POST("orders/{id}/cancel")
    suspend fun cancelOrder(@Path("id") id: String, @Body body: ReasonRequest): OrderDetail

    @POST("orders/{id}/items")
    suspend fun addOrderItem(@Path("id") id: String, @Body body: ItemInput, @Header("Idempotency-Key") key: String? = null): OrderDetail

    @PATCH("orders/{id}/items/{itemId}")
    suspend fun updateOrderItem(@Path("id") id: String, @Path("itemId") itemId: String, @Body body: ItemPatch): OrderDetail

    @DELETE("orders/{id}/items/{itemId}")
    suspend fun removeOrderItem(@Path("id") id: String, @Path("itemId") itemId: String): OrderDetail

    @POST("orders/{id}/items/{itemId}/start")
    suspend fun startItem(@Path("id") id: String, @Path("itemId") itemId: String, @Header("Idempotency-Key") key: String? = null): OrderDetail

    @POST("orders/{id}/items/{itemId}/pause")
    suspend fun pauseItem(@Path("id") id: String, @Path("itemId") itemId: String, @Header("Idempotency-Key") key: String? = null): OrderDetail

    @POST("orders/{id}/items/{itemId}/done")
    suspend fun doneItem(@Path("id") id: String, @Path("itemId") itemId: String, @Body body: DoneRequest, @Header("Idempotency-Key") key: String? = null): OrderDetail

    @POST("orders/{id}/items/{itemId}/skip")
    suspend fun skipItem(@Path("id") id: String, @Path("itemId") itemId: String, @Body body: ReasonRequest, @Header("Idempotency-Key") key: String? = null): OrderDetail

    /* -------------------------------------------------- photos + voice notes (signed uploads) */

    @POST("orders/{id}/attachments")
    suspend fun startAttachment(@Path("id") id: String, @Body body: AttachmentStart): AttachmentUpload

    @POST("orders/{id}/attachments/{fileId}/confirm")
    suspend fun confirmAttachment(@Path("id") id: String, @Path("fileId") fileId: String): Attachment

    @GET("orders/{id}/attachments")
    suspend fun attachments(@Path("id") id: String): List<Attachment>

    @DELETE("orders/{id}/attachments/{fileId}")
    suspend fun removeAttachment(@Path("id") id: String, @Path("fileId") fileId: String): DeletedResponse

    /* -------------------------------------------------------------------- station AI consent */

    @GET("station/ai-consent")
    suspend fun aiConsent(): AiConsent

    @PUT("station/ai-consent")
    suspend fun setAiConsent(@Body body: AiConsentRequest): AiConsent

    /* ------------------------------------------------------------- S8 the station's own plate model */

    @GET("station/ai")
    suspend fun stationAi(): StationAi

    /** Idempotency-Key added by IdempotencyInterceptor (the server requires one: a retry never queues two jobs). */
    @POST("station/ai/training")
    suspend fun requestTraining(): StationAi

    @POST("station/ai/training/{id}/cancel")
    suspend fun cancelTraining(@Path("id") id: String): StationAi

    @POST("station/ai/models/{id}/promote")
    suspend fun promoteModel(@Path("id") id: String): StationAi

    @POST("station/ai/models/{id}/reject")
    suspend fun rejectModel(@Path("id") id: String): StationAi

    @POST("station/ai/rollback")
    suspend fun rollbackModel(): StationAi

    /* ----------------------------------------------------------------- 13-15 checkout + receipts */

    /** Idempotency-Key: one per "Confirm payment" screen, so a retry never charges twice. */
    @POST("orders/{id}/checkout")
    suspend fun checkout(@Path("id") id: String, @Body body: CheckoutRequest, @Header("Idempotency-Key") key: String): Receipt

    @GET("orders/{id}/receipt")
    suspend fun orderReceipt(@Path("id") id: String): Receipt

    @GET("receipts/{id}")
    suspend fun receipt(@Path("id") id: String): Receipt

    @POST("receipts/{id}/refunds")
    suspend fun refund(@Path("id") id: String, @Body body: RefundRequest, @Header("Idempotency-Key") key: String): Receipt

    /** 409 PDF_NOT_READY while it is being rendered. */
    @GET("receipts/{id}/pdf")
    suspend fun receiptPdf(@Path("id") id: String): SignedLink

    @POST("receipts/{id}/whatsapp")
    suspend fun resendReceipt(@Path("id") id: String): Queued

    /* ------------------------------------------------------------------------- attendance (phase 6) */

    @GET("attendance/me")
    suspend fun attendanceMe(): AttendanceMe

    @GET("attendance/face-data-consent")
    suspend fun faceDataConsent(): FaceDataConsent

    @PUT("attendance/face-data-consent")
    suspend fun setFaceDataConsent(@Body body: FaceDataConsentRequest): FaceDataConsent

    @POST("attendance/challenges")
    suspend fun attendanceChallenge(@Body body: ChallengeRequest): AttendanceChallenge

    /** "meta" = CheckMeta JSON, "frames" = 3-5 upright JPEGs in the order they were taken. Frames are never stored. */
    @Multipart
    @POST("attendance/check-in")
    suspend fun checkIn(@Part("meta") meta: okhttp3.RequestBody, @Part frames: List<okhttp3.MultipartBody.Part>): CheckResult

    @Multipart
    @POST("attendance/check-out")
    suspend fun checkOut(@Part("meta") meta: okhttp3.RequestBody, @Part frames: List<okhttp3.MultipartBody.Part>): CheckResult

    @POST("attendance/pings")
    suspend fun attendancePings(@Body body: PingBatch): PingResult

    @GET("attendance/board")
    suspend fun attendanceBoard(@Query("date") date: String? = null, @Query("branchId") branchId: String? = null): AttendanceBoard

    @POST("attendance/manual")
    suspend fun manualAttendance(@Body body: ManualAttendanceRequest): AttendanceRecord

    /** W4 with the real face model: consent + 3-5 frontal JPEGs; the server measures them and keeps only the template. */
    @Multipart
    @POST("workers/{id}/face/enrollments/frames")
    suspend fun enrolFaceFrames(@Path("id") id: String, @Part("meta") meta: okhttp3.RequestBody, @Part frames: List<okhttp3.MultipartBody.Part>): FaceStatus

    /* ---------------- phase 7: money & dashboards */

    @GET("dashboard/owner")
    suspend fun ownerDashboard(@Query("range") range: String, @Query("branchId") branchId: String? = null): OwnerDashboard

    @GET("dashboard/finance")
    suspend fun financeDashboard(@Query("from") from: String, @Query("to") to: String, @Query("branchId") branchId: String? = null): FinanceDashboard

    @GET("reports/performance")
    suspend fun performance(@Query("from") from: String, @Query("to") to: String, @Query("branchId") branchId: String? = null): PerformanceReport

    @GET("money/movements")
    suspend fun movements(@Query("kind") kind: String, @Query("branchId") branchId: String? = null, @Query("cursor") cursor: String? = null): MovementPage

    @GET("cash-drawer")
    suspend fun cashDrawer(@Query("branchId") branchId: String, @Query("date") date: String? = null): CashDrawer

    /** One Idempotency-Key per close screen: a retry after a timeout returns the same close, never a second one. */
    @POST("cash-drawer/close")
    suspend fun closeDrawer(@Body body: DrawerCloseRequest, @Header("Idempotency-Key") key: String): CashDrawer

    /* ---------------------------------------------------------------- Phase 8: data & system */

    @GET("notifications")
    suspend fun notifications(@Query("cursor") cursor: String? = null, @Query("limit") limit: Int = 30): NotificationPage

    @GET("notifications/unread-count")
    suspend fun unreadCount(): UnreadCount

    @POST("notifications/read")
    suspend fun markRead(@Body body: ReadRequest): Marked

    @PUT("me/push-token")
    suspend fun setPushToken(@Body body: PushTokenRequest): Unit

    @GET("station/settings")
    suspend fun stationSettings(): StationSettings

    /** Public (before sign-in): the bound station's name and a short-lived logo link. */
    @GET("devices/branding")
    suspend fun stationBranding(@Query("stationCode") stationCode: String): StationBranding

    @GET("station/logo")
    suspend fun stationLogo(): StationLogo

    /** Raw PNG/JPEG body, 1 MB max (settings.manage). */
    @PUT("station/logo")
    suspend fun uploadStationLogo(@Body png: okhttp3.RequestBody): StationLogo

    @DELETE("station/logo")
    suspend fun removeStationLogo(): StationLogo

    @PATCH("station/settings")
    suspend fun updateStationSettings(@Body body: SettingsPatch): StationSettings

    @GET("station/plan")
    suspend fun stationPlan(): StationPlan

    @GET("station/support-access")
    suspend fun supportAccess(): SupportAccess

    @POST("station/support-access")
    suspend fun grantSupport(@Body body: SupportGrantRequest): SupportAccess

    @DELETE("station/support-access")
    suspend fun revokeSupport(): SupportAccess

    /** Activity log (26). category: money | team | sign_ins | settings. */
    @GET("audit")
    suspend fun audit(@Query("category") category: String? = null, @Query("beforeSeq") beforeSeq: Long? = null, @Query("limit") limit: Int = 40): AuditPage

    @GET("roles")
    suspend fun roles(): List<StationRole>

    @GET("permissions")
    suspend fun permissionCatalogue(): List<PermissionDef>

    @POST("roles")
    suspend fun createRole(@Body body: RoleCreateRequest): StationRole

    @PUT("roles/{id}/permissions")
    suspend fun setRolePermissions(@Path("id") id: String, @Body body: RolePermissionsRequest): StationRole

    @DELETE("roles/{id}")
    suspend fun deleteRole(@Path("id") id: String): Unit

    @PUT("users/{id}/roles")
    suspend fun setUserRoles(@Path("id") id: String, @Body body: UserRolesRequest): kotlinx.serialization.json.JsonElement

    @GET("tax-rates")
    suspend fun taxRates(): List<TaxRate>

    @PUT("tax-rates/{code}")
    suspend fun setTaxRate(@Path("code") code: String, @Body body: TaxRateRequest): List<TaxRate>

    @PUT("workers/{id}/branches")
    suspend fun setWorkerBranches(@Path("id") id: String, @Body body: WorkerBranchesRequest): WorkerDetail

    /** Excel (xlsx) / csv export; the body is the file. */
    @retrofit2.http.Streaming
    @GET("exports/{dataset}")
    suspend fun export(@Path("dataset") dataset: String, @Query("format") format: String = "xlsx", @Query("from") from: String? = null,
                       @Query("to") to: String? = null, @Query("lang") lang: String? = null): okhttp3.ResponseBody

    /** Accounting reports: financial-statements (pdf | xlsx | xbrl), sales-summary, trial-balance, journal, payments, orders (pdf | xlsx). */
    @retrofit2.http.Streaming
    @GET("exports/reports/{report}")
    suspend fun report(@Path("report") report: String, @Query("format") format: String, @Query("from") from: String,
                       @Query("to") to: String, @Query("lang") lang: String? = null): okhttp3.ResponseBody

    /* ---------------------------------------------------------------- subscription (owner) */

    @GET("billing")
    suspend fun billing(): BillingOverview

    @POST("billing/checkout")
    suspend fun checkoutPlan(@Body body: CheckoutPlanRequest): CheckoutPlanResult

    @POST("billing/invoices/{id}/pay")
    suspend fun payInvoice(@Path("id") id: String): CheckoutPlanResult

    @POST("billing/payments/check")
    suspend fun checkPayment(@Body body: PaymentCheckRequest): PaymentCheckResult

    @GET("billing/invoices")
    suspend fun invoices(): InvoiceList

    @retrofit2.http.Streaming
    @GET("billing/invoices/{id}/pdf")
    suspend fun invoicePdf(@Path("id") id: String, @Query("lang") lang: String? = null): okhttp3.ResponseBody

    /** The second plate scan when the car leaves: records car-out (and marks the order ready if every job is done). */
    @POST("orders/{id}/car-out")
    suspend fun carOut(@Path("id") id: String, @Body body: CarOutRequest): OrderDetail

    @retrofit2.http.Streaming
    @GET("exports/finance-summary.pdf")
    suspend fun financePdf(@Query("from") from: String? = null, @Query("to") to: String? = null, @Query("lang") lang: String? = null): okhttp3.ResponseBody
}

/** Separate interface for the refresh call so the authenticator never recurses into itself. */
interface Refresh_Api {
    @POST("auth/refresh")
    fun refresh(@Body body: RefreshRequest): retrofit2.Call<TokenPair>
}
