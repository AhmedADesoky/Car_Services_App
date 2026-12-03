package com.carservices.feature.station

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.carservices.core.network.ApiResult
import com.carservices.core.network.ConsentRequest
import com.carservices.core.network.CustomerDetail
import com.carservices.core.network.CustomerInput
import com.carservices.core.network.CustomerSummary
import com.carservices.core.network.PartsMap
import com.carservices.core.network.PlateScanRequest
import com.carservices.core.network.PriceEntry
import com.carservices.core.network.PriceRequest
import com.carservices.core.network.Problem
import com.carservices.core.network.ServiceCreateRequest
import com.carservices.core.network.ServiceItem
import com.carservices.core.network.Vehicle
import com.carservices.core.network.VehicleCreateRequest
import com.carservices.core.network.VehicleHistory
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.UUID

/** Reads one field of the first entry of problem.errors, e.g. "customerId" of CUSTOMER_EXISTS. */
fun Problem.firstError(field: String): String? =
    ((errors as? JsonArray)?.firstOrNull() as? JsonObject)?.get(field)?.jsonPrimitive?.content

/** Kuwaiti plate: code 1-99, number 1-5 digits. Same rule as the server (Plate_Key.ts). */
fun plateKeyOf(code: String, number: String): String? {
    val c = code.trim().trimStart('0'); val n = number.trim().trimStart('0')
    if (c.isEmpty() || n.isEmpty() || c.length > 2 || n.length > 5 || !c.all(Char::isDigit) || !n.all(Char::isDigit)) return null
    return "$c-$n"
}

/* ========================================================================= 07 plate (typed) */

data class PlateEntryUi(val busy: Boolean = false, val error: UiError? = null, val outcome: com.carservices.core.network.PlateScanResult? = null)

/**
 * Every plate goes through POST /plates/scans (typed = "manual", camera = "device" / "server"): the server logs it,
 * counts phone AI scans against the plan, and answers with the car (and its open order) when the station knows it.
 */
class PlateEntryViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(PlateEntryUi())
    val state: StateFlow<PlateEntryUi> = _state.asStateFlow()

    fun submit(finalText: String) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            when (val r = repo.call { plateScan(PlateScanRequest(finalText, "manual")) }) {
                is ApiResult.Success -> _state.update { it.copy(busy = false, outcome = r.value) }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    fun consumed() = _state.update { it.copy(outcome = null) }
}

/* ============================================================================== 08 new car */

data class NewCarForm(
    val code: String = "",
    val number: String = "",
    val make: String? = null,
    val model: String = "",
    val year: String = "",
    val color: String = "",
    val body: Int = 0,
    val mileage: String = "",
    val name: String = "",
    val phone: String = "",
    val whatsapp: Boolean = true,
)

data class NewCarUi(
    val form: NewCarForm = NewCarForm(),
    val busy: Boolean = false,
    val error: UiError? = null,
    /** The phone already belongs to this customer: offer to add the car to them. */
    val existingCustomer: CustomerDetail? = null,
    /** The plate was registered meanwhile: open that car instead. */
    val existingVehicleId: String? = null,
    val saved: Vehicle? = null,
)

val BODY_TYPES = listOf("sedan", "suv", "hatchback", "pickup")

class NewCarViewModel(private val repo: StationRepository, plateKey: String?) : ViewModel() {
    private val _state = MutableStateFlow(NewCarUi(form = NewCarForm(code = plateKey?.substringBefore('-') ?: "", number = plateKey?.substringAfter('-', "") ?: "")))
    val state: StateFlow<NewCarUi> = _state.asStateFlow()
    private var idempotencyKey = UUID.randomUUID().toString()

    fun edit(change: (NewCarForm) -> NewCarForm) {
        _state.update { it.copy(form = change(it.form), error = null) }
        idempotencyKey = UUID.randomUUID().toString()   // a different car is a different request
    }

