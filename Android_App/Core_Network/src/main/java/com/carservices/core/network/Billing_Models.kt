package com.carservices.core.network

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/* --------------------------------------------------------------- subscription: choose a plan, pay, invoices */

@Serializable
data class BillingPlan(
    val code: String, val name: String, val nameAr: String? = null, val taglineEn: String? = null, val taglineAr: String? = null,
    val priceMonthlyFils: Long = 0, val limits: JsonElement? = null, val includedFeatures: List<String> = emptyList(),
)

@Serializable
data class BillingFeature(
    val code: String, val nameEn: String, val nameAr: String, val descriptionEn: String = "", val descriptionAr: String = "",
    val priceMonthlyFils: Long = 0, val needsLimit: String? = null,
)

@Serializable
data class BillingCurrent(
    val planCode: String, val features: List<String> = emptyList(), val status: String = "active",
    val trial: SubscriptionPeriod? = null, val paid: SubscriptionPeriod? = null,
)

@Serializable
data class BillingPayment(val provider: String = "test", val practice: Boolean = false, val methods: List<String> = emptyList())

@Serializable
data class InvoiceLine(val code: String, val nameEn: String, val nameAr: String, val amountFils: Long)

@Serializable
data class InvoicePaymentInfo(val id: String, val status: String, val method: String? = null, val cardBrand: String? = null, val last4: String? = null, val at: String? = null)

@Serializable
data class Invoice(
    val id: String, val number: String, val kind: String, val planCode: String, val features: List<String> = emptyList(),
    val lines: List<InvoiceLine> = emptyList(), val amountFils: Long, val currency: String = "KWD",
    val periodStart: String, val periodEnd: String, val status: String, val dueAt: String? = null, val createdAt: String,
    val paidAt: String? = null, val paidMethod: String? = null, val payments: List<InvoicePaymentInfo> = emptyList(),
)

@Serializable
data class InvoiceList(val items: List<Invoice> = emptyList())

@Serializable
data class BillingOverview(
    val current: BillingCurrent, val plans: List<BillingPlan> = emptyList(), val features: List<BillingFeature> = emptyList(),
    val openInvoices: List<Invoice> = emptyList(), val payment: BillingPayment = BillingPayment(), val currency: String = "KWD",
)

@Serializable
data class CheckoutPlanRequest(val planCode: String, val features: List<String>)

/** switched = the Free plan was applied at once; otherwise open paymentUrl in the browser (the gateway's own page). */
@Serializable
data class CheckoutPlanResult(
    val switched: Boolean = false, val planCode: String? = null, val invoiceId: String? = null, val number: String? = null,
    val amountFils: Long = 0, val paymentToken: String? = null, val paymentUrl: String? = null,
)

@Serializable
data class PaymentCheckRequest(val token: String)

/** status: "paid" | "pending" | "failed" */
@Serializable
data class PaymentCheckResult(val status: String, val invoiceId: String? = null, val number: String? = null)
