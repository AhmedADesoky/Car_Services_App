package com.carservices.feature.station

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.AccountBalance
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.DateRange
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.carservices.core.designsystem.BigNumber
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarDropdown
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.NavyCard
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SegmentedTabs
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.BillingOverview
import com.carservices.core.network.CheckoutPlanRequest
import com.carservices.core.network.Invoice
import com.carservices.core.network.PaymentCheckRequest
import com.carservices.core.network.SettingsPatch
import com.carservices.core.network.StayPricing
import com.carservices.core.network.Subscription
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The station's trial / paid month from GET /auth/me (null while loading or for very old servers). */
val LocalSubscription = compositionLocalOf<Subscription?> { null }

/** Called after a payment or a plan change so /auth/me (features, banner) is fetched again. */
val LocalRefreshSession = compositionLocalOf<() -> Unit> { {} }

/* ================================================================== trial / renewal banner (home) */

/**
 * Days left of the trial, or of the paid month when the renewal is due, with a button to the plan screen.
 * Grace = the trial (or paid month) is over: features still work for a few days - the owner must choose a plan.
 */
@Composable
fun SubscriptionBanner(nav: StationNav) {
    val s = LocalSubscription.current ?: return
    val access = LocalAccess.current
    val trial = s.trial
    val paid = s.paid
    val (title, body, urgent) = when {
        trial?.phase == "active" -> Triple(
            l("Free trial · ${trial.daysLeft ?: 0} days left", "الفترة التجريبية · متبقٍ ${trial.daysLeft ?: 0} يوم"),
            l("Choose a plan before it ends to keep every feature.", "اختر باقة قبل انتهائها للاحتفاظ بكل المزايا."), (trial.daysLeft ?: 0) <= 3)
        trial?.phase == "grace" -> Triple(
            l("Your trial has ended", "انتهت الفترة التجريبية"),
            l("A few extra days are left. Choose a plan, or the station moves to the Free plan.", "تبقّت أيام إضافية قليلة. اختر باقة وإلا ستنتقل المحطة إلى الباقة المجانية."), true)
        paid?.phase == "due" -> Triple(
            l("Renewal due in ${paid.daysLeft ?: 0} days", "التجديد مستحق خلال ${paid.daysLeft ?: 0} يوم"),
            l("The renewal invoice is ready. Pay it to keep your plan.", "فاتورة التجديد جاهزة. ادفعها للاحتفاظ بباقتك."), (paid.daysLeft ?: 0) <= 3)
        paid?.phase == "grace" -> Triple(
            l("Subscription not renewed", "لم يتم تجديد الاشتراك"),
            l("Pay the renewal now, or the station moves to the Free plan.", "ادفع التجديد الآن وإلا ستنتقل المحطة إلى الباقة المجانية."), true)
        else -> return
    }
    val owner = access.can(Screen.Plan)
    NavyCard(onClick = if (owner) ({ nav.open(Screen.Plan) }) else null) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, color = if (urgent) CarColors.Amber else CarColors.TealGlow, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text(if (owner) body else l("Ask the owner to choose a plan.", "اطلب من المالك اختيار باقة."), color = Color.White.copy(alpha = 0.75f), style = MaterialTheme.typography.bodyMedium)
            }
            if (owner) { Spacer(Modifier.width(10.dp)); StatusPill(l("Choose a plan", "اختر باقة"), CarColors.Teal) }
        }
    }
}

/* ======================================================== friendly screen for a hidden feature (402) */

