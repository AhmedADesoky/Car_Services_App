package com.carservices.feature.station

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.automirrored.outlined.Login
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.TableView
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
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
import com.carservices.core.designsystem.Glyph
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.LiveDot
import com.carservices.core.designsystem.MeterBar
import com.carservices.core.designsystem.NavyCard
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SegmentedTabs
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.AppNotification
import com.carservices.core.network.AuditEntry
import com.carservices.core.network.NotifyPrefs
import com.carservices.core.network.ReadRequest
import com.carservices.core.network.SettingsPatch
import com.carservices.core.network.StationPlan
import com.carservices.core.network.StationSettings
import com.carservices.core.network.SupportAccess
import com.carservices.core.network.SupportGrantRequest
import com.carservices.core.network.UsageCount
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Duration
import java.time.OffsetDateTime

/* ------------------------------------------------------------------------------------ helpers */

/** "5 min" / "3 h" / "12 Oct" from an ISO time. */
@Composable
fun ago(iso: String?): String {
    val t = iso?.let { runCatching { OffsetDateTime.parse(it) }.getOrNull() } ?: return shortDate(iso)
    val m = Duration.between(t, OffsetDateTime.now()).toMinutes()
    return when {
        m < 1 -> l("now", "الآن")
        m < 60 -> l("$m min", "$m د")
        m < 24 * 60 -> l("${m / 60} h", "${m / 60} س")
        else -> shortDate(iso)
    }
}

/* ====================================================================== 25 Excel import/export */

private data class Dataset(val code: String, val en: String, val ar: String, val needs: List<String>, val dated: Boolean)

private val DATASETS = listOf(
    Dataset("payments", "Payments", "المدفوعات", listOf("payments.view"), true),
    Dataset("orders", "Orders", "الطلبات", listOf("orders.view"), true),
    Dataset("journal", "Journal", "القيود", listOf("reports.finance"), true),
    Dataset("customers", "Customers", "العملاء", listOf("customers.view"), false),
    Dataset("services", "Price list", "قائمة الأسعار", emptyList(), false),
    Dataset("workers", "Workers", "العمال", listOf("workers.view"), false),
)

/**
 * 25 - export for the accountant. The server builds the file (xlsx / csv / finance PDF), checks the permission and
 * the branch scope, masks phone numbers for non-owners and writes an audit entry. The phone saves it where the
 * user picks (Downloads, Drive...) - nothing is kept by the app.
 */
