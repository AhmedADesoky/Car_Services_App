package com.carservices.feature.station

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.AdminPanelSettings
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Badge
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.DocumentScanner
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.ManageAccounts
import androidx.compose.material.icons.outlined.Map
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.Percent
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.PointOfSale
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material.icons.outlined.TableView
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Verified
import androidx.compose.material.icons.outlined.WorkspacePremium
import androidx.compose.material.icons.outlined.Build
import androidx.compose.runtime.Composable
import kotlinx.coroutines.launch
import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.vector.ImageVector
import com.carservices.core.designsystem.FloatingNavBar
import com.carservices.core.designsystem.NavItem
import com.carservices.core.designsystem.l

/** Every station screen from the mobile spec (UI only for now). Code = the design / spec screen number. */
enum class Screen(val code: String, val en: String, val ar: String, val icon: ImageVector, val group: Group, vararg val needs: String) {
    S2("S2", "Password & 2-step", "كلمة المرور والتحقق", Icons.Outlined.Lock, Group.Account),
    W7("W7", "My profile", "ملفي", Icons.Outlined.Person, Group.Account),
    CheckIn("03", "Check in", "تسجيل الحضور", Icons.Outlined.Face, Group.Day, "attendance.checkin"),
    CheckInOk("04", "Check-in confirmed", "تم تسجيل الحضور", Icons.Outlined.CheckCircle, Group.Day, "attendance.checkin"),
    CheckInRefused("05", "Check-in refused", "تم رفض الحضور", Icons.Outlined.Block, Group.Day, "attendance.checkin"),
    CheckOut("06", "Check-out summary", "ملخص الانصراف", Icons.Outlined.Schedule, Group.Day, "attendance.checkin"),
    Scan("07", "Scan plate", "مسح اللوحة", Icons.Outlined.DocumentScanner, Group.Cars, "orders.create"),
    NewCar("08", "New car", "سيارة جديدة", Icons.Outlined.DirectionsCar, Group.Cars, "orders.create"),
    Returning("09", "Returning car", "سيارة عائدة", Icons.Outlined.Verified, Group.Cars, "orders.create"),
    History("10", "Car history", "سجل السيارة", Icons.Outlined.History, Group.Cars, "orders.view"),
    Repairs("11", "Problem & repairs", "المشكلة والإصلاحات", Icons.Outlined.Build, Group.Cars, "orders.create"),
    InProgress("12", "Order in progress", "طلب قيد التنفيذ", Icons.Outlined.Timer, Group.Cars, "orders.view"),
    Checkout("13", "Checkout", "الدفع", Icons.AutoMirrored.Outlined.ReceiptLong, Group.Cars, "payments.record"),
    Payment("14", "Payment & WhatsApp", "الدفع وواتساب", Icons.Outlined.Payments, Group.Cars, "payments.record"),
    Paid("15", "Paid", "تم الدفع", Icons.Outlined.CheckCircle, Group.Cars, "payments.record"),
    Customer("22", "Customer & car map", "العميل وخريطة السيارة", Icons.Outlined.DirectionsCar, Group.Cars, "customers.view"),
    Dashboard("16", "Owner dashboard", "لوحة المالك", Icons.Outlined.Insights, Group.Owner, "reports.operations"),
    Attendance("17", "Attendance board", "لوحة الحضور", Icons.Outlined.Groups, Group.Owner, "attendance.view"),
    Performance("18", "Employee performance", "أداء الموظفين", Icons.Outlined.BarChart, Group.Owner, "reports.operations"),
    Finance("23", "Finance", "المالية", Icons.Outlined.AccountBalanceWallet, Group.Owner, "reports.finance"),
    Payments("24", "Payments & corrections", "المدفوعات والتصحيحات", Icons.Outlined.Payments, Group.Owner, "payments.view"),
    Drawer("S11", "Cash drawer close", "إغلاق الخزينة", Icons.Outlined.PointOfSale, Group.Owner, "cash.close"),
    W1("W1", "Workers", "العمال", Icons.Outlined.People, Group.Team, "workers.view"),
    W2("W2", "Add worker", "إضافة عامل", Icons.Outlined.PersonAdd, Group.Team, "workers.create"),
    W3("W3", "Worker profile", "ملف العامل", Icons.Outlined.Badge, Group.Team, "workers.view"),
    W4("W4", "Face enrollment", "تسجيل الوجه", Icons.Outlined.Face, Group.Team, "workers.face.enroll"),
    W5("W5", "Account & security", "الحساب والأمان", Icons.Outlined.ManageAccounts, Group.Team, "workers.update"),
    W6("W6", "Deactivate worker", "إيقاف عامل", Icons.Outlined.Block, Group.Team, "workers.deactivate"),
    S3("S3", "Station setup", "إعداد المحطة", Icons.Outlined.Storefront, Group.Setup, "settings.manage"),
    S4("S4", "Branches & geofence", "الفروع والنطاق", Icons.Outlined.Map, Group.Setup, "branches.manage"),
    Acc19("19", "Worker account & location", "حساب وموقع العامل", Icons.Outlined.ManageAccounts, Group.Setup, "workers.update"),
    Services("20", "Services & prices", "الخدمات والأسعار", Icons.Outlined.Tune, Group.Setup, "catalog.manage"),
    Tax("21", "Tax & permissions", "الضريبة والصلاحيات", Icons.Outlined.Percent, Group.Setup, "tax.manage"),
    Roles("S12", "Custom roles", "أدوار مخصصة", Icons.Outlined.AdminPanelSettings, Group.Setup, "roles.manage"),
    Excel("25", "Excel import & export", "استيراد وتصدير Excel", Icons.Outlined.TableView, Group.System, "data.export"),
    Reports("27", "Accounting reports", "التقارير المحاسبية", Icons.Outlined.BarChart, Group.Owner, "data.export", "reports.finance"),
    Activity("26", "Activity log", "سجل النشاط", Icons.Outlined.History, Group.System, "audit.view"),
    Notifications("S5", "Notifications", "الإشعارات", Icons.Outlined.Notifications, Group.System),
    Settings("S6", "Settings", "الإعدادات", Icons.Outlined.Settings, Group.System, "settings.manage"),
    Plan("S7", "Plan & usage", "الباقة والاستخدام", Icons.Outlined.WorkspacePremium, Group.System, "settings.manage"),
    Ai("S8", "Station AI", "ذكاء المحطة", Icons.Outlined.AutoAwesome, Group.System, "settings.manage"),
    Support("S9", "Support access", "وصول الدعم", Icons.Outlined.SupportAgent, Group.System, "support_access.grant"),
    Offline("S10", "Offline & sync", "العمل دون اتصال", Icons.Outlined.CloudOff, Group.System),
}

