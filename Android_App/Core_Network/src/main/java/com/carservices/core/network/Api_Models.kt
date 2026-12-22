package com.carservices.core.network

import kotlinx.serialization.Serializable

// DTOs mirror Api_Contract/Open_Api.yaml. Later these are generated with OpenAPI Generator.

@Serializable
data class HealthResponse(val status: String, val db: String, val time: String? = null)

@Serializable
data class BindRequest(
    val stationCode: String,
    val platform: String = "android",
    val model: String? = null,
    val osVersion: String? = null,
    val appVersion: String? = null,
)

@Serializable
data class BindResponse(val deviceId: String, val stationCode: String, val stationName: String, val defaultLocale: String)

@Serializable
data class LoginRequest(val stationCode: String, val deviceId: String, val username: String, val password: String)

/** "Forgot password": a 6-digit code by SMS or email. The answer is the same whether or not the account exists. */
@Serializable
data class ForgotPasswordRequest(val stationCode: String, val deviceId: String, val username: String, val channel: String = "sms")

@Serializable
data class ForgotPasswordSent(val sent: Boolean = true, val channel: String = "sms", val expiresInSeconds: Int = 600)

@Serializable
data class ResetPasswordRequest(val stationCode: String, val deviceId: String, val username: String, val code: String, val newPassword: String)

@Serializable
data class ResetPasswordDone(val reset: Boolean = true)

/**
 * Sign-in result. One of three shapes:
 *  - mfaRequired = true  -> mfaToken set, no tokens: ask for the 6-digit code (POST auth/mfa/verify)
 *  - setup != null       -> restricted accessToken, refreshToken = null: finish set-up first (screen S2)
 *  - otherwise           -> full session (accessToken + refreshToken)
 */
@Serializable
data class LoginResponse(
    val accessToken: String? = null,
    val refreshToken: String? = null,
    val expiresIn: Int = 0,
    val mustChangePassword: Boolean = false,
    val mfaRequired: Boolean = false,
    val mfaToken: String? = null,
    /** "totp" (authenticator app) or "email" (a code was sent to the account's email - see [code]). */
    val mfaMethod: String? = null,
    val code: EmailCodeSent? = null,
    val setup: SetupNeeds? = null,
    val recoveryCodeUsed: Boolean = false,
    val user: MeResponse,
)

/** What a new account must still do before it gets a full session. */
@Serializable
data class SetupNeeds(
    val password: Boolean = false,
    val mfa: Boolean = false,
    /** Where an emailed code would go (masked, like "ow***@gmail.com"); null = only an authenticator app is possible. */
    val emailHint: String? = null,
)

/** An emailed 6-digit code: sent now, or kept (sent = false) because one went out less than a minute ago. */
@Serializable
data class EmailCodeSent(
    val sent: Boolean = false,
    val sentTo: String = "",
    val resendInSeconds: Int = 0,
    val expiresInSeconds: Int = 0,
    val error: String? = null,
)

@Serializable
data class MfaTokenRequest(val mfaToken: String)

/** Session part returned by password change / 2FA enable. */
@Serializable
data class SessionResponse(
    val accessToken: String,
    val refreshToken: String? = null,
    val expiresIn: Int = 0,
    val setup: SetupNeeds? = null,
    val recoveryCodes: List<String> = emptyList(),
)

@Serializable
data class MfaVerifyRequest(val mfaToken: String, val code: String)

@Serializable
data class PasswordChangeRequest(val currentPassword: String, val newPassword: String)

@Serializable
data class MfaSetupResponse(val secret: String, val otpauthUri: String)

@Serializable
data class MfaEnableRequest(val code: String)

@Serializable
data class RefreshRequest(val refreshToken: String)

@Serializable
data class TokenPair(val accessToken: String, val refreshToken: String, val expiresIn: Int)

@Serializable
data class MeResponse(
    val id: String,
    val username: String,
    val displayName: String,
    val roles: List<String> = emptyList(),
    val permissions: List<String> = emptyList(),
    /** The station's subscribed features; each also appears in permissions as "feature.<code>". */
    val features: List<String> = emptyList(),
    val stationName: String,
    val locale: String = "en",
    /** Trial / paid month: the app shows the banner, the "choose a plan" screen and the friendly lock screen from it. */
    val subscription: Subscription? = null,
    /** 2-step verification: on/off and "totp" (authenticator app) or "email". */
    val mfaEnabled: Boolean = false,
    val mfaMethod: String? = null,
)

