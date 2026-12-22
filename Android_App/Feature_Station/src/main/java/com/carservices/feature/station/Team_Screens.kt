package com.carservices.feature.station

import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.aspectRatio
import androidx.core.content.ContextCompat
import androidx.compose.ui.platform.LocalContext
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
import android.content.pm.PackageManager
import android.Manifest
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.Badge
import androidx.compose.material.icons.outlined.Sms
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material.icons.outlined.Work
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.Avatar
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarDropdown
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.CheckStatus
import com.carservices.core.designsystem.EmptyHint
import com.carservices.core.designsystem.FaceCue
import com.carservices.core.designsystem.FaceCueLine
import com.carservices.core.designsystem.FaceScanState
import com.carservices.core.designsystem.FaceScanner
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.MeterBar
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.ScanChip
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.Stepper
import com.carservices.core.designsystem.VerifyRow
import com.carservices.core.designsystem.l
import com.carservices.core.network.AccountLinkSent
import com.carservices.core.network.WorkerSummary
import kotlinx.coroutines.delay
import java.time.LocalDate
import java.util.UUID

/* ------------------------------------------------------------------------------ shared bits */

@Composable
fun statusLabel(status: String): Pair<String, Color> = when (status) {
    "active" -> l("Active", "نشط") to CarColors.Teal
    "suspended" -> l("Suspended", "موقوف مؤقتاً") to CarColors.Orange
    "deactivated" -> l("Deactivated", "غير مفعل") to CarColors.TextSecondary
    else -> status to CarColors.TextSecondary
}

@Composable
fun roleLabel(role: String): String = when (role) {
    "worker" -> l("Worker", "عامل")
    "branch_manager" -> l("Branch manager", "مدير فرع")
    "accountant" -> l("Accountant", "محاسب")
    "owner" -> l("Owner", "مالك")
    "cashier" -> l("Cashier", "كاشير")
    else -> role
}

