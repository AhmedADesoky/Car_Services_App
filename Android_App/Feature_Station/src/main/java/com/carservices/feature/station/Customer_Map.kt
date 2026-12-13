package com.carservices.feature.station

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.EmptyHint
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.Avatar
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.KuwaitPlate
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.l

private enum class PartState(val en: String, val ar: String, val color: Color) {
    Ok("No record", "لا يوجد سجل", CarColors.Navy.copy(alpha = 0.06f)), Checked("Checked", "تم الفحص", CarColors.TealGlow),
    Repaired("Repaired", "تم الإصلاح", CarColors.Teal), Replaced("Replaced", "تم الاستبدال", CarColors.Navy),
    Attention("Needs attention", "يحتاج متابعة", CarColors.Orange),
}

private fun stateOf(outcome: String?) = when (outcome) {
    "repaired" -> PartState.Repaired; "replaced" -> PartState.Replaced; "attention" -> PartState.Attention; "checked" -> PartState.Checked
    else -> PartState.Ok
}

/** A tappable part of the top-view car (server id from CAR_PARTS), in fractions of the drawing box. */
private data class CarZone(val id: String, val en: String, val ar: String, val box: Rect)

private val zones = listOf(
    CarZone("fb", "Front bumper", "الصدام الأمامي", Rect(0.22f, 0.02f, 0.78f, 0.09f)),
    CarZone("hood", "Hood", "الكبوت", Rect(0.24f, 0.10f, 0.76f, 0.19f)),
    CarZone("eng", "Engine", "المحرك", Rect(0.24f, 0.20f, 0.76f, 0.30f)),
    CarZone("wfl", "Front-left wheel", "العجلة الأمامية اليسرى", Rect(0.06f, 0.14f, 0.20f, 0.28f)),
    CarZone("wfr", "Front-right wheel", "العجلة الأمامية اليمنى", Rect(0.80f, 0.14f, 0.94f, 0.28f)),
    CarZone("dfl", "Front-left door", "الباب الأمامي الأيسر", Rect(0.19f, 0.36f, 0.28f, 0.53f)),
    CarZone("drl", "Rear-left door", "الباب الخلفي الأيسر", Rect(0.19f, 0.54f, 0.28f, 0.70f)),
    CarZone("roof", "Roof / cabin", "السقف / المقصورة", Rect(0.29f, 0.34f, 0.71f, 0.72f)),
    CarZone("dfr", "Front-right door", "الباب الأمامي الأيمن", Rect(0.72f, 0.36f, 0.81f, 0.53f)),
    CarZone("drr", "Rear-right door", "الباب الخلفي الأيمن", Rect(0.72f, 0.54f, 0.81f, 0.70f)),
    CarZone("wrl", "Rear-left wheel", "العجلة الخلفية اليسرى", Rect(0.06f, 0.70f, 0.20f, 0.84f)),
    CarZone("wrr", "Rear-right wheel", "العجلة الخلفية اليمنى", Rect(0.80f, 0.70f, 0.94f, 0.84f)),
    CarZone("trunk", "Trunk", "الشنطة", Rect(0.25f, 0.76f, 0.75f, 0.90f)),
    CarZone("rb", "Rear bumper", "الصدام الخلفي", Rect(0.22f, 0.91f, 0.78f, 0.98f)),
)

/* ======================================================================== 22 customer profile */

