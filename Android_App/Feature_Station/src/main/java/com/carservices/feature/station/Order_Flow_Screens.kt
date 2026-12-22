package com.carservices.feature.station

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SkipNext
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.BigNumber
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarDropdown
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.EmptyHint
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.HairDivider
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.KuwaitPlate
import com.carservices.core.designsystem.LiveDot
import com.carservices.core.designsystem.NavyCard
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SegmentedTabs
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.l
import com.carservices.core.network.OrderItem
import com.carservices.core.network.OrderSummary
import com.carservices.core.network.PartOutcome
import com.carservices.core.network.ServiceItem
import kotlinx.coroutines.delay

/** 75 -> "01:15", 3725 -> "1:02:05" */
fun clock(seconds: Long): String {
    val s = seconds.coerceAtLeast(0)
    return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, (s % 3600) / 60, s % 60) else "%02d:%02d".format(s / 60, s % 60)
}

/** A clock that ticks every second while the screen is visible. */
@Composable
fun rememberNow(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    return now
}

@Composable
fun partName(id: String): String = when (id) {
    "fb" -> l("Front bumper", "الصدام الأمامي"); "hood" -> l("Hood", "الكبوت"); "eng" -> l("Engine", "المحرك"); "roof" -> l("Roof / cabin", "السقف / المقصورة")
    "dfl" -> l("Front-left door", "الباب الأمامي الأيسر"); "drl" -> l("Rear-left door", "الباب الخلفي الأيسر"); "dfr" -> l("Front-right door", "الباب الأمامي الأيمن")
    "drr" -> l("Rear-right door", "الباب الخلفي الأيمن"); "trunk" -> l("Trunk", "الشنطة"); "rb" -> l("Rear bumper", "الصدام الخلفي")
    "wfl" -> l("Front-left wheel", "العجلة الأمامية اليسرى"); "wfr" -> l("Front-right wheel", "العجلة الأمامية اليمنى")
    "wrl" -> l("Rear-left wheel", "العجلة الخلفية اليسرى"); "wrr" -> l("Rear-right wheel", "العجلة الخلفية اليمنى")
    else -> id
}

private val OUTCOMES = listOf("repaired", "replaced", "checked", "attention")

@Composable
private fun outcomeLabel(o: String) = when (o) {
    "repaired" -> l("Repaired", "تم الإصلاح"); "replaced" -> l("Replaced", "تم الاستبدال"); "checked" -> l("Checked", "تم الفحص")
    else -> l("Follow-up", "متابعة")
}

@Composable
private fun ServiceItem.label() = l(nameEn, nameAr ?: nameEn)

/* ======================================================================== 11 open an order */

@Composable
fun NewOrderScreen(nav: StationNav, repo: StationRepository) {
    val vehicleId = nav.vehicleId ?: return EmptyHint(l("No car selected.", "لم يتم اختيار سيارة."), Icons.Outlined.DirectionsCar)
    val vm = viewModel(key = "new-order-$vehicleId-${nav.scanId}") { NewOrderViewModel(repo, vehicleId, nav.scanId) }
    val s by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(s.created) { s.created?.let { nav.openOrder(it.id, Screen.InProgress, replace = true) } }
    val chosen = s.services.filter { it.id in s.picked }
    val total = chosen.sumOf { it.priceFils ?: 0 }
    val shown = s.services.filter { s.query.isBlank() || it.nameEn.contains(s.query, true) || (it.nameAr?.contains(s.query) == true) }
    val v = s.vehicle
    CarPage(title = Screen.Repairs.title(), subtitle = v?.let { "${it.plateCode} / ${it.plateNumber} · ${it.title}" }, onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                val existing = s.existingOrderId
                if (existing != null) CarButton(l("Open the current order", "افتح الطلب الحالي"), { nav.openOrder(existing, Screen.InProgress, replace = true) }, icon = Icons.Outlined.Timer)
                else {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("${s.picked.size} ${l("services", "خدمات")}", color = CarColors.TextSecondary, modifier = Modifier.weight(1f))
                        Text(money(total), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy)
                    }
                    CarButton(if (s.busy) l("Opening…", "جارٍ الفتح…") else l("Open the order", "افتح الطلب"), vm::create, icon = Icons.Outlined.Timer, enabled = !s.busy && v != null)
                }
            }
        }) {
        item { ErrorNote(s.error) }
        item { SoftField(l("What's the problem?", "ما المشكلة؟"), s.problem, vm::setProblem, placeholder = l("Noise when braking…", "صوت عند الفرملة…"), singleLine = false) }
        item { SoftField(l("Mileage (km)", "العداد (كم)"), s.mileage, vm::setMileage, icon = Icons.Outlined.Speed, keyboardType = KeyboardType.Number) }
        if (s.assignees.isNotEmpty()) item {
            CarDropdown(l("Assign to", "إسناد إلى"), s.assignees, s.assignee, vm::setAssignee, { if (it.isMe) l("${it.name} (me)", "${it.name} (أنا)") else it.name }, icon = Icons.Outlined.Person,
                hint = { listOfNotNull(it.jobTitle, l("${it.openJobs} open jobs", "${it.openJobs} أعمال مفتوحة")).joinToString(" · ") })
        }
        item { SectionTitle(l("Services", "الخدمات")) }
        item { SoftField(l("Search services", "ابحث في الخدمات"), s.query, vm::search, icon = Icons.Outlined.Search) }
        if (!s.loading && s.services.isEmpty()) item { EmptyHint(l("No services with a price yet. The owner adds them in Services & prices.", "لا توجد خدمات بأسعار بعد. يضيفها المالك في الخدمات والأسعار."), Icons.AutoMirrored.Outlined.ReceiptLong) }
        items(shown, key = { it.id }) { svc -> ServicePick(svc, svc.id in s.picked) { vm.toggle(svc.id) } }
    }
}

