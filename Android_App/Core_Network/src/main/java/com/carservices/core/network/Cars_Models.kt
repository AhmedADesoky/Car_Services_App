package com.carservices.core.network

import kotlinx.serialization.Serializable

// Phase 3 DTOs: services + prices (20), customers (Cars tab, 22), vehicles (08, 09, 10, 22), plate scan log (07).
// Money is always in fils (1 KWD = 1000 fils) as Long; shown with 3 decimals.

@Serializable
data class Ref(val id: String, val name: String? = null)

/* ------------------------------------------------------------------------------- services */

@Serializable
data class ServiceItem(
    val id: String,
    val code: String,
    val nameEn: String,
    val nameAr: String? = null,
    val description: String? = null,
    val category: Ref? = null,
    val durationMin: Int = 30,
    val taxCode: String = "standard",
    val partIds: List<String> = emptyList(),
    val retired: Boolean = false,
    val version: Int = 0,
    /** Price for the asked branch (branch price wins), null = no price yet. */
    val priceFils: Long? = null,
    val generalPriceFils: Long? = null,
    val branchPriceFils: Long? = null,
    val priceSince: String? = null,
)

@Serializable
data class ServiceCreateRequest(
    val nameEn: String,
    val nameAr: String? = null,
    val durationMin: Int? = null,
    val priceFils: Long? = null,
    val partIds: List<String>? = null,
)

@Serializable
data class PriceRequest(val priceFils: Long, val branchId: String? = null, val effectiveFrom: String? = null)

@Serializable
data class PriceEntry(val id: String, val branchId: String? = null, val branchName: String? = null, val priceFils: Long, val effectiveFrom: String, val effectiveTo: String? = null)

/* ------------------------------------------------------------------------------ customers */

@Serializable
data class CustomerInput(val name: String, val phone: String? = null, val preferredLocale: String? = null, val whatsappOptIn: Boolean? = null)

@Serializable
data class CustomerSummary(
    val id: String,
    val name: String,
    val phone: String? = null,
    val preferredLocale: String = "ar",
    val whatsappOptIn: Boolean = false,
    val vehicles: Int = 0,
    val version: Int = 0,
    val createdAt: String? = null,
    /** Up to 3 plate keys "CODE-NUMBER" (search results only). */
    val plates: List<String> = emptyList(),
)

@Serializable
data class CustomerSearch(val mode: String = "recent", val items: List<CustomerSummary> = emptyList())

@Serializable
data class CustomerStats(val visits: Int = 0, val totalSpendFils: Long = 0, val lastVisitAt: String? = null, val favouriteService: String? = null)

@Serializable
data class CustomerDetail(
    val id: String,
    val name: String,
    val phone: String? = null,
    val preferredLocale: String = "ar",
    val whatsappOptIn: Boolean = false,
    val notes: String? = null,
    val anonymized: Boolean = false,
    val version: Int = 0,
    val createdAt: String? = null,
    val vehicles: List<Vehicle> = emptyList(),
    val stats: CustomerStats = CustomerStats(),
)

@Serializable
data class ConsentRequest(val whatsappOptIn: Boolean)

/* ------------------------------------------------------------------------------- vehicles */

@Serializable
data class Owner(val customerId: String, val name: String, val from: String? = null, val to: String? = null)

@Serializable
data class Vehicle(
    val id: String,
    val plateKey: String,
    val plateCode: String,
    val plateNumber: String,
    val plateType: String = "private",
    val make: String? = null,
    val model: String? = null,
    val year: Int? = null,
    val color: String? = null,
    val bodyType: String? = null,
    val vin: String? = null,
    val mileage: Int? = null,
    val notes: String? = null,
    val version: Int = 0,
    val createdAt: String? = null,
    val customer: Ref? = null,
    val owners: List<Owner> = emptyList(),
) {
    val title: String get() = listOfNotNull(make, model, year?.toString()).joinToString(" ").ifBlank { plateKey }
}

@Serializable
data class VehicleCreateRequest(
    val plate: String,
    val make: String? = null,
    val model: String? = null,
    val year: Int? = null,
    val color: String? = null,
    val bodyType: String? = null,
    val mileage: Int? = null,
    val customerId: String? = null,
    val newCustomer: CustomerInput? = null,
)

/** One visit on the car history (10). Filled from orders. */
@Serializable
data class Visit(
    val orderId: String,
    val number: String,
    val status: String,
    val openedAt: String,
    val closedAt: String? = null,
    val totalFils: Long = 0,
    val mileage: Int? = null,
    val services: List<String> = emptyList(),
    val workers: List<String> = emptyList(),
    val followUps: List<String> = emptyList(),
)

@Serializable
data class VehicleHistory(val items: List<Visit> = emptyList(), val hasPendingFollowUp: Boolean = false)

@Serializable
data class PartEvent(val at: String, val outcome: String, val service: String? = null, val note: String? = null, val worker: String? = null, val orderNumber: String? = null)

/** One part of the 2D car map (22). part = fb, hood, eng, roof, dfl, drl, dfr, drr, trunk, rb, wfl, wfr, wrl, wrr. */
@Serializable
data class PartStatus(val part: String, val lastOutcome: String? = null, val lastAt: String? = null, val history: List<PartEvent> = emptyList())

@Serializable
data class PartsMap(val parts: List<PartStatus> = emptyList())

/* ---------------------------------------------------------------------------- plate scans */

@Serializable
data class PlateScanRequest(
    val finalText: String,
    /** "device" (AI on the phone), "server" (Inference Service) or "manual" (typed). */
    val ranOn: String,
    val predictedText: String? = null,
    val confidence: Double? = null,
    val modelVersion: String? = null,
    val branchId: String? = null,
    /** The phone holds the photo: with the station's consent the server offers a training upload. */
    val hasPhoto: Boolean? = null,
)

@Serializable
data class Quota(val used: Int = 0, val limit: Int? = null)

@Serializable
data class OpenOrderRef(val id: String, val number: String, val status: String)

@Serializable
data class PlateScanResult(
    val scanId: String? = null,
    val plateKey: String,
    val wasCorrected: Boolean = false,
    val vehicle: Vehicle? = null,
    /** The car already has an active order: continue it instead of opening a second one. */
    val openOrder: OpenOrderRef? = null,
    val quota: Quota? = null,
    val trainingUpload: TrainingUpload? = null,
)
