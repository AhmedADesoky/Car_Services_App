package com.carservices.core.network

import kotlinx.serialization.Serializable

// Phase 2 DTOs: station set-up (S3), branches + geofence (S4), workers (W1-W7), face enrolment (W4).
// Nullable fields with null defaults are left out of requests (Json.explicitNulls = false), so a PATCH sends only what changed.

/* ------------------------------------------------------------------------------- S3 set-up */

@Serializable
data class StationInfo(val code: String, val displayName: String, val currency: String = "KWD", val timeZone: String = "Asia/Kuwait", val defaultLocale: String = "ar")

@Serializable
data class StationProfile(
    val displayNameAr: String? = null,
    val phone: String? = null,
    val address: String? = null,
    val governorate: String? = null,
)

@Serializable
data class TaxSettings(val enabled: Boolean = false, val ratePct: Double = 0.0, val pricesIncludeTax: Boolean = false)

@Serializable
data class SetupSteps(val details: Boolean = false, val tax: Boolean = false, val branch: Boolean = false)

@Serializable
data class SetupState(
    val station: StationInfo,
    val profile: StationProfile = StationProfile(),
    val tax: TaxSettings = TaxSettings(),
    val steps: SetupSteps = SetupSteps(),
    val completedAt: String? = null,
    val version: Int = 0,
    val nextStep: String? = null,
)

@Serializable
data class SeatUsage(val used: Int = 0, val limit: Int? = null)

@Serializable
data class UsageResponse(val workers: SeatUsage = SeatUsage(), val branches: SeatUsage = SeatUsage())

/* ------------------------------------------------------------------------------ S4 branches */

@Serializable
data class Geofence(val lat: Double, val lng: Double, val radiusM: Int = 100, val polygon: List<List<Double>>? = null)

@Serializable
data class Branch(
    val id: String,
    val name: String,
    val address: String? = null,
    val phone: String? = null,
    val receiptPrefix: String? = null,
    val isActive: Boolean = true,
    val version: Int = 0,
    val workers: Int = 0,
    val geofence: Geofence? = null,
    val warnings: List<String> = emptyList(),
)

@Serializable
data class BranchList(val items: List<Branch> = emptyList(), val usage: SeatUsage = SeatUsage())

@Serializable
data class BranchCreateRequest(
    val name: String,
    val address: String? = null,
    val phone: String? = null,
    val receiptPrefix: String? = null,
    val geofence: Geofence? = null,
)

@Serializable
data class BranchPatchRequest(val name: String? = null, val address: String? = null, val phone: String? = null, val isActive: Boolean? = null)

/* ------------------------------------------------------------------------------- workers */

@Serializable
data class BranchRef(val id: String, val name: String? = null)

@Serializable
data class WorkerSummary(
    val id: String,
    val username: String,
    val employeeCode: String,
    val fullNameEn: String,
    val fullNameAr: String? = null,
    val jobTitle: String? = null,
    val status: String,
    val roles: List<String> = emptyList(),
    val primaryBranch: BranchRef? = null,
    val faceEnrolled: Boolean = false,
    val lastLoginAt: String? = null,
)

@Serializable
data class WorkerPage(val items: List<WorkerSummary> = emptyList(), val nextCursor: String? = null, val seats: SeatUsage = SeatUsage())

@Serializable
data class Shift(val weekday: Int, val start: String, val end: String, val validFrom: String? = null)

@Serializable
data class EmergencyContact(val name: String, val phone: String, val relation: String? = null)

/** Only present for the owner / accountant (national ID and pay). */
@Serializable
data class WorkerConfidential(val nationalId: String? = null, val payBase: Double? = null, val payHourly: Double? = null, val commissionPct: Double? = null)

@Serializable
data class WorkerBranch(val id: String, val name: String, val isPrimary: Boolean = false)

@Serializable
data class WorkerDetail(
    val id: String,
    val username: String,
    val employeeCode: String = "",
    val fullNameEn: String,
    val fullNameAr: String? = null,
    val jobTitle: String? = null,
    val status: String = "active",
    val roles: List<String> = emptyList(),
    val primaryBranch: BranchRef? = null,
    val faceEnrolled: Boolean = false,
    val lastLoginAt: String? = null,
    val version: Int = 0,
    val mustChangePassword: Boolean = false,
    val locale: String = "ar",
    val phone: String? = null,
    val email: String? = null,
    val whatsapp: String? = null,
    val emergencyContact: EmergencyContact? = null,
    val employmentType: String = "full_time",
    val hireDate: String? = null,
    val endDate: String? = null,
    val deactivationReason: String? = null,
    val assignedHoursPerDay: Double = 8.0,
    val branches: List<WorkerBranch> = emptyList(),
    val schedule: List<Shift> = emptyList(),
    val confidential: WorkerConfidential? = null,
    val hasWorkerProfile: Boolean = true,
)

@Serializable
data class WorkerCreateRequest(
    val fullNameEn: String,
    val fullNameAr: String? = null,
    val phone: String,
    val nationalId: String? = null,
    val jobTitle: String? = null,
    val employmentType: String? = null,
    val hireDate: String? = null,
    val branchIds: List<String>,
    val primaryBranchId: String,
    val role: String = "worker",
    val username: String? = null,
    val schedule: List<Shift>? = null,
    val email: String? = null,
    /** "sms" or "email": where the one-time activation link goes. The worker chooses their own password from it. */
    val inviteBy: String = "sms",
)

/** A one-time account link that was sent (activation or new password). Never contains the password or the link. */
@Serializable
data class AccountLinkSent(val sentBy: String, val expiresAt: String, val purpose: String = "activate")

@Serializable
data class WorkerCreated(val worker: WorkerDetail, val invitation: AccountLinkSent, val seats: SeatUsage = SeatUsage())

@Serializable
data class LinkRequest(val by: String? = null)

@Serializable
data class WorkerPatchRequest(
    val fullNameEn: String? = null,
    val fullNameAr: String? = null,
    val phone: String? = null,
    val jobTitle: String? = null,
    val employmentType: String? = null,
)

@Serializable
data class UsernameSuggestion(val username: String)


@Serializable
data class ReasonRequest(val reason: String? = null)

@Serializable
data class Reassign(val itemId: String, val toWorkerId: String)

@Serializable
data class DeactivateRequest(val endDate: String, val reason: String, val reassign: List<Reassign> = emptyList())

@Serializable
data class WorkerDevice(
    val deviceId: String,
    val platform: String,
    val model: String? = null,
    val appVersion: String? = null,
    val signedIn: Boolean = false,
    val revoked: Boolean = false,
    val lastSeen: String? = null,
)

@Serializable
data class SignedOutResponse(val signedOut: Boolean = true)

/* --------------------------------------------------------------------------------- face (W4) */

@Serializable
data class FaceStatus(
    val enrolled: Boolean = false,
    val enrolledAt: String? = null,
    val engine: String? = null,
    val modelVersion: String? = null,
    val quality: Double? = null,
    val frames: Int? = null,
    val consentTextVersion: String? = null,
)

@Serializable
data class FaceFrame(val embedding: List<Float>, val quality: Double, val liveness: Double)

@Serializable
data class FaceConsent(val accepted: Boolean = true, val textVersion: String, val method: String = "in_app_signature")

@Serializable
data class FaceEnrolRequest(val engine: String, val frames: List<FaceFrame>, val consent: FaceConsent)

/* ------------------------------------------------------------------------------- W7 my profile */

@Serializable
data class MyProfilePatch(val phone: String? = null, val emergencyContact: EmergencyContact? = null, val locale: String? = null)