@Composable
private fun ServicePick(s: ServiceItem, on: Boolean, toggle: () -> Unit) {
    val ring by animateColorAsState(if (on) CarColors.Teal.copy(alpha = 0.6f) else CarColors.Navy.copy(alpha = 0.07f), label = "ring")
    val fill by animateColorAsState(if (on) CarColors.Teal else Color.Transparent, label = "fill")
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Color.White.copy(alpha = 0.92f)).border(1.dp, ring, RoundedCornerShape(20.dp)).clickable(onClick = toggle).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(24.dp).clip(CircleShape).border(1.5.dp, if (on) CarColors.Teal else CarColors.Outline, CircleShape).background(fill), contentAlignment = Alignment.Center) {
            if (on) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(16.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(s.label(), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
            Text("~${s.durationMin} ${l("min", "د")}", style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
        }
        Text(s.priceFils?.let { money(it) } ?: "—", fontWeight = FontWeight.Bold, color = CarColors.Navy)
    }
}

/* ===================================================================== 12 order in progress */

@Composable
fun OrderScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.orderId ?: return EmptyHint(l("No order selected.", "لم يتم اختيار طلب."), Icons.Outlined.Timer)
    val vm = viewModel(key = "order-$id") { OrderViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val now = rememberNow()
    val o = s.order
    var cancelling by remember { mutableStateOf(false) }
    var reason by remember { mutableStateOf("") }
    val tick = (now - s.loadedAt) / 1000
    CarPage(title = o?.let { "${l("Order", "طلب")} ${it.number}" } ?: l("Order", "طلب"), subtitle = o?.let { orderStatusLabel(it.status).first }, onBack = nav::back,
        bottomBar = {
            if (o != null) FloatingActionBar {
                when (o.status) {
                    "open" -> CarButton(l("Start the order", "ابدأ الطلب"), vm::start, icon = Icons.Outlined.PlayArrow, enabled = s.busy == null && o.items.any { it.status != "removed" })
                    "in_progress" -> CarButton(l("Ready for checkout", "جاهز للدفع"), vm::ready, icon = Icons.AutoMirrored.Outlined.ReceiptLong, enabled = s.busy == null && o.canMarkReady)
                    "ready" -> {
                        CarButton(l("Go to checkout", "اذهب للدفع"), { nav.openOrder(o.id, Screen.Checkout) }, icon = Icons.AutoMirrored.Outlined.ReceiptLong, tone = CarColors.Teal)
                        GhostButton(l("Add more work", "إضافة عمل آخر"), vm::reopen, Modifier.fillMaxWidth())
                    }
                    "closed" -> CarButton(l("View receipt", "عرض الإيصال"), { nav.openOrder(o.id, Screen.Paid) }, icon = Icons.AutoMirrored.Outlined.ReceiptLong)
                    else -> Unit
                }
            }
        }) {
        item { ErrorNote(s.error) }
        if (o != null) {
            // the car was scanned again while it has this order = it is leaving
            if (o.carOutAt == null && o.status in listOf("in_progress", "ready", "closed") && (nav.exitScanId != null || o.status != "in_progress")) item {
                GlassCard(padding = 12.dp) {
                    CarRow(if (nav.exitScanId != null) l("This car was scanned again", "تم مسح هذه السيارة مرة أخرى") else l("Car still at the station", "السيارة ما زالت في المحطة"),
                        l("Record the time it leaves the station.", "سجّل وقت خروجها من المحطة."), icon = Icons.Outlined.Timer)
                    CarButton(l("Car out now", "خروج السيارة الآن"), { vm.carOut(nav.exitScanId); nav.exitScanId = null }, icon = Icons.Outlined.CheckCircle,
                        tone = CarColors.Teal, enabled = s.busy == null && (o.status != "in_progress" || o.canMarkReady))
                }
            }
            item {
                NavyCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            val running = o.status == "in_progress"
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (running) { LiveDot(CarColors.TealGlow); Spacer(Modifier.width(8.dp)) }
                                Text(if (running) l("Timer running", "المؤقت يعمل") else orderStatusLabel(o.status).first, color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
                            }
                            BigNumber(clock(o.elapsedSeconds + if (running) tick else 0), Color.White, 44)
                            Text(listOfNotNull(o.vehicle.title, o.customer?.name).joinToString(" · "), color = Color.White.copy(alpha = 0.6f), style = MaterialTheme.typography.bodyMedium)
                        }
                        KuwaitPlate(o.vehicle.plateCode, o.vehicle.plateNumber, scale = 0.5f)
                    }
                    if (!o.problem.isNullOrBlank()) { Spacer(Modifier.height(10.dp)); Text("“${o.problem}”", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.bodyMedium) }
                }
            }
            item {
                val editable = o.status == "open" || o.status == "in_progress"
                SectionTitle(l("Jobs · ${o.progress.done}/${o.progress.total}", "الأعمال · ${o.progress.done}/${o.progress.total}"), action = if (editable) l("+ Add", "+ إضافة") else null) { vm.openAdd(!s.adding) }
            }
            if (s.adding) {
                val present = o.items.filter { it.status != "removed" }.map { it.serviceId }.toSet()
                items(s.services.filter { it.id !in present }, key = { "add-${it.id}" }) { svc ->
                    GlassCard(padding = 8.dp) { CarRow(svc.label(), svc.priceFils?.let { money(it) }, icon = Icons.Outlined.Add, onClick = { vm.addService(svc.id) }) }
                }
            }
            items(o.items.filter { it.status != "removed" && it.kind == "service" }, key = { it.id }) { item ->
                JobCard(item, o.status, tick, busy = s.busy == item.id, doneOpen = s.doneFor == item.id,
                    onStart = { vm.startItem(item.id) }, onPause = { vm.pauseItem(item.id) }, onOpenDone = { vm.openDone(if (s.doneFor == item.id) null else item.id) },
                    onDone = { outcomes, note -> vm.doneItem(item.id, outcomes, note) }, onSkip = { vm.skipItem(item.id, it) }, onRemove = { vm.removeItem(item.id) })
            }
            item { CarTimesCard(o) }
            item { OrderFiles(o.id, repo, editable = o.status in listOf("open", "in_progress", "ready")) }
            item {
                GlassCard {
                    KeyValue(l("Subtotal", "المجموع"), money(o.subtotalFils))
                    if (o.taxFils > 0) KeyValue(l("Tax", "الضريبة"), money(o.taxFils))
                    HairDivider()
                    KeyValue(l("Total", "الإجمالي"), money(o.totalFils), strong = true, valueColor = CarColors.Navy)
                }
            }
            if (o.permissions.cancel && o.status in listOf("open", "in_progress", "ready")) item {
                if (!cancelling) GhostButton(l("Cancel the order", "إلغاء الطلب"), { cancelling = true }, Modifier.fillMaxWidth(), icon = Icons.Outlined.Block, color = CarColors.Orange)
                else GlassCard {
                    SoftField(l("Why is it cancelled?", "سبب الإلغاء؟"), reason, { reason = it.take(300) })
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        GhostButton(l("Keep it", "إبقاء"), { cancelling = false }, Modifier.weight(1f))
                        CarButton(l("Cancel order", "إلغاء الطلب"), { vm.cancel(reason.trim()); cancelling = false }, Modifier.weight(1f), tone = CarColors.Orange, enabled = reason.trim().length >= 3)
                    }
                }
            }
            if (o.status == "cancelled") item { GlassCard(padding = 14.dp) { CarRow(l("Cancelled", "ملغي"), o.cancelReason, icon = Icons.Outlined.Block) } }
        }
    }
}

