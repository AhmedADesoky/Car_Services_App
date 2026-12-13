package com.carservices.feature.station

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PersonSearch
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.Avatar
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarDropdown
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.EmptyHint
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.Glyph
import com.carservices.core.designsystem.KuwaitPlate
import com.carservices.core.designsystem.NavyCard
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SegmentedTabs
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.l
import com.carservices.core.network.CustomerSummary
import com.carservices.core.network.Visit
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/* ------------------------------------------------------------------------------------ helpers */

/** "2026-10-12T08:30:00.000Z" -> "12 Oct" (this year) or "12 Oct 2025". Arabic months in Arabic. */
@Composable
fun shortDate(iso: String?): String {
    if (iso == null) return "—"
    val t = runCatching { OffsetDateTime.parse(iso) }.getOrNull() ?: return iso.take(10)
    val locale = if (isAr()) Locale.forLanguageTag("ar") else Locale.ENGLISH
    val pattern = if (t.year == OffsetDateTime.now().year) "d MMM" else "d MMM yyyy"
    return t.atZoneSameInstant(java.time.ZoneId.of("Asia/Kuwait")).format(DateTimeFormatter.ofPattern(pattern, locale))
}

@Composable
fun money(fils: Long) = kwd(fils, isAr())

@Composable
fun orderStatusLabel(status: String): Pair<String, Color> = when (status) {
    "open" -> l("Waiting", "في الانتظار") to CarColors.Amber
    "in_progress" -> l("In progress", "قيد التنفيذ") to CarColors.Teal
    "ready" -> l("Ready to pay", "جاهز للدفع") to CarColors.Orange
    "closed" -> l("Paid", "مدفوع") to CarColors.Navy
    "cancelled" -> l("Cancelled", "ملغي") to CarColors.Outline
    else -> status to CarColors.Outline
}

/* ===================================================================== 07 typed plate entry */

