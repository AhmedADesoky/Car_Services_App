package com.carservices.feature.station

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.carservices.core.network.ApiResult
import com.carservices.core.network.Branch
import com.carservices.core.network.BranchCreateRequest
import com.carservices.core.network.DeactivateRequest
import com.carservices.core.network.FaceConsent
import com.carservices.core.network.FaceFramesMeta
import com.carservices.core.network.FaceEnrolRequest
import com.carservices.core.network.FaceStatus
import com.carservices.core.network.Geofence
import com.carservices.core.network.MyProfilePatch
import com.carservices.core.network.ReasonRequest
import com.carservices.core.network.SeatUsage
import com.carservices.core.network.SetupState
import com.carservices.core.network.Shift
import com.carservices.core.network.StationProfile
import com.carservices.core.network.TaxSettings
import com.carservices.core.network.WorkerCreateRequest
import com.carservices.core.network.WorkerCreated
import com.carservices.core.network.AccountLinkSent
import com.carservices.core.network.LinkRequest
import com.carservices.core.network.WorkerDetail
import com.carservices.core.network.WorkerDevice
import com.carservices.core.network.WorkerPatchRequest
import com.carservices.core.network.WorkerSummary
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

/* ================================================================================== W1 list */

data class WorkersUi(
    val loading: Boolean = true,
    val items: List<WorkerSummary> = emptyList(),
    val seats: SeatUsage = SeatUsage(),
    val nextCursor: String? = null,
    val query: String = "",
    val status: String? = null,
    val error: UiError? = null,
)

class WorkersViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(WorkersUi())
    val state: StateFlow<WorkersUi> = _state.asStateFlow()
    private var searchJob: Job? = null

    init { refresh() }

    fun refresh() = load(reset = true)

    /** Typing searches after a short pause, so the server is not called on every letter. */
    fun search(query: String) {
        _state.update { it.copy(query = query) }
        searchJob?.cancel()
        searchJob = viewModelScope.launch { delay(350); load(reset = true) }
    }

    fun filter(status: String?) { _state.update { it.copy(status = status) }; load(reset = true) }

    fun loadMore() { if (_state.value.nextCursor != null && !_state.value.loading) load(reset = false) }

    private fun load(reset: Boolean) = viewModelScope.launch {
        val s = _state.value
        _state.update { it.copy(loading = true, error = null) }
        val result = repo.call { workers(q = s.query.ifBlank { null }, status = s.status, cursor = if (reset) null else s.nextCursor) }
        when (result) {
            is ApiResult.Success -> _state.update {
                it.copy(loading = false, items = if (reset) result.value.items else it.items + result.value.items,
                    nextCursor = result.value.nextCursor, seats = result.value.seats)
            }
            else -> _state.update { it.copy(loading = false, error = result.error()) }
        }
    }
}

/* ============================================================================ W2 add worker */

data class AddWorkerForm(
    val fullNameEn: String = "",
    val fullNameAr: String = "",
    val phone: String = "+965",
    val nationalId: String = "",
    val jobTitle: String = "",
    val employmentType: String = "full_time",
    val branchId: String? = null,
    val role: String = "worker",
    val username: String = "",
    val email: String = "",
    val inviteBy: String = "sms",
    val shiftStart: String = "08:00",
    val shiftEnd: String = "16:00",
    val workDays: Set<Int> = setOf(0, 1, 2, 3, 4, 6),   // Sun-Thu + Sat; Friday off
)

data class AddWorkerUi(
    val form: AddWorkerForm = AddWorkerForm(),
    val branches: List<Branch> = emptyList(),
    val busy: Boolean = false,
    val error: UiError? = null,
    val created: WorkerCreated? = null,
)

class AddWorkerViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(AddWorkerUi())
    val state: StateFlow<AddWorkerUi> = _state.asStateFlow()
    /** One key per "Send invite": a retry after a timeout re-sends the SAME key, so the worker is never added twice. */
    private var idempotencyKey = UUID.randomUUID().toString()

    init {
        viewModelScope.launch {
            val r = repo.call { branches() }
            if (r is ApiResult.Success) {
                val active = r.value.items.filter { it.isActive }
                _state.update { s -> s.copy(branches = active, form = s.form.copy(branchId = s.form.branchId ?: active.firstOrNull()?.id)) }
            } else _state.update { it.copy(error = r.error()) }
        }
    }

    fun edit(change: (AddWorkerForm) -> AddWorkerForm) {
        _state.update { it.copy(form = change(it.form), error = null) }
        idempotencyKey = UUID.randomUUID().toString()   // a different request deserves a new key
    }

    fun suggestUsername() = viewModelScope.launch {
        val name = _state.value.form.fullNameEn
        if (name.isBlank() || _state.value.form.username.isNotBlank()) return@launch
        val r = repo.call { suggestUsername(name) }
        if (r is ApiResult.Success) _state.update { it.copy(form = it.form.copy(username = r.value.username)) }
    }

    fun submit() = viewModelScope.launch {
        val f = _state.value.form
        val branch = f.branchId ?: return@launch
        _state.update { it.copy(busy = true, error = null) }
        val body = WorkerCreateRequest(
            fullNameEn = f.fullNameEn.trim(), fullNameAr = f.fullNameAr.trim().ifBlank { null }, phone = f.phone.replace(" ", ""),
            nationalId = f.nationalId.trim().ifBlank { null }, jobTitle = f.jobTitle.trim().ifBlank { null }, employmentType = f.employmentType,
            branchIds = listOf(branch), primaryBranchId = branch, role = f.role, username = f.username.trim().ifBlank { null },
            schedule = f.workDays.sorted().map { Shift(it, f.shiftStart, f.shiftEnd) },
            email = f.email.trim().ifBlank { null }, inviteBy = f.inviteBy,
        )
        val r = repo.call { createWorker(body, idempotencyKey) }
        _state.update { it.copy(busy = false, created = (r as? ApiResult.Success)?.value, error = r.error()) }
    }
}

/* ====================================================== W3 / W4 / W5 / W6 one worker */

data class WorkerUi(
    val loading: Boolean = true,
    val worker: WorkerDetail? = null,
    val devices: List<WorkerDevice> = emptyList(),
    val face: FaceStatus? = null,
    val busy: Boolean = false,
    val error: UiError? = null,
    val linkSent: AccountLinkSent? = null,
    val done: Boolean = false,
)

class WorkerViewModel(private val repo: StationRepository, private val workerId: String) : ViewModel() {
    private val _state = MutableStateFlow(WorkerUi())
    val state: StateFlow<WorkerUi> = _state.asStateFlow()

    init { load() }

    fun load() = viewModelScope.launch {
        _state.update { it.copy(loading = true, error = null) }
        val w = repo.call { worker(workerId) }
        val d = repo.call { workerDevices(workerId) }
        val f = repo.call { faceStatus(workerId) }
        _state.update {
            it.copy(loading = false, worker = (w as? ApiResult.Success)?.value, devices = (d as? ApiResult.Success)?.value.orEmpty(),
                face = (f as? ApiResult.Success)?.value, error = w.error())
        }
    }

    fun saveJob(jobTitle: String) = act { worker(workerId).let { updateWorker(workerId, WorkerPatchRequest(jobTitle = jobTitle), it.version.toString()) } }
    fun suspend(reason: String) = act { suspendWorker(workerId, ReasonRequest(reason)) }
    fun reactivate() = act { reactivateWorker(workerId) }