/** Shown instead of an error when the server answers 402 (feature not in the plan / plan limit). */
@Composable
fun FeatureLockedDialog(code: String, nav: StationNav, onDismiss: () -> Unit) {
    val owner = LocalAccess.current.can(Screen.Plan)
    val limit = code == "PLAN_LIMIT_REACHED"
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { androidx.compose.material3.Icon(Icons.Outlined.WorkspacePremium, null, tint = CarColors.Teal) },
        title = { Text(if (limit) l("Your plan is full", "باقتك ممتلئة") else l("Part of a paid plan", "ضمن باقة مدفوعة")) },
        text = {
            Text(when {
                limit && owner -> l("You reached your plan's limit. Choose a bigger plan to add more.", "وصلت إلى حد باقتك. اختر باقة أكبر لإضافة المزيد.")
                owner -> l("This feature is not in your current plan. Your data is safe - choose a plan to turn it back on.", "هذه الميزة ليست ضمن باقتك الحالية. بياناتك محفوظة - اختر باقة لإعادة تفعيلها.")
                else -> l("This feature is not in the station's plan. Ask the owner.", "هذه الميزة ليست ضمن باقة المحطة. راجع المالك.")
            })
        },
        confirmButton = {
            if (owner) TextButton({ onDismiss(); nav.open(Screen.Plan) }) { Text(l("Choose a plan", "اختر باقة")) }
            else TextButton(onDismiss) { Text(l("OK", "حسناً")) }
        },
        dismissButton = { if (owner) TextButton(onDismiss) { Text(l("Not now", "ليس الآن")) } },
    )
}

/* ============================================================ S7 plan: choose, pay, invoices */