/** Typed plate panel of screen 07 (when the camera cannot read the plate). */
@Composable
fun PlateEntryPanel(nav: StationNav, repo: StationRepository, code: String, number: String, onCode: (String) -> Unit, onNumber: (String) -> Unit, dark: Boolean = true) {
    val vm = viewModel(key = "plate-entry") { PlateEntryViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(s.outcome) {
        val r = s.outcome ?: return@LaunchedEffect
        vm.consumed()
        when {
            r.openOrder != null -> nav.openOrder(r.openOrder!!.id, Screen.InProgress, replace = true)
            r.vehicle != null -> nav.openVehicle(r.vehicle!!.id, Screen.Returning, replace = true, scanId = r.scanId)
            else -> nav.newCar(r.plateKey, scanId = r.scanId)
        }
    }
    GlassCard(padding = 16.dp) {
        Text(l("Type the plate", "اكتب اللوحة"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SoftField(l("Code", "الرمز"), code, { onCode(it.filter(Char::isDigit).take(2)) }, Modifier.weight(0.7f), keyboardType = KeyboardType.Number)
            SoftField(l("Number", "الرقم"), number, { onNumber(it.filter(Char::isDigit).take(5)) }, Modifier.weight(1.3f), keyboardType = KeyboardType.Number)
        }
        ErrorNote(s.error)
        Spacer(Modifier.height(10.dp))
        CarButton(if (s.busy) l("Looking…", "جارٍ البحث…") else l("Find the car", "ابحث عن السيارة"),
            { plateKeyOf(code, number)?.let { vm.submit(it) } }, Modifier.fillMaxWidth(), icon = Icons.Outlined.Search,
            enabled = !s.busy && plateKeyOf(code, number) != null)
    }
}

/* ================================================================================ 08 new car */

@Composable
fun NewCarScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "new-car-${nav.plateKey}") { NewCarViewModel(repo, nav.plateKey) }
    val s by vm.state.collectAsStateWithLifecycle()
    val f = s.form
    LaunchedEffect(s.saved) { s.saved?.let { nav.openVehicle(it.id, Screen.Repairs, replace = true) } }
    LaunchedEffect(s.existingVehicleId) { s.existingVehicleId?.let { nav.openVehicle(it, Screen.Returning, replace = true) } }
    CarPage(title = Screen.NewCar.title(), onBack = nav::back, bottomBar = {
        FloatingActionBar {
            val existing = s.existingCustomer
            if (existing != null) {
                CarButton(l("Add the car to ${existing.name}", "أضف السيارة إلى ${existing.name}"), { vm.save(existing.id) }, enabled = !s.busy, icon = Icons.Outlined.Person)
                GhostButton(l("Change the mobile", "غيّر رقم الهاتف"), vm::dismissExisting, Modifier.fillMaxWidth())
            } else {
                CarButton(if (s.busy) l("Saving…", "جارٍ الحفظ…") else l("Save & open order", "حفظ وفتح طلب"), { vm.save() }, enabled = !s.busy && plateKeyOf(f.code, f.number) != null)
            }
        }
    }) {
        item { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { KuwaitPlate(f.code.ifBlank { "–" }, f.number.ifBlank { "–" }, scale = 1.2f) } }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SoftField(l("Code", "الرمز"), f.code, { v -> vm.edit { it.copy(code = v.filter(Char::isDigit).take(2)) } }, Modifier.weight(0.7f), keyboardType = KeyboardType.Number)
                SoftField(l("Number", "الرقم"), f.number, { v -> vm.edit { it.copy(number = v.filter(Char::isDigit).take(5)) } }, Modifier.weight(1.3f), keyboardType = KeyboardType.Number)
            }
        }
        item { CarDropdown(l("Make", "الماركة"), MAKES, f.make, { v -> vm.edit { it.copy(make = v) } }, { it }, icon = Icons.Outlined.DirectionsCar) }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SoftField(l("Model", "الموديل"), f.model, { v -> vm.edit { it.copy(model = v.take(40)) } }, Modifier.weight(1.4f))
                SoftField(l("Year", "السنة"), f.year, { v -> vm.edit { it.copy(year = v.filter(Char::isDigit).take(4)) } }, Modifier.weight(0.8f), keyboardType = KeyboardType.Number)
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SoftField(l("Colour", "اللون"), f.color, { v -> vm.edit { it.copy(color = v.take(30)) } }, Modifier.weight(1f))
                SoftField(l("Mileage (km)", "العداد (كم)"), f.mileage, { v -> vm.edit { it.copy(mileage = v.filter(Char::isDigit).take(7)) } }, Modifier.weight(1f), icon = Icons.Outlined.Speed, keyboardType = KeyboardType.Number)
            }
        }
        item { SegmentedTabs(listOf(l("Sedan", "سيدان"), "SUV", l("Hatch", "هاتشباك"), l("Pickup", "بيك أب")), f.body, { v -> vm.edit { it.copy(body = v) } }) }
        item { SectionTitle(l("Customer", "العميل")) }
        item { SoftField(l("Name", "الاسم"), f.name, { v -> vm.edit { it.copy(name = v.take(120)) } }, icon = Icons.Outlined.Person) }
        item { SoftField(l("Mobile", "الهاتف"), f.phone, { v -> vm.edit { it.copy(phone = v.filter { c -> c.isDigit() || c == '+' || c == ' ' }.take(16)) } }, icon = Icons.Outlined.Phone, placeholder = "+965 xxxx xxxx", keyboardType = KeyboardType.Phone) }
        item {
            GlassCard(padding = 8.dp) {
                if (LocalAccess.current.can("feature.whatsapp_receipts")) ToggleRow(l("Send receipts on WhatsApp", "إرسال الإيصالات على واتساب"), l("Only if the customer agrees", "فقط بموافقة العميل"), Icons.AutoMirrored.Outlined.Chat, f.whatsapp) { v -> vm.edit { it.copy(whatsapp = v) } }
            }
        }
        s.existingCustomer?.let { c ->
            item {
                GlassCard(padding = 14.dp) {
                    CarRow(l("This mobile belongs to ${c.name}", "هذا الرقم يخص ${c.name}"),
                        l("${c.vehicles.size} cars · ${c.stats.visits} visits", "${c.vehicles.size} سيارات · ${c.stats.visits} زيارة"), avatar = c.name)
                }
            }
        }
        item { ErrorNote(s.error) }
    }
}

