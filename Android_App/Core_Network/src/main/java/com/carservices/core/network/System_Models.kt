package com.carservices.core.network

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/* Phase 8 - notifications (S5), settings (S6), plan (S7), support access (S9), activity log (26), roles (S12), tax (21). */

@Serializable
data class AppNotification(
    val id: String,
    val kind: String,
    val titleEn: String,
    val titleAr: String,
    val data: Map<String, String> = emptyMap(),
    val createdAt: String,
    val readAt: String? = null,
)

@Serializable
data class NotificationPage(val unread: Int = 0, val items: List<AppNotification> = emptyList(), val nextCursor: String? = null)

@Serializable
data class UnreadCount(val unread: Int = 0)

@Serializable
data class ReadRequest(val ids: List<String>? = null, val all: Boolean? = null)

@Serializable
data class Marked(val marked: Int = 0)

@Serializable
data class PushTokenRequest(val platform: String, val token: String)

@Serializable
data class NotifyPrefs(
    val orderReady: Boolean = true,
    val lateCheckIn: Boolean = true,
    val refunds: Boolean = true,
    val drawerReminder: Boolean = true,
    val aiModels: Boolean = true,
)

@Serializable
data class Configured(val configured: Boolean = false)

@Serializable
data class KnetMode(val mode: String = "manual_reference")

@Serializable
data class PushFlags(val android: Boolean = false, val ios: Boolean = false)

@Serializable
data class StationSettings(
    val receiptLogo: Boolean = true,
    val askRating: Boolean = false,
    val notify: NotifyPrefs = NotifyPrefs(),
    val version: Int = 0,
    val whatsapp: Configured = Configured(),
    val knet: KnetMode = KnetMode(),
    val push: PushFlags = PushFlags(),
    val stayPricing: StayPricing = StayPricing(),
)

/** Charge for the time the car stays at the station: KWD per started hour (in fils) after some free minutes. */
@Serializable
data class StayPricing(val enabled: Boolean = false, val hourlyFils: Long = 0, val freeMinutes: Int = 60)

@Serializable
data class SettingsPatch(
    val receiptLogo: Boolean? = null,
    val askRating: Boolean? = null,
    val notify: NotifyPrefs? = null,
    val version: Int? = null,
    val stayPricing: StayPricing? = null,
)

@Serializable
data class PlanInfo(val code: String, val name: String, val priceMonthly: Double = 0.0, val currency: String = "KWD")

@Serializable
data class UsageCount(val used: Int = 0, val limit: Int? = null)

@Serializable
data class PlanUsage(val workers: UsageCount = UsageCount(), val branches: UsageCount = UsageCount(), val plateScansThisMonth: UsageCount = UsageCount())

/** A subscribed feature (plate scan, face check-in, ...): the station's app shows only these. */
@Serializable
data class PlanFeature(val code: String, val nameEn: String, val nameAr: String, val priceMonthly: Double = 0.0)

@Serializable
data class StationPlan(
    val plan: PlanInfo, val status: String = "active", val customRoles: Boolean = false, val usage: PlanUsage = PlanUsage(),
    val features: List<PlanFeature> = emptyList(), val totalMonthly: Double = 0.0,
)

@Serializable
data class SupportGrant(
    val id: String,
    val grantedAt: String,
    val expiresAt: String,
    val readOnly: Boolean = true,
    val includeMoney: Boolean = false,
    val revokedAt: String? = null,
    val grantedBy: String? = null,
)

@Serializable
data class SupportAccess(val active: SupportGrant? = null, val history: List<SupportGrant> = emptyList())

@Serializable
data class SupportGrantRequest(val minutes: Int, val readOnly: Boolean, val includeMoney: Boolean)

@Serializable
data class AuditEntry(
    val seq: Long,
    val actorKind: String? = null,
    val actorName: String? = null,
    val action: String,
    val targetType: String? = null,
    val targetId: String? = null,
    val details: JsonObject? = null,
    val at: String,
    /** Readable sentence + "label: value" lines from the backend; shown instead of the action code and raw details. */
    val text: AuditText? = null,
)

@Serializable
data class BiText(val en: String = "", val ar: String = "")

@Serializable
data class AuditLine(val label: BiText = BiText(), val value: BiText = BiText())

@Serializable
data class AuditText(val title: BiText = BiText(), val lines: List<AuditLine> = emptyList())

@Serializable
data class AuditPage(val items: List<AuditEntry> = emptyList(), val nextBeforeSeq: Long? = null)

@Serializable
data class StationRole(
    val id: String,
    val name: String,
    val isSystem: Boolean = false,
    val description: String? = null,
    val permissions: List<String> = emptyList(),
    val users: Int = 0,
)

@Serializable
data class PermissionDef(val code: String, val description: String)

@Serializable
data class RoleCreateRequest(val name: String, val permissions: List<String>, val description: String? = null)

@Serializable
data class RolePermissionsRequest(val permissions: List<String>)

@Serializable
data class UserRolesRequest(val roleIds: List<String>)

@Serializable
data class TaxRate(val taxCode: String, val ratePct: Double, val effectiveFrom: String, val effectiveTo: String? = null, val pricesIncludeTax: Boolean = false)

@Serializable
data class TaxRateRequest(val ratePct: Double, val pricesIncludeTax: Boolean? = null)

@Serializable
data class WorkerBranchesRequest(val branchIds: List<String>, val primaryBranchId: String)