    /** customerId = add the car to an existing customer (after CUSTOMER_EXISTS), else a new customer from the form. */
    fun save(customerId: String? = null) {
        val f = _state.value.form
        val plate = plateKeyOf(f.code, f.number) ?: return _state.update { it.copy(error = UiError("PLATE_INVALID")) }
        if (customerId == null && f.name.isBlank() && f.phone.isNotBlank()) return _state.update { it.copy(error = UiError("NAME_REQUIRED")) }
        val body = VehicleCreateRequest(
            plate = plate, make = f.make, model = f.model.trim().ifBlank { null }, year = f.year.toIntOrNull(),
            color = f.color.trim().ifBlank { null }, bodyType = BODY_TYPES[f.body], mileage = f.mileage.toIntOrNull(),
            customerId = customerId,
            newCustomer = if (customerId == null && f.name.isNotBlank()) CustomerInput(f.name.trim(), f.phone.trim().ifBlank { null }, whatsappOptIn = f.whatsapp && f.phone.isNotBlank()) else null,
        )
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            when (val r = repo.call { createVehicle(body, idempotencyKey) }) {
                is ApiResult.Success -> _state.update { it.copy(busy = false, saved = r.value) }
                is ApiResult.Failure -> when (r.problem.code) {
                    "CUSTOMER_EXISTS" -> {
                        val id = r.problem.firstError("customerId")
                        val c = id?.let { repo.call { customer(it) } }
                        _state.update { it.copy(busy = false, existingCustomer = (c as? ApiResult.Success)?.value, error = if (c is ApiResult.Success) null else r.error()) }
                        idempotencyKey = UUID.randomUUID().toString()
                    }
                    "PLATE_EXISTS" -> _state.update { it.copy(busy = false, existingVehicleId = r.problem.firstError("vehicleId"), error = r.error()) }
                    else -> _state.update { it.copy(busy = false, error = r.error()) }
                }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    fun dismissExisting() = _state.update { it.copy(existingCustomer = null) }
}

/* ====================================================================== 09 / 10 returning car */

data class VehicleUi(
    val loading: Boolean = true,
    val vehicle: Vehicle? = null,
    val customer: CustomerDetail? = null,
    val history: VehicleHistory = VehicleHistory(),
    val error: UiError? = null,
)

class VehicleViewModel(private val repo: StationRepository, private val vehicleId: String) : ViewModel() {
    private val _state = MutableStateFlow(VehicleUi())
    val state: StateFlow<VehicleUi> = _state.asStateFlow()

    init { refresh() }

    fun refresh() = viewModelScope.launch {
        _state.update { it.copy(loading = true, error = null) }
        val history = async { repo.call { vehicleHistory(vehicleId) } }
        when (val v = repo.call { vehicle(vehicleId) }) {
            is ApiResult.Success -> {
                val customer = v.value.customer?.let { c -> repo.call { customer(c.id) } }
                val h = history.await()
                _state.update {
                    it.copy(loading = false, vehicle = v.value, customer = (customer as? ApiResult.Success)?.value,
                        history = (h as? ApiResult.Success)?.value ?: VehicleHistory(), error = h.error())
                }
            }
            else -> { history.cancel(); _state.update { it.copy(loading = false, error = v.error()) } }
        }
    }
}

/* ========================================================================== Cars tab search */

data class CustomersUi(val loading: Boolean = true, val query: String = "", val mode: String = "recent", val items: List<CustomerSummary> = emptyList(), val error: UiError? = null)

class CustomersViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(CustomersUi())
    val state: StateFlow<CustomersUi> = _state.asStateFlow()
    private var job: Job? = null

    init { load() }

    fun search(query: String) {
        _state.update { it.copy(query = query) }
        job?.cancel()
        job = viewModelScope.launch { delay(300); load().join() }
    }

    fun refresh() { load() }

    private fun load() = viewModelScope.launch {
        _state.update { it.copy(loading = true, error = null) }
        val q = _state.value.query.trim().ifBlank { null }
        when (val r = repo.call { customers(q) }) {
            is ApiResult.Success -> _state.update { if (it.query.trim().ifBlank { null } != q) it else it.copy(loading = false, mode = r.value.mode, items = r.value.items) }
            else -> _state.update { it.copy(loading = false, error = r.error()) }
        }
    }
}

/* ============================================================================= 22 customer */

data class CustomerUi(
    val loading: Boolean = true,
    val customer: CustomerDetail? = null,
    val selectedVehicle: Int = 0,
    val map: PartsMap = PartsMap(),
    val history: VehicleHistory = VehicleHistory(),
    val error: UiError? = null,
)

class CustomerViewModel(private val repo: StationRepository, private val customerId: String, private val vehicleId: String?) : ViewModel() {
    private val _state = MutableStateFlow(CustomerUi())
    val state: StateFlow<CustomerUi> = _state.asStateFlow()

    init { refresh() }

    fun refresh() = viewModelScope.launch {
        _state.update { it.copy(loading = true, error = null) }
        when (val r = repo.call { customer(customerId) }) {
            is ApiResult.Success -> {
                val index = r.value.vehicles.indexOfFirst { it.id == vehicleId }.coerceAtLeast(0)
                _state.update { it.copy(customer = r.value, selectedVehicle = index) }
                loadVehicle(index)
            }
            else -> _state.update { it.copy(loading = false, error = r.error()) }
        }
    }