/** Steps inside a flow (they need a car / order / worker picked first) - reached from their parent, not from More. */
private val FLOW_STEPS = setOf("04", "05", "08", "09", "10", "11", "12", "13", "14", "15", "22", "W3", "W4", "W5", "W6", "19")
val Screen.inMenu: Boolean get() = code !in FLOW_STEPS

enum class Group(val en: String, val ar: String) {
    Day("My day", "يومي"), Cars("Cars & orders", "السيارات والطلبات"), Owner("Owner & money", "المالك والمال"),
    Team("Team", "الفريق"), Setup("Station setup", "إعداد المحطة"), System("Data & system", "البيانات والنظام"), Account("My account", "حسابي"),
}

/**
 * What the signed-in user may do: the permission list from GET /auth/me (cached in the session).
 * The UI only hides what would be refused - the server checks every call again (403).
 */
class Access(val permissions: Set<String>) {
    fun can(vararg needs: String) = needs.all { it in permissions }
    fun can(screen: Screen) = can(*screen.needs)
    /** Home tab: owners / managers get the dashboard, staff who check in get the shift home, the accountant gets finance. */
    val home: Screen? get() = when {
        can(Screen.Dashboard) -> Screen.Dashboard
        can("attendance.checkin") -> null
        can(Screen.Finance) -> Screen.Finance
        else -> null
    }
}

val LocalAccess = androidx.compose.runtime.staticCompositionLocalOf { Access(emptySet()) }