@Composable
fun ErrorNote(error: UiError?) {
    if (error != null) GlassCard(padding = 12.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.WarningAmber, null, tint = CarColors.Orange)
            Spacer(Modifier.width(10.dp))
            Text(error.text(), color = CarColors.NavyInk, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** "Link sent": how and until when. The link and the password are never shown to the manager. */
@Composable
fun LinkSentCard(sent: AccountLinkSent) {
    GlassCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(if (sent.sentBy == "email") Icons.Outlined.Email else Icons.Outlined.Sms, null, tint = CarColors.Teal)
            Spacer(Modifier.width(10.dp))
            Text(if (sent.purpose == "reset") l("New password link sent", "تم إرسال رابط كلمة المرور الجديدة") else l("Activation link sent", "تم إرسال رابط التفعيل"),
                color = CarColors.Navy, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(8.dp))
        Text(l("Sent by ${if (sent.sentBy == "email") "email" else "SMS"}. It works once until ${sent.expiresAt.take(16).replace('T', ' ')} (UTC). They choose their own password; nobody else sees it.",
            "أُرسل عبر ${if (sent.sentBy == "email") "البريد الإلكتروني" else "رسالة نصية"}. يعمل مرة واحدة حتى ${sent.expiresAt.take(16).replace('T', ' ')} (UTC). يختارون كلمة المرور بأنفسهم ولا يراها أحد غيرهم."),
            color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
    }
}

/** A one-time secret (temporary password): big, selectable, with a clear "shown once" note. */
@Composable
fun OneTimeSecret(title: String, secret: String, note: String) {
    GlassCard {
        Text(title, color = CarColors.Navy, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(10.dp))
        SelectionContainer {
            Text(secret, fontFamily = FontFamily.Monospace, fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, color = CarColors.Teal,
                modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
        }
        Spacer(Modifier.height(8.dp))
        Text(note, color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
    }
}

private fun WorkerSummary.subtitle(role: String) = listOfNotNull(jobTitle ?: role, primaryBranch?.name).joinToString(" · ")

/* =============================================================================== W1 workers */

@Composable
fun WorkersScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "workers") { WorkersViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.refresh() }
    var filter by remember { mutableIntStateOf(0) }
    val statuses = listOf(null, "active", "suspended", "deactivated")
    val limit = s.seats.limit
    CarPage(title = Screen.W1.title(),
        subtitle = if (limit != null) l("${s.seats.used} / $limit seats used", "${s.seats.used} / $limit مقاعد مستخدمة") else l("${s.seats.used} people", "${s.seats.used} موظف"),
        onBack = nav::back,
        actions = { if (LocalAccess.current.can(Screen.W2)) GlassIconButton(Icons.Outlined.PersonAdd, Screen.W2.title(), { nav.open(Screen.W2) }) }) {
        if (limit != null) item { MeterBar(s.seats.used.toFloat() / limit, color = if (s.seats.used >= limit) CarColors.Orange else CarColors.Teal) }
        item { SoftField(l("Search", "بحث"), s.query, vm::search, icon = Icons.Outlined.Search, placeholder = l("Name, username, code or phone", "الاسم أو اسم المستخدم أو الرقم أو الهاتف")) }
        item { PillTabs(listOf(l("All", "الكل"), l("Active", "نشط"), l("Suspended", "موقوف"), l("Left", "غادر")), filter, { filter = it; vm.filter(statuses[it]) }) }
        item { ErrorNote(s.error) }
        if (!s.loading && s.items.isEmpty() && s.error == null) item { EmptyHint(l("No workers yet. Tap + to add the first one.", "لا يوجد موظفون بعد. اضغط + لإضافة أول موظف."), Icons.Outlined.PersonAdd) }
        items(s.items, key = { it.id }) { w ->
            val (label, color) = statusLabel(w.status)
            GlassCard(padding = 10.dp) {
                CarRow(w.fullNameEn, w.subtitle(roleLabel(w.roles.firstOrNull() ?: "worker")), avatar = w.fullNameEn, onClick = { nav.openWorker(w.id, Screen.W3) }) {
                    Column(horizontalAlignment = Alignment.End) {
                        StatusPill(label, color)
                        if (!w.faceEnrolled && w.status == "active") Text(l("No face yet", "بدون وجه"), color = CarColors.Orange, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        }
        if (s.nextCursor != null) item { GhostButton(l("Load more", "تحميل المزيد"), vm::loadMore, Modifier.fillMaxWidth()) }
    }
}

/* ===================================================================== W2 add worker wizard */

@Composable
fun AddWorkerScreen(nav: StationNav, repo: StationRepository) {
    val key = remember { UUID.randomUUID().toString() }
    val vm = viewModel(key = "add-worker-$key") { AddWorkerViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    var step by remember { mutableIntStateOf(0) }
    val f = s.form
    val titles = listOf(l("Personal", "بيانات شخصية"), l("Job & branch", "الوظيفة والفرع"), l("Account & role", "الحساب والدور"), l("Schedule", "المواعيد"), l("Review", "مراجعة"))
    val phoneOk = Regex("^\\+965[4569]\\d{7}$|^\\+[1-9]\\d{7,14}$").matches(f.phone.replace(" ", ""))
    val emailOk = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$").matches(f.email.trim())
    val stepOk = when (step) {
        0 -> f.fullNameEn.trim().length >= 2 && phoneOk && (f.nationalId.isBlank() || Regex("^\\d{12}$").matches(f.nationalId))
        1 -> f.branchId != null
        2 -> if (f.inviteBy == "email") emailOk else (f.email.isBlank() || emailOk)
        3 -> f.workDays.isNotEmpty() && f.shiftEnd > f.shiftStart
        else -> true
    }

    val created = s.created
    if (created != null) {
        CarPage(title = l("Worker added", "تمت إضافة الموظف"), subtitle = created.worker.fullNameEn, onBack = nav::back,
            bottomBar = { FloatingActionBar { CarButton(l("Enroll face now", "سجّل الوجه الآن"), { nav.replaceWorker(created.worker.id, Screen.W4) }, icon = Icons.Outlined.Face) } }) {
            item {
                GlassCard {
                    KeyValue(l("Username", "اسم المستخدم"), created.worker.username, strong = true)
                    KeyValue(l("Employee code", "رقم الموظف"), created.worker.employeeCode)
                    KeyValue(l("Seats", "المقاعد"), "${created.seats.used} / ${created.seats.limit ?: "∞"}")
                }
            }
            item { LinkSentCard(created.invitation) }
            item { GhostButton(l("Back to workers", "العودة للموظفين"), nav::back, Modifier.fillMaxWidth()) }
        }
        return
    }

    CarPage(title = Screen.W2.title(), subtitle = "${step + 1}/5 · ${titles[step]}", onBack = { if (step > 0) step-- else nav.back() },
        bottomBar = {
            FloatingActionBar {
                if (step < 4) CarButton(l("Next", "التالي"), { if (step == 2) vm.suggestUsername(); step++ }, enabled = stepOk)
                else CarButton(if (s.busy) l("Sending…", "جارٍ الإرسال…") else l("Add & send invite", "إضافة وإرسال الدعوة"), vm::submit, icon = Icons.Outlined.PersonAdd, enabled = !s.busy)
            }
        }) {
        item { Stepper(5, step) }
        item { ErrorNote(s.error) }
        item {
            AnimatedContent(step, transitionSpec = { (slideInHorizontally(tween(260)) { it / 4 } + fadeIn()) togetherWith fadeOut(tween(120)) }, label = "wizard") { st ->
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    when (st) {
                        0 -> {
                            SoftField(l("Full name (English)", "الاسم بالإنجليزية"), f.fullNameEn, { v -> vm.edit { it.copy(fullNameEn = v) } }, icon = Icons.Outlined.Person)
                            SoftField(l("Full name (Arabic)", "الاسم بالعربية"), f.fullNameAr, { v -> vm.edit { it.copy(fullNameAr = v) } })
                            SoftField(l("Mobile", "الهاتف"), f.phone, { v -> vm.edit { it.copy(phone = v) } }, icon = Icons.Outlined.Phone, placeholder = "+965 5xxx xxxx", keyboardType = KeyboardType.Phone)
                            if (f.phone.length > 5 && !phoneOk) Text(l("Use the international format, e.g. +96551234567", "استخدم الصيغة الدولية مثل +96551234567"), color = CarColors.Orange, style = MaterialTheme.typography.labelMedium)
                            SoftField(l("Civil ID (owner / accountant only)", "الرقم المدني (للمالك والمحاسب فقط)"), f.nationalId, { v -> vm.edit { it.copy(nationalId = v.filter(Char::isDigit).take(12)) } },
                                icon = Icons.Outlined.Badge, placeholder = "12 digits", keyboardType = KeyboardType.Number)
                        }
                        1 -> {
                            SoftField(l("Job title", "المسمى الوظيفي"), f.jobTitle, { v -> vm.edit { it.copy(jobTitle = v) } }, icon = Icons.Outlined.Work, placeholder = l("Mechanic, washer, cashier…", "ميكانيكي، غسيل، كاشير…"))
                            CarDropdown(l("Employment", "نوع التوظيف"), listOf("full_time", "part_time", "contract"), f.employmentType, { v -> vm.edit { it.copy(employmentType = v) } },
                                { when (it) { "full_time" -> l("Full time", "دوام كامل"); "part_time" -> l("Part time", "دوام جزئي"); else -> l("Contract", "عقد") } })
                            if (s.branches.isEmpty()) Text(l("Add a branch first (Station setup).", "أضف فرعاً أولاً (إعداد المحطة)."), color = CarColors.Orange)
                            CarDropdown(l("Branch", "الفرع"), s.branches, s.branches.firstOrNull { it.id == f.branchId }, { b -> vm.edit { it.copy(branchId = b.id) } }, { it.name },
                                icon = Icons.Outlined.Storefront, hint = { b -> b.geofence?.let { g -> l("Check-in area ${g.radiusM} m", "نطاق الحضور ${g.radiusM} م") } ?: l("No check-in area yet", "لا يوجد نطاق بعد") })
                        }
                        2 -> {
                            SoftField(l("Username (empty = suggested)", "اسم المستخدم (فارغ = مقترح)"), f.username, { v -> vm.edit { it.copy(username = v.lowercase().trim()) } }, icon = Icons.Outlined.Key)
                            CarDropdown(l("Access role", "دور الصلاحيات"), listOf("worker", "branch_manager", "accountant"), f.role, { v -> vm.edit { it.copy(role = v) } }, { roleLabel(it) },
                                hint = { r -> when (r) { "worker" -> l("Check-in, own orders", "الحضور وطلباته"); "branch_manager" -> l("Whole branch, team", "الفرع والفريق"); else -> l("Money and reports (needs 2-step)", "المال والتقارير (يتطلب التحقق بخطوتين)") } })
                            Text(l("Send the activation link by", "أرسل رابط التفعيل عبر"), color = CarColors.Navy, fontWeight = FontWeight.Bold)
                            PillTabs(listOf(l("SMS", "رسالة نصية"), l("Email", "البريد الإلكتروني")), if (f.inviteBy == "email") 1 else 0,
                                { i -> vm.edit { it.copy(inviteBy = if (i == 1) "email" else "sms") } })
                            SoftField(l(if (f.inviteBy == "email") "Email" else "Email (optional, for password resets)", if (f.inviteBy == "email") "البريد الإلكتروني" else "البريد الإلكتروني (اختياري لاستعادة كلمة المرور)"),
                                f.email, { v -> vm.edit { it.copy(email = v.trim()) } }, icon = Icons.Outlined.Email, placeholder = "name@example.com", keyboardType = KeyboardType.Email)
                            if (f.inviteBy == "email" && f.email.isNotBlank() && !emailOk) Text(l("Check the email address", "تحقق من البريد الإلكتروني"), color = CarColors.Orange, style = MaterialTheme.typography.labelMedium)
                        }
                        3 -> GlassCard {
                            Text(l("Work days", "أيام العمل"), color = CarColors.Navy, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.height(8.dp))
                            val days = listOf(6 to l("Sat", "السبت"), 0 to l("Sun", "الأحد"), 1 to l("Mon", "الاثنين"), 2 to l("Tue", "الثلاثاء"), 3 to l("Wed", "الأربعاء"), 4 to l("Thu", "الخميس"), 5 to l("Fri", "الجمعة"))
                            days.chunked(4).forEach { row ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 8.dp)) {
                                    row.forEach { (d, name) ->
                                        val on = d in f.workDays
                                        GhostButton(name, { vm.edit { it.copy(workDays = if (on) it.workDays - d else it.workDays + d) } }, Modifier.weight(1f), color = if (on) CarColors.Teal else CarColors.TextSecondary)
                                    }
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                SoftField(l("Starts", "يبدأ"), f.shiftStart, { v -> vm.edit { it.copy(shiftStart = v.take(5)) } }, Modifier.weight(1f), icon = Icons.Outlined.Schedule, placeholder = "08:00")
                                SoftField(l("Ends", "ينتهي"), f.shiftEnd, { v -> vm.edit { it.copy(shiftEnd = v.take(5)) } }, Modifier.weight(1f), placeholder = "16:00")
                            }
                        }
                        else -> GlassCard {
                            KeyValue(l("Name", "الاسم"), f.fullNameEn)
                            KeyValue(l("Mobile", "الهاتف"), f.phone)
                            KeyValue(l("Job", "الوظيفة"), f.jobTitle.ifBlank { "—" })
                            KeyValue(l("Branch", "الفرع"), s.branches.firstOrNull { it.id == f.branchId }?.name ?: "—")
                            KeyValue(l("Access", "الصلاحية"), roleLabel(f.role))
                            KeyValue(l("Shift", "الوردية"), "${f.shiftStart} – ${f.shiftEnd} · ${f.workDays.size} ${l("days", "أيام")}")
                            KeyValue(l("Invitation", "الدعوة"), if (f.inviteBy == "email") f.email else l("SMS to ${f.phone}", "رسالة إلى ${f.phone}"))
                            Text(l("They get the station code, their username and a one-time link (48 h) to choose their own password. Nobody else ever sees it. Face enrolment is next.",
                                "يصلهم رمز المحطة واسم المستخدم ورابط لمرة واحدة (48 ساعة) لاختيار كلمة المرور بأنفسهم. لا يراها أحد غيرهم. ثم تسجيل الوجه."),
                                color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 8.dp))
                        }
                    }
                }
            }
        }
    }
}

/* ============================================================================== W3 profile */

@Composable
fun WorkerProfileScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.workerId ?: run { LaunchedEffect(Unit) { nav.back() }; return }
    val vm = viewModel(key = "worker-$id") { WorkerViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(id) { vm.load() }
    val w = s.worker
    var tab by remember { mutableIntStateOf(0) }
    CarPage(title = w?.fullNameEn ?: Screen.W3.title(), subtitle = w?.let { listOfNotNull(it.jobTitle, it.primaryBranch?.name).joinToString(" · ") }, onBack = nav::back,
        actions = { GlassIconButton(Icons.Outlined.Refresh, l("Reload", "تحديث"), { vm.load() }) }) {
        item { ErrorNote(s.error) }
        if (w != null) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(w.fullNameEn, size = 72.dp)
                    Spacer(Modifier.width(16.dp))
                    Column {
                        val (label, color) = statusLabel(w.status)
                        StatusPill(label, color)
                        Spacer(Modifier.height(6.dp))
                        Text("@${w.username} · ${w.employeeCode}", color = CarColors.TextSecondary)
                    }
                }
            }
            item { PillTabs(listOf(l("Overview", "نظرة عامة"), l("Schedule", "المواعيد"), l("Security", "الأمان")), tab, { if (it == 2) nav.open(Screen.W5) else tab = it }) }
            item {
                GlassCard {
                    when (tab) {
                        0 -> {
                            val roles = w.roles.map { roleLabel(it) }
                            KeyValue(l("Role", "الدور"), roles.joinToString())
                            KeyValue(l("Mobile", "الهاتف"), w.phone ?: "—")
                            KeyValue(l("Branches", "الفروع"), w.branches.joinToString { it.name })
                            KeyValue(l("Face", "الوجه"), if (s.face?.enrolled == true) l("Enrolled", "مسجل") else l("Not enrolled", "غير مسجل"),
                                valueColor = if (s.face?.enrolled == true) CarColors.Teal else CarColors.Orange)
                            KeyValue(l("First password changed", "تم تغيير أول كلمة مرور"), if (w.mustChangePassword) l("Not yet", "ليس بعد") else l("Yes", "نعم"))
                            w.confidential?.let { c ->
                                KeyValue(l("Civil ID", "الرقم المدني"), c.nationalId ?: "—")
                                KeyValue(l("Base pay", "الراتب الأساسي"), c.payBase?.let { "%.3f KWD".format(it) } ?: "—")
                            }
                        }
                        else -> if (w.schedule.isEmpty()) Text(l("No schedule", "لا يوجد جدول"), color = CarColors.TextSecondary)
                        else w.schedule.forEach { sh -> KeyValue(dayName(sh.weekday), "${sh.start} – ${sh.end}") }
                    }
                }
            }
            if (w.status == "active") item {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    GhostButton(if (s.face?.enrolled == true) l("Re-enroll face", "إعادة تسجيل الوجه") else l("Enroll face", "تسجيل الوجه"), { nav.open(Screen.W4) }, Modifier.weight(1f), icon = Icons.Outlined.Face)
                    GhostButton(l("Deactivate", "إيقاف"), { nav.open(Screen.W6) }, Modifier.weight(1f), icon = Icons.Outlined.Block, color = CarColors.Orange)
                }
            }
        }
    }
}

