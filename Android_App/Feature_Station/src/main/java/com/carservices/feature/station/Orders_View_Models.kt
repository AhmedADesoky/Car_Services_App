package com.carservices.feature.station

import android.graphics.Bitmap
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.carservices.core.network.ApiResult
import com.carservices.core.network.Assignee
import com.carservices.core.network.DoneRequest
import com.carservices.core.network.ItemInput
import com.carservices.core.network.OrderCreateRequest
import com.carservices.core.network.OrderDetail
import com.carservices.core.network.OrderSummary
import com.carservices.core.network.PartOutcome
import com.carservices.core.network.PlateScanRequest
import com.carservices.core.network.PlateScanResult
import com.carservices.core.network.ReasonRequest
import com.carservices.core.network.ServiceItem
import com.carservices.core.network.Vehicle
import com.carservices.core.network.jpegPart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.roundToInt

/* ============================================================================= 07 camera scan */

/** "device" = read on the phone, "server" = Inference Service. */
data class PlateCandidate(val code: String, val number: String, val source: String, val predicted: String?, val confidence: Double?, val modelVersion: String?)

data class ScanUi(
    val hasModel: Boolean = false,
    val reading: Boolean = false,          // a server read is in flight
    val candidate: PlateCandidate? = null, // what to confirm
    val hint: String? = null,              // "hold steady", "type it"
    val confirming: Boolean = false,
    val error: UiError? = null,
    val result: PlateScanResult? = null,   // after confirm: where to go
    val lastMs: Long? = null,
)

/**
 * Screen 07: camera frames are read ON THE PHONE; a read is accepted when it is confident (>= 0.85) twice in a row.
 * After 3 s without a confident read (or when the phone has no model) ONE frame goes to the server reader. The worker
 * always confirms (or corrects) the plate; the confirmation is logged with what the AI read.
 */
class ScanViewModel(private val repo: StationRepository, private val model: PlateModel?) : ViewModel() {
    private val _state = MutableStateFlow(ScanUi(hasModel = model != null))
    val state: StateFlow<ScanUi> = _state.asStateFlow()
    private val busy = AtomicBoolean(false)
    private var lastKey: String? = null
    private var startedAt = System.currentTimeMillis()
    private var serverTries = 0
    @Volatile private var latest: Bitmap? = null
    /** The frame / photo the candidate was read from (uploaded for training only with the station's consent). */
    @Volatile private var candidateFrame: Bitmap? = null

    /** Camera analyzer thread. Returns quickly when a read is already running or a plate is waiting for confirmation. */
    fun onFrame(frame: Bitmap) {
        val s = _state.value
        if (s.candidate != null || s.reading || s.confirming || !busy.compareAndSet(false, true)) return
        try {
            latest = frame
            val read = model?.read(frame)
            if (read != null) _state.update { it.copy(lastMs = read.ms) }
            if (read != null && read.plateKey.isNotEmpty() && read.confidence >= PlateModel.CONFIDENT) {
                if (read.plateKey == lastKey) { accept(read.plateKey, "device", read.confidence, model?.version, frame); return }
                lastKey = read.plateKey
            } else lastKey = null
            val waited = System.currentTimeMillis() - startedAt
            if (serverTries < 2 && waited > (if (model == null) 1200L else 3000L)) sendToServer(frame)
            else if (serverTries >= 2 && waited > 9000) _state.update { it.copy(hint = "TYPE_IT") }
        } finally { busy.set(false) }
    }

    /** "Read this photo" (gallery pick or the shutter button): phone first, server if not sure. */
    fun readPhoto(photo: Bitmap) = viewModelScope.launch {
        _state.update { it.copy(reading = true, error = null, candidate = null) }
        val read = withContext(Dispatchers.Default) { model?.read(photo) }
        if (read != null && read.plateKey.isNotEmpty() && read.confidence >= PlateModel.CONFIDENT) {
            _state.update { it.copy(reading = false, lastMs = read.ms) }
            accept(read.plateKey, "device", read.confidence, model?.version, photo)
        } else {
            _state.update { it.copy(reading = false) }
            sendToServer(photo, force = true)
        }
    }

    fun shutter() { latest?.let { readPhoto(it) } }