    /** Sends the person a one-time link (SMS or email) to choose a new password; nobody else sees it. */
    fun sendPasswordLink(by: String) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call { resetWorkerPassword(workerId, LinkRequest(by)) }
        _state.update { it.copy(busy = false, linkSent = (r as? ApiResult.Success)?.value, error = r.error()) }
        load()
    }

    fun dismissLink() = _state.update { it.copy(linkSent = null) }

    fun signOutDevice(deviceId: String) = viewModelScope.launch {
        val r = repo.call { signOutWorkerDevice(workerId, deviceId) }
        _state.update { it.copy(error = r.error()) }
        load()
    }

    fun deactivate(endDate: String, reason: String) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call { deactivateWorker(workerId, DeactivateRequest(endDate, reason)) }
        _state.update { it.copy(busy = false, worker = (r as? ApiResult.Success)?.value ?: it.worker, done = r is ApiResult.Success, error = r.error()) }
    }

    /** W4 with the fake engine: consent was shown on screen; 5 frames -> server checks -> encrypted template. */
    /** W4 with the real face model: 3-5 frontal JPEGs go to the server, which keeps only the encrypted template. */
    fun enrolFace(frames: List<ByteArray>) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val meta = jsonPart(FaceFramesMeta(FaceConsent(textVersion = FakeFaceEngine.CONSENT_TEXT_VERSION)))
        val parts = jpegParts(frames)
        val r = repo.call { enrolFaceFrames(workerId, meta, parts) }
        frames.forEach { it.fill(0) }
        _state.update { it.copy(busy = false, face = (r as? ApiResult.Success)?.value ?: it.face, done = r is ApiResult.Success, error = r.error()) }
    }

    fun removeFace() = viewModelScope.launch {
        val r = repo.call { removeFace(workerId, ReasonRequest("reset by manager")) }
        _state.update { it.copy(face = (r as? ApiResult.Success)?.value ?: it.face, error = r.error()) }
    }

    private fun act(block: suspend com.carservices.core.network.Car_Services_Api.() -> WorkerDetail) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call(block)
        _state.update { it.copy(busy = false, worker = (r as? ApiResult.Success)?.value ?: it.worker, error = r.error()) }
    }
}

/* ============================================================================== S3 set-up */

data class SetupUi(
    val loading: Boolean = true,
    val setup: SetupState? = null,
    val busy: Boolean = false,
    val error: UiError? = null,
    val finished: Boolean = false,
)

class SetupViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(SetupUi())
    val state: StateFlow<SetupUi> = _state.asStateFlow()

    init { viewModelScope.launch { apply(repo.call { setup() }) } }

    fun saveProfile(nameAr: String, phone: String, governorate: String, address: String) = run {
        saveStationProfile(StationProfile(nameAr.trim(), phone.replace(" ", ""), address.trim().ifBlank { null }, governorate), _state.value.setup?.version?.toString())
    }

    fun saveTax(enabled: Boolean, ratePct: Double, pricesIncludeTax: Boolean) = run {
        saveTax(TaxSettings(enabled, if (enabled) ratePct else 0.0, enabled && pricesIncludeTax), _state.value.setup?.version?.toString())
    }

    /** First branch: name + address + centre (radius 100 m); the owner fine-tunes the area in S4. */
    fun createBranch(name: String, address: String, lat: Double, lng: Double) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call { createBranch(BranchCreateRequest(name.trim(), address.trim().ifBlank { null }, geofence = Geofence(lat, lng, 100))) }
        if (r is ApiResult.Success) apply(repo.call { setup() }) else _state.update { it.copy(busy = false, error = r.error()) }
    }

    fun finish() = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call { completeSetup() }
        apply(r)
        if (r is ApiResult.Success) _state.update { it.copy(finished = true) }
    }

    private fun run(block: suspend com.carservices.core.network.Car_Services_Api.() -> SetupState) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        apply(repo.call(block))
    }

    private suspend fun apply(r: ApiResult<SetupState>) {
        if (r is ApiResult.Failure && r.problem.code == "VERSION_CONFLICT") {        // reload, keep the message
            val fresh = repo.call { setup() }
            _state.update { it.copy(loading = false, busy = false, setup = (fresh as? ApiResult.Success)?.value ?: it.setup, error = r.error()) }
            return
        }
        _state.update { it.copy(loading = false, busy = false, setup = (r as? ApiResult.Success)?.value ?: it.setup, error = r.error()) }
    }
}

