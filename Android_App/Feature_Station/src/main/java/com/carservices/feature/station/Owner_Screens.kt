package com.carservices.feature.station

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Money
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.TrendingUp
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.carservices.core.designsystem.Avatar
import com.carservices.core.designsystem.BarChart
import com.carservices.core.designsystem.BigNumber
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarDropdown
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.HairDivider
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.MeterBar
import com.carservices.core.designsystem.NavyCard
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SegmentedTabs
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.Sparkline
import com.carservices.core.designsystem.StatTile
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.Branch
import com.carservices.core.network.CashDrawer
import com.carservices.core.network.DrawerCloseRequest
import com.carservices.core.network.FinanceDashboard
import com.carservices.core.network.Movement
import com.carservices.core.network.OwnerDashboard
import com.carservices.core.network.PerformanceReport
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID
import kotlin.math.abs

/** Station-local "today" (Kuwait). The server decides the real business day; this is only for picking ranges. */
private fun stationToday(): LocalDate = LocalDate.now(ZoneId.of("Asia/Kuwait"))

@Composable
private fun monthName(period: String): String {
    val d = runCatching { LocalDate.parse("$period-01") }.getOrNull() ?: return period
    return d.month.getDisplayName(TextStyle.FULL, if (isAr()) Locale("ar") else Locale.ENGLISH) + " " + d.year
}

/** Branches the user can pick; empty while loading. */
@Composable
private fun rememberBranches(repo: StationRepository): List<Branch> {
    var list by remember { mutableStateOf<List<Branch>>(emptyList()) }
    LaunchedEffect(Unit) { (repo.call { branches() } as? ApiResult.Success)?.value?.let { list = it.items } }
    return list
}

/* ========================================================================== 16 owner dashboard */