@Composable
fun PlanScreen(nav: StationNav, repo: StationRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val refreshSession = LocalRefreshSession.current
    val ar = isAr()
    var o by remember { mutableStateOf<BillingOverview?>(null) }
    val invoices = remember { mutableStateListOf<Invoice>() }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }
    var planCode by remember { mutableStateOf<String?>(null) }
    val picked = remember { mutableStateListOf<String>() }
    var pendingToken by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var pdfFor by remember { mutableStateOf<Invoice?>(null) }

    suspend fun load() {
        val r = repo.call { billing() }
        (r as? ApiResult.Success)?.value?.let { v ->
            o = v
            if (planCode == null) { planCode = v.current.planCode; picked.clear(); picked.addAll(v.current.features) }
        }
        (repo.call { invoices() } as? ApiResult.Success)?.value?.let { invoices.clear(); invoices.addAll(it.items) }
        error = r.error()
    }
    LaunchedEffect(Unit) { load() }

    // after the payment page: ask the server every 3 s (it fetches the charge from the gateway) for up to 10 minutes
    val paidText = l("Payment received. Your plan is active.", "تم استلام الدفعة. باقتك فعّالة.")
    val failedText = l("The payment was not completed. Nothing was charged.", "لم يكتمل الدفع. لم يُخصم أي مبلغ.")
    val freeText = l("The station is now on the Free plan.", "المحطة الآن على الباقة المجانية.")
    val savedText = l("Invoice saved.", "تم حفظ الفاتورة.")
    LaunchedEffect(pendingToken) {
        val token = pendingToken ?: return@LaunchedEffect
        repeat(200) {
            delay(3_000)
            val r = repo.call { checkPayment(PaymentCheckRequest(token)) }
            val status = (r as? ApiResult.Success)?.value?.status
            if (status == "paid" || status == "failed") {
                message = if (status == "paid") paidText else failedText
                pendingToken = null
                load(); refreshSession()
                return@LaunchedEffect
            }
        }
        pendingToken = null
    }

    fun openPayment(url: String, token: String?) {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            .onFailure { error = UiError("NO_BROWSER") }
        pendingToken = token
    }

    fun checkout() {
        val code = planCode ?: return
        busy = true; error = null; message = null
        scope.launch {
            val r = repo.call { checkoutPlan(CheckoutPlanRequest(code, picked.toList())) }
            when (r) {
                is ApiResult.Success -> {
                    if (r.value.switched) { message = freeText; load(); refreshSession() }
                    else r.value.paymentUrl?.let { openPayment(it, r.value.paymentToken) }
                }
                else -> error = r.error()
            }
            busy = false
        }
    }

    fun pay(inv: Invoice) {
        busy = true; error = null; message = null
        scope.launch {
            val r = repo.call { payInvoice(inv.id) }
            when (r) {
                is ApiResult.Success -> r.value.paymentUrl?.let { openPayment(it, r.value.paymentToken) }
                else -> error = r.error()
            }
            busy = false
        }
    }

    val pdfPicker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { uri ->
        val inv = pdfFor ?: return@rememberLauncherForActivityResult
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            when (val r = repo.call { invoicePdf(inv.id, if (ar) "ar" else "en") }) {
                is ApiResult.Success -> {
                    val ok = withContext(Dispatchers.IO) { runCatching { r.value.use { b -> context.contentResolver.openOutputStream(uri)?.use { b.byteStream().copyTo(it) } } }.isSuccess }
                    error = if (ok) null else UiError("SAVE_FAILED")
                    if (ok) message = savedText
                }
                else -> error = r.error()
            }
        }
    }

    val ov = o
    val plan = ov?.plans?.firstOrNull { it.code == planCode }
    val total = plan?.let { p -> p.priceMonthlyFils + ov.features.filter { it.code in picked && it.code !in p.includedFeatures }.sumOf { it.priceMonthlyFils } } ?: 0L
    val changed = ov != null && (planCode != ov.current.planCode || picked.toSet() != ov.current.features.toSet() || ov.current.trial != null || ov.current.paid?.phase in setOf("grace", "ended"))

    CarPage(title = Screen.Plan.title(), onBack = nav::back,
        bottomBar = if (ov == null) null else ({
            FloatingActionBar {
                CarButton(
                    when {
                        pendingToken != null -> l("Waiting for the payment…", "بانتظار الدفع…")
                        busy -> l("Opening…", "جارٍ الفتح…")
                        planCode == "free" -> l("Switch to the Free plan", "الانتقال إلى الباقة المجانية")
                        else -> l("Pay ${kwd(total)}", "ادفع ${kwd(total, true)}")
                    },
                    ::checkout, icon = Icons.Outlined.CreditCard, enabled = !busy && pendingToken == null && changed && plan != null)
            }
        })) {
        item { ErrorNote(error) }
        message?.let { item { GlassCard(padding = 12.dp) { CarRow(it, icon = Icons.Outlined.CheckCircle) } } }
        val v = ov ?: return@CarPage
        item { CurrentPlanCard(v) }
        if (v.payment.practice) item {
            GlassCard(padding = 12.dp) {
                Text(l("Practice payments: no real money moves on this server.", "دفعات تجريبية: لا تتحرك أموال حقيقية على هذا الخادم."), color = CarColors.Orange, style = MaterialTheme.typography.bodyMedium)
            }
        }

        val open = invoices.filter { it.status == "open" }
        if (open.isNotEmpty()) {
            item { SectionTitle(l("To pay", "للدفع")) }
            open.forEach { inv ->
                item(key = "open-${inv.id}") {
                    GlassCard(padding = 10.dp) {
                        CarRow(inv.number, "${kindText(inv.kind)} · ${kwd(inv.amountFils, ar)}", icon = Icons.AutoMirrored.Outlined.ReceiptLong) {
                            StatusPill(l("Due", "مستحقة"), CarColors.Amber)
                        }
                        CarButton(l("Pay this invoice", "ادفع هذه الفاتورة"), { pay(inv) }, icon = Icons.Outlined.CreditCard, enabled = !busy && pendingToken == null)
                    }
                }
            }
        }

        item { SectionTitle(l("Choose a plan", "اختر باقة")) }
        v.plans.forEach { p ->
            item(key = "plan-${p.code}") {
                GlassCard(padding = 10.dp, onClick = { planCode = p.code; picked.retainAll { c -> v.features.any { it.code == c } } }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = planCode == p.code, onClick = { planCode = p.code })
                        Column(Modifier.weight(1f)) {
                            Text(if (ar) p.nameAr ?: p.name else p.name, style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                            (if (ar) p.taglineAr else p.taglineEn)?.let { Text(it, color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall) }
                        }
                        Text(if (p.priceMonthlyFils > 0) l("${kwd(p.priceMonthlyFils)} / month", "${kwd(p.priceMonthlyFils, true)} شهرياً") else l("Free", "مجانية"),
                            color = CarColors.NavyInk, fontWeight = FontWeight.SemiBold)
                    }
                    if (p.code == v.current.planCode) Text(l("Current plan", "الباقة الحالية"), color = CarColors.Teal, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(start = 48.dp))
                }
            }
        }
        if (plan != null && plan.code != "free") {
            item { SectionTitle(l("Features", "المزايا")) }
            item {
                GlassCard(padding = 8.dp) {
                    v.features.forEach { f ->
                        val included = f.code in plan.includedFeatures
                        val allowed = f.needsLimit == null || limitOn(plan.limits, f.needsLimit!!)
                        val price = if (included) l("Included", "مشمولة") else if (f.priceMonthlyFils > 0) kwd(f.priceMonthlyFils, ar) else l("No extra cost", "بدون تكلفة إضافية")
                        ToggleRow(if (ar) f.nameAr else f.nameEn, if (allowed) price else l("Needs a bigger plan", "تحتاج باقة أكبر"), null, included || f.code in picked) { on ->
                            if (included || !allowed) return@ToggleRow
                            if (on) picked.add(f.code) else picked.remove(f.code)
                        }
                    }
                }
            }
            item {
                GlassCard {
                    KeyValue(l("Plan", "الباقة"), kwd(plan.priceMonthlyFils, ar))
                    KeyValue(l("Extra features", "مزايا إضافية"), kwd(total - plan.priceMonthlyFils, ar))
                    KeyValue(l("Total per month", "الإجمالي شهرياً"), kwd(total, ar), strong = true)
                    Spacer(Modifier.height(6.dp))
                    Text(l("You pay on the bank's secure page (KNET or card). Card numbers never reach Warshtek. No VAT in Kuwait.",
                        "تدفع في صفحة البنك الآمنة (كي نت أو بطاقة). أرقام البطاقات لا تصل إلى ورشتك أبداً. لا توجد ضريبة قيمة مضافة في الكويت."),
                        color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        val history = invoices.filter { it.status != "open" }
        if (history.isNotEmpty()) {
            item { SectionTitle(l("Invoices", "الفواتير")) }
            item {
                GlassCard(padding = 8.dp) {
                    history.forEach { inv ->
                        CarRow(inv.number, "${inv.createdAt.take(10)} · ${kwd(inv.amountFils, ar)}", icon = Icons.Outlined.Description,
                            onClick = { pdfFor = inv; pdfPicker.launch("${inv.number}.pdf") }) {
                            StatusPill(statusText(inv.status), if (inv.status == "paid") CarColors.Teal else CarColors.TextSecondary)
                        }
                    }
                }
            }
        }
        item { Spacer(Modifier.height(8.dp)) }
    }
}

@Composable
private fun CurrentPlanCard(v: BillingOverview) {
    val ar = isAr()
    val cur = v.plans.firstOrNull { it.code == v.current.planCode }
    NavyCard {
        Text(l("Current plan", "الباقة الحالية"), color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
        BigNumber((if (ar) cur?.nameAr else null) ?: cur?.name ?: v.current.planCode, Color.White, 30)
        val t = v.current.trial
        val p = v.current.paid
        Text(when {
            t?.phase == "active" -> l("Trial · ${t.daysLeft ?: 0} days left", "تجريبية · متبقٍ ${t.daysLeft ?: 0} يوم")
            t?.phase == "grace" -> l("Trial ended · choose a plan", "انتهت التجربة · اختر باقة")
            p != null && p.phase in setOf("active", "due") -> l("Paid until ${p.paidUntil?.take(10)}", "مدفوعة حتى ${p.paidUntil?.take(10)}")
            p?.phase == "grace" -> l("Renewal not paid", "لم يُدفع التجديد")
            else -> l("${v.current.features.size} features on", "${v.current.features.size} ميزة مفعلة")
        }, color = Color.White.copy(alpha = 0.7f))
    }
}

@Composable
private fun kindText(kind: String) = when (kind) {
    "renewal" -> l("Monthly renewal", "تجديد شهري")
    "change" -> l("Plan change", "تغيير الباقة")
    else -> l("New subscription", "اشتراك جديد")
}

@Composable
private fun statusText(s: String) = when (s) {
    "paid" -> l("Paid", "مدفوعة"); "void" -> l("Replaced", "مستبدلة"); "expired" -> l("Expired", "منتهية"); else -> l("Due", "مستحقة")
}

private fun limitOn(limits: kotlinx.serialization.json.JsonElement?, key: String): Boolean =
    (limits as? kotlinx.serialization.json.JsonObject)?.get(key)?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content == "true" } == true

/* ============================================================== 27 accounting reports */

private data class Report(val code: String, val en: String, val ar: String, val enHint: String, val arHint: String, val formats: List<String>, val needs: List<String>)

private val REPORTS = listOf(
    Report("financial-statements", "Financial statements", "القوائم المالية", "Profit & loss and financial position (balance sheet)", "قائمة الدخل والمركز المالي (الميزانية)", listOf("pdf", "xlsx", "xbrl"), listOf("reports.finance")),
    Report("sales-summary", "Sales summary", "ملخص المبيعات", "Each day: orders, sales, tax, refunds, cash and KNET", "كل يوم: الطلبات والمبيعات والضريبة والمرتجعات والنقد وكي نت", listOf("pdf", "xlsx"), listOf("reports.finance")),
    Report("trial-balance", "Trial balance", "ميزان المراجعة", "Debit and credit of every account", "مدين ودائن كل حساب", listOf("pdf", "xlsx"), listOf("reports.finance")),
    Report("journal", "General journal", "دفتر اليومية", "Every journal entry line", "كل سطر في قيود اليومية", listOf("pdf", "xlsx"), listOf("reports.finance")),
    Report("payments", "Payments", "المدفوعات", "Each payment, refund and method", "كل دفعة ومرتجع وطريقة الدفع", listOf("pdf", "xlsx"), listOf("payments.view")),
    Report("orders", "Orders & car times", "الطلبات وأوقات السيارات", "Car in, repair time, car out, time charge, total", "دخول السيارة ومدة الإصلاح والخروج ورسوم الوقت والإجمالي", listOf("pdf", "xlsx"), listOf("orders.view")),
)

@Composable
fun ReportsScreen(nav: StationNav, repo: StationRepository) {
    val access = LocalAccess.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val ar = isAr()
    val reports = remember(access) { REPORTS.filter { access.can(*it.needs.toTypedArray()) } }
    var what by remember { mutableStateOf(reports.firstOrNull()) }
    var format by remember { mutableIntStateOf(0) }
    var range by remember { mutableIntStateOf(0) }       // this month, last month, this year, custom
    var from by remember { mutableStateOf("") }
    var to by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var saved by remember { mutableStateOf<String?>(null) }
    val formats = what?.formats ?: listOf("pdf")
    val fmt = formats.getOrElse(format) { formats.first() }

    fun span(): Pair<String, String>? {
        val today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kuwait"))
        return when (range) {
            0 -> today.withDayOfMonth(1).toString() to today.toString()
            1 -> today.minusMonths(1).withDayOfMonth(1).let { it.toString() to it.withDayOfMonth(it.lengthOfMonth()).toString() }
            2 -> today.withDayOfYear(1).toString() to today.toString()
            else -> runCatching { java.time.LocalDate.parse(from.trim()) to java.time.LocalDate.parse(to.trim()) }.getOrNull()
                ?.takeIf { (a, b) -> !b.isBefore(a) && a.plusDays(400).isAfter(b) }?.let { (a, b) -> a.toString() to b.toString() }
        }
    }

    val mime = when (fmt) { "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"; "xbrl" -> "application/xml"; else -> "application/pdf" }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(mime)) { uri ->
        val r0 = what ?: return@rememberLauncherForActivityResult
        val (a, b) = span() ?: return@rememberLauncherForActivityResult
        if (uri == null) return@rememberLauncherForActivityResult
        busy = true; error = null; saved = null
        scope.launch {
            when (val r = repo.call { report(r0.code, fmt, a, b, if (ar) "ar" else "en") }) {
                is ApiResult.Success -> {
                    val ok = withContext(Dispatchers.IO) { runCatching { r.value.use { body -> context.contentResolver.openOutputStream(uri)?.use { body.byteStream().copyTo(it) } } }.isSuccess }
                    if (ok) saved = uri.lastPathSegment else error = UiError("SAVE_FAILED")
                }
                else -> error = r.error()
            }
            busy = false
        }
    }

    CarPage(title = Screen.Reports.title(), onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                CarButton(if (busy) l("Preparing…", "جارٍ التجهيز…") else l("Download ${fmt.uppercase()}", "تنزيل ${fmt.uppercase()}"), {
                    val (a, b) = span() ?: run { error = UiError("DATES_INVALID"); return@CarButton }
                    picker.launch("${what?.code}_${a}_$b.$fmt")
                }, icon = Icons.Outlined.Download, enabled = !busy && what != null)
            }
        }) {
        item { CarDropdown(l("Report", "التقرير"), reports, what, { what = it; format = 0 }, { l(it.en, it.ar) }, icon = Icons.Outlined.AccountBalance, hint = { l(it.enHint, it.arHint) }) }
        item { SegmentedTabs(formats.map { it.uppercase() }, format.coerceAtMost(formats.lastIndex), { format = it }) }
        item { PillTabs(listOf(l("This month", "هذا الشهر"), l("Last month", "الشهر الماضي"), l("This year", "هذه السنة"), l("Choose dates", "اختر التواريخ")), range, { range = it }) }
        if (range == 3) item {
            GlassCard(padding = 12.dp) {
                SoftField(l("From (YYYY-MM-DD)", "من (سنة-شهر-يوم)"), from, { from = it }, icon = Icons.Outlined.DateRange)
                Spacer(Modifier.height(8.dp))
                SoftField(l("To (YYYY-MM-DD)", "إلى (سنة-شهر-يوم)"), to, { to = it }, icon = Icons.Outlined.DateRange)
            }
        }
        item { ErrorNote(error) }
        saved?.let { item { GlassCard(padding = 12.dp) { CarRow(l("Saved", "تم الحفظ"), it, icon = Icons.Outlined.CloudDone) } } }
        item {
            GlassCard(padding = 14.dp) {
                Text(when (fmt) {
                    "xbrl" -> l("XBRL is the machine-readable format for accountants, auditors and regulators (IFRS tags, amounts in KWD). It is generated from your journal and is not audited.",
                        "XBRL صيغة قابلة للقراءة آلياً للمحاسبين والمدققين والجهات الرقابية (وسوم IFRS، المبالغ بالدينار). تُنشأ من قيود اليومية وهي غير مدققة.")
                    "xlsx" -> l("Excel file, amounts in KWD with 3 decimals.", "ملف Excel، المبالغ بالدينار بثلاث خانات عشرية.")
                    else -> l("A printable PDF in your language.", "ملف PDF قابل للطباعة بلغتك.")
                }, color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(6.dp))
                Text(l("Every download is recorded in the activity log.", "كل تنزيل يُسجل في سجل النشاط."), color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/* ================================================================ time-at-station price (S6) */

/** Owner setting: charge per started hour the car stays (car in -> work finished), after some free minutes. */
@Composable
fun StayPricingCard(current: StayPricing, busy: Boolean, onSave: (SettingsPatch) -> Unit) {
    val ar = isAr()
    var price by remember(current) { mutableStateOf(if (current.hourlyFils > 0) "%.3f".format(current.hourlyFils / 1000.0) else "") }
    var free by remember(current) { mutableStateOf(current.freeMinutes.toString()) }
    var bad by remember { mutableStateOf(false) }
    fun parsed(): StayPricing? {
        val f = price.trim().replace(',', '.').toBigDecimalOrNull()?.movePointRight(3)?.toLong() ?: return null
        val m = free.trim().toIntOrNull() ?: return null
        return if (f in 1..100_000 && m in 0..1440) StayPricing(true, f, m) else null
    }
    GlassCard(padding = 8.dp) {
        ToggleRow(l("Charge for time at the station", "رسوم مدة بقاء السيارة"), l("Added to the bill when the work is finished", "تُضاف إلى الفاتورة عند انتهاء العمل"), Icons.Outlined.Schedule, current.enabled) { on ->
            if (busy) return@ToggleRow
            if (!on) onSave(SettingsPatch(stayPricing = current.copy(enabled = false)))
            else parsed()?.let { onSave(SettingsPatch(stayPricing = it)) } ?: run { bad = true }
        }
        Column(Modifier.padding(horizontal = 6.dp, vertical = 4.dp)) {
            SoftField(l("Price per hour (KWD)", "السعر لكل ساعة (د.ك)"), price, { price = it; bad = false }, icon = Icons.Outlined.CreditCard,
                placeholder = "0.500", keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal)
            Spacer(Modifier.height(8.dp))
            SoftField(l("Free minutes", "دقائق مجانية"), free, { free = it; bad = false }, icon = Icons.Outlined.Schedule, placeholder = "60",
                keyboardType = androidx.compose.ui.text.input.KeyboardType.Number)
            if (bad) Text(l("Type a price between 0.001 and 100.000 KWD and 0-1440 free minutes.", "اكتب سعراً بين 0.001 و 100.000 د.ك و0-1440 دقيقة مجانية."), color = CarColors.Orange, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(8.dp))
            GhostButton(l("Save price", "حفظ السعر"), { parsed()?.let { onSave(SettingsPatch(stayPricing = it.copy(enabled = current.enabled))) } ?: run { bad = true } })
            Text(l("Each started hour after the free minutes is charged, e.g. 2 h 10 min with 60 free minutes = 2 hours.",
                "تُحتسب كل ساعة بدأت بعد الدقائق المجانية، مثال: ساعتان و١٠ دقائق مع ٦٠ دقيقة مجانية = ساعتان."),
                color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
            if (ar) Unit
        }
    }
}

/* ======================================================================= car times on an order */

/** "1 h 25 min" */
@Composable
fun durationText(seconds: Long?): String {
    if (seconds == null) return "—"
    val m = (seconds / 60).toInt()
    return if (m >= 60) l("${m / 60} h ${m % 60} min", "${m / 60} س ${m % 60} د") else l("$m min", "$m د")
}

/** Car in / work finished / car out and the time charge, shown on the order screen. */
@Composable
fun CarTimesCard(o: com.carservices.core.network.OrderDetail) {
    val ar = isAr()
    fun t(iso: String?) = iso?.let { runCatching { java.time.OffsetDateTime.parse(it).atZoneSameInstant(java.time.ZoneId.of("Asia/Kuwait")).toLocalTime().withNano(0).withSecond(0).toString() }.getOrNull() } ?: "—"
    GlassCard {
        Text(l("Car times", "أوقات السيارة"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
        Spacer(Modifier.height(6.dp))
        KeyValue(l("Car in (plate scan)", "دخول السيارة (مسح اللوحة)"), t(o.carInAt))
        KeyValue(l("Work started", "بدء العمل"), t(o.startedAt))
        KeyValue(l("Work finished", "انتهاء العمل"), t(o.readyAt))
        KeyValue(l("Car out (second scan)", "خروج السيارة (المسح الثاني)"), t(o.carOutAt))
        KeyValue(l("Repair time", "مدة الإصلاح"), durationText(o.repairSeconds))
        KeyValue(l("At the station", "المدة في المحطة"), durationText(o.stationSeconds), strong = true)
        o.stay?.takeIf { it.amountFils > 0 }?.let { s ->
            KeyValue(l("Time charge (${s.hours} h × ${kwd(s.hourlyFils)})", "رسوم الوقت (${s.hours} س × ${kwd(s.hourlyFils, true)})"), kwd(s.amountFils, ar), valueColor = CarColors.Teal)
        }
    }
}

@Suppress("unused") private val keepIcons = listOf(Icons.Outlined.Lock)
