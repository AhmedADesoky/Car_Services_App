package com.carservices.feature.station

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MyLocation
import androidx.compose.material.icons.outlined.Percent
import androidx.compose.material.icons.outlined.Place
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material.icons.outlined.WorkspacePremium
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.carservices.core.designsystem.CarButton
import com.carservices.core.network.ApiResult
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.SectionTitle
import kotlinx.coroutines.launch
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarDropdown
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.EmptyHint
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.HairDivider
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.Stepper
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.l

/* =========================================================================== S3 setup wizard */

private val GOVERNORATES = listOf("capital", "hawalli", "farwaniya", "mubarak_al_kabeer", "ahmadi", "jahra")

@Composable
private fun governorateName(code: String) = when (code) {
    "capital" -> l("Capital (Al Asimah)", "العاصمة"); "hawalli" -> l("Hawalli", "حولي"); "farwaniya" -> l("Farwaniya", "الفروانية")
    "mubarak_al_kabeer" -> l("Mubarak Al-Kabeer", "مبارك الكبير"); "ahmadi" -> l("Ahmadi", "الأحمدي"); else -> l("Jahra", "الجهراء")
}

/** S3: station details -> tax -> first branch -> done. Resumes at the first unfinished step (from the server). */
@Composable
fun SetupWizardScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "setup") { SetupViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    val setup = s.setup
    var step by remember { mutableIntStateOf(-1) }
    LaunchedEffect(setup?.nextStep) {
        if (step == -1 && setup != null) step = when (setup.nextStep) { "details" -> 0; "tax" -> 1; "branch" -> 2; else -> 3 }
    }
    LaunchedEffect(s.finished) { if (s.finished) nav.replace(Screen.S4) }
    var nameAr by remember(setup?.profile) { mutableStateOf(setup?.profile?.displayNameAr ?: "") }
    var phone by remember(setup?.profile) { mutableStateOf(setup?.profile?.phone ?: "+965") }
    var governorate by remember(setup?.profile) { mutableStateOf(setup?.profile?.governorate ?: "capital") }
    var address by remember(setup?.profile) { mutableStateOf(setup?.profile?.address ?: "") }
    var taxOn by remember(setup?.tax) { mutableStateOf(setup?.tax?.enabled ?: false) }
    var rate by remember(setup?.tax) { mutableStateOf(setup?.tax?.ratePct?.takeIf { it > 0 }?.toString() ?: "5") }
    var included by remember(setup?.tax) { mutableStateOf(setup?.tax?.pricesIncludeTax ?: false) }
    var branchName by remember { mutableStateOf("") }
    var branchAddress by remember { mutableStateOf("") }
    // advance when the server confirms a step
    LaunchedEffect(setup?.steps) {
        val st = setup?.steps ?: return@LaunchedEffect
        if (step == 0 && st.details) step = 1 else if (step == 1 && st.tax) step = 2 else if (step == 2 && st.branch) step = 3
    }
    val shown = step.coerceIn(0, 3)
    CarPage(title = Screen.S3.title(), subtitle = setup?.let { "${it.station.displayName} · ${shown + 1}/4" }, onBack = { if (shown > 0) step = shown - 1 else nav.back() },
        bottomBar = {
            FloatingActionBar {
                val busy = s.busy || s.loading
                when (shown) {
                    0 -> CarButton(l("Save & continue", "حفظ ومتابعة"), { vm.saveProfile(nameAr, phone, governorate, address) }, enabled = !busy && nameAr.trim().length >= 2 && phone.length >= 8)
                    1 -> CarButton(l("Save & continue", "حفظ ومتابعة"), { vm.saveTax(taxOn, rate.toDoubleOrNull() ?: 0.0, included) }, enabled = !busy && (!taxOn || (rate.toDoubleOrNull() ?: -1.0) in 0.01..25.0))
                    2 -> if (setup?.steps?.branch == true) CarButton(l("Continue", "متابعة"), { step = 3 })
                         else CarButton(l("Create branch", "إنشاء الفرع"), { vm.createBranch(branchName, branchAddress, BranchesViewModel.KUWAIT_CITY.lat, BranchesViewModel.KUWAIT_CITY.lng) }, enabled = !busy && branchName.trim().length >= 2)
                    else -> CarButton(if (setup?.completedAt != null) l("Open branches", "فتح الفروع") else l("Finish setup", "إنهاء الإعداد"),
                        { if (setup?.completedAt != null) nav.replace(Screen.S4) else vm.finish() }, enabled = !busy)
                }
            }
        }) {
        item { Stepper(4, shown) }
        item { ErrorNote(s.error) }
        item {
            AnimatedContent(shown, label = "setup") { st ->
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    when (st) {
                        0 -> {
                            Text(l("Your station", "محطتك"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy)
                            GlassCard { KeyValue(l("Station code", "رمز المحطة"), setup?.station?.code ?: "—", strong = true); KeyValue(l("Name", "الاسم"), setup?.station?.displayName ?: "—") }
                            SoftField(l("Name in Arabic", "الاسم بالعربية"), nameAr, { nameAr = it }, icon = Icons.Outlined.Storefront)
                            SoftField(l("Station phone", "هاتف المحطة"), phone, { phone = it }, placeholder = "+965 2xxx xxxx", keyboardType = KeyboardType.Phone)
                            CarDropdown(l("Governorate", "المحافظة"), GOVERNORATES, governorate, { governorate = it }, { governorateName(it) }, icon = Icons.Outlined.Place)
                            SoftField(l("Address", "العنوان"), address, { address = it }, placeholder = l("Block, street, area", "القطعة، الشارع، المنطقة"))
                        }
                        1 -> {
                            Text(l("Tax", "الضريبة"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy)
                            Text(l("Kuwait has no VAT today. Turn it on only if your accountant tells you to.", "لا توجد ضريبة قيمة مضافة في الكويت حالياً. فعّلها فقط إذا طلب محاسبك ذلك."), color = CarColors.TextSecondary)
                            GlassCard(padding = 8.dp) {
                                CarRow(l("Charge tax on receipts", "إضافة ضريبة على الإيصالات"), if (taxOn) l("On", "مفعّلة") else l("Off", "متوقفة"), icon = Icons.Outlined.Percent, onClick = { taxOn = !taxOn }) {
                                    StatusPill(if (taxOn) l("On", "مفعّلة") else l("Off", "متوقفة"), if (taxOn) CarColors.Orange else CarColors.Teal)
                                }
                            }
                            if (taxOn) {
                                SoftField(l("Rate %", "النسبة %"), rate, { rate = it.filter { c -> c.isDigit() || c == '.' }.take(5) }, keyboardType = KeyboardType.Decimal)
                                TaxModePicker(included) { included = it }
                                TaxExample(rate.toDoubleOrNull() ?: 0.0, included)
                            }
                        }
                        2 -> {
                            Text(l("First branch", "الفرع الأول"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy)
                            if (setup?.steps?.branch == true) GlassCard { Text(l("You already have a branch with a check-in area.", "لديك فرع بنطاق حضور بالفعل."), color = CarColors.Teal) }
                            else {
                                SoftField(l("Branch name", "اسم الفرع"), branchName, { branchName = it }, icon = Icons.Outlined.Place, placeholder = l("Shuwaikh", "الشويخ"))
                                SoftField(l("Address", "العنوان"), branchAddress, { branchAddress = it })
                                Text(l("Next you set the exact check-in area on the branches screen.", "بعد ذلك تحدد نطاق الحضور بدقة في شاشة الفروع."), color = CarColors.TextSecondary)
                            }
                        }
                        else -> {
                            Text(if (setup?.completedAt != null) l("Set-up is complete", "اكتمل الإعداد") else l("Ready", "جاهز"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy)
                            GlassCard {
                                KeyValue(l("Details", "البيانات"), if (setup?.steps?.details == true) "✓" else "—", valueColor = CarColors.Teal)
                                KeyValue(l("Tax", "الضريبة"), if (setup?.tax?.enabled == true) "${pctText(setup.tax.ratePct)}% · ${taxModeText(setup.tax.pricesIncludeTax)}" else l("No VAT", "بدون ضريبة"), valueColor = CarColors.Teal)
                                KeyValue(l("Branch with check-in area", "فرع بنطاق حضور"), if (setup?.steps?.branch == true) "✓" else "—", valueColor = CarColors.Teal)
                            }
                            Text(l("Next: adjust the check-in area, then add your team.", "التالي: اضبط نطاق الحضور ثم أضف فريقك."), color = CarColors.TextSecondary)
                        }
                    }
                }
            }
        }
    }
}

/* ===================================================================== S4 branches + geofence */

/** S4: one tab per branch; centre ("use my location") + radius 30-1000 m; saved with the branch version (If-Match). */
@Composable
fun BranchesScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "branches") { BranchesViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.load() }
    val context = LocalContext.current
    var adding by remember { mutableStateOf(false) }
    var newName by remember { mutableStateOf("") }
    var located by remember { mutableStateOf<Boolean?>(null) }
    val locate = {
        val fix = lastKnownLocation(context)
        if (fix != null) vm.centre(fix.first, fix.second)
        located = fix != null
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> if (granted) locate() else located = false }
    val branch = s.branches.getOrNull(s.selected)
    val draft = s.draft
    CarPage(title = Screen.S4.title(), subtitle = s.usage.limit?.let { l("${s.usage.used} / $it branches", "${s.usage.used} / $it فروع") }, onBack = nav::back,
        actions = { GlassIconButton(Icons.Outlined.Add, l("Add branch", "إضافة فرع"), { adding = !adding }) },
        bottomBar = {
            if (branch != null) FloatingActionBar {
                CarButton(when { s.busy -> l("Saving…", "جارٍ الحفظ…"); s.saved -> l("Saved", "تم الحفظ"); else -> l("Save check-in area", "حفظ نطاق الحضور") }, vm::save,
                    icon = Icons.Outlined.Check, enabled = !s.busy && !s.saved, tone = if (s.saved) CarColors.Teal else CarColors.Navy)
            }
        }) {
        item { ErrorNote(s.error) }
        if (adding) item {
            GlassCard {
                SoftField(l("New branch name", "اسم الفرع الجديد"), newName, { newName = it }, icon = Icons.Outlined.Storefront, placeholder = l("Salmiya", "السالمية"))
                Spacer(Modifier.height(10.dp))
                CarButton(l("Create", "إنشاء"), { vm.create(newName); adding = false; newName = "" }, enabled = newName.trim().length >= 2 && !s.busy)
            }
        }
        if (s.branches.isNotEmpty()) item { PillTabs(s.branches.map { it.name }, s.selected, vm::select) }
        else if (!s.loading) item { Text(l("No branches yet. Tap + to add one.", "لا توجد فروع بعد. اضغط + للإضافة."), color = CarColors.TextSecondary) }
        if (branch != null && draft != null) {
            item { GeofenceMap(draft.radiusM.toFloat()) }
            item {
                GlassCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(l("Check-in radius", "نطاق الحضور"), color = CarColors.NavyInk, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        Text("${draft.radiusM} m", color = CarColors.Teal, fontWeight = FontWeight.ExtraBold)
                    }
                    Slider(draft.radiusM.toFloat(), { vm.radius(it.toInt()) }, valueRange = 30f..1000f,
                        colors = SliderDefaults.colors(thumbColor = CarColors.Teal, activeTrackColor = CarColors.Teal, inactiveTrackColor = CarColors.Divider))
                    if (draft.radiusM < 50) StatusPill(l("Under 50 m: phone GPS may refuse real workers", "أقل من ٥٠ م: قد يرفض GPS عمالاً حقيقيين"), CarColors.Orange)
                    KeyValue(l("Centre", "المركز"), "%.5f, %.5f".format(draft.lat, draft.lng))
                    KeyValue(l("Workers in this branch", "عمال هذا الفرع"), "${branch.workers}")
                }
            }
            item {
                GlassCard(padding = 8.dp) {
                    CarRow(l("Use my current location as centre", "استخدم موقعي الحالي كمركز"),
                        when (located) { true -> l("Centre updated - save to keep it", "تم تحديث المركز - احفظ للتثبيت"); false -> l("No location yet - turn on location and try again", "لا يوجد موقع - فعّل الموقع وحاول مجدداً"); null -> l("Stand at the branch entrance", "قف عند مدخل الفرع") },
                        icon = Icons.Outlined.MyLocation, onClick = {
                            if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) locate()
                            else permission.launch(Manifest.permission.ACCESS_FINE_LOCATION)
                        })
                }
            }
        }
    }
}