@Serializable
data class SubscriptionPlan(val code: String, val name: String, val nameAr: String? = null)

/** phase: trial = "active" | "grace" | "ended"; paid month = "active" | "due" | "grace" | "ended". */
@Serializable
data class SubscriptionPeriod(val phase: String, val endsAt: String? = null, val paidUntil: String? = null, val daysLeft: Int? = null, val graceEndsAt: String? = null)

@Serializable
data class Subscription(val plan: SubscriptionPlan, val trial: SubscriptionPeriod? = null, val paid: SubscriptionPeriod? = null)

/** RFC 9457 problem+json returned by the backend for every error. */
@Serializable
data class Problem(
    val code: String = "UNKNOWN",
    val detail: String? = null,
    val status: Int = 0,
    /** Extra detail, e.g. which fields failed or the plan seats; shape depends on the code. */
    val errors: kotlinx.serialization.json.JsonElement? = null,
)

/* ------------------------------------------------------------------------- attendance (phase 6) */

@Serializable
data class ChallengeRequest(val kind: String)

@Serializable
data class AttendanceChallenge(val challengeId: String, val nonce: String, val kind: String, val direction: String, val expiresAt: String)

@Serializable
data class CheckLocation(val lat: Double, val lng: Double, val accuracyM: Double, val mock: Boolean)

@Serializable
data class CheckIntegrity(val rooted: Boolean? = null, val verdict: String? = null)

@Serializable
data class CheckMeta(val challengeId: String, val nonce: String, val location: CheckLocation, val integrity: CheckIntegrity? = null)

@Serializable
data class AttendanceRecord(
    val id: String, val userId: String, val branchId: String? = null, val workDate: String? = null,
    val checkInAt: String? = null, val checkOutAt: String? = null, val methodIn: String? = null, val methodOut: String? = null,
    val scheduledStart: String? = null, val scheduledEnd: String? = null,
    val lateMinutes: Int = 0, val earlyMinutes: Int = 0, val minutesWorked: Int? = null, val status: String = "open",
)

@Serializable
data class CheckPlace(val inside: Boolean = false, val branchId: String? = null, val branchName: String? = null, val distanceM: Int? = null)

@Serializable
data class CheckSteps(val integrity: String? = null, val location: CheckPlace? = null, val challenge: Boolean? = null, val liveness: String? = null, val faceMatched: Boolean? = null)

@Serializable
data class CheckModels(val face: String, val liveness: String, val livenessReleaseReady: Boolean = false, val livenessApproved: Boolean = false)

/** result = accepted | retry | rejected. Scores are never sent to the phone. */
@Serializable
data class CheckResult(
    val result: String, val reason: String? = null, val message: String? = null, val attemptId: String? = null,
    val record: AttendanceRecord? = null, val checks: CheckSteps? = null, val models: CheckModels? = null, val ms: Int? = null,
)

@Serializable
data class AttendanceBranch(val id: String, val name: String)

@Serializable
data class AttendanceMe(
    val today: String, val checkedIn: Boolean, val open: AttendanceRecord? = null, val faceEnrolled: Boolean = false,
    val faceReenrolRequired: Boolean = false, val pingMinutes: Int = 10, val branches: List<AttendanceBranch> = emptyList(),
    val recent: List<AttendanceRecord> = emptyList(),
)

@Serializable
data class LocationPing(val at: String, val lat: Double, val lng: Double, val accuracyM: Double)

@Serializable
data class PingBatch(val pings: List<LocationPing>)

@Serializable
data class PingResult(val stored: Int = 0, val insideNow: Boolean? = null, val recordId: String? = null)

@Serializable
data class BoardShift(val start: String, val end: String)

/** state = in | in_late | out | absent | not_yet | off */
@Serializable
data class BoardWorker(
    val userId: String, val name: String, val employeeCode: String? = null, val state: String,
    val shifts: List<BoardShift> = emptyList(), val records: List<AttendanceRecord> = emptyList(), val minutesWorked: Int = 0,
)

@Serializable
data class BoardTotals(val workers: Int = 0, val `in`: Int = 0, val late: Int = 0, val out: Int = 0, val absent: Int = 0, val notYet: Int = 0, val off: Int = 0)

@Serializable
data class AttendanceBoard(val date: String, val totals: BoardTotals, val workers: List<BoardWorker>)

@Serializable
data class ManualAttendanceRequest(val userId: String, val kind: String, val reason: String, val branchId: String? = null)

@Serializable
data class FaceFramesMeta(val consent: FaceConsent)