    fun selectVehicle(index: Int) { _state.update { it.copy(selectedVehicle = index) }; viewModelScope.launch { loadVehicle(index) } }

    private suspend fun loadVehicle(index: Int) {
        val v = _state.value.customer?.vehicles?.getOrNull(index) ?: return _state.update { it.copy(loading = false, map = PartsMap(), history = VehicleHistory()) }
        val map = repo.call { partsMap(v.id) }
        val history = repo.call { vehicleHistory(v.id) }
        _state.update {
            it.copy(loading = false, map = (map as? ApiResult.Success)?.value ?: PartsMap(), history = (history as? ApiResult.Success)?.value ?: VehicleHistory(),
                error = map.error() ?: history.error())
        }
    }

    fun setWhatsapp(on: Boolean) = viewModelScope.launch {
        val c = _state.value.customer ?: return@launch
        when (val r = repo.call { setConsent(c.id, ConsentRequest(on)) }) {
            is ApiResult.Success -> _state.update { it.copy(customer = c.copy(whatsappOptIn = r.value.whatsappOptIn)) }
            else -> _state.update { it.copy(error = r.error()) }
        }
    }
}

/* ============================================================================= 20 services */

data class ServicesUi(
    val loading: Boolean = true,
    val items: List<ServiceItem> = emptyList(),
    val query: String = "",
    val showRetired: Boolean = false,
    val editing: ServiceItem? = null,
    val prices: List<PriceEntry> = emptyList(),
    val busy: Boolean = false,
    val error: UiError? = null,
    val message: String? = null,
)

class ServicesViewModel(private val repo: StationRepository) : ViewModel() {
    private val _state = MutableStateFlow(ServicesUi())
    val state: StateFlow<ServicesUi> = _state.asStateFlow()
    private var job: Job? = null

    init { load() }

    fun search(q: String) { _state.update { it.copy(query = q) }; job?.cancel(); job = viewModelScope.launch { delay(300); load().join() } }
    fun toggleRetired() { _state.update { it.copy(showRetired = !it.showRetired) }; load() }

    private fun load() = viewModelScope.launch {
        val s = _state.value
        _state.update { it.copy(loading = true, error = null) }
        when (val r = repo.call { services(q = s.query.trim().ifBlank { null }, includeRetired = if (s.showRetired) true else null) }) {
            is ApiResult.Success -> _state.update { it.copy(loading = false, items = r.value) }
            else -> _state.update { it.copy(loading = false, error = r.error()) }
        }
    }

    fun open(service: ServiceItem?) {
        _state.update { it.copy(editing = service, prices = emptyList(), error = null) }
        if (service != null) viewModelScope.launch {
            val r = repo.call { servicePrices(service.id) }
            if (r is ApiResult.Success) _state.update { it.copy(prices = r.value) }
        }
    }

    fun close() = _state.update { it.copy(editing = null, prices = emptyList()) }

    /** "12.500" KWD -> 12500 fils. Up to 3 decimals. */
    fun parseKwd(text: String): Long? {
        val t = text.trim().replace(',', '.').replace('٫', '.')
        if (!Regex("^\\d{1,6}(\\.\\d{0,3})?$").matches(t)) return null
        val (whole, frac) = (t.split('.') + "").let { it[0] to it[1] }
        return whole.toLong() * 1000 + frac.padEnd(3, '0').take(3).ifEmpty { "0" }.toLong()
    }

    fun create(nameEn: String, nameAr: String, price: String, minutes: String) {
        val fils = parseKwd(price) ?: return _state.update { it.copy(error = UiError("PRICE_INVALID")) }
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val body = ServiceCreateRequest(nameEn.trim(), nameAr.trim().ifBlank { null }, minutes.toIntOrNull(), fils)
            when (val r = repo.call { createService(body) }) {
                is ApiResult.Success -> { _state.update { it.copy(busy = false, editing = null) }; load() }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    fun setPrice(service: ServiceItem, price: String) {
        val fils = parseKwd(price) ?: return _state.update { it.copy(error = UiError("PRICE_INVALID")) }
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            when (val r = repo.call { setServicePrice(service.id, PriceRequest(fils)) }) {
                is ApiResult.Success -> { _state.update { it.copy(busy = false) }; open(r.value); load() }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }

    fun setRetired(service: ServiceItem, retired: Boolean) {
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            when (val r = repo.call { if (retired) retireService(service.id) else unretireService(service.id) }) {
                is ApiResult.Success -> { _state.update { it.copy(busy = false, editing = null) }; load() }
                else -> _state.update { it.copy(busy = false, error = r.error()) }
            }
        }
    }
}
