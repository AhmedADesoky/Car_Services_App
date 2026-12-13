package com.carservices.feature.station

import android.content.Intent
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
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
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.Money
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.BigNumber
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.EmptyHint
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.Glyph
import com.carservices.core.designsystem.HairDivider
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SegmentedTabs
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.l
import com.carservices.core.network.Receipt

@Composable
private fun methodName(m: String) = when (m) { "cash" -> l("Cash", "نقدي"); "knet" -> l("KNET", "كي نت"); else -> l("Card", "بطاقة") }

/* ============================================================================== 13 checkout */

@Composable
fun CheckoutScreen(nav: StationNav, repo: StationRepository) {
    val canWhatsapp = LocalAccess.current.can("feature.whatsapp_receipts")   // WhatsApp receipts are a subscription feature
    val id = nav.orderId ?: return EmptyHint(l("No order selected.", "لم يتم اختيار طلب."), Icons.AutoMirrored.Outlined.ReceiptLong)
    val vm = viewModel(key = "checkout-$id") { CheckoutViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val o = s.order
    CarPage(title = Screen.Checkout.title(), subtitle = o?.let { "${it.number} · ${it.vehicle.plateCode} / ${it.vehicle.plateNumber}" }, onBack = nav::back,
        bottomBar = {
            if (o != null) FloatingActionBar {
                Row(verticalAlignment = Alignment.CenterVertically) { Text(l("Total", "الإجمالي"), color = CarColors.TextSecondary, modifier = Modifier.weight(1f)); BigNumber(money(o.totalFils), size = 26) }
                CarButton(l("Take payment", "تحصيل المبلغ"), { nav.open(Screen.Payment) }, icon = Icons.Outlined.CreditCard, enabled = o.status == "ready")
            }
        }) {
        item { ErrorNote(s.error) }
        if (o != null) {
            if (o.status != "ready") item { GlassCard(padding = 14.dp) { Text(l("Mark the order ready first.", "اجعل الطلب جاهزاً أولاً."), color = CarColors.Orange) } }
            item {
                GlassCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Glyph(Icons.AutoMirrored.Outlined.ReceiptLong); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(l("Bill", "الفاتورة"), fontWeight = FontWeight.Bold, color = CarColors.NavyInk)
                            Text(listOfNotNull(o.vehicle.title, o.customer?.name).joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
                        }
                    }
                    HairDivider()
                    o.items.filter { it.status == "done" || it.status == "pending" || it.status == "working" }.forEach {
                        KeyValue(l(it.nameEn, it.nameAr ?: it.nameEn) + if (it.qty > 1) " ×${it.qty}" else "", money(it.lineTotalFils))
                    }
                    o.items.filter { it.status == "skipped" }.forEach { KeyValue("${l(it.nameEn, it.nameAr ?: it.nameEn)} · ${l("declined", "مرفوض")}", money(0L)) }
                    HairDivider()
                    KeyValue(l("Subtotal", "المجموع"), money(o.subtotalFils))
                    if (o.taxFils > 0) KeyValue(l("Tax", "الضريبة"), money(o.taxFils))      // Kuwait: no VAT unless the station enables a rate
                    KeyValue(l("Total", "الإجمالي"), money(o.totalFils), strong = true, valueColor = CarColors.Navy)
                }
            }
            item {
                GlassCard(padding = 8.dp) {
                    if (s.whatsappAvailable && canWhatsapp) ToggleRow(l("Send on WhatsApp", "إرسال على واتساب"), l("Customer agreed", "وافق العميل"), Icons.AutoMirrored.Outlined.Chat, s.sendWhatsapp) { v -> vm.edit { it.copy(sendWhatsapp = v) } }
                    else CarRow(l("No WhatsApp receipt", "لا يوجد إيصال واتساب"), l("The customer has no mobile or did not agree", "لا يوجد رقم للعميل أو لم يوافق"), icon = Icons.AutoMirrored.Outlined.Chat)
                }
            }
        }
    }
}

/* ===================================================================== 14 payment + WhatsApp */

