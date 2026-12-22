package com.carservices.core.network

import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody

// Phase 4 DTOs: orders (11, 12, Orders tab, worker home) and the server plate fallback (07).

@Serializable
data class OrderVehicle(
    val id: String,
    val plateKey: String,
    val plateCode: String,
    val plateNumber: String,
    val make: String? = null,
    val model: String? = null,
    val year: Int? = null,
    val color: String? = null,
) {
    val title: String get() = listOfNotNull(make, model, year?.toString()).joinToString(" ").ifBlank { plateKey }
}

@Serializable
data class Progress(val done: Int = 0, val total: Int = 0)

/** One card on the Orders tab / worker home. Status: open, in_progress, ready, closed, cancelled. */
@Serializable
data class OrderSummary(
    val id: String,
    val number: String,
    val status: String,
    val problem: String? = null,
    val totalFils: Long = 0,
    val openedAt: String,
    val startedAt: String? = null,
    val readyAt: String? = null,
    val elapsedSeconds: Long = 0,
    val waitingSeconds: Long = 0,
    val version: Int = 0,
    val branch: Ref? = null,
    val vehicle: OrderVehicle,
    val customer: Ref? = null,
    val lead: Ref? = null,
    val services: List<String> = emptyList(),
    val assignees: List<String> = emptyList(),
    val progress: Progress = Progress(),
)

@Serializable
data class OrderList(val items: List<OrderSummary> = emptyList(), val counts: Map<String, Int> = emptyMap(), val nextCursor: String? = null, val serverTime: String? = null)

@Serializable
data class PartOutcome(val part: String, val outcome: String, val note: String? = null, val at: String? = null)

/** One job on an order. Status: pending (paused when workedSeconds > 0), working, done, skipped, removed. */
@Serializable
data class OrderItem(
    val id: String,
    val serviceId: String,
    val nameEn: String,
    val nameAr: String? = null,
    val qty: Int = 1,
    val unitPriceFils: Long = 0,
    val lineTotalFils: Long = 0,
    val taxFils: Long = 0,
    val partIds: List<String> = emptyList(),
    val status: String = "pending",
    val paused: Boolean = false,
    val assignee: Ref? = null,
    val workedSeconds: Long = 0,
    val running: Boolean = false,
    val startedAt: String? = null,
    val doneAt: String? = null,
    val note: String? = null,
    val version: Int = 0,
    val outcomes: List<PartOutcome> = emptyList(),
    /** "service", or "stay_time" = the automatic time-at-station line (never edited by hand). */
    val kind: String = "service",
    val stayMinutes: Int? = null,
)

@Serializable
data class OrderEvent(val kind: String, val itemId: String? = null, val at: String, val by: String? = null)

@Serializable
data class OrderPermissions(val cancel: Boolean = false)

@Serializable
data class OrderDetail(
    val id: String,
    val number: String,
    val status: String,
    val problem: String? = null,
    val mileage: Int? = null,
    val subtotalFils: Long = 0,
    val taxFils: Long = 0,
    val totalFils: Long = 0,
    val openedAt: String,
    val startedAt: String? = null,
    val readyAt: String? = null,
    val cancelReason: String? = null,
    val elapsedSeconds: Long = 0,
    val version: Int = 0,
    val branch: Ref? = null,
    val lead: Ref? = null,
    val vehicle: OrderVehicle,
    val customer: Ref? = null,
    val items: List<OrderItem> = emptyList(),
    val progress: Progress = Progress(),
    val canMarkReady: Boolean = false,
    val events: List<OrderEvent> = emptyList(),
    val serverTime: String? = null,
    val permissions: OrderPermissions = OrderPermissions(),
    /** Car in = the plate scan that opened the order; car out = the second scan when it leaves. */
    val carInAt: String? = null,
    val carOutAt: String? = null,
    val stationSeconds: Long? = null,
    val repairSeconds: Long? = null,
    val stay: StayCharge? = null,
)

@Serializable
data class StayCharge(val minutes: Int = 0, val hours: Int = 0, val hourlyFils: Long = 0, val amountFils: Long = 0)

@Serializable
data class CarOutRequest(val scanId: String? = null)

@Serializable
data class ItemInput(val serviceId: String, val qty: Int? = null, val assigneeId: String? = null)

@Serializable
data class OrderCreateRequest(
    val vehicleId: String,
    val items: List<ItemInput>,
    val problem: String? = null,
    val mileage: Int? = null,
    val assigneeId: String? = null,
    val plateScanId: String? = null,
)

@Serializable
data class ItemPatch(val qty: Int? = null, val assigneeId: String? = null, val note: String? = null)

@Serializable
data class DoneRequest(val outcomes: List<PartOutcome> = emptyList(), val note: String? = null)

@Serializable
data class Assignee(val id: String, val name: String, val jobTitle: String? = null, val roles: List<String> = emptyList(), val openJobs: Int = 0, val isMe: Boolean = false)

/* ------------------------------------------------------------------------- server plate read */

@Serializable
data class PlateRecognition(
    val found: Boolean = false,
    val plateKey: String? = null,
    val confidence: Double = 0.0,
    val layout: String? = null,
    val modelVersion: String? = null,
    val ms: Double = 0.0,
    val quota: Quota? = null,
)

/** JPEG bytes -> the "image" part of POST /plates/recognize. */
fun jpegPart(bytes: ByteArray): MultipartBody.Part =
    MultipartBody.Part.createFormData("image", "plate.jpg", bytes.toRequestBody("image/jpeg".toMediaType()))

/* ------------------------------------------------------------- photos + voice notes (orders) */

@Serializable
data class AttachmentStart(val kind: String, val contentType: String, val sizeBytes: Long, val durationMs: Long? = null)

@Serializable
data class AttachmentUpload(val id: String, val uploadUrl: String, val method: String = "PUT", val headers: Map<String, String> = emptyMap())

@Serializable
data class Attachment(
    val id: String,
    val kind: String,
    val contentType: String,
    val sizeBytes: Long = 0,
    val durationMs: Long? = null,
    val status: String = "ready",
    val createdAt: String? = null,
    val by: String? = null,
    /** Signed download URL, valid ~5 minutes. */
    val url: String? = null,
)

@Serializable
data class DeletedResponse(val id: String, val deleted: Boolean = true)

/* ------------------------------------------------------------------ pilot plate photos */

@Serializable
data class AiConsent(
    val plateTraining: Boolean = false, val textVersion: String = "plate-training-v1", val setAt: String? = null,
    /** Donation to Warshtek's anonymised training pool (plates + face crops of workers who agree themselves). */
    val dataDonation: Boolean = false, val donationTextVersion: String = "ai-data-v1", val donationSetAt: String? = null,
)

@Serializable
data class AiConsentRequest(val plateTraining: Boolean, val acceptText: String? = null, val dataDonation: Boolean? = null, val acceptDonationText: String? = null)

/** The worker's OWN choice to donate check-in face crops (only when the station donates). */
@Serializable
data class FaceDataConsent(val granted: Boolean = false, val setAt: String? = null, val textVersion: String = "face-data-v1", val stationDonates: Boolean = false)

@Serializable
data class FaceDataConsentRequest(val granted: Boolean, val acceptText: String? = null)

@Serializable
data class TrainingUpload(val sampleId: String, val uploadUrl: String, val contentType: String = "image/jpeg")