@Composable
private fun dayName(d: Int) = listOf(l("Sunday", "الأحد"), l("Monday", "الاثنين"), l("Tuesday", "الثلاثاء"), l("Wednesday", "الأربعاء"), l("Thursday", "الخميس"), l("Friday", "الجمعة"), l("Saturday", "السبت"))[d]

/* ======================================================================= W4 face enrollment */

@Composable
fun FaceEnrollScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.workerId ?: run { LaunchedEffect(Unit) { nav.back() }; return }
    val vm = viewModel(key = "worker-$id") { WorkerViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val shutter = remember { FaceShutter() }
    var consent by remember { mutableStateOf(false) }
    var captured by remember { mutableIntStateOf(0) }   // 1..4 capturing, 5 = sending / done
    var cameraOk by remember { mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { cameraOk = it }
    LaunchedEffect(captured) {
        if (captured == 1) {
            val frames = mutableListOf<ByteArray>()
            repeat(4) { i -> delay(if (i == 0) 900 else 500); shutter.shot()?.let { frames += it }; captured = i + 1 }
            captured = 5
            if (frames.size >= 3) vm.enrolFace(frames) else captured = 0
        }
    }
    LaunchedEffect(s.error) { if (s.error != null) captured = 0 }
    val done = s.done && s.face?.enrolled == true && captured == 5
    val checks = listOf(l("One face only", "وجه واحد فقط"), l("Sharp & well lit", "واضح ومضاء"), l("Looking straight", "ينظر للأمام"), l("Live person", "شخص حي"))
    val prompt = when {
        done -> l("Face template saved (encrypted)", "تم حفظ قالب الوجه (مشفّر)")
        captured == 0 -> l("Ask the worker to look straight at the camera", "اطلب من الموظف النظر مباشرة إلى الكاميرا")
        captured >= 5 -> l("Checking on the server…", "جارٍ التحقق على الخادم…")
        else -> l("Hold still and look at the camera", "اثبت وانظر إلى الكاميرا")
    }
    CarPage(title = Screen.W4.title(), subtitle = s.worker?.fullNameEn, onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                when {
                    done -> CarButton(l("Done", "تم"), nav::back, icon = Icons.Outlined.CheckCircle, tone = CarColors.Teal)
                    !consent -> CarButton(l("The worker agrees", "الموظف موافق"), { consent = true; if (!cameraOk) ask.launch(Manifest.permission.CAMERA) }, icon = Icons.Outlined.CheckCircle)
                    !cameraOk -> CarButton(l("Allow the camera", "اسمح بالكاميرا"), { ask.launch(Manifest.permission.CAMERA) }, icon = Icons.Outlined.Face)
                    captured == 0 -> CarButton(l("Start enrollment", "ابدأ التسجيل"), { captured = 1 }, icon = Icons.Outlined.Face)
                    else -> CarButton(l("Capturing…", "جارٍ الالتقاط…"), {}, enabled = false, tone = CarColors.Teal)
                }
            }
        }) {
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
                ScanChip(l("Face model 1.3", "نموذج الوجه 1.3"), CarColors.Teal, live = captured in 1..4, light = true)
                if (consent) ScanChip(l("Consent given", "تمت الموافقة"), CarColors.Teal, light = true)
            }
        }
        item { ErrorNote(s.error) }
        if (!consent) item {
            GlassCard {
                Text(l("Consent (read it to the worker)", "الموافقة (اقرأها للموظف)"), color = CarColors.Navy, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Text(l("Your face is used only to confirm your attendance at this station. We keep a mathematical template, never your photo. " +
                    "It is encrypted, never shared with other stations, and deleted 30 days after you leave. You can ask to delete it at any time.",
                    "يُستخدم وجهك فقط لتأكيد حضورك في هذه المحطة. نحتفظ بقالب رياضي وليس بصورتك. " +
                        "القالب مشفّر ولا يُشارك مع أي محطة أخرى، ويُحذف بعد ٣٠ يوماً من مغادرتك. يمكنك طلب حذفه في أي وقت."),
                    color = CarColors.NavyInk, style = MaterialTheme.typography.bodyMedium)
            }
        } else {
            if (cameraOk && !done) item {
                Box(Modifier.fillMaxWidth().padding(horizontal = 40.dp).aspectRatio(1f), contentAlignment = Alignment.Center) {
                    FaceCamera(shutter, Modifier.fillMaxSize().clip(CircleShape))
                }
            }
            item { FaceCueLine(FaceCue.Look, prompt, light = true) }
            item {
                GlassCard(padding = 14.dp) {
                    checks.forEach { c ->
                        VerifyRow(c, l("Checked on the server", "يُتحقق منه على الخادم"), Icons.Outlined.CheckCircle,
                            when { done -> CheckStatus.Passed; captured in 1..5 -> CheckStatus.Working; else -> CheckStatus.Waiting })
                    }
                    Text(l("Only an encrypted face template is stored, never the photo.", "يُحفظ قالب الوجه مشفراً فقط، وليس الصورة."), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary, modifier = Modifier.padding(top = 6.dp))
                }
            }
        }
    }
}