@Composable
fun CustomerProfileScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.customerId ?: return EmptyHint(l("No customer selected.", "لم يتم اختيار عميل."), Icons.Outlined.Person)
    val vm = viewModel(key = "customer-$id") { CustomerViewModel(repo, id, nav.vehicleId) }
    val s by vm.state.collectAsStateWithLifecycle()
    val c = s.customer
    var selected by remember { mutableStateOf(zones[0]) }
    val statuses = s.map.parts.associateBy { it.part }
    val context = LocalContext.current
    CarPage(title = c?.name ?: l("Customer", "العميل"), subtitle = c?.createdAt?.let { l("Customer since ${shortDate(it)}", "عميل منذ ${shortDate(it)}") }, onBack = nav::back,
        actions = {
            c?.phone?.let { phone ->
                GlassIconButton(Icons.Outlined.Phone, l("Call", "اتصال"), { context.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$phone"))) })
            }
        },
        bottomBar = {
            val v = c?.vehicles?.getOrNull(s.selectedVehicle)
            if (v != null) FloatingActionBar { CarButton(l("Start new order", "بدء طلب جديد"), { nav.openVehicle(v.id, Screen.Repairs) }, icon = Icons.Outlined.Add) }
        }) {
        item { ErrorNote(s.error) }
        if (c != null) {
            item {
                GlassCard(padding = 14.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(c.name, size = 52.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(c.phone ?: l("No mobile", "لا يوجد هاتف"), color = CarColors.NavyInk, fontWeight = FontWeight.SemiBold)
                            Text(l("${c.stats.visits} visits · ${money(c.stats.totalSpendFils)}", "${c.stats.visits} زيارة · ${money(c.stats.totalSpendFils)}"), color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    if (c.phone != null && LocalAccess.current.can("feature.whatsapp_receipts")) ToggleRow(l("WhatsApp receipts", "إيصالات واتساب"), l("Customer agreed", "وافق العميل"), Icons.AutoMirrored.Outlined.Chat, c.whatsappOptIn) { vm.setWhatsapp(it) }
                }
            }
            if (c.vehicles.isEmpty()) item { EmptyHint(l("No cars for this customer.", "لا توجد سيارات لهذا العميل."), Icons.Outlined.DirectionsCar) }
            else item { PillTabs(c.vehicles.map { v -> listOfNotNull(v.model ?: v.make, "${v.plateCode} / ${v.plateNumber}").joinToString(" · ") }, s.selectedVehicle, vm::selectVehicle) }
            c.vehicles.getOrNull(s.selectedVehicle)?.let { v ->
                item {
                    GlassCard {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(l("Service map", "خريطة الخدمة"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk, modifier = Modifier.weight(1f))
                            KuwaitPlate(v.plateCode, v.plateNumber, scale = 0.42f)
                        }
                        Spacer(Modifier.height(8.dp))
                        CarMap(selected, { stateOf(statuses[it.id]?.lastOutcome) }) { selected = it }
                        Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                            listOf(PartState.Repaired, PartState.Replaced, PartState.Attention).forEach { st ->
                                Row(verticalAlignment = Alignment.CenterVertically) { Dot(st.color); Spacer(Modifier.width(6.dp)); Text(l(st.en, st.ar), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary) }
                            }
                        }
                    }
                }
                item {
                    AnimatedContent(selected, transitionSpec = { fadeIn(tween(200)) togetherWith fadeOut(tween(150)) }, label = "part") { zone ->
                        val status = statuses[zone.id]
                        val st = stateOf(status?.lastOutcome)
                        GlassCard(padding = 14.dp) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(l(zone.en, zone.ar), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk, modifier = Modifier.weight(1f))
                                StatusPill(l(st.en, st.ar), if (st == PartState.Ok) CarColors.Outline else st.color)
                            }
                            val events = status?.history.orEmpty()
                            if (events.isEmpty()) Text(l("Nothing recorded for this part yet.", "لا يوجد سجل لهذا الجزء بعد."), color = CarColors.TextSecondary, modifier = Modifier.padding(top = 8.dp))
                            events.take(4).forEach { e ->
                                val es = stateOf(e.outcome)
                                CarRow(listOfNotNull(e.service, e.note).joinToString(" · ").ifBlank { l(es.en, es.ar) },
                                    listOfNotNull(shortDate(e.at), e.worker, e.orderNumber).joinToString(" · "), icon = Icons.Outlined.Build)
                            }
                        }
                    }
                }
                item { SectionTitle(l("Visits", "الزيارات"), action = l("History", "السجل")) { nav.openVehicle(v.id, Screen.History) } }
                item {
                    val visits = s.history.items.filter { it.status != "cancelled" }
                    GlassCard {
                        KeyValue(l("Last visit", "آخر زيارة"), shortDate(visits.firstOrNull()?.openedAt))
                        KeyValue(l("Average bill", "متوسط الفاتورة"), if (visits.isEmpty()) "—" else money(visits.sumOf { it.totalFils } / visits.size))
                        KeyValue(l("Favourite service", "الخدمة المفضلة"), c.stats.favouriteService ?: "—")
                    }
                }
            }
        }
    }
}

/** Top-view car drawn on a Canvas; 12 tappable zones, "needs attention" parts pulse. */
@Composable
private fun CarMap(selected: CarZone, stateFor: (CarZone) -> PartState, onSelect: (CarZone) -> Unit) {
    val pulse = rememberInfiniteTransition(label = "pulse")
    val a by pulse.animateFloat(0.35f, 0.95f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "a")
    Box(Modifier.fillMaxWidth().height(380.dp), contentAlignment = Alignment.Center) {
        Canvas(
            Modifier.width(230.dp).height(380.dp).pointerInput(Unit) {
                detectTapGestures { tap ->
                    val fx = tap.x / size.width; val fy = tap.y / size.height
                    zones.lastOrNull { it.box.contains(Offset(fx, fy)) }?.let(onSelect)
                }
            },
        ) {
            val w = size.width; val h = size.height
            fun r(p: Rect) = Rect(p.left * w, p.top * h, p.right * w, p.bottom * h)
            // body silhouette
            drawRoundRect(CarColors.Navy.copy(alpha = 0.04f), Offset(w * 0.18f, h * 0.02f), Size(w * 0.64f, h * 0.96f), CornerRadius(w * 0.2f, w * 0.2f))
            drawRoundRect(CarColors.Navy.copy(alpha = 0.25f), Offset(w * 0.18f, h * 0.02f), Size(w * 0.64f, h * 0.96f), CornerRadius(w * 0.2f, w * 0.2f), style = Stroke(1.5.dp.toPx()))
            zones.forEach { p ->
                val rect = r(p.box)
                val state = stateFor(p)
                val base = when (state) { PartState.Ok -> CarColors.Navy.copy(alpha = 0.05f); PartState.Attention -> state.color.copy(alpha = 0.25f * a + 0.1f); else -> state.color.copy(alpha = 0.22f) }
                val radius = CornerRadius(10.dp.toPx(), 10.dp.toPx())
                drawRoundRect(base, rect.topLeft, rect.size, radius)
                val outline = if (p == selected) CarColors.Navy else if (state == PartState.Ok) CarColors.Navy.copy(alpha = 0.12f) else state.color.copy(alpha = 0.7f)
                drawRoundRect(outline, rect.topLeft, rect.size, radius, style = Stroke((if (p == selected) 2.5f else 1.2f).dp.toPx()))
            }
        }
    }
}