private val MAKES = listOf("Toyota", "Nissan", "Lexus", "GMC", "Chevrolet", "Ford", "Hyundai", "Kia", "Mitsubishi", "Honda", "Mercedes-Benz", "BMW", "Land Rover", "Dodge", "Jeep", "Mazda", "Other")

/* =========================================================================== 09 returning car */

@Composable
fun ReturningCarScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.vehicleId ?: return EmptyHint(l("No car selected.", "لم يتم اختيار سيارة."), Icons.Outlined.DirectionsCar)
    val vm = viewModel(key = "vehicle-$id") { VehicleViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val v = s.vehicle
    val c = s.customer
    CarPage(title = Screen.Returning.title(), onBack = nav::back, bottomBar = {
        FloatingActionBar { CarButton(l("Start new order", "بدء طلب جديد"), { nav.openVehicle(id, Screen.Repairs, replace = true) }, icon = Icons.Outlined.Add, enabled = v != null) }
    }) {
        if (v != null) item {
            NavyCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    KuwaitPlate(v.plateCode, v.plateNumber, scale = 0.62f)
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text(v.title, color = Color.White, style = MaterialTheme.typography.titleMedium)
                        Text(listOfNotNull(v.color, v.mileage?.let { "%,d km".format(it) }).joinToString(" · ").ifBlank { v.plateKey }, color = Color.White.copy(alpha = 0.6f))
                    }
                }
                if (c != null) {
                    Spacer(Modifier.height(16.dp))
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Avatar(c.name, tone = CarColors.TealGlow)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(c.name, color = Color.White, fontWeight = FontWeight.SemiBold)
                            Text(l("${c.stats.visits} visits · since ${shortDate(c.createdAt)}", "${c.stats.visits} زيارة · منذ ${shortDate(c.createdAt)}"), color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
                        }
                        GhostButton(l("Profile", "الملف"), { nav.openCustomer(c.id, v.id) }, color = Color.White)
                    }
                } else {
                    Spacer(Modifier.height(10.dp))
                    Text(l("No customer linked to this car.", "لا يوجد عميل مرتبط بهذه السيارة."), color = Color.White.copy(alpha = 0.7f))
                }
            }
        }
        if (s.history.hasPendingFollowUp) item {
            val follow = s.history.items.flatMap { it.followUps }.firstOrNull()
            GlassCard(padding = 14.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Glyph(Icons.Outlined.WarningAmber, tint = CarColors.Orange, active = true)
                    Spacer(Modifier.width(12.dp))
                    Column { Text(l("Follow-up due", "متابعة مستحقة"), fontWeight = FontWeight.Bold, color = CarColors.NavyInk); if (follow != null) Text(follow, color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium) }
                }
            }
        }
        item { ErrorNote(s.error) }
        item { SectionTitle(l("Last visits", "آخر الزيارات"), action = l("Full history", "السجل الكامل")) { nav.openVehicle(id, Screen.History) } }
        if (!s.loading && s.history.items.isEmpty()) item { EmptyHint(l("First visit for this car.", "أول زيارة لهذه السيارة."), Icons.Outlined.History) }
        items(s.history.items.take(3), key = { it.orderId }) { visit ->
            GlassCard(padding = 8.dp) {
                CarRow(visit.services.joinToString(" · ").ifBlank { visit.number }, shortDate(visit.openedAt), icon = Icons.Outlined.History, onClick = { nav.openVehicle(id, Screen.History) }) {
                    Text(money(visit.totalFils), fontWeight = FontWeight.Bold, color = CarColors.Navy)
                }
            }
        }
    }
}

/* ================================================================================ 10 history */