/** Last known position from the phone (no Play Services needed). Check-in uses fresh, verified fixes in phase 6. */
@SuppressLint("MissingPermission")
private fun lastKnownLocation(context: Context): Pair<Double, Double>? {
    val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return null
    return listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
        .mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
        .maxByOrNull { it.time }?.let { it.latitude to it.longitude }
}

/** Stylised map (UI only; Google Maps Compose replaces it): street grid, branch pin, pulsing radius. */
@Composable
private fun GeofenceMap(radius: Float) {
    val t = rememberInfiniteTransition(label = "geo")
    val pulse by t.animateFloat(0.85f, 1.05f, infiniteRepeatable(tween(1400), RepeatMode.Reverse), label = "p")
    Box(Modifier.fillMaxWidth().height(280.dp).clip(RoundedCornerShape(26.dp)).background(Color(0xFFE8EEF4)), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val step = 46.dp.toPx()
            var x = 0f; while (x < size.width) { drawLine(Color.White, Offset(x, 0f), Offset(x + 40f, size.height), 6.dp.toPx()); x += step * 1.6f }
            var y = 0f; while (y < size.height) { drawLine(Color.White, Offset(0f, y), Offset(size.width, y - 30f), 4.dp.toPx()); y += step }
            drawLine(Color(0xFFFFE3A8), Offset(0f, size.height * 0.62f), Offset(size.width, size.height * 0.48f), 12.dp.toPx())
            val r = (radius / 1000f) * size.minDimension * 0.9f + 18.dp.toPx()
            val c = center
            drawCircle(CarColors.Teal.copy(alpha = 0.14f), r * pulse, c)
            drawCircle(CarColors.Teal, r, c, style = Stroke(2.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 10f))))
        }
        Box(Modifier.size(38.dp).clip(CircleShape).background(CarColors.Navy), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Storefront, null, tint = CarColors.Amber, modifier = Modifier.size(20.dp)) }
    }
}