@Composable
fun DashboardScreen(nav: StationNav, userName: String, stationName: String, isRoot: Boolean, repo: StationRepository) {
    var range by remember { mutableIntStateOf(0) }
    var branch by remember { mutableStateOf<Branch?>(null) }
    var data by remember { mutableStateOf<OwnerDashboard?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    val branches = rememberBranches(repo)
    LaunchedEffect(range, branch) {
        val r = repo.call { ownerDashboard(listOf("today", "week", "month")[range], branch?.id) }
        (r as? ApiResult.Success)?.value?.let { data = it }
        error = r.error()
    }
    val d = data
    CarPage(
        title = if (isRoot) listOf(l("Hello", "أهلاً"), userName.substringBefore(' ')).filter { it.isNotBlank() }.joinToString(", ") else Screen.Dashboard.title(),
        subtitle = if (isRoot) stationName.ifBlank { l("Owner dashboard", "لوحة المالك") } else null,
        onBack = if (isRoot) null else nav::back,
        actions = { GlassIconButton(Icons.Outlined.Notifications, l("Notifications", "الإشعارات"), { nav.open(Screen.Notifications) }) },
    ) {
        if (isRoot) item { SubscriptionBanner(nav) }
        item { SegmentedTabs(listOf(l("Today", "اليوم"), l("Week", "الأسبوع"), l("Month", "الشهر")), range, { range = it }) }
        item { ErrorNote(error) }
        item {
            NavyCard(onClick = if (LocalAccess.current.can(Screen.Finance)) ({ nav.open(Screen.Finance) }) else null) {
                Text(listOf(l("Revenue today", "إيراد اليوم"), l("Revenue · 7 days", "الإيراد · ٧ أيام"), l("Revenue · 30 days", "الإيراد · ٣٠ يوماً"))[range],
                    color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
                Row(verticalAlignment = Alignment.Bottom) {
                    BigNumber(money(d?.revenueFils ?: 0L), Color.White, 32)
                    Spacer(Modifier.width(10.dp))
                    d?.changePct?.let { pct ->
                        Text((if (pct >= 0) "+" else "") + "$pct%", color = if (pct >= 0) CarColors.Amber else CarColors.Orange,
                            fontWeight = FontWeight.Bold, modifier = Modifier.padding(bottom = 6.dp))
                    }
                }
                Spacer(Modifier.height(6.dp))
                val trend = d?.trend.orEmpty().map { it.revenueFils / 1000f }
                if (trend.size > 1) Sparkline(trend, color = CarColors.TealGlow)
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                StatTile("${d?.receipts ?: 0}", l("Cars paid", "سيارات مدفوعة"), Icons.Outlined.DirectionsCar, Modifier.weight(1f))
                StatTile(money(d?.averageTicketFils ?: 0L), l("Avg bill", "متوسط الفاتورة"), Icons.AutoMirrored.Outlined.ReceiptLong, Modifier.weight(1f))
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                val a = d?.attendance
                StatTile("${a?.present ?: 0}/${a?.team ?: 0}", l("On site today", "حضور اليوم"), Icons.Outlined.Groups, Modifier.weight(1f), accent = CarColors.Teal,
                    delta = a?.late?.takeIf { it > 0 }?.let { "$it ${l("late", "متأخر")}" })
                StatTile(d?.averageOrderMinutes?.let { "$it ${l("min", "د")}" } ?: "—", l("Avg order time", "متوسط وقت الطلب"), Icons.Outlined.Timer, Modifier.weight(1f), accent = CarColors.Amber)
            }
        }
        item {
            val o = d?.orders
            GlassCard(padding = 14.dp) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StatusPill("${o?.open ?: 0} ${l("waiting", "بالانتظار")}", CarColors.Navy)
                    StatusPill("${o?.working ?: 0} ${l("working", "قيد العمل")}", CarColors.Teal)
                    StatusPill("${o?.ready ?: 0} ${l("ready", "جاهزة")}", CarColors.Amber)
                }
            }
        }
        if (branches.size > 1) item {
            CarDropdown(l("Branch", "الفرع"), listOf<Branch?>(null) + branches, branch, { branch = it }, { it?.name ?: l("All branches", "كل الفروع") })
        }
        item {
            GlassCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(l("Daily revenue", "الإيراد اليومي"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk, modifier = Modifier.weight(1f))
                    Text(l("KWD", "د.ك"), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
                }
                Spacer(Modifier.height(10.dp))
                val last7 = d?.trend.orEmpty().takeLast(7)
                if (last7.isNotEmpty()) {
                    val locale = if (isAr()) Locale("ar") else Locale.ENGLISH
                    BarChart(last7.map { it.revenueFils / 1000f },
                        last7.map { runCatching { LocalDate.parse(it.day).dayOfWeek.getDisplayName(TextStyle.SHORT, locale) }.getOrDefault("") })
                }
            }
        }
        item { SectionTitle(l("Top services", "أكثر الخدمات")) }
        item {
            GlassCard {
                val top = d?.topServices.orEmpty()
                val max = (top.maxOfOrNull { it.revenueFils } ?: 1L).coerceAtLeast(1L)
                if (top.isEmpty()) Text(l("No sales in this period yet.", "لا توجد مبيعات في هذه الفترة بعد."), color = CarColors.TextSecondary)
                top.forEach { s ->
                    Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(if (isAr()) s.nameAr ?: s.nameEn else s.nameEn, color = CarColors.NavyInk, modifier = Modifier.width(110.dp), maxLines = 1)
                        MeterBar(s.revenueFils / max.toFloat(), Modifier.weight(1f))
                        Text("${s.qty}", color = CarColors.TextSecondary, modifier = Modifier.padding(start = 10.dp).width(28.dp), fontSize = 13.sp)
                    }
                }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                listOf(Screen.Attendance, Screen.Performance, Screen.Drawer).forEach { s ->
                    GlassCard(Modifier.weight(1f), onClick = { nav.open(s) }, padding = 14.dp) {
                        com.carservices.core.designsystem.Glyph(s.icon, size = 36.dp)
                        Spacer(Modifier.height(8.dp))
                        Text(s.title(), style = MaterialTheme.typography.labelMedium, color = CarColors.NavyInk, maxLines = 2)
                    }
                }
            }
        }
    }
}

/* ========================================================================== 18 performance */

