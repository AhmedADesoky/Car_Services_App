package com.carservices.feature.station

import android.graphics.Bitmap
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.carservices.core.network.AiConsent
import com.carservices.core.network.AiConsentRequest
import com.carservices.core.network.ApiResult
import com.carservices.core.network.Attachment
import com.carservices.core.network.AttachmentStart
import com.carservices.core.network.CheckoutRequest
import com.carservices.core.network.OrderDetail
import com.carservices.core.network.PaymentLine
import com.carservices.core.network.Receipt
import com.carservices.core.network.RefundRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Uploads to storage with a SIGNED URL. A separate plain client: our API token is never sent to the storage host,
 * and the signed URL itself only allows that one file path (type and 5 MB are enforced by the bucket).
 */
object SignedUploader {
    private val client = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    suspend fun put(url: String, bytes: ByteArray, contentType: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            client.newCall(Request.Builder().url(url).put(bytes.toRequestBody(contentType.toMediaType())).build()).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }

    suspend fun get(url: String): ByteArray? = withContext(Dispatchers.IO) {
        runCatching { client.newCall(Request.Builder().url(url).build()).execute().use { if (it.isSuccessful) it.body?.bytes() else null } }.getOrNull()
    }
}

/** Long side at most [side] px, JPEG quality 85: phone photos become ~300-600 KB (far under the 5 MB limit). */
fun Bitmap.toUploadJpeg(side: Int = 1600): ByteArray {
    val s = side.toFloat() / max(width, height)
    val scaled = if (s < 1f) Bitmap.createScaledBitmap(this, (width * s).roundToInt(), (height * s).roundToInt(), true) else this
    return ByteArrayOutputStream().also { scaled.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
}

/* ========================================================================= photos + voice notes */

data class FilesUi(val items: List<Attachment> = emptyList(), val uploading: Int = 0, val error: UiError? = null)

class AttachmentsViewModel(private val repo: StationRepository, private val orderId: String) : ViewModel() {
    private val _state = MutableStateFlow(FilesUi())
    val state: StateFlow<FilesUi> = _state.asStateFlow()

    init { refresh() }

    fun refresh() = viewModelScope.launch {
        when (val r = repo.call { attachments(orderId) }) {
            is ApiResult.Success -> _state.update { it.copy(items = r.value, error = null) }
            else -> _state.update { it.copy(error = r.error()) }
        }
    }

    fun addPhoto(photo: Bitmap) = viewModelScope.launch {
        val bytes = withContext(Dispatchers.Default) { photo.toUploadJpeg() }
        upload("photo", "image/jpeg", bytes, null)
    }

    fun addVoice(bytes: ByteArray, durationMs: Long) = viewModelScope.launch { upload("voice", "audio/mp4", bytes, durationMs) }

    /** reserve -> PUT to the signed URL -> confirm (the server checks the stored file again). */
    private suspend fun upload(kind: String, type: String, bytes: ByteArray, durationMs: Long?) {
        if (bytes.size > 5 * 1024 * 1024) return _state.update { it.copy(error = UiError("FILE_TOO_LARGE")) }
        _state.update { it.copy(uploading = it.uploading + 1, error = null) }
        val started = repo.call { startAttachment(orderId, AttachmentStart(kind, type, bytes.size.toLong(), durationMs)) }
        val error = when (started) {
            is ApiResult.Success -> {
                if (!SignedUploader.put(started.value.uploadUrl, bytes, type)) UiError("NETWORK")
                else repo.call { confirmAttachment(orderId, started.value.id) }.error()
            }
            else -> started.error()
        }
        _state.update { it.copy(uploading = it.uploading - 1, error = error) }
        refresh()
    }

    fun remove(id: String) = viewModelScope.launch {
        val r = repo.call { removeAttachment(orderId, id) }
        _state.update { it.copy(error = r.error()) }
        refresh()
    }
}

/* ======================================================================== 13 / 14 checkout */

/** 0 = cash, 1 = KNET, 2 = card, 3 = split (cash + KNET). */
data class CheckoutUi(
    val loading: Boolean = true,
    val order: OrderDetail? = null,
    val whatsappAvailable: Boolean = false,
    val sendWhatsapp: Boolean = true,
    val method: Int = 0,
    val tendered: String = "",
    val reference: String = "",
    val splitCash: String = "",
    val busy: Boolean = false,
    val error: UiError? = null,
    val receipt: Receipt? = null,
)

class CheckoutViewModel(private val repo: StationRepository, private val orderId: String) : ViewModel() {
    private val _state = MutableStateFlow(CheckoutUi())
    val state: StateFlow<CheckoutUi> = _state.asStateFlow()
    /** One key for this payment: "Confirm" pressed twice, or retried after a timeout, charges once. */
    private val idempotencyKey = UUID.randomUUID().toString()

    init {
        viewModelScope.launch {
            when (val r = repo.call { order(orderId) }) {
                is ApiResult.Success -> {
                    val customer = r.value.customer?.id?.let { id -> (repo.call { customer(id) } as? ApiResult.Success)?.value }
                    _state.update {
                        it.copy(loading = false, order = r.value, whatsappAvailable = customer?.whatsappOptIn == true && customer.phone != null,
                            tendered = "%.3f".format(r.value.totalFils / 1000.0))
                    }
                }
                else -> _state.update { it.copy(loading = false, error = r.error()) }
            }
        }
    }

    fun edit(change: (CheckoutUi) -> CheckoutUi) = _state.update { change(it).copy(error = null) }

    val total: Long get() = _state.value.order?.totalFils ?: 0

    /** Cash given minus cash due (only for cash / split). */
    fun change(): Long? {
        val s = _state.value
        val cashDue = when (s.method) { 0 -> total; 3 -> parseKwd(s.splitCash) ?: return null; else -> return 0 }
        val given = parseKwd(s.tendered) ?: return null
        return given - cashDue
    }

    fun payments(): List<PaymentLine>? {
        val s = _state.value
        val ref = s.reference.trim().ifBlank { null }
        return when (s.method) {
            0 -> listOf(PaymentLine("cash", total, parseKwd(s.tendered) ?: return null))
            1 -> listOf(PaymentLine("knet", total, reference = ref ?: return null))
            2 -> listOf(PaymentLine("card", total, reference = ref ?: return null))
            else -> {
                val cash = parseKwd(s.splitCash) ?: return null
                if (cash <= 0 || cash >= total) return null
                listOf(PaymentLine("cash", cash, parseKwd(s.tendered) ?: cash), PaymentLine("knet", total - cash, reference = ref ?: return null))
            }
        }
    }

    fun pay() {
        val s = _state.value
        val lines = payments() ?: return _state.update { it.copy(error = UiError("PAYMENT_INCOMPLETE")) }
        if ((change() ?: 0) < 0) return _state.update { it.copy(error = UiError("TENDERED_TOO_LOW")) }
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val body = CheckoutRequest(total, lines, s.whatsappAvailable && s.sendWhatsapp)
            when (val r = repo.call { checkout(orderId, body, idempotencyKey) }) {
                is ApiResult.Success -> _state.update { it.copy(busy = false, receipt = r.value) }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }
}

/** "12.5" / "12.500" / "١٢٫٥" -> fils. */
fun parseKwd(text: String): Long? {
    val t = text.trim().map { c -> if (c in '٠'..'٩') '0' + (c - '٠') else c }.joinToString("").replace('٫', '.').replace(',', '.')
    if (!Regex("^\\d{1,6}(\\.\\d{0,3})?$").matches(t)) return null
    val parts = t.split('.')
    return parts[0].toLong() * 1000 + (parts.getOrNull(1) ?: "").padEnd(3, '0').take(3).toLong()
}

/* ============================================================================ 15 receipt */

data class ReceiptUi(val loading: Boolean = true, val receipt: Receipt? = null, val busy: Boolean = false, val error: UiError? = null, val message: String? = null,
                     val pdfUrl: String? = null)

class ReceiptViewModel(private val repo: StationRepository, private val orderId: String) : ViewModel() {
    private val _state = MutableStateFlow(ReceiptUi())
    val state: StateFlow<ReceiptUi> = _state.asStateFlow()
    private var refundKey = UUID.randomUUID().toString()

    init {
        refresh()
        // the PDF is rendered and WhatsApp sent a few seconds after payment: follow them while the screen is open
        viewModelScope.launch {
            repeat(15) {
                kotlinx.coroutines.delay(3000)
                val r = _state.value.receipt
                if (r != null && r.pdfReady && r.whatsappStatus != "sending") return@launch
                refresh().join()
            }
        }
    }

    fun show(receipt: Receipt) = _state.update { it.copy(loading = false, receipt = receipt) }

    /** A fresh 5-minute link (opened right away in the phone's PDF viewer). */
    fun openPdf() = viewModelScope.launch {
        val receipt = _state.value.receipt ?: return@launch
        when (val r = repo.call { receiptPdf(receipt.id) }) {
            is ApiResult.Success -> _state.update { it.copy(pdfUrl = r.value.url, error = null) }
            else -> _state.update { it.copy(error = r.error()) }
        }
    }

    fun pdfOpened() = _state.update { it.copy(pdfUrl = null) }

    fun refresh() = viewModelScope.launch {
        when (val r = repo.call { orderReceipt(orderId) }) {
            is ApiResult.Success -> _state.update { it.copy(loading = false, receipt = r.value) }
            else -> _state.update { it.copy(loading = false, error = r.error()) }
        }
    }

    fun refund(amount: String, method: String, reason: String, reference: String) {
        val receipt = _state.value.receipt ?: return
        val fils = parseKwd(amount) ?: return _state.update { it.copy(error = UiError("PRICE_INVALID")) }
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val body = RefundRequest(fils, method, reason.trim(), reference.trim().ifBlank { null })
            when (val r = repo.call { refund(receipt.id, body, refundKey) }) {
                is ApiResult.Success -> { refundKey = UUID.randomUUID().toString(); _state.update { it.copy(busy = false, receipt = r.value, message = "REFUNDED") } }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    fun resend() = viewModelScope.launch {
        val receipt = _state.value.receipt ?: return@launch
        val r = repo.call { resendReceipt(receipt.id) }
        _state.update { it.copy(error = r.error(), message = if (r is ApiResult.Success) "RESENT" else null) }
    }
}

/* ============================================================================ S8 station AI */

data class AiUi(
    val loading: Boolean = true, val consent: AiConsent = AiConsent(), val busy: Boolean = false, val error: UiError? = null,
    val ai: com.carservices.core.network.StationAi? = null,      // phase 9: the station's own plate model (owner only)
)

class AiViewModel(private val repo: StationRepository, private val owner: Boolean = true) : ViewModel() {
    private val _state = MutableStateFlow(AiUi())
    val state: StateFlow<AiUi> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            when (val r = repo.call { aiConsent() }) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, consent = r.value) }
                else -> _state.update { it.copy(loading = false, error = r.error()) }
            }
            if (owner) refresh()
        }
    }

    suspend fun refresh() {
        (repo.call { stationAi() } as? ApiResult.Success)?.value?.let { v -> _state.update { it.copy(ai = v) } }
    }

    fun set(on: Boolean) {
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val body = AiConsentRequest(on, if (on) _state.value.consent.textVersion else null)
            when (val r = repo.call { setAiConsent(body) }) {
                is ApiResult.Success -> { _state.update { it.copy(busy = false, consent = r.value) }; if (owner) refresh() }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    /** Owner switch: donate to Warshtek's anonymised training pool. Off deletes what was not used yet. */
    fun setDonation(on: Boolean) {
        val c = _state.value.consent
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val body = AiConsentRequest(c.plateTraining, dataDonation = on, acceptDonationText = if (on) c.donationTextVersion else null)
            when (val r = repo.call { setAiConsent(body) }) {
                is ApiResult.Success -> _state.update { it.copy(busy = false, consent = r.value) }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    /** Request training, cancel, use a model, set it aside, go back: every answer is the fresh S8 state. */
    fun act(block: suspend com.carservices.core.network.Car_Services_Api.() -> com.carservices.core.network.StationAi) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            when (val r = repo.call(block)) {
                is ApiResult.Success -> _state.update { it.copy(busy = false, ai = r.value) }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }
}
