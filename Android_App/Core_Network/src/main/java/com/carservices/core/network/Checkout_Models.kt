package com.carservices.core.network

import kotlinx.serialization.Serializable

// Phase 5 DTOs: checkout (13, 14), receipt (15), refunds. Money in fils; "cash" | "knet" | "card".

@Serializable
data class PaymentLine(val method: String, val amountFils: Long, val tenderedFils: Long? = null, val reference: String? = null)

@Serializable
data class CheckoutRequest(val expectedTotalFils: Long, val payments: List<PaymentLine>, val sendWhatsapp: Boolean? = null)

@Serializable
data class ReceiptLine(val name: String, val nameAr: String? = null, val qty: Int = 1, val unitFils: Long = 0, val lineFils: Long = 0, val taxFils: Long = 0)

@Serializable
data class ReceiptPayment(val method: String, val amountFils: Long, val tenderedFils: Long? = null, val reference: String? = null, val at: String? = null)

@Serializable
data class ReceiptRefund(val number: String, val method: String, val amountFils: Long, val reason: String, val at: String? = null, val by: String? = null)

@Serializable
data class ReceiptPermissions(val refund: Boolean = false)

@Serializable
data class Receipt(
    val id: String,
    val number: String,
    val issuedAt: String,
    val orderId: String,
    val orderNumber: String,
    val plateKey: String,
    val station: String = "",
    val branch: String = "",
    val customer: String? = null,
    val cashier: String? = null,
    val lines: List<ReceiptLine> = emptyList(),
    val subtotalFils: Long = 0,
    val taxFils: Long = 0,
    val totalFils: Long = 0,
    val changeFils: Long = 0,
    val payments: List<ReceiptPayment> = emptyList(),
    val refunds: List<ReceiptRefund> = emptyList(),
    val refundedFils: Long = 0,
    val refundableFils: Long = 0,
    val whatsappQueued: Boolean = false,
    /** The PDF has been rendered (GET receipts/{id}/pdf gives a 5-minute link). */
    val pdfReady: Boolean = false,
    /** none | sending | sent | failed */
    val whatsappStatus: String = "none",
    val permissions: ReceiptPermissions = ReceiptPermissions(),
)

@Serializable
data class SignedLink(val url: String, val locale: String? = null, val expiresInSeconds: Int = 300)

@Serializable
data class RefundRequest(val amountFils: Long, val method: String, val reason: String, val reference: String? = null)

@Serializable
data class Queued(val queued: Boolean = true)