/* ============================================================================ S4 branches */

data class BranchesUi(
    val loading: Boolean = true,
    val branches: List<Branch> = emptyList(),
    val usage: SeatUsage = SeatUsage(),
    val selected: Int = 0,
    val draft: Geofence? = null,
    val busy: Boolean = false,
    val saved: Boolean = false,
    val warnings: List<String> = emptyList(),
    val error: UiError? = null,
)

class BranchesViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(BranchesUi())
    val state: StateFlow<BranchesUi> = _state.asStateFlow()

    init { load() }

    fun load(selectId: String? = null) = viewModelScope.launch {
        val r = repo.call { branches() }
        if (r is ApiResult.Success) {
            val list = r.value.items
            val index = selectId?.let { id -> list.indexOfFirst { it.id == id } }?.takeIf { it >= 0 } ?: _state.value.selected.coerceIn(0, (list.size - 1).coerceAtLeast(0))
            _state.update { it.copy(loading = false, branches = list, usage = r.value.usage, selected = index, draft = list.getOrNull(index)?.geofence ?: KUWAIT_CITY) }
        } else _state.update { it.copy(loading = false, error = r.error()) }
    }

    fun select(index: Int) = _state.update { it.copy(selected = index, draft = it.branches.getOrNull(index)?.geofence ?: KUWAIT_CITY, saved = false, warnings = emptyList()) }
    fun radius(m: Int) = _state.update { it.copy(draft = (it.draft ?: KUWAIT_CITY).copy(radiusM = m), saved = false) }
    fun centre(lat: Double, lng: Double) = _state.update { it.copy(draft = (it.draft ?: KUWAIT_CITY).copy(lat = lat, lng = lng), saved = false) }

    fun save() = viewModelScope.launch {
        val s = _state.value
        val branch = s.branches.getOrNull(s.selected) ?: return@launch
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call { setGeofence(branch.id, s.draft ?: KUWAIT_CITY, branch.version.toString()) }
        _state.update { it.copy(busy = false, saved = r is ApiResult.Success, warnings = (r as? ApiResult.Success)?.value?.warnings.orEmpty(), error = r.error()) }
        load(branch.id)
    }

    fun create(name: String) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null) }
        val r = repo.call { createBranch(BranchCreateRequest(name.trim(), geofence = _state.value.draft ?: KUWAIT_CITY)) }
        _state.update { it.copy(busy = false, error = r.error()) }
        if (r is ApiResult.Success) load(r.value.id)
    }

    companion object { val KUWAIT_CITY = Geofence(29.3759, 47.9774, 100) }
}

/* =========================================================================== W7 my profile */

data class MyProfileUi(val loading: Boolean = true, val profile: WorkerDetail? = null, val busy: Boolean = false, val saved: Boolean = false, val error: UiError? = null)

class MyProfileViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(MyProfileUi())
    val state: StateFlow<MyProfileUi> = _state.asStateFlow()

    init { viewModelScope.launch { val r = repo.call { myProfile() }; _state.update { it.copy(loading = false, profile = (r as? ApiResult.Success)?.value, error = r.error()) } } }

    fun save(phone: String?, locale: String?) = viewModelScope.launch {
        _state.update { it.copy(busy = true, error = null, saved = false) }
        val r = repo.call { updateMyProfile(MyProfilePatch(phone = phone?.replace(" ", ""), locale = locale)) }
        _state.update { it.copy(busy = false, saved = r is ApiResult.Success, profile = (r as? ApiResult.Success)?.value ?: it.profile, error = r.error()) }
    }
}