/* ===================================================================== W5 account & security */

@Composable
fun AccountSecurityScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.workerId ?: run { LaunchedEffect(Unit) { nav.back() }; return }
    val vm = viewModel(key = "worker-$id") { WorkerViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    val w = s.worker
    CarPage(title = Screen.W5.title(), subtitle = w?.fullNameEn, onBack = nav::back) {
        item { ErrorNote(s.error) }
        s.linkSent?.let { sent ->
            item { LinkSentCard(sent) }
            item { GhostButton(l("Done", "تم"), vm::dismissLink, Modifier.fillMaxWidth()) }
        }
        item {
            GlassCard(padding = 8.dp) {
                val invited = w?.status == "invited"
                CarRow(if (invited) l("Resend activation link by SMS", "أعد إرسال رابط التفعيل برسالة") else l("New password link by SMS", "رابط كلمة مرور جديدة برسالة"),
                    l("They choose the password themselves", "يختارون كلمة المرور بأنفسهم"), icon = Icons.Outlined.Key, onClick = { if (!s.busy) vm.sendPasswordLink("sms") })
                if (w?.email != null) CarRow(if (invited) l("Resend activation link by email", "أعد إرسال رابط التفعيل بالبريد") else l("New password link by email", "رابط كلمة مرور جديدة بالبريد"),
                    w.email, icon = Icons.Outlined.Email, onClick = { if (!s.busy) vm.sendPasswordLink("email") })
                CarRow(l("Reset face", "إعادة تعيين الوجه"), if (s.face?.enrolled == true) l("Deletes the template; enroll again", "يحذف القالب؛ سجّل مرة أخرى") else l("Not enrolled", "غير مسجل"),
                    icon = Icons.Outlined.Face, onClick = { if (s.face?.enrolled == true) vm.removeFace() else nav.open(Screen.W4) })
                if (LocalAccess.current.can(Screen.Acc19)) CarRow(Screen.Acc19.title(), l("Role and check-in branches", "الدور وفروع الحضور"), icon = Screen.Acc19.icon, onClick = { nav.open(Screen.Acc19) })
            }
        }
        item { SectionTitle(l("Phones", "الأجهزة")) }
        item {
            GlassCard(padding = 8.dp) {
                if (s.devices.isEmpty()) Text(l("Not signed in on any phone", "غير مسجل الدخول على أي جهاز"), color = CarColors.TextSecondary, modifier = Modifier.padding(10.dp))
                s.devices.forEach { d ->
                    CarRow(d.model ?: d.platform, if (d.signedIn) l("Signed in", "مسجل الدخول") else l("Signed out", "تم الخروج"), icon = Icons.Outlined.PhoneAndroid,
                        onClick = if (d.signedIn) ({ vm.signOutDevice(d.deviceId) }) else null) {
                        if (d.signedIn) Icon(Icons.AutoMirrored.Outlined.Logout, l("Sign out", "خروج"), tint = CarColors.Orange)
                    }
                }
            }
        }
        if (w != null) {
            item { SectionTitle(l("Danger zone", "منطقة الخطر")) }
            item {
                GlassCard(padding = 8.dp) {
                    if (w.status == "suspended") CarRow(l("Reactivate", "إعادة التفعيل"), l("They can sign in again", "يمكنه الدخول مجدداً"), icon = Icons.Outlined.CheckCircle, onClick = { vm.reactivate() })
                    else if (w.status == "active") CarRow(l("Suspend", "إيقاف مؤقت"), l("Signs out everywhere immediately", "يسجل الخروج من كل الأجهزة فوراً"), icon = Icons.Outlined.WarningAmber, onClick = { vm.suspend("suspended from app") })
                    if (w.status != "deactivated") CarRow(l("Deactivate", "إلغاء التفعيل"), l("End of employment; frees the seat", "انتهاء العمل؛ يحرر المقعد"), icon = Icons.Outlined.Block, onClick = { nav.open(Screen.W6) })
                }
            }
        }
    }
}