    private fun sendToServer(frame: Bitmap, force: Boolean = false) {
        if (!force) serverTries++
        _state.update { it.copy(reading = true, error = null) }
        viewModelScope.launch {
            val jpeg = withContext(Dispatchers.Default) { toJpeg(frame) }
            when (val r = repo.call { recognizePlate(jpegPart(jpeg)) }) {
                is ApiResult.Success -> {
                    val key = r.value.plateKey
                    _state.update { it.copy(reading = false) }
                    if (r.value.found && key != null) accept(key, "server", r.value.confidence, r.value.modelVersion, frame)
                    else _state.update { it.copy(hint = "NO_PLATE") }
                }
                else -> _state.update { it.copy(reading = false, error = r.error(), hint = "TYPE_IT") }
            }
            startedAt = System.currentTimeMillis()
        }
    }

    private fun accept(key: String, source: String, confidence: Double, version: String?, frame: Bitmap?) {
        candidateFrame = frame
        val (code, number) = key.split('-').let { it[0] to it.getOrElse(1) { "" } }
        _state.update { it.copy(candidate = PlateCandidate(code, number, source, key, confidence, version), hint = null) }
    }

    /** Back to scanning (wrong car in the frame). */
    fun rescan() { lastKey = null; serverTries = 0; startedAt = System.currentTimeMillis(); _state.update { it.copy(candidate = null, hint = null, error = null) } }

    /** The worker confirms (maybe corrected) the plate: logged with what the AI read. */
    fun confirm(code: String, number: String) {
        val c = _state.value.candidate ?: return
        val key = plateKeyOf(code, number) ?: return _state.update { it.copy(error = UiError("PLATE_INVALID")) }
        _state.update { it.copy(confirming = true, error = null) }
        viewModelScope.launch {
            val frame = candidateFrame
            when (val r = repo.call { plateScan(PlateScanRequest(key, c.source, c.predicted, c.confidence, c.modelVersion, hasPhoto = frame != null)) }) {
                is ApiResult.Success -> {
                    _state.update { it.copy(confirming = false, result = r.value) }
                    // pilot capture: only when the owner switched the consent on (the server then offers a one-path upload)
                    val upload = r.value.trainingUpload
                    if (upload != null && frame != null) launch(Dispatchers.IO) { SignedUploader.put(upload.uploadUrl, frame.toUploadJpeg(1600), upload.contentType) }
                }
                else -> _state.update { it.copy(confirming = false, error = r.error()) }
            }
        }
    }

    fun consumed() { _state.update { it.copy(result = null, candidate = null) }; rescan() }

    private fun toJpeg(frame: Bitmap): ByteArray {
        // at most 1600 px on the long side: enough for the plate, well under the 5 MB limit
        val s = 1600f / max(frame.width, frame.height)
        val scaled = if (s < 1f) Bitmap.createScaledBitmap(frame, (frame.width * s).roundToInt(), (frame.height * s).roundToInt(), true) else frame
        return ByteArrayOutputStream().also { scaled.compress(Bitmap.CompressFormat.JPEG, 88, it) }.toByteArray()
    }
}

/* ======================================================================= 11 new order (repairs) */

data class NewOrderUi(
    val loading: Boolean = true,
    val vehicle: Vehicle? = null,
    val services: List<ServiceItem> = emptyList(),
    val assignees: List<Assignee> = emptyList(),
    val picked: List<String> = emptyList(),
    val assignee: Assignee? = null,
    val problem: String = "",
    val mileage: String = "",
    val query: String = "",
    val busy: Boolean = false,
    val error: UiError? = null,
    val created: OrderDetail? = null,
    /** The car already has an order: open it instead. */
    val existingOrderId: String? = null,
)

class NewOrderViewModel(private val repo: StationRepository, private val vehicleId: String, private val plateScanId: String?) : ViewModel() {
    private val _state = MutableStateFlow(NewOrderUi())
    val state: StateFlow<NewOrderUi> = _state.asStateFlow()
    private val idempotencyKey = UUID.randomUUID().toString()   // one key per screen: double taps / retries = one order