@Composable
private fun JobCard(
    item: OrderItem, orderStatus: String, tick: Long, busy: Boolean, doneOpen: Boolean,
    onStart: () -> Unit, onPause: () -> Unit, onOpenDone: () -> Unit, onDone: (List<PartOutcome>, String?) -> Unit, onSkip: (String) -> Unit, onRemove: () -> Unit,
) {
    val active = orderStatus == "open" || orderStatus == "in_progress"
    val (label, color) = when {
        item.status == "done" -> l("Done", "منجز") to CarColors.Teal
        item.status == "skipped" -> l("Skipped", "تم التخطي") to CarColors.Outline
        item.status == "working" -> l("Working", "جارٍ") to CarColors.Amber
        item.paused -> l("Paused", "متوقف") to CarColors.Orange
        else -> l("Not started", "لم يبدأ") to CarColors.Outline
    }
    GlassCard(padding = 14.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(l(item.nameEn, item.nameAr ?: item.nameEn), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                Text(listOfNotNull(item.assignee?.name, if (item.workedSeconds > 0 || item.running) clock(item.workedSeconds + if (item.running) tick else 0) else null, money(item.lineTotalFils)).joinToString(" · "),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
            }
            StatusPill(label, color)
        }
        if (item.outcomes.isNotEmpty()) Text(item.outcomes.map { "${partName(it.part)}: ${outcomeLabel(it.outcome)}" }.joinToString(" · "), color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(top = 6.dp))
        if (item.status == "skipped" && item.note != null) Text(item.note!!, color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
        if (active && (item.status == "pending" || item.status == "working")) {
            Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (item.status == "working") GhostButton(l("Pause", "إيقاف"), onPause, icon = Icons.Outlined.Pause)
                else GhostButton(if (item.paused) l("Resume", "استئناف") else l("Start", "ابدأ"), onStart, icon = Icons.Outlined.PlayArrow)
                CarButton(l("Done", "تم"), onOpenDone, Modifier.weight(1f), icon = Icons.Outlined.CheckCircle, tone = CarColors.Teal, enabled = !busy)
            }
            AnimatedVisibility(doneOpen) { DonePanel(item, busy, onDone, onSkip, onRemove) }
        }
    }
}