@Composable
fun PaymentScreen(nav: StationNav, repo: StationRepository) {
    val canWhatsapp = LocalAccess.current.can("feature.whatsapp_receipts")   // WhatsApp receipts are a subscription feature
    val id = nav.orderId ?: return EmptyHint(l("No order selected.", "لم يتم اختيار طلب."), Icons.Outlined.CreditCard)
    val vm = viewModel(key = "checkout-$id") { CheckoutViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(s.receipt) { if (s.receipt != null) { nav.home(); nav.openOrder(id, Screen.Paid) } }
    val change = vm.change()
    CarPage(title = Screen.Payment.title(), subtitle = s.order?.number, onBack = nav::back, bottomBar = {
        FloatingActionBar {
            CarButton(if (s.busy) l("Saving…", "جارٍ الحفظ…") else l("Confirm payment", "تأكيد الدفع"), vm::pay, icon = Icons.Outlined.Check, tone = CarColors.Teal,
                enabled = !s.busy && s.order != null && vm.payments() != null && (change ?: 0) >= 0)
        }
    }) {
        item { Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { Text(l("Amount due", "المبلغ المستحق"), color = CarColors.TextSecondary); BigNumber(money(vm.total), size = 40) } }
        item { SegmentedTabs(listOf(l("Cash", "نقدي"), l("KNET", "كي نت"), l("Card", "بطاقة"), l("Split", "مقسّم")), s.method, { m -> vm.edit { it.copy(method = m) } }) }
        item {
            GlassCard {
                when (s.method) {
                    0 -> {
                        SoftField(l("Cash received (KWD)", "المبلغ المستلم (د.ك)"), s.tendered, { v -> vm.edit { it.copy(tendered = v.take(10)) } }, icon = Icons.Outlined.Money, keyboardType = KeyboardType.Decimal)
                        Spacer(Modifier.height(10.dp))
                        KeyValue(l("Change", "الباقي"), change?.let { if (it >= 0) money(it) else l("not enough", "غير كافٍ") } ?: "—", strong = true, valueColor = if ((change ?: 0) < 0) CarColors.Orange else CarColors.Teal)
                    }
                    1, 2 -> {
                        CarRow(if (s.method == 1) l("Use the KNET terminal", "استخدم جهاز كي نت") else l("Use the card terminal", "استخدم جهاز البطاقات"),
                            l("Then type the approval / reference number - never the card number", "ثم اكتب رقم الموافقة / المرجع - وليس رقم البطاقة"), icon = Icons.Outlined.CreditCard)
                        SoftField(l("Reference", "المرجع"), s.reference, { v -> vm.edit { it.copy(reference = v.filter { c -> c.isLetterOrDigit() || c == '-' }.take(40)) } }, placeholder = "e.g. 512345")
                    }
                    else -> {
                        SoftField(l("Cash part (KWD)", "الجزء النقدي (د.ك)"), s.splitCash, { v -> vm.edit { it.copy(splitCash = v.take(10), tendered = v.take(10)) } }, icon = Icons.Outlined.Money, keyboardType = KeyboardType.Decimal)
                        Spacer(Modifier.height(8.dp))
                        SoftField(l("Cash received (KWD)", "المبلغ المستلم (د.ك)"), s.tendered, { v -> vm.edit { it.copy(tendered = v.take(10)) } }, keyboardType = KeyboardType.Decimal)
                        Spacer(Modifier.height(8.dp))
                        SoftField(l("KNET reference", "مرجع كي نت"), s.reference, { v -> vm.edit { it.copy(reference = v.filter { c -> c.isLetterOrDigit() || c == '-' }.take(40)) } })
                        val cash = parseKwd(s.splitCash)
                        KeyValue(l("KNET part", "جزء كي نت"), cash?.let { money((vm.total - it).coerceAtLeast(0)) } ?: "—")
                        KeyValue(l("Change", "الباقي"), change?.let { if (it >= 0) money(it) else l("not enough", "غير كافٍ") } ?: "—", valueColor = CarColors.Teal)
                    }
                }
            }
        }
        item { ErrorNote(s.error) }
        if (s.whatsappAvailable && canWhatsapp) item {
            GlassCard(padding = 8.dp) { ToggleRow(l("WhatsApp receipt", "إيصال واتساب"), l("Sent after the payment is saved", "يُرسل بعد حفظ الدفع"), Icons.AutoMirrored.Outlined.Chat, s.sendWhatsapp) { v -> vm.edit { it.copy(sendWhatsapp = v) } } }
        }
    }
}

/* ============================================================================ 15 paid + receipt */

@Composable
fun PaidScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.orderId ?: return EmptyHint(l("No order selected.", "لم يتم اختيار طلب."), Icons.AutoMirrored.Outlined.ReceiptLong)
    val vm = viewModel(key = "receipt-$id") { ReceiptViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val r = s.receipt
    val context = LocalContext.current
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    val pop by animateFloatAsState(if (shown) 1f else 0.3f, spring(dampingRatio = 0.4f, stiffness = Spring.StiffnessLow), label = "pop")
    val shareText = r?.let { receiptText(it) }
    LaunchedEffect(s.pdfUrl) {
        val url = s.pdfUrl ?: return@LaunchedEffect
        vm.pdfOpened()
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url))) }
    }
    CarPage(title = Screen.Paid.title(), subtitle = r?.number, onBack = nav::back, bottomBar = {
        FloatingActionBar {
            CarButton(l("Next car", "السيارة التالية"), { nav.home(); nav.open(Screen.Scan) }, icon = Icons.Outlined.DirectionsCar)
            if (shareText != null) GhostButton(l("Share receipt", "مشاركة الإيصال"), {
                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, shareText), null))
            }, Modifier.fillMaxWidth(), icon = Icons.Outlined.Share)
        }
    }) {
        item { ErrorNote(s.error) }
        if (r != null) {
            item {
                val paidWith = r.payments.map { "${methodName(it.method)} ${kwd(it.amountFils, isAr())}" }.joinToString(" + ")
                Column(Modifier.fillMaxWidth().padding(top = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.scale(pop)) { Glyph(Icons.Outlined.CheckCircle, size = 110.dp, active = true, tint = CarColors.Teal) }
                    Spacer(Modifier.height(14.dp))
                    BigNumber(money(r.totalFils))
                    Text(paidWith + if (r.changeFils > 0) " · " + l("change ${kwd(r.changeFils, false)}", "الباقي ${kwd(r.changeFils, true)}") else "",
                        color = CarColors.TextSecondary, textAlign = TextAlign.Center)
                }
            }
            item { ReceiptCard(r) }
            if (r.refunds.isNotEmpty()) item {
                GlassCard {
                    Text(l("Refunds", "المرتجعات"), fontWeight = FontWeight.Bold, color = CarColors.NavyInk)
                    r.refunds.forEach { f -> CarRow("${f.number} · ${money(f.amountFils)}", "${methodName(f.method)} · ${f.reason}", icon = Icons.AutoMirrored.Outlined.Undo) }
                }
            }
            if (r.permissions.refund && r.refundableFils > 0) item { RefundCard(r, s.busy, vm::refund) }
            item {
                GlassCard(padding = 14.dp) {
                    when (r.whatsappStatus) {
                        "sent" -> CarRow(l("Receipt sent on WhatsApp", "تم إرسال الإيصال على واتساب"), l("With the PDF link", "مع رابط PDF"), icon = Icons.AutoMirrored.Outlined.Chat) { Icon(Icons.Outlined.Check, null, tint = CarColors.Teal) }
                        "sending" -> CarRow(l("Sending the WhatsApp receipt…", "جارٍ إرسال إيصال واتساب…"), l("Usually within a few seconds", "عادة خلال ثوانٍ"), icon = Icons.AutoMirrored.Outlined.Chat)
                        "failed" -> CarRow(l("WhatsApp receipt not delivered", "لم يصل إيصال واتساب"), l("Send again or share the PDF", "أرسل مرة أخرى أو شارك ملف PDF"), icon = Icons.AutoMirrored.Outlined.Chat)
                        else -> CarRow(l("No WhatsApp receipt", "لا يوجد إيصال واتساب"), l("Share it instead", "شاركه بدلاً من ذلك"), icon = Icons.AutoMirrored.Outlined.Chat)
                    }
                    GhostButton(if (r.pdfReady) l("Open the PDF", "افتح ملف PDF") else l("Preparing the PDF…", "جارٍ تجهيز ملف PDF…"), vm::openPdf, Modifier.fillMaxWidth(), icon = Icons.AutoMirrored.Outlined.ReceiptLong)
                    if (s.message == "RESENT") Text(l("Sent again.", "تم الإرسال مرة أخرى."), color = CarColors.Teal)
                    if (r.whatsappQueued) GhostButton(l("Send again", "أرسل مرة أخرى"), vm::resend, Modifier.fillMaxWidth())
                }
            }
        }
    }
}