@Composable
fun ExcelScreen(nav: StationNav, repo: StationRepository) {
    val access = LocalAccess.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val ar = isAr()
    val sets = remember(access) { DATASETS.filter { access.can(*it.needs.toTypedArray()) } }
    var what by remember { mutableStateOf(sets.firstOrNull()) }
    var format by remember { mutableIntStateOf(0) }        // 0 xlsx, 1 csv, 2 pdf
    var range by remember { mutableIntStateOf(0) }         // 0 this month, 1 last month
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var saved by remember { mutableStateOf<String?>(null) }
    val canPdf = access.can("reports.finance")
    val pdf = format == 2

    fun span(): Pair<String, String> {
        val today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kuwait"))
        return if (range == 0) today.withDayOfMonth(1).toString() to today.toString()
        else today.minusMonths(1).withDayOfMonth(1).let { it.toString() to it.withDayOfMonth(it.lengthOfMonth()).toString() }
    }

    fun write(uri: Uri?) {
        if (uri == null) return
        busy = true; error = null; saved = null
        scope.launch {
            val (from, to) = span()
            val d = what
            val r = if (pdf) repo.call { financePdf(from, to, if (ar) "ar" else "en") }
                    else repo.call { export(d!!.code, if (format == 1) "csv" else "xlsx", from.takeIf { d.dated }, to.takeIf { d.dated }, if (ar) "ar" else "en") }
            when (r) {
                is ApiResult.Success -> {
                    val ok = withContext(Dispatchers.IO) {
                        runCatching { r.value.use { body -> context.contentResolver.openOutputStream(uri)?.use { out -> body.byteStream().copyTo(out) } } }.isSuccess
                    }
                    if (ok) saved = uri.lastPathSegment else error = UiError("SAVE_FAILED")
                }
                else -> error = r.error()
            }
            busy = false
        }
    }

    val mime = when (format) { 1 -> "text/csv"; 2 -> "application/pdf"; else -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(mime)) { write(it) }

    CarPage(title = Screen.Excel.title(), onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                CarButton(if (busy) l("Preparing…", "جارٍ التجهيز…") else l("Download file", "تنزيل الملف"), {
                    val (from, to) = span()
                    val name = if (pdf) "finance_${from}_$to.pdf" else "${what?.code}_${if (what?.dated == true) "${from}_$to" else to}.${if (format == 1) "csv" else "xlsx"}"
                    picker.launch(name)
                }, icon = if (pdf) Icons.Outlined.PictureAsPdf else Icons.Outlined.Download, enabled = !busy && (pdf || what != null))
            }
        }) {
        item { SegmentedTabs(listOfNotNull(l("Excel", "Excel"), l("CSV", "CSV"), if (canPdf) l("Finance PDF", "PDF مالي") else null), format, { format = it }) }
        if (!pdf) item {
            CarDropdown(l("Data", "البيانات"), sets, what, { what = it }, { l(it.en, it.ar) }, icon = Icons.Outlined.TableView)
        }
        if (pdf || what?.dated == true) item { PillTabs(listOf(l("This month", "هذا الشهر"), l("Last month", "الشهر الماضي")), range, { range = it }) }
        item { ErrorNote(error) }
        saved?.let { item { GlassCard(padding = 12.dp) { CarRow(l("Saved", "تم الحفظ"), it, icon = Icons.Outlined.CloudDone) } } }
        item {
            GlassCard(padding = 14.dp) {
                Text(l("Amounts are in KWD with 3 decimals. Phone numbers are hidden except for the owner. Every export is recorded in the activity log.",
                    "المبالغ بالدينار بثلاث خانات عشرية. أرقام الهواتف مخفية إلا للمالك. كل تصدير يُسجل في سجل النشاط."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
            }
        }
        item {
            GlassCard(padding = 8.dp) {
                CarRow(l("Import from Excel", "استيراد من Excel"), l("Coming in a later update", "قريباً في تحديث لاحق"), icon = Icons.Outlined.UploadFile)
            }
        }
    }
}

/* ========================================================================== 26 activity log */

@Composable
private fun auditText(e: AuditEntry): Pair<String, ImageVector> {
    val a = e.action
    val icon = when {
        a.startsWith("receipt.") || a.startsWith("cash.") || a.startsWith("journal.") -> Icons.Outlined.Payments
        a.startsWith("session.") || a.startsWith("auth.") -> Icons.AutoMirrored.Outlined.Login
        a.startsWith("worker.") || a.startsWith("staff.") || a.startsWith("user.") || a.startsWith("role.") || a.startsWith("attendance.") -> Icons.Outlined.People
        a.startsWith("data.") -> Icons.Outlined.Download
        a.contains("refund") -> Icons.AutoMirrored.Outlined.Undo
        else -> Icons.Outlined.Edit
    }
    val nice = a.replace('_', ' ').split('.').joinToString(" · ") { it.replaceFirstChar(Char::uppercase) }
    return nice to icon
}

@Composable
fun ActivityScreen(nav: StationNav, repo: StationRepository) {
    var filter by remember { mutableIntStateOf(0) }
    val items = remember { mutableStateListOf<AuditEntry>() }
    var next by remember { mutableStateOf<Long?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var loading by remember { mutableStateOf(true) }
    val scope = rememberCoroutineScope()
    val category = listOf(null, "money", "team", "sign_ins", "settings")[filter]

    suspend fun load(more: Boolean) {
        loading = true
        val r = repo.call { audit(category, if (more) next else null) }
        if (r is ApiResult.Success) { if (!more) items.clear(); items.addAll(r.value.items); next = r.value.nextBeforeSeq }
        error = r.error(); loading = false
    }
    LaunchedEffect(filter) { load(false) }

    CarPage(title = Screen.Activity.title(), onBack = nav::back) {
        item { PillTabs(listOf(l("All", "الكل"), l("Money", "المال"), l("Team", "الفريق"), l("Sign-ins", "الدخول"), l("Settings", "الإعدادات")), filter, { filter = it }) }
        item { ErrorNote(error) }
        if (!loading && items.isEmpty() && error == null) item { EmptyHint(l("Nothing recorded yet.", "لا يوجد شيء مسجل بعد."), Icons.Outlined.Tune) }
        items(items, key = { it.seq }) { e ->
            val (text, icon) = auditText(e)
            GlassCard(padding = 8.dp) { CarRow(text, "${e.actorName ?: l("System", "النظام")} · ${ago(e.at)}", icon = icon) }
        }
        if (next != null) item { GhostButton(if (loading) l("Loading…", "جارٍ التحميل…") else l("Show older", "عرض الأقدم"), { if (!loading) scope.launch { load(true) } }, Modifier.fillMaxWidth()) }
    }
}

/* ========================================================================= S5 notifications */

@Composable
private fun notificationIcon(kind: String): ImageVector = when (kind) {
    "order.ready" -> Icons.Outlined.DirectionsCar
    "attendance.late" -> Icons.Outlined.Schedule
    "receipt.refund" -> Icons.AutoMirrored.Outlined.Undo
    "drawer.not_closed" -> Icons.Outlined.Payments
    else -> Icons.Outlined.Notifications
}

@Composable
fun NotificationsScreen(nav: StationNav, repo: StationRepository) {
    val items = remember { mutableStateListOf<AppNotification>() }
    var unread by remember { mutableIntStateOf(0) }
    var next by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var loading by remember { mutableStateOf(true) }
    val scope = rememberCoroutineScope()
    val access = LocalAccess.current

    suspend fun load(more: Boolean) {
        loading = true
        val r = repo.call { notifications(if (more) next else null) }
        if (r is ApiResult.Success) { if (!more) items.clear(); items.addAll(r.value.items); next = r.value.nextCursor; unread = r.value.unread }
        error = r.error(); loading = false
    }
    LaunchedEffect(Unit) { load(false) }

    fun open(n: AppNotification) {
        if (n.readAt == null) scope.launch {
            if (repo.call { markRead(ReadRequest(ids = listOf(n.id))) } is ApiResult.Success) {
                val i = items.indexOfFirst { it.id == n.id }
                if (i >= 0) items[i] = n.copy(readAt = "now"); unread = (unread - 1).coerceAtLeast(0)
            }
        }
        when (n.kind) {
            "order.ready" -> n.data["orderId"]?.let { if (access.can(Screen.Checkout)) nav.openOrder(it, Screen.Checkout) else nav.openOrder(it, Screen.InProgress) }
            "attendance.late" -> if (access.can(Screen.Attendance)) nav.open(Screen.Attendance)
            "receipt.refund" -> if (access.can(Screen.Payments)) nav.open(Screen.Payments)
            "drawer.not_closed" -> if (access.can(Screen.Drawer)) nav.open(Screen.Drawer)
        }
    }

    CarPage(title = Screen.Notifications.title(), subtitle = if (unread > 0) l("$unread unread", "$unread غير مقروء") else null, onBack = nav::back) {
        item {
            SectionTitle(l("Latest", "الأحدث"), action = if (unread > 0) l("Mark all read", "تعليم الكل كمقروء") else null, onAction = {
                scope.launch { if (repo.call { markRead(ReadRequest(all = true)) } is ApiResult.Success) load(false) }
            })
        }
        item { ErrorNote(error) }
        if (!loading && items.isEmpty() && error == null) item { EmptyHint(l("No notifications yet.", "لا توجد إشعارات بعد."), Icons.Outlined.Notifications) }
        items(items, key = { it.id }) { n ->
            GlassCard(padding = 8.dp) {
                CarRow(l(n.titleEn, n.titleAr), ago(n.createdAt), icon = notificationIcon(n.kind), onClick = { open(n) }) {
                    if (n.readAt == null) LiveDot(CarColors.Orange)
                }
            }
        }
        if (next != null) item { GhostButton(l("Show older", "عرض الأقدم"), { if (!loading) scope.launch { load(true) } }, Modifier.fillMaxWidth()) }
    }
}

/* ============================================================================== S6 settings */

@Composable
fun SettingsScreen(nav: StationNav, repo: StationRepository) {
    var s by remember { mutableStateOf<StationSettings?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val access = LocalAccess.current
    LaunchedEffect(Unit) { val r = repo.call { stationSettings() }; (r as? ApiResult.Success)?.value?.let { s = it }; error = r.error() }

    fun save(patch: SettingsPatch) {
        val cur = s ?: return
        busy = true
        scope.launch {
            val r = repo.call { updateStationSettings(patch.copy(version = cur.version)) }
            when (r) {
                is ApiResult.Success -> { s = r.value; error = null }
                else -> {
                    error = r.error()
                    if (r is ApiResult.Failure && r.problem.code == "VERSION_CONFLICT") (repo.call { stationSettings() } as? ApiResult.Success)?.value?.let { s = it }
                }
            }
            busy = false
        }
    }
    fun notify(change: (NotifyPrefs) -> NotifyPrefs) { s?.let { save(SettingsPatch(notify = change(it.notify))) } }

    CarPage(title = Screen.Settings.title(), onBack = nav::back) {
        item { ErrorNote(error) }
        repo.logo?.let { cache -> item { SectionTitle(l("Brand", "الهوية")) }; item { StationLogoCard(cache) } }
        val st = s
        if (st != null) {
            item { SectionTitle(l("Receipts", "الإيصالات")) }
            item {
                GlassCard(padding = 8.dp) {
                    ToggleRow(l("Logo on receipts", "الشعار على الإيصالات"), null, Icons.AutoMirrored.Outlined.ReceiptLong, st.receiptLogo) { if (!busy) save(SettingsPatch(receiptLogo = it)) }
                    ToggleRow(l("Ask for rating after payment", "طلب تقييم بعد الدفع"), null, Icons.Outlined.Tune, st.askRating) { if (!busy) save(SettingsPatch(askRating = it)) }
                }
            }
            item { SectionTitle(l("Notifications for the team", "إشعارات الفريق")) }
            item {
                GlassCard(padding = 8.dp) {
                    ToggleRow(l("Car ready to pay", "سيارة جاهزة للدفع"), l("To who takes payments in that branch", "لمن يحصّل في ذلك الفرع"), Icons.Outlined.DirectionsCar, st.notify.orderReady) { if (!busy) notify { p -> p.copy(orderReady = it) } }
                    ToggleRow(l("Late check-in", "حضور متأخر"), l("To who sees attendance", "لمن يرى الحضور"), Icons.Outlined.Schedule, st.notify.lateCheckIn) { if (!busy) notify { p -> p.copy(lateCheckIn = it) } }
                    ToggleRow(l("Refunds", "المرتجعات"), l("To finance", "للمالية"), Icons.AutoMirrored.Outlined.Undo, st.notify.refunds) { if (!busy) notify { p -> p.copy(refunds = it) } }
                    ToggleRow(l("Cash drawer not closed", "الخزينة لم تُغلق"), l("Next morning", "صباح اليوم التالي"), Icons.Outlined.Payments, st.notify.drawerReminder) { if (!busy) notify { p -> p.copy(drawerReminder = it) } }
                    ToggleRow(l("Plate model updates", "تحديثات نموذج اللوحات"), l("New model ready, accuracy drop - to the owner", "نموذج جديد جاهز، انخفاض الدقة - للمالك"), Icons.Outlined.AutoAwesome, st.notify.aiModels) { if (!busy) notify { p -> p.copy(aiModels = it) } }
                }
            }
            item { SectionTitle(l("Connections", "الاتصالات")) }
            item {
                GlassCard(padding = 8.dp) {
                    CarRow("WhatsApp Business", l("Receipts to customers", "إيصالات للعملاء"), icon = Icons.AutoMirrored.Outlined.Chat) {
                        if (st.whatsapp.configured) StatusPill(l("Connected", "متصل"), CarColors.Teal) else StatusPill(l("Not set up", "غير مُعد"), CarColors.Amber)
                    }
                    CarRow(l("KNET terminal", "جهاز كي نت"), l("Type the approval number from the terminal slip", "اكتب رقم الموافقة من إيصال الجهاز"), icon = Icons.Outlined.CreditCard) { StatusPill(l("Manual", "يدوي"), CarColors.Amber) }
                    CarRow(l("Push notifications", "الإشعارات الفورية"), "Android · iPhone", icon = Icons.Outlined.NotificationsActive) {
                        val on = st.push.android || st.push.ios
                        StatusPill(if (on) l("On", "مفعلة") else l("In the app only", "داخل التطبيق فقط"), if (on) CarColors.Teal else CarColors.Amber)
                    }
                }
            }
        }
        item {
            GlassCard(padding = 8.dp) {
                if (access.can(Screen.Support)) CarRow(Screen.Support.title(), icon = Icons.Outlined.SupportAgent, onClick = { nav.open(Screen.Support) })
                CarRow(Screen.Offline.title(), icon = Icons.Outlined.CloudDone, onClick = { nav.open(Screen.Offline) })
                if (access.can(Screen.Plan)) CarRow(Screen.Plan.title(), icon = Icons.Outlined.Settings, onClick = { nav.open(Screen.Plan) })
            }
        }
    }
}

/* ========================================================================== S7 plan & usage */

@Composable
fun PlanScreen(nav: StationNav, repo: StationRepository) {
    var p by remember { mutableStateOf<StationPlan?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    LaunchedEffect(Unit) { val r = repo.call { stationPlan() }; (r as? ApiResult.Success)?.value?.let { p = it }; error = r.error() }
    CarPage(title = Screen.Plan.title(), onBack = nav::back) {
        item { ErrorNote(error) }
        val plan = p ?: return@CarPage
        item {
            NavyCard {
                Text(l("Current plan", "الباقة الحالية"), color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
                BigNumber(plan.plan.name, Color.White, 34)
                Text(
                    if (plan.totalMonthly > 0) l("%.3f %s / month".format(plan.totalMonthly, plan.plan.currency), "%.3f %s شهرياً".format(plan.totalMonthly, plan.plan.currency))
                    else l("Status: ${plan.status}", "الحالة: ${plan.status}"),
                    color = Color.White.copy(alpha = 0.6f))
            }
        }
        item {
            GlassCard {
                UsageLine(l("Workers", "العمال"), plan.usage.workers)
                UsageLine(l("Branches", "الفروع"), plan.usage.branches)
                UsageLine(l("Plate scans this month", "مسح اللوحات هذا الشهر"), plan.usage.plateScansThisMonth)
                KeyValue(l("Custom roles", "أدوار مخصصة"), if (plan.customRoles) l("Included", "متاحة") else l("Pro plan and above", "في باقة Pro وأعلى"))
            }
        }
        item {
            GlassCard {
                Text(l("Your features", "مميزاتك"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                Spacer(Modifier.height(6.dp))
                if (plan.features.isEmpty()) Text(l("Core features only.", "المميزات الأساسية فقط."), color = CarColors.TextSecondary)
                plan.features.forEach { f ->
                    KeyValue(l(f.nameEn, f.nameAr), if (f.priceMonthly > 0) "%.3f %s".format(f.priceMonthly, plan.plan.currency) else l("Included", "مشمولة"))
                }
            }
        }
        item { Text(l("To add a feature or change the plan, contact Warshtek support.", "لإضافة ميزة أو تغيير الباقة تواصل مع دعم ورشتك."), color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium) }
    }
}

@Composable
private fun UsageLine(label: String, u: UsageCount) {
    val p = u.limit?.takeIf { it > 0 }?.let { u.used.toFloat() / it } ?: 0f
    Column(Modifier.padding(vertical = 8.dp)) {
        Row {
            Text(label, color = CarColors.NavyInk, modifier = Modifier.weight(1f))
            Text(if (u.limit != null) "${u.used} / ${u.limit}" else l("${u.used} · no limit", "${u.used} · بلا حد"), color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
        }
        if (u.limit != null) { Spacer(Modifier.height(6.dp)); MeterBar(p.coerceIn(0f, 1f), color = if (p > 0.85f) CarColors.Orange else CarColors.Teal) }
    }
}

/* ============================================================================== S8 station AI */

@Composable
fun AiScreen(nav: StationNav, repo: StationRepository) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val model = remember { PlateModel.get(context) }
    val vm = androidx.lifecycle.viewmodel.compose.viewModel(key = "ai") { AiViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    CarPage(title = Screen.Ai.title(), onBack = nav::back) {
        item {
            NavyCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Glyph(Icons.Outlined.AutoAwesome, size = 52.dp, dark = true, active = true)
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text(l("Plate reading", "قراءة اللوحات"), color = Color.White, style = MaterialTheme.typography.titleMedium)
                        Text(model?.let { l("On this phone: model ${it.version}", "على هذا الهاتف: النموذج ${it.version}") } ?: l("On the server (no model on this phone)", "على الخادم (لا يوجد نموذج على الهاتف)"), color = CarColors.TealGlow)
                    }
                }
                Spacer(Modifier.height(8.dp))
                Text(l("Not sure? The photo goes to the server reader. Every plate is confirmed by the worker.", "عند عدم التأكد تُرسل الصورة لقارئ الخادم. يؤكد العامل كل لوحة."), color = Color.White.copy(alpha = 0.7f), style = MaterialTheme.typography.bodyMedium)
            }
        }
        item {
            GlassCard {
                Text(l("Help improve plate reading", "ساعد في تحسين قراءة اللوحات"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                Spacer(Modifier.height(6.dp))
                Text(l("When ON, after a worker confirms a scanned plate, that one photo and the confirmed plate are shared with Warshtek to train the Kuwaiti plate model. Photos are stored privately, used only for training, and you can switch this OFF at any time - photos not used yet are deleted at once. Tell your customers (sign at the entrance).",
                       "عند التفعيل، بعد أن يؤكد العامل لوحة ممسوحة، تُشارك تلك الصورة واللوحة المؤكدة مع ورشتك لتدريب نموذج اللوحات الكويتية. تُحفظ الصور بشكل خاص وتُستخدم للتدريب فقط، ويمكنك الإيقاف في أي وقت - تُحذف الصور غير المستخدمة فوراً. أبلغ عملاءك (لافتة عند المدخل)."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(6.dp))
                ToggleRow(l("Share plate photos for training", "مشاركة صور اللوحات للتدريب"), s.consent.setAt?.let { l("Changed ${shortDate(it)} · text ${s.consent.textVersion}", "تم التغيير ${shortDate(it)} · النص ${s.consent.textVersion}") },
                    Icons.Outlined.AutoAwesome, s.consent.plateTraining) { if (!s.busy && !s.loading) vm.set(it) }
                ErrorNote(s.error)
            }
        }
        item {
            GlassCard {
                Text(l("Help improve Warshtek", "ساعد في تحسين ورشتك"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                Spacer(Modifier.height(6.dp))
                Text(l("When ON, Warshtek may add your shared plate photos to its anonymised training pool, and - only for workers who agree on their own phone - small face pictures from check-ins. The pool never keeps your station's name, workers' names, branches, location or exact times. It is used only to train Warshtek's AI. Switch it OFF at any time: everything not used in training yet is deleted at once.",
                       "عند التفعيل، يمكن لورشتك إضافة صور اللوحات التي تشاركها إلى مجموعة بيانات تدريب مجهولة الهوية، وصور وجه صغيرة من تسجيل الحضور فقط للعمال الذين يوافقون من هواتفهم. لا تحفظ المجموعة اسم محطتك أو أسماء العمال أو الفروع أو الموقع أو الأوقات الدقيقة. تُستخدم فقط لتدريب ذكاء ورشتك. يمكنك الإيقاف في أي وقت: يُحذف فوراً كل ما لم يُستخدم في التدريب."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(6.dp))
                ToggleRow(l("Donate anonymised data", "التبرع ببيانات مجهولة الهوية"),
                    if (!s.consent.plateTraining) l("Plate photos are donated only while plate sharing is ON", "تُتبرع صور اللوحات فقط أثناء تفعيل مشاركة اللوحات")
                    else s.consent.donationSetAt?.let { l("Changed ${shortDate(it)} · text ${s.consent.donationTextVersion}", "تم التغيير ${shortDate(it)} · النص ${s.consent.donationTextVersion}") },
                    Icons.Outlined.AutoAwesome, s.consent.dataDonation) { if (!s.busy && !s.loading) vm.setDonation(it) }
            }
        }
        s.ai?.let { ai -> stationModel(ai, s.busy, vm) }
    }
}

private fun pct(v: Double?) = v?.let { "${"%.1f".format(it * 100).removeSuffix(".0")}%" } ?: "—"

/**
 * S8 part 2 (phase 9) - the station's own plate model, used by the SERVER reader only. The owner asks for training
 * once enough new confirmed photos exist; Warshtek trains it; the owner compares the numbers and decides.
 */
private fun androidx.compose.foundation.lazy.LazyListScope.stationModel(ai: com.carservices.core.network.StationAi, busy: Boolean, vm: AiViewModel) {
    item { SectionTitle(l("Your own plate model", "نموذج اللوحات الخاص بك")) }
    item {
        GlassCard {
            KeyValue(l("Server reader now", "قارئ الخادم الآن"), ai.activeVersion?.let { l("Your model $it", "نموذجك $it") } ?: l("Platform model ${ai.platformVersion}", "نموذج المنصة ${ai.platformVersion}"), strong = true)
            if (ai.fineTune == null) {
                Spacer(Modifier.height(6.dp))
                Text(l("Training a model on your own plates is part of the Pro and Enterprise plans.", "تدريب نموذج على لوحاتك ضمن باقتي Pro و Enterprise."), color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
            } else {
                val n = ai.samples.new.coerceAtMost(ai.samples.needed)
                Spacer(Modifier.height(8.dp))
                Text(l("New confirmed photos: ${ai.samples.new} / ${ai.samples.needed}", "صور مؤكدة جديدة: ${ai.samples.new} / ${ai.samples.needed}"), color = CarColors.NavyInk, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(6.dp))
                androidx.compose.material3.LinearProgressIndicator(progress = { n / ai.samples.needed.toFloat().coerceAtLeast(1f) }, modifier = Modifier.fillMaxWidth(), color = CarColors.Teal)
                Spacer(Modifier.height(6.dp))
                Text(l(if (ai.fineTune == "monthly") "Your plan: one training a month." else "Your plan: one training every 3 months.",
                       if (ai.fineTune == "monthly") "باقتك: تدريب واحد كل شهر." else "باقتك: تدريب واحد كل ٣ أشهر."), color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
                val why = ai.blockers.firstOrNull { it != "JOB_OPEN" }?.let { b ->
                    when (b) {
                        "CONSENT_OFF" -> l("Switch on photo sharing above to collect photos.", "فعّل مشاركة الصور أعلاه لجمع الصور.")
                        "NOT_ENOUGH_SAMPLES" -> l("${ai.samples.needed - n} more confirmed scans needed.", "يلزم ${ai.samples.needed - n} مسح مؤكد إضافي.")
                        "TOO_SOON" -> l("Next training possible on ${shortDate(ai.nextAllowedAt)}.", "التدريب التالي ممكن في ${shortDate(ai.nextAllowedAt)}.")
                        else -> null
                    }
                }
                if (ai.openJob == null) {
                    Spacer(Modifier.height(10.dp))
                    CarButton(l("Train my model", "درّب نموذجي"), { vm.act { requestTraining() } }, Modifier.fillMaxWidth(), icon = Icons.Outlined.AutoAwesome, enabled = ai.canRequest && !busy)
                    why?.let { Spacer(Modifier.height(4.dp)); Text(it, color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium) }
                }
            }
        }
    }
    ai.openJob?.let { j ->
        item {
            GlassCard(padding = 12.dp) {
                CarRow(if (j.status == "queued") l("Waiting for training", "بانتظار التدريب") else l("Training in progress", "التدريب جارٍ"),
                    l("${j.samples} photos · asked ${shortDate(j.createdAt)} · usually within a few days", "${j.samples} صورة · طُلب ${shortDate(j.createdAt)} · عادةً خلال أيام"),
                    icon = Icons.Outlined.Schedule) {
                    if (j.status == "queued") Text(l("Cancel", "إلغاء"), color = CarColors.Orange, style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.clickable(enabled = !busy) { vm.act { cancelTraining(j.id) } })
                }
            }
        }
    }
    ai.models.filter { it.status == "candidate" }.forEach { m ->
        item(key = "cand-${m.id}") {
            NavyCard {
                Text(l("New model ${m.version} is ready", "النموذج الجديد ${m.version} جاهز"), color = Color.White, style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(8.dp))
                val st = m.metrics.stationTest; val pf = m.metrics.platformTest
                CompareRow(l("Your station's test photos (${st?.n ?: 0})", "صور اختبار محطتك (${st?.n ?: 0})"), st?.baseExact, st?.newExact)
                CompareRow(l("Kuwait plates check (${pf?.n ?: 0})", "فحص لوحات الكويت (${pf?.n ?: 0})"), pf?.baseExact, pf?.newExact)
                Spacer(Modifier.height(10.dp))
                if (m.eligible) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        GhostButton(l("Not now", "ليس الآن"), { vm.act { rejectModel(m.id) } }, Modifier.weight(1f), color = Color.White)
                        CarButton(l("Use it", "استخدمه"), { vm.act { promoteModel(m.id) } }, Modifier.weight(1f), tone = CarColors.Teal, enabled = !busy)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(l("Used by the server reader at once. You can go back with one tap.", "يستخدمه قارئ الخادم فوراً. يمكنك الرجوع بلمسة واحدة."), color = Color.White.copy(alpha = 0.7f), style = MaterialTheme.typography.labelMedium)
                } else {
                    Text(l("Not better than the model you use now, so it can't be used. Your station keeps the current model.", "ليس أفضل من النموذج الحالي، لذلك لا يمكن استخدامه. تحتفظ محطتك بالنموذج الحالي."), color = CarColors.TealGlow, style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(6.dp))
                    GhostButton(l("OK", "حسناً"), { vm.act { rejectModel(m.id) } }, Modifier.fillMaxWidth(), color = Color.White)
                }
            }
        }
    }
    if (ai.activeVersion != null) item {
        val previous = ai.models.firstOrNull { it.status == "previous" }
        GlassCard(padding = 12.dp) {
            CarRow(l("Go back to the earlier model", "الرجوع للنموذج السابق"), previous?.let { l("Back to ${it.version}", "العودة إلى ${it.version}") } ?: l("Back to the platform model ${ai.platformVersion}", "العودة لنموذج المنصة ${ai.platformVersion}"),
                icon = Icons.AutoMirrored.Outlined.Undo, onClick = if (busy) null else ({ vm.act { rollbackModel() } }))
        }
    }
    val weeks = ai.accuracy.weekly.filter { it.scans > 0 }
    if (weeks.isNotEmpty()) {
        item { SectionTitle(l("Reading accuracy (plates not corrected by the worker)", "دقة القراءة (لوحات لم يصححها العامل)")) }
        item {
            GlassCard {
                val top = weeks.takeLast(8)
                top.forEach { w ->
                    Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(shortDate(w.week), Modifier.width(72.dp), color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
                        androidx.compose.material3.LinearProgressIndicator(progress = { (w.accuracy ?: 0.0).toFloat() }, modifier = Modifier.weight(1f).height(8.dp), color = CarColors.Teal)
                        Text(pct(w.accuracy), Modifier.width(56.dp).padding(start = 8.dp), color = CarColors.NavyInk, style = MaterialTheme.typography.labelMedium)
                    }
                }
                ai.accuracy.byVersion.take(3).forEach { v ->
                    KeyValue(l("Model ${v.version}", "النموذج ${v.version}"), l("${pct(v.accuracy)} of ${v.scans} scans", "${pct(v.accuracy)} من ${v.scans} مسح"))
                }
                Text(l("If accuracy falls 5 points in a week, you get a notification.", "إذا انخفضت الدقة ٥ نقاط في أسبوع ستصلك إشعار."), color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
private fun CompareRow(label: String, before: Double?, after: Double?) {
    Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.bodyMedium)
        Text("${pct(before)} → ", color = Color.White.copy(alpha = 0.7f), style = MaterialTheme.typography.bodyMedium)
        Text(pct(after), color = if ((after ?: 0.0) >= (before ?: 0.0)) CarColors.TealGlow else CarColors.Amber, fontWeight = FontWeight.Bold)
    }
}

/* =========================================================================== S9 support access */

@Composable
fun SupportScreen(nav: StationNav, repo: StationRepository) {
    var data by remember { mutableStateOf<SupportAccess?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }
    var minutes by remember { mutableStateOf<Int?>(120) }
    var readOnly by remember { mutableStateOf(true) }
    var includeMoney by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { val r = repo.call { supportAccess() }; (r as? ApiResult.Success)?.value?.let { data = it }; error = r.error() }

    fun run(block: suspend com.carservices.core.network.Car_Services_Api.() -> SupportAccess) {
        busy = true
        scope.launch { val r = repo.call(block); (r as? ApiResult.Success)?.value?.let { data = it }; error = r.error(); busy = false }
    }
    val active = data?.active

    CarPage(title = Screen.Support.title(), onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                if (active != null) CarButton(l("End access now", "إنهاء الوصول الآن"), { run { revokeSupport() } }, icon = Icons.Outlined.Shield, tone = CarColors.Orange, enabled = !busy)
                else CarButton(l("Grant access", "منح الوصول"), { run { grantSupport(SupportGrantRequest(minutes ?: 120, readOnly, includeMoney)) } }, icon = Icons.Outlined.Shield, enabled = !busy && data != null)
            }
        }) {
        item {
            GlassCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Glyph(Icons.Outlined.Shield, size = 52.dp, active = true)
                    Spacer(Modifier.width(14.dp))
                    Text(l("Our team can't see your data unless you allow it here. It ends by itself, and you can end it any time. Every step is in the activity log.",
                        "فريقنا لا يرى بياناتك إلا إذا سمحت هنا. ينتهي الوصول تلقائياً ويمكنك إنهاؤه في أي وقت. كل خطوة في سجل النشاط."),
                        color = CarColors.NavyInk, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        item { ErrorNote(error) }
        if (active != null) item {
            NavyCard {
                Row(verticalAlignment = Alignment.CenterVertically) { LiveDot(CarColors.Amber); Spacer(Modifier.width(8.dp)); Text(l("Support access is ON", "وصول الدعم مفعل"), color = Color.White, fontWeight = FontWeight.Bold) }
                Spacer(Modifier.height(6.dp))
                Text(l("Until ${shortDate(active.expiresAt)} ${active.expiresAt.drop(11).take(5)} UTC", "حتى ${shortDate(active.expiresAt)} ${active.expiresAt.drop(11).take(5)} UTC"), color = CarColors.TealGlow)
                Text(listOf(if (active.readOnly) l("Read-only", "للقراءة فقط") else l("Can change data", "يمكنه التعديل"),
                    if (active.includeMoney) l("with money screens", "مع شاشات المال") else l("no money screens", "بدون شاشات المال")).joinToString(" · "),
                    color = Color.White.copy(alpha = 0.7f))
            }
        } else {
            item { CarDropdown(l("For how long?", "لأي مدة؟"), listOf(30, 120, 1440), minutes, { minutes = it }, { m -> when (m) { 30 -> l("30 minutes", "٣٠ دقيقة"); 120 -> l("2 hours", "ساعتان"); else -> l("24 hours", "٢٤ ساعة") } }, icon = Icons.Outlined.Schedule) }
            item {
                GlassCard(padding = 8.dp) {
                    ToggleRow(l("Read-only", "للقراءة فقط"), null, null, readOnly) { readOnly = it }
                    ToggleRow(l("Include money screens", "تضمين شاشات المال"), null, null, includeMoney) { includeMoney = it }
                }
            }
        }
        val past = data?.history.orEmpty().filter { it.id != active?.id }
        if (past.isNotEmpty()) {
            item { SectionTitle(l("Earlier", "سابقاً")) }
            items(past.take(5), key = { it.id }) { g ->
                GlassCard(padding = 8.dp) { CarRow(shortDate(g.grantedAt), listOfNotNull(g.grantedBy, if (g.revokedAt != null) l("ended early", "أُنهي مبكراً") else l("expired", "انتهى")).joinToString(" · "), icon = Icons.Outlined.SupportAgent) }
            }
        }
    }
}

/* ========================================================================== S10 offline & sync */

@Composable
fun OfflineScreen(nav: StationNav, repo: StationRepository) {
    val context = LocalContext.current
    val queue = remember { OfflineQueue.get(context) }
    val pending by queue.items.collectAsState()
    val last by queue.lastSync.collectAsState()
    var syncing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val waiting = pending.filter { it.failed == null }
    val refused = pending.filter { it.failed != null }

    CarPage(title = Screen.Offline.title(), onBack = nav::back) {
        item {
            GlassCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Glyph(if (waiting.isEmpty()) Icons.Outlined.CloudDone else Icons.Outlined.CloudUpload, size = 52.dp, active = waiting.isEmpty())
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(if (waiting.isEmpty()) l("Everything is sent", "تم إرسال كل شيء") else l("${waiting.size} waiting to send", "${waiting.size} في انتظار الإرسال"),
                            style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                        Text(last?.let { l("Last sync ${ago(java.time.Instant.ofEpochMilli(it).toString())}", "آخر مزامنة ${ago(java.time.Instant.ofEpochMilli(it).toString())}") } ?: l("Nothing sent from this phone yet", "لم يُرسل شيء من هذا الهاتف بعد"),
                            color = CarColors.TextSecondary)
                    }
                    if (waiting.isEmpty()) LiveDot()
                }
            }
        }
        if (waiting.isNotEmpty()) {
            item { SectionTitle(l("Waiting to send", "في انتظار الإرسال")) }
            items(waiting, key = { it.id }) { a -> GlassCard(padding = 8.dp) { CarRow(a.label, ago(java.time.Instant.ofEpochMilli(a.createdAt).toString()), icon = Icons.Outlined.CloudUpload) } }
        }
        if (refused.isNotEmpty()) {
            item { SectionTitle(l("Not accepted by the station", "لم تقبلها المحطة")) }
            items(refused, key = { it.id }) { a ->
                GlassCard(padding = 8.dp) {
                    CarRow(a.label, UiError(a.failed ?: "").text(), icon = Icons.Outlined.WarningAmber, onClick = { queue.discard(a.id) }) {
                        Text(l("Dismiss", "إخفاء"), color = CarColors.Teal, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }
        item {
            GlassCard(padding = 14.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Glyph(Icons.Outlined.CloudOff, size = 36.dp, tint = CarColors.Amber); Spacer(Modifier.width(12.dp))
                    Text(l("Without internet you can keep starting, pausing and finishing jobs - they are sent when the connection is back. Check-in, payments, new orders and changes to people need the internet.",
                        "بدون إنترنت يمكنك بدء الأعمال وإيقافها وإنهاؤها - تُرسل عند عودة الاتصال. الحضور والدفع والطلبات الجديدة وتعديل الموظفين تحتاج إنترنت."),
                        color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        item { GhostButton(if (syncing) l("Sending…", "جارٍ الإرسال…") else l("Sync now", "زامن الآن"), { if (!syncing) scope.launch { syncing = true; queue.flush(repo); syncing = false } }, Modifier.fillMaxWidth(), icon = Icons.Outlined.Sync) }
    }
}