    init {
        viewModelScope.launch {
            val v = repo.call { vehicle(vehicleId) }
            val s = repo.call { services() }
            val a = repo.call { assignees() }
            val people = (a as? ApiResult.Success)?.value.orEmpty()
            _state.update {
                it.copy(loading = false, vehicle = (v as? ApiResult.Success)?.value, services = (s as? ApiResult.Success)?.value.orEmpty().filter { x -> x.priceFils != null },
                    assignees = people, assignee = people.firstOrNull { p -> p.isMe } ?: people.firstOrNull(),
                    mileage = (v as? ApiResult.Success)?.value?.mileage?.toString() ?: "", error = v.error() ?: s.error())
            }
        }
    }

    fun toggle(serviceId: String) = _state.update { s -> s.copy(picked = if (serviceId in s.picked) s.picked - serviceId else s.picked + serviceId) }
    fun setAssignee(a: Assignee) = _state.update { it.copy(assignee = a) }
    fun setProblem(t: String) = _state.update { it.copy(problem = t.take(2000)) }
    fun setMileage(t: String) = _state.update { it.copy(mileage = t.filter(Char::isDigit).take(7)) }
    fun search(q: String) = _state.update { it.copy(query = q) }

    fun create() {
        val s = _state.value
        if (s.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val body = OrderCreateRequest(vehicleId, s.picked.map { ItemInput(it) }, s.problem.trim().ifBlank { null }, s.mileage.toIntOrNull(), s.assignee?.id, plateScanId)
            when (val r = repo.call { createOrder(body, idempotencyKey) }) {
                is ApiResult.Success -> _state.update { it.copy(busy = false, created = r.value) }
                is ApiResult.Failure -> _state.update {
                    it.copy(busy = false, error = r.error(), existingOrderId = if (r.problem.code == "ORDER_ALREADY_OPEN") r.problem.firstError("orderId") else null)
                }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }
}

/* ===================================================================== 12 order in progress */

data class OrderUi(
    val loading: Boolean = true,
    val order: OrderDetail? = null,
    /** phone clock - server clock, so the timers tick from the server's numbers. */
    val clockSkewMs: Long = 0,
    val loadedAt: Long = System.currentTimeMillis(),
    val busy: String? = null,             // id of the item (or "order") being changed
    val error: UiError? = null,
    val doneFor: String? = null,          // item whose "what was done" panel is open
    val adding: Boolean = false,
    val services: List<ServiceItem> = emptyList(),
)

class OrderViewModel(private val repo: StationRepository, private val orderId: String) : ViewModel() {
    private val _state = MutableStateFlow(OrderUi())
    val state: StateFlow<OrderUi> = _state.asStateFlow()

    init {
        refresh()
        // other phones change the same order: refresh every 20 s while the screen is open
        viewModelScope.launch { while (isActive) { delay(20_000); if (_state.value.busy == null) refresh() } }
    }

    fun refresh() = viewModelScope.launch {
        when (val r = repo.call { order(orderId) }) {
            is ApiResult.Success -> apply(r.value)
            else -> _state.update { it.copy(loading = false, error = r.error()) }
        }
    }

    private fun apply(o: OrderDetail) {
        val server = o.serverTime?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
        _state.update { it.copy(loading = false, order = o, busy = null, loadedAt = System.currentTimeMillis(), clockSkewMs = server?.let { s -> System.currentTimeMillis() - s } ?: 0) }
    }

    private fun act(busyId: String, offline: (() -> Unit)? = null, block: suspend com.carservices.core.network.Car_Services_Api.() -> OrderDetail) {
        if (_state.value.busy != null) return
        _state.update { it.copy(busy = busyId, error = null) }
        viewModelScope.launch {
            val r = repo.call(block)
            when {
                r is ApiResult.Success -> { apply(r.value); _state.update { it.copy(doneFor = null, adding = false) } }
                r is ApiResult.NetworkError && offline != null -> { offline(); _state.update { it.copy(busy = null, doneFor = null, error = UiError("QUEUED")) } }
                else -> { _state.update { it.copy(busy = null, error = r.error()) }; if (r is ApiResult.Failure && r.problem.status in listOf(409, 412)) refresh() }
            }
        }
    }

    /**
     * Job steps work without internet: the step is kept on the phone (OfflineQueue) with its own Idempotency-Key,
     * shown at once, and sent when the connection is back. Everything else on the order needs the server.
     */
    private fun step(itemId: String, kind: String, reason: String? = null, done: DoneRequest? = null) {
        val key = java.util.UUID.randomUUID().toString()
        val item = _state.value.order?.items?.firstOrNull { it.id == itemId }
        act(itemId, offline = {
            OfflineQueue.current()?.add(kind, orderId, itemId, "${item?.nameEn ?: ""} · $kind", reason, done)
            _state.update { st ->
                st.copy(order = st.order?.copy(items = st.order.items.map {
                    if (it.id != itemId) it else when (kind) {
                        "start" -> it.copy(status = "working", running = true, paused = false)
                        "pause" -> it.copy(status = "pending", running = false, paused = true)
                        "done" -> it.copy(status = "done", running = false)
                        else -> it.copy(status = "skipped", running = false)
                    }
                }))
            }
        }) {
            when (kind) {
                "start" -> startItem(orderId, itemId, key)
                "pause" -> pauseItem(orderId, itemId, key)
                "done" -> doneItem(orderId, itemId, done ?: DoneRequest(), key)
                else -> skipItem(orderId, itemId, ReasonRequest(reason ?: "-"), key)
            }
        }
    }

    fun start() = act("order") { startOrder(orderId) }
    fun ready() = act("order") { readyOrder(orderId) }
    /** Second plate scan / "car leaving": records car out (the server marks the order ready first if every job is done). */
    fun carOut(scanId: String?) = act("order") { carOut(orderId, com.carservices.core.network.CarOutRequest(scanId)) }
    fun reopen() = act("order") { reopenOrder(orderId) }
    fun cancel(reason: String) = act("order") { cancelOrder(orderId, ReasonRequest(reason)) }
    fun startItem(id: String) = step(id, "start")
    fun pauseItem(id: String) = step(id, "pause")
    fun skipItem(id: String, reason: String) = step(id, "skip", reason = reason)
    fun removeItem(id: String) = act(id) { removeOrderItem(orderId, id) }
    fun doneItem(id: String, outcomes: List<PartOutcome>, note: String?) = step(id, "done", done = DoneRequest(outcomes, note))
    fun openDone(id: String?) = _state.update { it.copy(doneFor = id) }

    fun openAdd(open: Boolean) {
        _state.update { it.copy(adding = open) }
        if (open && _state.value.services.isEmpty()) viewModelScope.launch {
            val r = repo.call { services() }
            if (r is ApiResult.Success) _state.update { it.copy(services = r.value.filter { s -> s.priceFils != null }) }
        }
    }

    private var addKey = UUID.randomUUID().toString()
    fun addService(serviceId: String) { val k = addKey; act("add") { addOrderItem(orderId, ItemInput(serviceId), k) }; addKey = UUID.randomUUID().toString() }
}

/* =========================================================================== Orders tab + home */

data class OrdersUi(val loading: Boolean = true, val items: List<OrderSummary> = emptyList(), val counts: Map<String, Int> = emptyMap(), val error: UiError? = null, val loadedAt: Long = 0)

/** filter: "active" (all active), "in_progress", "ready", "open", "today" (every order today incl. paid / cancelled). */
class OrdersViewModel(private val repo: StationRepository, private val mine: Boolean) : ViewModel() {
    private val _state = MutableStateFlow(OrdersUi())
    val state: StateFlow<OrdersUi> = _state.asStateFlow()
    var filter = "active"; private set
    private var job: Job? = null

    init { load(); viewModelScope.launch { while (isActive) { delay(30_000); load() } } }

    fun setFilter(f: String) { filter = f; load() }

    fun load() {
        job?.cancel()
        job = viewModelScope.launch {
            val f = filter
            val r = repo.call {
                when (f) {
                    "today" -> orders(scope = "today", mine = if (mine) true else null)
                    "active" -> orders(scope = "active", mine = if (mine) true else null)
                    else -> orders(scope = "active", status = f, mine = if (mine) true else null)
                }
            }
            when (r) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, items = r.value.items, counts = if (f == "active" || f == "today") r.value.counts else it.counts, error = null, loadedAt = System.currentTimeMillis()) }
                else -> _state.update { it.copy(loading = false, error = r.error()) }
            }
        }
    }
}