@Composable
private fun ReceiptCard(r: Receipt) {
    GlassCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(Icons.AutoMirrored.Outlined.ReceiptLong); Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(r.number, fontWeight = FontWeight.Bold, color = CarColors.NavyInk)
                Text("${r.station} · ${r.branch} · ${shortDate(r.issuedAt)}", style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
            }
        }
        HairDivider()
        r.lines.forEach { KeyValue(l(it.name, it.nameAr ?: it.name) + if (it.qty > 1) " ×${it.qty}" else "", money(it.lineFils)) }
        HairDivider()
        if (r.taxFils > 0) KeyValue(l("Tax", "الضريبة"), money(r.taxFils))
        KeyValue(l("Total", "الإجمالي"), money(r.totalFils), strong = true, valueColor = CarColors.Navy)
        r.payments.forEach { p -> KeyValue(methodName(p.method) + (p.reference?.let { " · $it" } ?: ""), money(p.amountFils)) }
        Text(l("Numbered without gaps · ${r.orderNumber} · ${r.plateKey}", "ترقيم بدون فجوات · ${r.orderNumber} · ${r.plateKey}"), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
    }
}

@Composable
private fun RefundCard(r: Receipt, busy: Boolean, onRefund: (String, String, String, String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    var amount by remember { mutableStateOf("") }
    var method by remember { mutableIntStateOf(0) }
    var reason by remember { mutableStateOf("") }
    var reference by remember { mutableStateOf("") }
    if (!open) GhostButton(l("Refund…", "استرجاع…"), { open = true }, Modifier.fillMaxWidth(), icon = Icons.AutoMirrored.Outlined.Undo, color = CarColors.Orange)
    else GlassCard {
        SectionTitle(l("Refund · up to ${kwd(r.refundableFils, false)}", "استرجاع · حتى ${kwd(r.refundableFils, true)}"))
        SoftField(l("Amount (KWD)", "المبلغ (د.ك)"), amount, { amount = it.take(10) }, keyboardType = KeyboardType.Decimal)
        Spacer(Modifier.height(8.dp))
        SegmentedTabs(listOf(l("Cash", "نقدي"), l("KNET", "كي نت"), l("Card", "بطاقة")), method, { method = it })
        Spacer(Modifier.height(8.dp))
        if (method > 0) { SoftField(l("Terminal reference", "مرجع الجهاز"), reference, { reference = it.filter { c -> c.isLetterOrDigit() || c == '-' }.take(40) }); Spacer(Modifier.height(8.dp)) }
        SoftField(l("Reason (kept in the audit log)", "السبب (يحفظ في سجل التدقيق)"), reason, { reason = it.take(300) })
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            GhostButton(l("Cancel", "إلغاء"), { open = false }, Modifier.weight(1f))
            CarButton(l("Refund", "استرجاع"), { onRefund(amount, listOf("cash", "knet", "card")[method], reason, reference); open = false }, Modifier.weight(1f), tone = CarColors.Orange,
                enabled = !busy && reason.trim().length >= 3 && (parseKwd(amount) ?: 0) in 1..r.refundableFils && (method == 0 || reference.length >= 3))
        }
    }
}

/** Plain-text receipt for "Share" (from the worker's phone when the customer has no WhatsApp consent on file). */
private fun receiptText(r: Receipt): String = buildString {
    appendLine("${r.station} · ${r.branch}")
    appendLine("${r.number} · ${r.plateKey}")
    r.lines.forEach { appendLine("${it.name}${if (it.qty > 1) " x${it.qty}" else ""}  ${kwd(it.lineFils, false)}") }
    if (r.taxFils > 0) appendLine("Tax ${kwd(r.taxFils, false)}")
    append("Total ${kwd(r.totalFils, false)}")
}