enum class HomeTab(val en: String, val ar: String, val icon: ImageVector) {
    Home("Home", "الرئيسية", Icons.Outlined.Home),
    Orders("Orders", "الطلبات", Icons.AutoMirrored.Outlined.ReceiptLong),
    Cars("Cars", "السيارات", Icons.Outlined.DirectionsCar),
    More("More", "المزيد", Icons.Outlined.GridView),
}

private data class Key(val screen: Screen?, val tab: Int, val depth: Int)

/** Tiny back stack for the UI-only screens (real navigation graph replaces it when logic lands). */
class StationNav(val stack: SnapshotStateList<Screen>) {
    /** The worker the W3-W6 screens are about (set by the list or after adding someone). */
    var workerId by mutableStateOf<String?>(null)
        private set
    fun openWorker(id: String, screen: Screen) { workerId = id; open(screen) }
    fun replaceWorker(id: String, screen: Screen) { workerId = id; replace(screen) }

    /** The car / customer / typed plate / order the Cars & orders screens are about. */
    var vehicleId by mutableStateOf<String?>(null)
        private set
    var customerId by mutableStateOf<String?>(null)
        private set
    var plateKey by mutableStateOf<String?>(null)
        private set
    var orderId by mutableStateOf<String?>(null)
        private set
    /** The plate scan that brought the car in (kept on the order: scan -> order time is a phase 4 gate). */
    var scanId by mutableStateOf<String?>(null)
        private set
    fun openVehicle(id: String, screen: Screen, replace: Boolean = false, scanId: String? = this.scanId) {
        vehicleId = id; this.scanId = scanId; if (replace) replace(screen) else open(screen)
    }
    fun openCustomer(id: String, vehicle: String? = null) { customerId = id; vehicleId = vehicle; scanId = null; open(Screen.Customer) }
    fun newCar(plate: String, replace: Boolean = true, scanId: String? = null) { plateKey = plate; this.scanId = scanId; if (replace) replace(Screen.NewCar) else open(Screen.NewCar) }
    fun openOrder(id: String, screen: Screen, replace: Boolean = false) { orderId = id; exitScanId = null; if (replace) replace(screen) else open(screen) }
    /** The plate scan that found this car already has an order = the car is leaving: the order screen offers "car out". */
    var exitScanId by mutableStateOf<String?>(null)
    fun openLeavingCar(orderId: String, scanId: String?) { openOrder(orderId, Screen.InProgress, replace = true); exitScanId = scanId }
    fun open(screen: Screen) { stack.add(screen) }
    fun back() { if (stack.isNotEmpty()) stack.removeAt(stack.lastIndex) }
    fun replace(screen: Screen) { back(); open(screen) }
    fun home() { stack.clear() }
}

/**
 * Signed-in shell: four tabs + the floating scan orb. Pushed screens slide in from the side
 * (mirrored automatically in Arabic). `userName` / `stationName` come from the real session.
 */
@Composable
fun StationApp(
    repository: StationRepository, userName: String, stationName: String, permissions: Set<String>,
    loading: Boolean = false, onRetry: () -> Unit = {}, onSignOut: () -> Unit,
    subscription: com.carservices.core.network.Subscription? = null,
) {
    if (permissions.isEmpty()) { AccessLoading(loading, onRetry, onSignOut); return }
    val access = remember(permissions) { Access(permissions) }
    androidx.compose.runtime.CompositionLocalProvider(LocalAccess provides access, LocalSubscription provides subscription, LocalRefreshSession provides onRetry) {
        StationShell(repository, userName, stationName, access, onSignOut)
    }
}