/* ================================================================ 19 worker account + location */

/**
 * 19 - a worker's role and the branches where they may check in (the geofence of each branch decides).
 * Branch list from GET /branches, the worker from GET /workers/{id}; saving calls PUT /workers/{id}/branches
 * and, with roles.manage, PUT /users/{id}/roles. The server refuses giving rights the editor doesn't hold.
 */
@Composable
fun WorkerAccountScreen(nav: StationNav, repo: StationRepository) {
    val id = nav.workerId ?: run { LaunchedEffect(Unit) { nav.back() }; return }
    val access = LocalAccess.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var worker by remember { mutableStateOf<com.carservices.core.network.WorkerDetail?>(null) }
    var branches by remember { mutableStateOf<List<com.carservices.core.network.Branch>>(emptyList()) }
    var roles by remember { mutableStateOf<List<com.carservices.core.network.StationRole>>(emptyList()) }
    val chosen = remember { mutableStateListOf<String>() }
    var primary by remember { mutableStateOf<String?>(null) }
    var role by remember { mutableStateOf<com.carservices.core.network.StationRole?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }

    LaunchedEffect(id) {
        val w = repo.call { worker(id) }
        (w as? ApiResult.Success)?.value?.let { d ->
            worker = d; chosen.clear(); chosen.addAll(d.branches.map { it.id }); primary = d.branches.firstOrNull { it.isPrimary }?.id ?: d.branches.firstOrNull()?.id
        }
        (repo.call { branches() } as? ApiResult.Success)?.value?.let { branches = it.items.filter { b -> b.isActive } }
        if (access.can("roles.manage")) (repo.call { roles() } as? ApiResult.Success)?.value?.let { list ->
            roles = list; role = list.firstOrNull { r -> worker?.roles?.contains(r.name) == true }
        }
        error = w.error()
    }

    fun save() {
        val p = primary ?: return
        busy = true; saved = false
        scope.launch {
            val b = repo.call { setWorkerBranches(id, com.carservices.core.network.WorkerBranchesRequest(chosen.toList(), p)) }
            var err = b.error()
            if (b is ApiResult.Success) {
                worker = b.value
                val wanted = role
                if (wanted != null && b.value.roles != listOf(wanted.name)) {
                    val r = repo.call { setUserRoles(id, com.carservices.core.network.UserRolesRequest(listOf(wanted.id))) }
                    err = r.error()
                    if (r is ApiResult.Success) (repo.call { worker(id) } as? ApiResult.Success)?.value?.let { worker = it }
                }
            }
            error = err; saved = err == null; busy = false
        }
    }

    val w = worker
    CarPage(title = Screen.Acc19.title(), subtitle = w?.fullNameEn, onBack = nav::back,
        bottomBar = { FloatingActionBar { CarButton(if (busy) l("Saving…", "جارٍ الحفظ…") else l("Save", "حفظ"), ::save, enabled = !busy && w != null && chosen.isNotEmpty() && primary in chosen) } }) {
        item { ErrorNote(error) }
        if (saved) item { GlassCard(padding = 12.dp) { CarRow(l("Saved", "تم الحفظ"), l("New rights apply at their next request", "تطبق الصلاحيات الجديدة من الطلب التالي"), icon = Icons.Outlined.Check) } }
        if (w != null) item {
            GlassCard {
                KeyValue(l("Username", "اسم المستخدم"), w.username)
                KeyValue(l("Role", "الدور"), w.roles.map { roleLabel(it) }.joinToString().ifBlank { "—" })
                KeyValue(l("2-step verification", "التحقق بخطوتين"),
                    if (w.roles.any { it == "owner" || it == "accountant" }) l("Required", "مطلوب") else l("Not required", "غير مطلوب"))
            }
        }
        if (roles.isNotEmpty()) {
            item { SectionTitle(l("Role", "الدور")) }
            item {
                CarDropdown(l("Role", "الدور"), roles.filter { !(it.isSystem && it.name == "owner") || w?.roles?.contains("owner") == true },
                    role, { role = it }, { r -> if (r.isSystem) roleLabel(r.name) else r.name }, icon = Icons.Outlined.Lock,
                    hint = { r -> l("${r.permissions.size} permissions", "${r.permissions.size} صلاحية") })
            }
        }
        item { SectionTitle(l("Where can they check in?", "أين يمكنه تسجيل الحضور؟")) }
        item {
            GlassCard(padding = 8.dp) {
                if (branches.isEmpty()) Text(l("No branches yet.", "لا توجد فروع بعد."), color = CarColors.TextSecondary, modifier = Modifier.padding(10.dp))
                branches.forEach { b ->
                    val on = b.id in chosen
                    CarRow(b.name, when {
                        b.id == primary -> l("Main branch", "الفرع الرئيسي")
                        b.geofence != null -> l("Geofence ${b.geofence!!.radiusM} m", "نطاق ${b.geofence!!.radiusM} م")
                        else -> l("No geofence yet", "لا يوجد نطاق بعد")
                    }, icon = Icons.Outlined.Place, onClick = {
                        if (on) { chosen.remove(b.id); if (primary == b.id) primary = chosen.firstOrNull() } else { chosen.add(b.id); if (primary == null) primary = b.id }
                    }) {
                        Box(Modifier.size(24.dp).clip(CircleShape).background(if (on) CarColors.Teal else CarColors.Divider), contentAlignment = Alignment.Center) {
                            if (on) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
        }
        if (chosen.size > 1) item {
            CarDropdown(l("Main branch", "الفرع الرئيسي"), branches.filter { it.id in chosen }, branches.firstOrNull { it.id == primary }, { primary = it.id }, { it.name }, icon = Icons.Outlined.Storefront)
        }
        item {
            Text(l("Location is only checked at check-in and while the shift is open - never after check-out.", "يُتحقق من الموقع عند الحضور وأثناء الوردية فقط - وليس بعد الانصراف."),
                color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/* =========================================================================== 20 services */

@Composable
fun ServicesScreen(nav: StationNav, repo: StationRepository) {
    val vm = viewModel(key = "services") { ServicesViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    var creating by remember { mutableStateOf(false) }
    var nameEn by remember { mutableStateOf("") }
    var nameAr by remember { mutableStateOf("") }
    var price by remember { mutableStateOf("") }
    var minutes by remember { mutableStateOf("30") }
    var newPrice by remember(s.editing?.id) { mutableStateOf(s.editing?.priceFils?.let { "%.3f".format(it / 1000.0) } ?: "") }
    CarPage(title = Screen.Services.title(), subtitle = l("${s.items.size} services", "${s.items.size} خدمات"), onBack = nav::back,
        actions = { GlassIconButton(Icons.Outlined.Add, l("Add service", "إضافة خدمة"), { creating = true; vm.close() }) }) {
        if (creating) item {
            GlassCard {
                Text(l("New service", "خدمة جديدة"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                Spacer(Modifier.height(10.dp))
                SoftField(l("Name (English)", "الاسم (إنجليزي)"), nameEn, { nameEn = it.take(80) })
                Spacer(Modifier.height(8.dp))
                SoftField(l("Name (Arabic)", "الاسم (عربي)"), nameAr, { nameAr = it.take(80) })
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    SoftField(l("Price (KWD)", "السعر (د.ك)"), price, { price = it.take(10) }, Modifier.weight(1f), placeholder = "12.500", keyboardType = KeyboardType.Decimal)
                    SoftField(l("Minutes", "الدقائق"), minutes, { minutes = it.filter(Char::isDigit).take(4) }, Modifier.weight(0.7f), keyboardType = KeyboardType.Number)
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    GhostButton(l("Cancel", "إلغاء"), { creating = false }, Modifier.weight(1f))
                    CarButton(l("Add", "إضافة"), {
                        vm.create(nameEn, nameAr, price, minutes)
                        creating = false; nameEn = ""; nameAr = ""; price = ""; minutes = "30"
                    }, Modifier.weight(1f), enabled = !s.busy && nameEn.trim().length >= 2 && vm.parseKwd(price) != null)
                }
            }
        }
        s.editing?.let { svc ->
            item {
                GlassCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(l(svc.nameEn, svc.nameAr ?: svc.nameEn), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                            Text("${svc.code} · ~${svc.durationMin} ${l("min", "د")}", style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
                        }
                        GhostButton(l("Close", "إغلاق"), vm::close)
                    }
                    if (!svc.retired) {
                        Spacer(Modifier.height(10.dp))
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            SoftField(l("New price (KWD)", "السعر الجديد (د.ك)"), newPrice, { newPrice = it.take(10) }, Modifier.weight(1f), keyboardType = KeyboardType.Decimal)
                            CarButton(l("Save", "حفظ"), { vm.setPrice(svc, newPrice) }, enabled = !s.busy && vm.parseKwd(newPrice) != null && vm.parseKwd(newPrice) != svc.priceFils)
                        }
                    }
                    if (s.prices.isNotEmpty()) {
                        HairDivider()
                        Text(l("Price history", "سجل الأسعار"), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
                        s.prices.take(6).forEach { p ->
                            KeyValue(listOfNotNull(p.branchName, "${shortDate(p.effectiveFrom)} → ${p.effectiveTo?.let { shortDate(it) } ?: l("now", "الآن")}").joinToString(" · "), money(p.priceFils))
                        }
                    }
                    HairDivider()
                    GhostButton(if (svc.retired) l("Bring back", "إعادة تفعيل") else l("Retire service", "إيقاف الخدمة"), { vm.setRetired(svc, !svc.retired) }, Modifier.fillMaxWidth(),
                        color = if (svc.retired) CarColors.Teal else CarColors.Orange)
                }
            }
        }
        item { ErrorNote(s.error) }
        item { SoftField(l("Search", "بحث"), s.query, vm::search, icon = Icons.Outlined.Search) }
        if (!s.loading && s.items.isEmpty() && s.error == null) item { EmptyHint(l("No services yet. Tap + to add the first one.", "لا توجد خدمات بعد. اضغط + لإضافة أول خدمة."), Icons.Outlined.Tune) }
        items(s.items, key = { it.id }) { svc ->
            GlassCard(padding = 10.dp) {
                CarRow(l(svc.nameEn, svc.nameAr ?: svc.nameEn),
                    if (svc.retired) l("Retired", "موقوفة") else svc.priceSince?.let { l("Since ${shortDate(it)}", "منذ ${shortDate(it)}") } ?: l("No price yet", "لا يوجد سعر"),
                    icon = Icons.Outlined.History, onClick = { creating = false; vm.open(svc) }) {
                    Text(svc.priceFils?.let { money(it) } ?: "—", fontWeight = FontWeight.Bold, color = if (svc.retired) CarColors.Outline else CarColors.Navy)
                }
            }
        }
        item { GhostButton(if (s.showRetired) l("Hide retired", "إخفاء الموقوفة") else l("Show retired", "إظهار الموقوفة"), vm::toggleRetired, Modifier.fillMaxWidth()) }
        item { Text(l("Price changes apply to new orders only; open orders keep their price.", "تغيير السعر يطبق على الطلبات الجديدة فقط."), color = CarColors.TextSecondary, fontSize = 13.sp) }
    }
}

/* ========================================================================= 21 tax & permissions */

internal fun pctText(p: Double) = "%.2f".format(java.util.Locale.US, p).trimEnd('0').trimEnd('.')

@Composable
internal fun taxModeText(included: Boolean) = if (included) l("included in prices", "ضمن السعر") else l("added on top", "تضاف على السعر")

/** How the rate applies: the price already includes the tax, or the tax is added on top (the receipt shows both). */
@Composable
internal fun TaxModePicker(included: Boolean, onChange: (Boolean) -> Unit) {
    GlassCard(padding = 8.dp) {
        listOf(false to l("Add tax on top of my prices", "أضف الضريبة فوق أسعاري"), true to l("My prices already include tax", "أسعاري تشمل الضريبة")).forEach { (value, label) ->
            CarRow(label, if (value) l("The customer pays the listed price", "العميل يدفع السعر المعروض") else l("The customer pays price + tax", "العميل يدفع السعر + الضريبة"),
                icon = Icons.Outlined.Percent, onClick = { onChange(value) }) {
                Box(Modifier.size(24.dp).clip(CircleShape).background(if (included == value) CarColors.Teal else CarColors.Navy.copy(alpha = 0.06f)), contentAlignment = Alignment.Center) {
                    if (included == value) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

/** A worked example on a 10.000 KWD service, with the same rounding as the server. */
@Composable
internal fun TaxExample(ratePct: Double, included: Boolean) {
    val price = 10_000L
    val tax = if (ratePct <= 0) 0L else if (included) Math.round(price * ratePct / (100 + ratePct)) else Math.round(price * ratePct / 100)
    val pays = if (included) price else price + tax
    GlassCard {
        Text(l("Example: a service priced ${money(price)}", "مثال: خدمة سعرها ${money(price)}"), color = CarColors.TextSecondary, fontSize = 13.sp)
        KeyValue(l("Before tax", "قبل الضريبة"), money(pays - tax))
        KeyValue(l("Tax ${pctText(ratePct)}%", "الضريبة ${pctText(ratePct)}%"), money(tax))
        KeyValue(l("Customer pays", "يدفع العميل"), money(pays), strong = true)
    }
}

/** 21 - tax (Kuwait: 0 % today). The owner turns tax on / off, sets the rate and whether prices include it; a change
 *  applies to new orders from now (open orders keep their tax) and is kept in the history and the activity log. */
@Composable
fun TaxPermissionsScreen(nav: StationNav, repo: StationRepository) {
    val access = LocalAccess.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var rates by remember { mutableStateOf<List<com.carservices.core.network.TaxRate>>(emptyList()) }
    var roles by remember { mutableStateOf<List<com.carservices.core.network.StationRole>>(emptyList()) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val r = repo.call { taxRates() }
        (r as? ApiResult.Success)?.value?.let { rates = it }
        error = r.error()
        if (access.can("roles.manage")) (repo.call { roles() } as? ApiResult.Success)?.value?.let { roles = it }
    }
    val history = rates.filter { it.taxCode == "standard" }
    val current = history.firstOrNull { it.effectiveTo == null }
    val pct = current?.ratePct ?: 0.0
    var taxOn by remember(current) { mutableStateOf(pct > 0) }
    var input by remember(current) { mutableStateOf(if (pct > 0) pctText(pct) else "5") }
    var included by remember(current) { mutableStateOf(current?.pricesIncludeTax ?: false) }
    val typed = input.replace(',', '.').toDoubleOrNull()
    val newRate = if (taxOn) typed else 0.0
    val valid = newRate != null && (!taxOn || newRate in 0.01..25.0)
    val changed = valid && (newRate != pct || (taxOn && included != (current?.pricesIncludeTax ?: false)))

    CarPage(title = Screen.Tax.title(), onBack = nav::back) {
        item { ErrorNote(error) }
        item {
            GlassCard {
                KeyValue(l("Tax now", "الضريبة الآن"), if (pct == 0.0) l("Off", "متوقفة") else "${pctText(pct)}%", strong = true)
                KeyValue(l("How it applies", "طريقة التطبيق"), if (pct == 0.0) l("Not applied (Kuwait has no VAT today)", "غير مطبقة (لا ضريبة في الكويت حالياً)") else taxModeText(current?.pricesIncludeTax == true))
                if (current != null) KeyValue(l("Since", "منذ"), shortDate(current.effectiveFrom))
            }
        }
        if (access.can("tax.manage")) {
            item { SectionTitle(l("Change tax", "تغيير الضريبة")) }
            item {
                GlassCard(padding = 8.dp) {
                    CarRow(l("Charge tax on receipts", "إضافة ضريبة على الإيصالات"), if (taxOn) l("On", "مفعّلة") else l("Off", "متوقفة"), icon = Icons.Outlined.Percent,
                        onClick = { taxOn = !taxOn; saved = false }) {
                        StatusPill(if (taxOn) l("On", "مفعّلة") else l("Off", "متوقفة"), if (taxOn) CarColors.Orange else CarColors.Teal)
                    }
                }
            }
            if (taxOn) {
                item { SoftField(l("Rate %", "النسبة %"), input, { input = it.filter { c -> c.isDigit() || c == '.' || c == ',' }.take(5); saved = false }, keyboardType = KeyboardType.Decimal, placeholder = "5") }
                item { TaxModePicker(included) { included = it; saved = false } }
                item { TaxExample(typed ?: 0.0, included) }
            }
            item {
                CarButton(l("Apply from now", "تطبيق من الآن"), {
                    busy = true
                    scope.launch {
                        val r = repo.call { setTaxRate("standard", com.carservices.core.network.TaxRateRequest(newRate ?: 0.0, taxOn && included)) }
                        (r as? ApiResult.Success)?.value?.let { rates = it; saved = true }
                        error = r.error(); busy = false
                    }
                }, enabled = !busy && changed)
            }
            item {
                Text(if (saved) l("Saved. New orders use it from now.", "تم الحفظ. الطلبات الجديدة تستخدمها من الآن.")
                     else l("Applies to new orders from now. Open and paid orders keep their tax. Ask your accountant before changing it.",
                            "تطبق على الطلبات الجديدة من الآن. الطلبات المفتوحة والمدفوعة تحتفظ بضريبتها. استشر محاسبك قبل التغيير."),
                    color = if (saved) CarColors.Teal else CarColors.TextSecondary, fontSize = 13.sp)
            }
        }
        if (history.size > 1) {
            item { SectionTitle(l("History", "السجل")) }
            item {
                GlassCard {
                    history.forEach { r ->
                        KeyValue("${shortDate(r.effectiveFrom)} → ${r.effectiveTo?.let { shortDate(it) } ?: l("now", "الآن")}",
                            if (r.ratePct == 0.0) l("Off", "متوقفة") else "${pctText(r.ratePct)}% · ${taxModeText(r.pricesIncludeTax)}")
                    }
                }
            }
        }
        if (roles.isNotEmpty()) {
            item { SectionTitle(l("Permissions", "الصلاحيات"), action = if (access.can(Screen.Roles)) l("Edit roles", "تعديل الأدوار") else null, onAction = { nav.open(Screen.Roles) }) }
            val cols = roles.filter { !(it.isSystem && it.name == "owner") }.take(5)
            item {
                val shown = listOf(
                    "orders.create" to l("Open orders", "فتح طلبات"), "payments.record" to l("Take payments", "تحصيل"), "finance.correct" to l("Refunds", "مرتجعات"),
                    "reports.finance" to l("See revenue", "رؤية الإيراد"), "workers.update" to l("Manage workers", "إدارة العمال"), "cash.close" to l("Close the drawer", "إغلاق الخزينة"),
                )
                GlassCard {
                    Row { Spacer(Modifier.weight(1.6f)); cols.forEach { Text(if (it.isSystem) roleLabel(it.name) else it.name, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = CarColors.TextSecondary, textAlign = androidx.compose.ui.text.style.TextAlign.Center, maxLines = 2) } }
                    shown.forEach { (code, label) ->
                        Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(label, Modifier.weight(1.6f), color = CarColors.NavyInk, style = MaterialTheme.typography.bodyMedium)
                            cols.forEach { r ->
                                val on = code in r.permissions
                                Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                                    Box(Modifier.size(24.dp).clip(RoundedCornerShape(8.dp)).background(if (on) CarColors.Teal else CarColors.Navy.copy(alpha = 0.06f)), contentAlignment = Alignment.Center) {
                                        if (on) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(16.dp))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/* ========================================================================== S12 custom roles */

/** S12 - roles and their permissions. Built-in roles can be tuned (not the owner); custom roles need the Pro plan. */
@Composable
fun RolesScreen(nav: StationNav, repo: StationRepository) {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val mine = LocalAccess.current.permissions
    var roles by remember { mutableStateOf<List<com.carservices.core.network.StationRole>>(emptyList()) }
    var catalogue by remember { mutableStateOf<List<com.carservices.core.network.PermissionDef>>(emptyList()) }
    var open by remember { mutableStateOf<String?>(null) }        // role id being edited, "new" for a new role
    val picked = remember { mutableStateListOf<String>() }
    var name by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }

    suspend fun reload() {
        val r = repo.call { roles() }
        (r as? ApiResult.Success)?.value?.let { roles = it }
        error = r.error()
    }
    LaunchedEffect(Unit) {
        reload()
        (repo.call { permissionCatalogue() } as? ApiResult.Success)?.value?.let { catalogue = it }
    }
    fun edit(id: String?, perms: List<String>) { open = id; picked.clear(); picked.addAll(perms); name = ""; error = null }
    fun run(block: suspend () -> ApiResult<*>) {
        busy = true
        scope.launch { val r = block(); error = r.error(); if (r is ApiResult.Success) { open = null; reload() }; busy = false }
    }

    CarPage(title = Screen.Roles.title(), onBack = nav::back,
        actions = { GlassIconButton(Icons.Outlined.Add, l("New role", "دور جديد"), { edit("new", emptyList()) }) }) {
        item { ErrorNote(error) }
        if (open != null) item {
            GlassCard {
                if (open == "new") {
                    SoftField(l("Role name", "اسم الدور"), name, { name = it.take(40) })
                    Spacer(Modifier.height(8.dp))
                } else {
                    Text(roles.firstOrNull { it.id == open }?.let { if (it.isSystem) roleLabel(it.name) else it.name } ?: "", style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk)
                }
                catalogue.forEach { p ->
                    val on = p.code in picked
                    val grantable = p.code in mine      // the server refuses giving rights you don't hold
                    CarRow(p.description, p.code, onClick = if (grantable) ({ if (on) picked.remove(p.code) else picked.add(p.code) }) else null) {
                        Box(Modifier.size(22.dp).clip(RoundedCornerShape(6.dp)).background(if (on) CarColors.Teal else CarColors.Navy.copy(alpha = if (grantable) 0.08f else 0.03f)), contentAlignment = Alignment.Center) {
                            if (on) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(14.dp))
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    GhostButton(l("Cancel", "إلغاء"), { open = null }, Modifier.weight(1f))
                    CarButton(l("Save", "حفظ"), {
                        val id = open
                        if (id == "new") run { repo.call { createRole(com.carservices.core.network.RoleCreateRequest(name.trim(), picked.toList())) } }
                        else if (id != null) run { repo.call { setRolePermissions(id, com.carservices.core.network.RolePermissionsRequest(picked.toList())) } }
                    }, Modifier.weight(1f), enabled = !busy && picked.isNotEmpty() && (open != "new" || name.trim().length >= 2))
                }
            }
        }
        items(roles, key = { it.id }) { r ->
            val locked = r.isSystem && r.name == "owner"
            GlassCard(padding = 10.dp) {
                CarRow(if (r.isSystem) roleLabel(r.name) else r.name,
                    l("${r.users} people · ${r.permissions.size} permissions", "${r.users} أشخاص · ${r.permissions.size} صلاحيات") + if (locked) l(" · always everything", " · كل الصلاحيات دائماً") else "",
                    icon = Icons.Outlined.Lock, onClick = if (locked) null else ({ edit(r.id, r.permissions) })) {
                    if (!r.isSystem && r.users == 0) Text(l("Delete", "حذف"), color = CarColors.Orange, style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.clickable { run { repo.call { deleteRole(r.id) } } })
                }
            }
        }
        item {
            GlassCard(padding = 14.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.WarningAmber, null, tint = CarColors.Orange); Spacer(Modifier.width(10.dp))
                    Text(l("New rights apply to the role's people at their next action. Custom roles are part of the Pro plan.", "تطبق الصلاحيات الجديدة على أصحاب الدور من إجرائهم التالي. الأدوار المخصصة ضمن باقة Pro."),
                        color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}