/** "What was done": one outcome per car part of the service (feeds the 2D map and next visit's follow-ups). */
@Composable
private fun DonePanel(item: OrderItem, busy: Boolean, onDone: (List<PartOutcome>, String?) -> Unit, onSkip: (String) -> Unit, onRemove: () -> Unit) {
    val chosen = remember(item.id) { mutableStateMapOf<String, Int>().apply { item.partIds.forEach { put(it, 0) } } }
    var note by remember(item.id) { mutableStateOf("") }
    var skipping by remember(item.id) { mutableStateOf(false) }
    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HairDivider()
        item.partIds.forEach { part ->
            Text(partName(part), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
            SegmentedTabs(OUTCOMES.map { outcomeLabel(it) }, chosen[part] ?: 0, { chosen[part] = it })
        }
        SoftField(l("Note (e.g. rear pads at 30%)", "ملاحظة (مثل: الفحمات الخلفية ٣٠٪)"), note, { note = it.take(300) }, singleLine = false)
        if (!skipping) {
            CarButton(l("Save as done", "حفظ كمنجز"), {
                val outcomes = item.partIds.map { p -> PartOutcome(p, OUTCOMES[chosen[p] ?: 0], note.trim().ifBlank { null }.takeIf { OUTCOMES[chosen[p] ?: 0] == "attention" }) }
                onDone(outcomes, note.trim().ifBlank { null })
            }, Modifier.fillMaxWidth(), icon = Icons.Outlined.Check, tone = CarColors.Teal, enabled = !busy)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GhostButton(l("Customer declined", "رفض العميل"), { skipping = true }, Modifier.weight(1f), icon = Icons.Outlined.SkipNext)
                if (item.status == "pending" && item.workedSeconds == 0L) GhostButton(l("Remove", "حذف"), onRemove, Modifier.weight(1f), color = CarColors.Orange)
            }
        } else {
            Text(l("The job stays on the order but is not charged.", "يبقى العمل في الطلب لكن بدون تحصيل."), color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GhostButton(l("Back", "رجوع"), { skipping = false }, Modifier.weight(1f))
                CarButton(l("Skip job", "تخطي العمل"), { onSkip(note.trim().ifBlank { "Customer declined" }) }, Modifier.weight(1f), tone = CarColors.Orange, enabled = !busy)
            }
        }
    }
}