@Composable
private fun StationShell(repository: StationRepository, userName: String, stationName: String, access: Access, onSignOut: () -> Unit) {
    val stack = remember { mutableStateListOf<Screen>() }
    val nav = remember { StationNav(stack) }
    var tab by remember { mutableIntStateOf(0) }
    val tabs = remember(access) {
        listOfNotNull(HomeTab.Home, HomeTab.Orders.takeIf { access.can("orders.view") }, HomeTab.Cars.takeIf { access.can("customers.view") }, HomeTab.More)
    }

    BackHandler(enabled = stack.isNotEmpty() || tab != 0) { if (stack.isNotEmpty()) nav.back() else tab = 0 }
    if (access.can("attendance.checkin")) AttendancePings(repository)   // location pings only while checked in
    // offline job steps go out as soon as the station answers again (S10)
    val context = androidx.compose.ui.platform.LocalContext.current
    val queue = remember { OfflineQueue.get(context) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    androidx.compose.runtime.LaunchedEffect(queue) {
        while (true) { if (queue.items.value.any { it.failed == null }) queue.flush(repository); kotlinx.coroutines.delay(15_000) }
    }
    val signOut = { scope.launch { queue.flush(repository); queue.clear(); onSignOut() }; Unit }
    // 402 from any call (feature not in the plan / plan full): a friendly explanation, never a raw error
    val locked by repository.locked.collectAsState()
    locked?.let { code -> FeatureLockedDialog(code, nav) { repository.locked.value = null } }

    Box(Modifier.fillMaxSize()) {
        val top = stack.lastOrNull()
        AnimatedContent(
            targetState = Key(top, tab, stack.size),
            transitionSpec = {
                when {
                    targetState.depth == initialState.depth && targetState.screen == null ->
                        fadeIn(tween(220)) togetherWith fadeOut(tween(160))
                    targetState.depth >= initialState.depth ->
                        (slideInHorizontally(tween(320)) { it / 3 } + fadeIn(tween(260))) togetherWith (slideOutHorizontally(tween(320)) { -it / 6 } + fadeOut(tween(200)))
                    else ->
                        (slideInHorizontally(tween(320)) { -it / 6 } + fadeIn(tween(260))) togetherWith (slideOutHorizontally(tween(320)) { it / 3 } + fadeOut(tween(200)))
                }
            },
            label = "screens",
        ) { (screen, currentTab, _) ->
            if (screen != null) { if (access.can(screen)) ScreenHost(screen, nav, userName, repository) else NoAccessScreen(nav) }
            else when (tabs.getOrNull(currentTab)) {
                HomeTab.Home -> when (access.home) {
                    Screen.Dashboard -> DashboardScreen(nav, userName, stationName, isRoot = true, repo = repository)
                    Screen.Finance -> FinanceScreen(nav, repository, isRoot = true)
                    else -> WorkerHomeScreen(nav, userName, stationName, repository)
                }
                HomeTab.Orders -> OrdersScreen(nav, repository)
                HomeTab.Cars -> CustomersScreen(nav, repository)
                else -> MoreScreen(nav, userName, stationName, onSignOut = signOut)
            }
        }

        AnimatedVisibility(
            visible = top == null, modifier = Modifier.align(Alignment.BottomCenter),
            enter = slideInVertically { it } + fadeIn(), exit = slideOutVertically { it } + fadeOut(),
        ) {
            FloatingNavBar(
                items = tabs.map { NavItem(l(it.en, it.ar), it.icon) },
                selected = tab, onSelect = { tab = it },
                onCenter = if (access.can(Screen.Scan)) ({ nav.open(Screen.Scan) }) else null, centerLabel = l("Scan", "مسح"),
            )
        }
    }
}

@Composable
private fun ScreenHost(screen: Screen, nav: StationNav, userName: String, repo: StationRepository) {
    when (screen) {
        Screen.S2 -> PasswordScreen(nav, repo)
        Screen.W7 -> MyProfileScreen(nav, userName, repo)
        Screen.CheckIn -> CheckInScreen(nav, repo)
        Screen.CheckInOk -> CheckInResultScreen(nav, ok = true)
        Screen.CheckInRefused -> CheckInResultScreen(nav, ok = false)
        Screen.CheckOut -> CheckOutScreen(nav, repo)
        Screen.Scan -> ScanPlateScreen(nav, repo)
        Screen.NewCar -> NewCarScreen(nav, repo)
        Screen.Returning -> ReturningCarScreen(nav, repo)
        Screen.History -> HistoryScreen(nav, repo)
        Screen.Repairs -> NewOrderScreen(nav, repo)
        Screen.InProgress -> OrderScreen(nav, repo)
        Screen.Checkout -> CheckoutScreen(nav, repo)
        Screen.Payment -> PaymentScreen(nav, repo)
        Screen.Paid -> PaidScreen(nav, repo)
        Screen.Customer -> CustomerProfileScreen(nav, repo)
        Screen.Dashboard -> DashboardScreen(nav, userName, "", isRoot = false, repo = repo)
        Screen.Attendance -> AttendanceBoardScreen(nav, repo)
        Screen.Performance -> PerformanceScreen(nav, repo)
        Screen.Finance -> FinanceScreen(nav, repo)
        Screen.Payments -> PaymentsScreen(nav, repo)
        Screen.Drawer -> CashDrawerScreen(nav, repo)
        Screen.W1 -> WorkersScreen(nav, repo)
        Screen.W2 -> AddWorkerScreen(nav, repo)
        Screen.W3 -> WorkerProfileScreen(nav, repo)
        Screen.W4 -> FaceEnrollScreen(nav, repo)
        Screen.W5 -> AccountSecurityScreen(nav, repo)
        Screen.W6 -> DeactivateScreen(nav, repo)
        Screen.S3 -> SetupWizardScreen(nav, repo)
        Screen.S4 -> BranchesScreen(nav, repo)
        Screen.Acc19 -> WorkerAccountScreen(nav, repo)
        Screen.Services -> ServicesScreen(nav, repo)
        Screen.Tax -> TaxPermissionsScreen(nav, repo)
        Screen.Roles -> RolesScreen(nav, repo)
        Screen.Excel -> ExcelScreen(nav, repo)
        Screen.Reports -> ReportsScreen(nav, repo)
        Screen.Activity -> ActivityScreen(nav, repo)
        Screen.Notifications -> NotificationsScreen(nav, repo)
        Screen.Settings -> SettingsScreen(nav, repo)
        Screen.Plan -> PlanScreen(nav, repo)
        Screen.Ai -> AiScreen(nav, repo)
        Screen.Support -> SupportScreen(nav, repo)
        Screen.Offline -> OfflineScreen(nav, repo)
    }
}

/** Shown while the first GET /auth/me is on its way, or when it failed and nothing is cached yet. */
@Composable
private fun AccessLoading(loading: Boolean, onRetry: () -> Unit, onSignOut: () -> Unit) {
    com.carservices.core.designsystem.CarPage(title = l("Your station", "محطتك")) {
        item {
            com.carservices.core.designsystem.GlassCard {
                if (loading) {
                    androidx.compose.material3.LinearProgressIndicator(Modifier.fillMaxWidth())
                    androidx.compose.material3.Text(l("Loading your access…", "جارٍ تحميل صلاحياتك…"), Modifier.padding(top = 12.dp))
                } else {
                    androidx.compose.material3.Text(l("Couldn't reach the station. Check the connection and try again.", "تعذر الاتصال بالمحطة. تحقق من الاتصال وحاول مرة أخرى."))
                    androidx.compose.foundation.layout.Spacer(Modifier.padding(6.dp))
                    com.carservices.core.designsystem.CarButton(l("Try again", "حاول مرة أخرى"), onRetry)
                    com.carservices.core.designsystem.CarButton(l("Sign out", "تسجيل الخروج"), onSignOut, tone = com.carservices.core.designsystem.CarColors.Orange)
                }
            }
        }
    }
}

/** A screen the user's role does not include (e.g. an old link) - the server would refuse its calls anyway. */
@Composable
private fun NoAccessScreen(nav: StationNav) {
    com.carservices.core.designsystem.CarPage(title = l("Not available", "غير متاح"), onBack = nav::back) {
        item {
            com.carservices.core.designsystem.GlassCard {
                androidx.compose.material3.Text(l("Your role doesn't include this. Ask the station owner if you need it.", "دورك لا يشمل هذه الصفحة. اطلبها من مالك المحطة إذا احتجتها."))
            }
        }
    }
}

/** Title helper for a screen. */
@Composable
fun Screen.title(): String = l(en, ar)