@Composable
fun HistoryScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.vehicleId ?: return EmptyHint(l("No car selected.", "لم يتم اختيار سيارة."), Icons.Outlined.DirectionsCar)
    val vm = viewModel(key = "vehicle-$id") { VehicleViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val v = s.vehicle
    val visits = s.history.items.filter { it.status != "cancelled" }
    CarPage(title = Screen.History.title(), subtitle = v?.let { "${it.title} · ${it.plateCode} / ${it.plateNumber}" }, onBack = nav::back) {
        item {
            GlassCard(padding = 14.dp) {
                Row {
                    KeyStat(visits.size.toString(), l("Visits", "زيارات"))
                    KeyStat(money(visits.sumOf { it.totalFils }), l("Spent", "إنفاق"))
                    KeyStat(shortDate(visits.firstOrNull()?.openedAt), l("Last visit", "آخر زيارة"))
                }
            }
        }
        item { ErrorNote(s.error) }
        if (!s.loading && s.history.items.isEmpty()) item { EmptyHint(l("No visits yet. Orders for this car will show here.", "لا توجد زيارات بعد. ستظهر طلبات هذه السيارة هنا."), Icons.Outlined.History) }
        items(s.history.items, key = { it.orderId }) { visit -> VisitRow(visit) }
    }
}

@Composable
private fun VisitRow(visit: Visit) {
    val (label, color) = orderStatusLabel(visit.status)
    Row {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(22.dp).padding(top = 22.dp)) { Dot(color); Box(Modifier.width(1.dp).height(70.dp).background(CarColors.Divider)) }
        Spacer(Modifier.width(8.dp))
        GlassCard(Modifier.weight(1f), padding = 14.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${shortDate(visit.openedAt)} · ${visit.number}", style = MaterialTheme.typography.labelMedium, color = CarColors.Teal, modifier = Modifier.weight(1f))
                StatusPill(label, color)
            }
            Text(visit.services.joinToString(" · ").ifBlank { "—" }, style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
            Row {
                Text(visit.workers.joinToString(", ").ifBlank { visit.mileage?.let { "%,d km".format(it) } ?: "" }, color = CarColors.TextSecondary, modifier = Modifier.weight(1f))
                Text(money(visit.totalFils), fontWeight = FontWeight.Bold, color = CarColors.Navy)
            }
            visit.followUps.forEach { Text("⚠ $it", color = CarColors.Orange, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.KeyStat(value: String, label: String) {
    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = MaterialTheme.typography.titleMedium, color = CarColors.Navy, fontWeight = FontWeight.ExtraBold)
        Text(label, style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
    }
}

/* ============================================================================ Cars tab search */

@Composable
fun CustomersScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "customers") { CustomersViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    val subtitle = when (s.mode) {
        "phone" -> l("By mobile number", "حسب رقم الهاتف"); "last4" -> l("By last 4 digits", "حسب آخر ٤ أرقام")
        "plate" -> l("By plate", "حسب اللوحة"); "name" -> l("By name", "حسب الاسم"); else -> l("Most recent", "الأحدث")
    }
    CarPage(title = l("Cars & customers", "السيارات والعملاء"), subtitle = subtitle) {
        item { SoftField(l("Search", "بحث"), s.query, vm::search, icon = Icons.Outlined.Search, placeholder = l("Name, mobile, last 4 digits or plate 12-345", "الاسم أو الهاتف أو آخر ٤ أرقام أو اللوحة 12-345")) }
        item { ErrorNote(s.error) }
        if (!s.loading && s.items.isEmpty() && s.error == null) item {
            EmptyHint(if (s.query.isBlank()) l("No customers yet. Scan a car to add the first one.", "لا يوجد عملاء بعد. امسح سيارة لإضافة أول عميل.")
            else l("Nobody found. Try the full mobile number or the plate.", "لم يتم العثور على أحد. جرّب رقم الهاتف كاملاً أو اللوحة."), Icons.Outlined.PersonSearch)
        }
        items(s.items, key = { it.id }) { c -> CustomerCard(c) { nav.openCustomer(c.id) } }
    }
}

@Composable
private fun CustomerCard(c: CustomerSummary, onClick: () -> Unit) {
    GlassCard(onClick = onClick, padding = 14.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Avatar(c.name)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(c.name, style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                Text(listOfNotNull(c.phone, if (c.vehicles == 1) l("1 car", "سيارة واحدة") else l("${c.vehicles} cars", "${c.vehicles} سيارات")).joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = CarColors.TextSecondary)
            }
            c.plates.firstOrNull()?.let { p -> KuwaitPlate(p.substringBefore('-'), p.substringAfter('-'), scale = 0.42f) }
        }
    }
}