/* ================================================================================ orders tab */

@Composable
fun OrdersScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "orders-all") { OrdersViewModel(repo, mine = false) }
    val s by vm.state.collectAsStateWithLifecycle()
    val filters = listOf("active", "in_progress", "ready", "open", "today")
    var selected by remember { mutableIntStateOf(filters.indexOf(vm.filter).coerceAtLeast(0)) }
    val now = rememberNow()
    val active = (s.counts["open"] ?: 0) + (s.counts["in_progress"] ?: 0) + (s.counts["ready"] ?: 0)
    CarPage(title = l("Orders", "الطلبات"), subtitle = l("$active active", "$active نشطة"), actions = { GlassIconButton(Icons.Outlined.Search, l("Scan", "مسح"), { nav.open(Screen.Scan) }) }) {
        item {
            PillTabs(listOf(l("Active", "النشطة"), l("In progress ${s.counts["in_progress"] ?: 0}", "قيد التنفيذ ${s.counts["in_progress"] ?: 0}"),
                l("Ready ${s.counts["ready"] ?: 0}", "جاهز ${s.counts["ready"] ?: 0}"), l("Waiting ${s.counts["open"] ?: 0}", "انتظار ${s.counts["open"] ?: 0}"), l("Today", "اليوم")),
                selected, { selected = it; vm.setFilter(filters[it]) })
        }
        item { ErrorNote(s.error) }
        if (!s.loading && s.items.isEmpty() && s.error == null) item { EmptyHint(l("No orders here. Scan a car to open one.", "لا توجد طلبات. امسح سيارة لفتح طلب."), Icons.AutoMirrored.Outlined.ReceiptLong) }
        items(s.items, key = { it.id }) { o -> OrderCard(o, (now - s.loadedAt) / 1000) { nav.openOrder(o.id, Screen.InProgress) } }
    }
}

@Composable
fun OrderCard(order: OrderSummary, tick: Long, onClick: () -> Unit) {
    val (label, color) = orderStatusLabel(order.status)
    GlassCard(onClick = onClick, padding = 16.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            KuwaitPlate(order.vehicle.plateCode, order.vehicle.plateNumber, scale = 0.5f)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text("${order.number} · ${order.vehicle.title}", style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk, maxLines = 1)
                Text(order.services.joinToString(" · ").ifBlank { order.customer?.name ?: "—" }, style = MaterialTheme.typography.bodyMedium, color = CarColors.TextSecondary, maxLines = 1)
            }
        }
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusPill(label, color)
            Spacer(Modifier.width(8.dp))
            if (order.status == "in_progress") {
                Icon(Icons.Outlined.Timer, null, tint = CarColors.TextSecondary, modifier = Modifier.size(14.dp))
                Text(" ${clock(order.elapsedSeconds + tick)}", style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
            }
            if (order.progress.total > 0) Text("  ${order.progress.done}/${order.progress.total}", style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
            Spacer(Modifier.weight(1f))
            Text(money(order.totalFils), style = MaterialTheme.typography.titleMedium, color = CarColors.Navy)
        }
    }
}

/** Worker home: my active jobs, or the whole branch. */
@Composable
fun HomeOrders(nav: StationNav, repo: StationRepository) {
    var mine by remember { mutableIntStateOf(0) }
    val vm = viewModel(key = if (mine == 0) "orders-mine" else "orders-branch") { OrdersViewModel(repo, mine = mine == 0) }
    val s by vm.state.collectAsStateWithLifecycle()
    val now = rememberNow()
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SectionTitle(l("Active orders", "الطلبات النشطة"))
        SegmentedTabs(listOf(l("Mine", "طلباتي"), l("All branch", "كل الفرع")), mine, { mine = it })
        ErrorNote(s.error)
        if (!s.loading && s.items.isEmpty() && s.error == null) EmptyHint(l("No active orders. Tap Scan to start one.", "لا توجد طلبات نشطة. اضغط مسح للبدء."), Icons.Outlined.DirectionsCar)
        s.items.take(5).forEach { o -> OrderCard(o, (now - s.loadedAt) / 1000) { nav.openOrder(o.id, Screen.InProgress) } }
    }
}