@Composable
fun PerformanceScreen(nav: StationNav, repo: StationRepository) {
    var range by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<PerformanceReport?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    LaunchedEffect(range) {
        val to = stationToday()
        val from = to.minusDays(listOf(6L, 29L, 89L)[range])
        val r = repo.call { performance(from.toString(), to.toString()) }
        (r as? ApiResult.Success)?.value?.let { data = it }
        error = r.error()
    }
    CarPage(title = Screen.Performance.title(), subtitle = data?.let { "${it.from} → ${it.to}" }, onBack = nav::back) {
        item { SegmentedTabs(listOf(l("Week", "أسبوع"), l("Month", "شهر"), l("Quarter", "ربع سنة")), range, { range = it }) }
        item { ErrorNote(error) }
        val workers = data?.workers.orEmpty()
        val best = (workers.maxOfOrNull { it.serviceRevenueFils } ?: 1L).coerceAtLeast(1L)
        if (data != null && workers.isEmpty()) item { GlassCard { Text(l("No team members in your branches.", "لا يوجد موظفون في فروعك."), color = CarColors.TextSecondary) } }
        items(workers, key = { it.userId }) { w ->
            GlassCard(padding = 14.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(w.name)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(w.name, style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                        Text("${w.servicesDone} ${l("services", "خدمة")} · ${w.daysPresent} ${l("days", "يوم")}" +
                            (if (w.lateDays > 0) " · ${w.lateDays} ${l("late", "تأخير")}" else ""),
                            color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                    }
                    Text(money(w.serviceRevenueFils), color = CarColors.Navy, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(w.averageServiceMinutes?.let { "$it ${l("min/job", "د/عمل")}" } ?: "—", style = MaterialTheme.typography.labelMedium,
                        color = CarColors.TextSecondary, modifier = Modifier.width(80.dp))
                    MeterBar(w.serviceRevenueFils / best.toFloat(), Modifier.weight(1f))
                }
            }
        }
    }
}

/* ============================================================================ 23 finance */

@Composable
fun FinanceScreen(nav: StationNav, repo: StationRepository, isRoot: Boolean = false) {
    var data by remember { mutableStateOf<FinanceDashboard?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    val today = remember { stationToday() }
    LaunchedEffect(Unit) {
        val r = repo.call { financeDashboard(today.withDayOfMonth(1).toString(), today.toString()) }
        (r as? ApiResult.Success)?.value?.let { data = it }
        error = r.error()
    }
    val d = data
    CarPage(title = Screen.Finance.title(), subtitle = monthName(today.toString().take(7)), onBack = if (isRoot) null else nav::back) {
        if (isRoot) item { SubscriptionBanner(nav) }
        item { ErrorNote(error) }
        item {
            NavyCard {
                Text(l("Revenue after refunds", "الإيراد بعد المرتجعات"), color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
                BigNumber(money(d?.netAfterRefundsFils ?: 0L), Color.White, 32)
                Spacer(Modifier.height(10.dp))
                Row {
                    FinanceMini(l("Cash", "نقدي"), money(d?.byMethod?.cashFils ?: 0L), Modifier.weight(1f))
                    FinanceMini(l("KNET & card", "كي نت وبطاقة"), money((d?.byMethod?.knetFils ?: 0L) + (d?.byMethod?.cardFils ?: 0L)), Modifier.weight(1f))
                }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                val gross = (d?.grossFils ?: 0L).coerceAtLeast(1L)
                val knetPct = ((d?.byMethod?.knetFils ?: 0L) * 100 / gross).toInt()
                StatTile("$knetPct%", l("Paid by KNET", "مدفوع بـ كي نت"), Icons.Outlined.CreditCard, Modifier.weight(1f))
                StatTile(money(d?.refundsFils ?: 0L), l("Refunds", "مرتجعات"), Icons.AutoMirrored.Outlined.Undo, Modifier.weight(1f), accent = CarColors.Orange)
            }
        }
        if ((d?.byBranch?.size ?: 0) > 1) item {
            GlassCard {
                Text(l("By branch", "حسب الفرع"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                d!!.byBranch.forEach { b -> KeyValue(b.branch, money(b.revenueFils)) }
            }
        }
        item {
            GlassCard {
                Text(l("Cash drawer this month", "الخزينة هذا الشهر"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                KeyValue(l("Closes", "إغلاقات"), "${d?.drawer?.closes ?: 0}")
                KeyValue(l("Short", "عجز"), money(abs(d?.drawer?.shortFils ?: 0L)), valueColor = CarColors.Orange)
                KeyValue(l("Over", "زيادة"), money(d?.drawer?.overFils ?: 0L))
            }
        }
        item {
            val access = LocalAccess.current
            GlassCard(padding = 8.dp) {
                if (access.can(Screen.Payments)) CarRow(Screen.Payments.title(), l("${d?.receipts ?: 0} receipts · ${d?.refunds ?: 0} refunds", "${d?.receipts ?: 0} فاتورة · ${d?.refunds ?: 0} مرتجع"),
                    icon = Icons.Outlined.CreditCard, onClick = { nav.open(Screen.Payments) })
                if (access.can(Screen.Drawer)) CarRow(Screen.Drawer.title(), l("Count and close today's cash", "عدّ وإغلاق نقد اليوم"), icon = Icons.Outlined.AccountBalanceWallet, onClick = { nav.open(Screen.Drawer) })
                if (access.can(Screen.Excel)) CarRow(l("Export for accountant", "تصدير للمحاسب"), "Excel · PDF", icon = Icons.Outlined.TrendingUp, onClick = { nav.open(Screen.Excel) })
            }
        }
    }
}

@Composable
private fun FinanceMini(label: String, value: String, modifier: Modifier) = Column(modifier) {
    Text(label, color = Color.White.copy(alpha = 0.6f), style = MaterialTheme.typography.labelMedium)
    Text(value, color = Color.White, fontWeight = FontWeight.Bold)
}

/* ================================================================= 24 payments & corrections */

@Composable
fun PaymentsScreen(nav: StationNav, repo: StationRepository) {
    var filter by remember { mutableIntStateOf(0) }
    var items by remember { mutableStateOf<List<Movement>>(emptyList()) }
    var cursor by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    val scope = rememberCoroutineScope()
    val kind = listOf("all", "cash", "knet", "card", "refunds")[filter]
    LaunchedEffect(filter) {
        items = emptyList(); cursor = null
        val r = repo.call { movements(kind) }
        (r as? ApiResult.Success)?.value?.let { items = it.items; cursor = it.nextCursor }
        error = r.error()
    }
    CarPage(title = Screen.Payments.title(), onBack = nav::back) {
        item { PillTabs(listOf(l("All", "الكل"), l("Cash", "نقدي"), l("KNET", "كي نت"), l("Card", "بطاقة"), l("Refunds", "مرتجعات")), filter, { filter = it }) }
        item { ErrorNote(error) }
        items(items, key = { it.kind + it.id }) { m ->
            val refund = m.kind == "refund"
            val method = when (m.method) { "cash" -> l("Cash", "نقدي"); "knet" -> l("KNET", "كي نت"); else -> l("Card", "بطاقة") }
            GlassCard(padding = 10.dp) {
                CarRow(if (refund) m.refundNumber ?: m.receipt else m.receipt,
                    listOfNotNull(m.plateKey.ifBlank { null }, m.at.drop(11).take(5), m.by, m.reason).joinToString(" · "),
                    icon = if (refund) Icons.AutoMirrored.Outlined.Undo else if (m.method == "cash") Icons.Outlined.Money else Icons.Outlined.CreditCard) {
                    Column(horizontalAlignment = Alignment.End) {
                        Text((if (refund) "-" else "") + money(m.amountFils), fontWeight = FontWeight.Bold, color = if (refund) CarColors.Orange else CarColors.Navy)
                        Text(method, style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
                    }
                }
            }
        }
        if (cursor != null) item {
            CarButton(l("Show more", "عرض المزيد"), {
                scope.launch {
                    val r = repo.call { movements(kind, cursor = cursor) }
                    (r as? ApiResult.Success)?.value?.let { items = items + it.items; cursor = it.nextCursor }
                    error = r.error()
                }
            }, tone = CarColors.Teal)
        }
        if (items.isEmpty() && error == null) item { GlassCard { Text(l("Nothing here yet.", "لا يوجد شيء بعد."), color = CarColors.TextSecondary) } }
    }
}

/* ========================================================================= S11 cash drawer */

@Composable
fun CashDrawerScreen(nav: StationNav, repo: StationRepository) {
    val branches = rememberBranches(repo)
    var branch by remember { mutableStateOf<Branch?>(null) }
    var drawer by remember { mutableStateOf<CashDrawer?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var counted by remember { mutableStateOf("") }
    var opening by remember { mutableStateOf("") }
    var left by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val closeKey = remember(branch) { UUID.randomUUID().toString() }      // one per close attempt: a retry never closes twice
    val scope = rememberCoroutineScope()
    LaunchedEffect(branches) { if (branch == null) branch = branches.firstOrNull() }
    LaunchedEffect(branch) {
        val b = branch ?: return@LaunchedEffect
        val r = repo.call { cashDrawer(b.id) }
        (r as? ApiResult.Success)?.value?.let { drawer = it }
        error = r.error()
    }
    val d = drawer
    val open = d?.status == "open"
    val openingFils: Long = d?.previousLeftFils ?: parseKwd(opening) ?: 0L
    val expected = if (open) openingFils + (d?.cashSalesFils ?: 0L) - (d?.cashRefundsFils ?: 0L) else d?.expectedFils ?: 0L
    val countedFils = parseKwd(counted)
    val diff = if (open) countedFils?.let { it - expected } else d?.differenceFils
    val needsNote = open && diff != null && abs(diff) > (d?.noteAboveFils ?: 1000L) && note.isBlank()
    CarPage(
        title = Screen.Drawer.title(),
        subtitle = listOfNotNull(d?.date, branch?.name).joinToString(" · ").ifBlank { null },
        onBack = nav::back,
        bottomBar = {
            if (open) FloatingActionBar {
                CarButton(if (busy) l("Closing…", "جارٍ الإغلاق…") else l("Close the drawer", "إغلاق الخزينة"), {
                    val b = branch ?: return@CarButton
                    val c = countedFils ?: return@CarButton
                    busy = true
                    scope.launch {
                        val body = DrawerCloseRequest(b.id, c, leftFils = parseKwd(left), note = note.trim().ifBlank { null },
                            openingFloatFils = if (d?.previousLeftFils == null) openingFils else null)
                        val r = repo.call { closeDrawer(body, closeKey) }
                        (r as? ApiResult.Success)?.value?.let { drawer = it }
                        error = r.error()
                        busy = false
                    }
                }, icon = Icons.Outlined.Lock, enabled = !busy && countedFils != null && !needsNote)
            }
        },
    ) {
        if (branches.size > 1) item { CarDropdown(l("Branch", "الفرع"), branches, branch, { branch = it; drawer = null }, { it.name }) }
        item { ErrorNote(error) }
        item {
            GlassCard {
                if (d?.status == "closed") StatusPill(l("Closed", "مغلقة") + (d.closedBy?.let { " · $it" } ?: ""), CarColors.Teal)
                KeyValue(l("Opening float", "رصيد الافتتاح"), money(if (open) openingFils else d?.openingFloatFils ?: 0L))
                KeyValue(l("Cash sales", "مبيعات نقدية"), money(d?.cashSalesFils ?: 0L))
                KeyValue(l("Cash refunds", "مرتجعات نقدية"), "-" + money(d?.cashRefundsFils ?: 0L))
                HairDivider()
                KeyValue(l("Expected in drawer", "المتوقع في الخزينة"), money(expected), strong = true)
                KeyValue(l("KNET · card (not in drawer)", "كي نت · بطاقة (خارج الخزينة)"), money((d?.knetFils ?: 0L) + (d?.cardFils ?: 0L)))
                KeyValue(l("Receipts", "الفواتير"), "${d?.receipts ?: 0}")
            }
        }
        if (open && d?.previousLeftFils == null) item {
            SoftField(l("Opening float (first close)", "رصيد الافتتاح (أول إغلاق)"), opening, { opening = it }, icon = Icons.Outlined.AccountBalanceWallet,
                placeholder = "0.000", keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal)
        }
        if (open) item {
            SoftField(l("Counted cash", "النقد المعدود"), counted, { counted = it }, icon = Icons.Outlined.Money, placeholder = "0.000",
                keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal)
        }
        if (d?.status == "closed") item { GlassCard { KeyValue(l("Counted cash", "النقد المعدود"), money(d.countedFils ?: 0L), strong = true); KeyValue(l("Left in drawer", "المتروك في الخزينة"), money(d.leftFils ?: 0L)) } }
        item {
            GlassCard(padding = 14.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(l("Difference", "الفرق"), color = CarColors.TextSecondary, modifier = Modifier.weight(1f))
                    Text(diff?.let { (if (it > 0) "+" else if (it < 0) "-" else "") + money(abs(it)) } ?: "—",
                        color = when { diff == null || diff == 0L -> CarColors.Teal; diff < 0 -> CarColors.Orange; else -> CarColors.Amber }, fontWeight = FontWeight.ExtraBold)
                }
                Text(l("A note is required for differences over 1 KWD.", "يلزم كتابة ملاحظة للفروق أكبر من ١ د.ك."), style = MaterialTheme.typography.bodyMedium,
                    color = if (needsNote) CarColors.Orange else CarColors.TextSecondary)
            }
        }
        if (open) item { SoftField(l("Left in drawer for tomorrow", "المتروك في الخزينة للغد"), left, { left = it }, placeholder = "0.000", keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal) }
        if (open) item { SoftField(l("Note", "ملاحظة"), note, { note = it }, placeholder = l("e.g. change given to customer", "مثال: فكة للعميل"), singleLine = false) }
        val closedNote = d?.note
        if (d?.status == "closed" && !closedNote.isNullOrBlank()) item { GlassCard { Text(closedNote, color = CarColors.NavyInk) } }
    }
}