/* ========================================================================== W6 deactivate */

@Composable
fun DeactivateScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.workerId ?: run { LaunchedEffect(Unit) { nav.back() }; return }
    val vm = viewModel(key = "worker-$id") { WorkerViewModel(repo, id) }
    val s by vm.state.collectAsStateWithLifecycle()
    var reason by remember { mutableStateOf<String?>(null) }
    var endDate by remember { mutableStateOf(LocalDate.now().toString()) }
    LaunchedEffect(s.done) { if (s.done && s.worker?.status == "deactivated") { nav.back(); nav.back() } }
    val reasons = listOf("Resigned", "Contract ended", "Dismissed", "Other")
    CarPage(title = Screen.W6.title(), subtitle = s.worker?.fullNameEn, onBack = nav::back,
        bottomBar = { FloatingActionBar { CarButton(if (s.busy) l("Saving…", "جارٍ الحفظ…") else l("Deactivate account", "إلغاء تفعيل الحساب"), { vm.deactivate(endDate, reason!!) }, tone = CarColors.Orange, enabled = reason != null && !s.busy && Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(endDate)) } }) {
        item { ErrorNote(s.error) }
        item {
            CarDropdown(l("Reason", "السبب"), reasons, reason, { reason = it }, {
                when (it) { "Resigned" -> l("Resigned", "استقال"); "Contract ended" -> l("Contract ended", "انتهى العقد"); "Dismissed" -> l("Dismissed", "فُصل"); else -> l("Other", "أخرى") }
            })
        }
        item { SoftField(l("Last working day (YYYY-MM-DD)", "آخر يوم عمل (سنة-شهر-يوم)"), endDate, { endDate = it.take(10) }, icon = Icons.Outlined.CalendarMonth) }
        item {
            GlassCard {
                KeyValue(l("Open orders to reassign", "طلبات مفتوحة لإعادة الإسناد"), "0")
                Text(l("Orders arrive in a later phase; the server already refuses deactivation while a job is still open.", "الطلبات تأتي في مرحلة لاحقة؛ الخادم يرفض الإيقاف إذا وُجد عمل مفتوح."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
            }
        }
        item { Text(l("They are signed out on every phone, the seat is freed and the face template is deleted after 30 days. History stays for reports.",
            "سيتم تسجيل خروجه من كل الأجهزة وتحرير المقعد وحذف قالب الوجه بعد ٣٠ يوماً. يبقى السجل للتقارير."), color = CarColors.TextSecondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) }
    }
}
