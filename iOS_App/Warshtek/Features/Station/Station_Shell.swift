import SwiftUI
import Observation

/// Every station screen, with the Android screen code, title, group and the permissions it needs.
enum Screen: String, CaseIterable, Hashable {
    case s2 = "S2", w7 = "W7"
    case checkIn = "03", checkInOk = "04", checkInRefused = "05", checkOut = "06"
    case scan = "07", newCar = "08", returning = "09", history = "10", repairs = "11", inProgress = "12"
    case checkout = "13", payment = "14", paid = "15", customer = "22"
    case dashboard = "16", attendance = "17", performance = "18", finance = "23", payments = "24", drawer = "S11"
    case w1 = "W1", w2 = "W2", w3 = "W3", w4 = "W4", w5 = "W5", w6 = "W6"
    case s3 = "S3", s4 = "S4", acc19 = "19", services = "20", tax = "21", roles = "S12"
    case excel = "25", activity = "26", reports = "27", notifications = "S5", settings = "S6", plan = "S7", ai = "S8", support = "S9", offline = "S10"

    var code: String { rawValue }

    var info: (en: String, ar: String, icon: String, group: Screen_Group, needs: [String]) {
        switch self {
        case .s2: return ("Password & 2-step", "كلمة المرور والتحقق", "lock", .account, [])
        case .w7: return ("My profile", "ملفي", "person", .account, [])
        case .checkIn: return ("Check in", "تسجيل الحضور", "faceid", .day, ["attendance.checkin"])
        case .checkInOk: return ("Check-in confirmed", "تم تسجيل الحضور", "checkmark.circle", .day, ["attendance.checkin"])
        case .checkInRefused: return ("Check-in refused", "تم رفض الحضور", "nosign", .day, ["attendance.checkin"])
        case .checkOut: return ("Check-out summary", "ملخص الانصراف", "clock", .day, ["attendance.checkin"])
        case .scan: return ("Scan plate", "مسح اللوحة", "doc.viewfinder", .cars, ["orders.create"])
        case .newCar: return ("New car", "سيارة جديدة", "car", .cars, ["orders.create"])
        case .returning: return ("Returning car", "سيارة عائدة", "checkmark.seal", .cars, ["orders.create"])
        case .history: return ("Car history", "سجل السيارة", "clock.arrow.circlepath", .cars, ["orders.view"])
        case .repairs: return ("Problem & repairs", "المشكلة والإصلاحات", "wrench.and.screwdriver", .cars, ["orders.create"])
        case .inProgress: return ("Order in progress", "طلب قيد التنفيذ", "timer", .cars, ["orders.view"])
        case .checkout: return ("Checkout", "الدفع", "list.bullet.rectangle", .cars, ["payments.record"])
        case .payment: return ("Payment & WhatsApp", "الدفع وواتساب", "creditcard", .cars, ["payments.record"])
        case .paid: return ("Paid", "تم الدفع", "checkmark.circle", .cars, ["payments.record"])
        case .customer: return ("Customer & car map", "العميل وخريطة السيارة", "car.side", .cars, ["customers.view"])
        case .dashboard: return ("Owner dashboard", "لوحة المالك", "chart.line.uptrend.xyaxis", .owner, ["reports.operations"])
        case .attendance: return ("Attendance board", "لوحة الحضور", "person.3", .owner, ["attendance.view"])
        case .performance: return ("Employee performance", "أداء الموظفين", "chart.bar", .owner, ["reports.operations"])
        case .finance: return ("Finance", "المالية", "wallet.pass", .owner, ["reports.finance"])
        case .payments: return ("Payments & corrections", "المدفوعات والتصحيحات", "banknote", .owner, ["payments.view"])
        case .drawer: return ("Cash drawer close", "إغلاق الخزينة", "tray.full", .owner, ["cash.close"])
        case .w1: return ("Workers", "العمال", "person.2", .team, ["workers.view"])
        case .w2: return ("Add worker", "إضافة عامل", "person.badge.plus", .team, ["workers.create"])
        case .w3: return ("Worker profile", "ملف العامل", "person.text.rectangle", .team, ["workers.view"])
        case .w4: return ("Face enrollment", "تسجيل الوجه", "faceid", .team, ["workers.face.enroll"])
        case .w5: return ("Account & security", "الحساب والأمان", "person.badge.key", .team, ["workers.update"])
        case .w6: return ("Deactivate worker", "إيقاف عامل", "nosign", .team, ["workers.deactivate"])
        case .s3: return ("Station setup", "إعداد المحطة", "storefront", .setup, ["settings.manage"])
        case .s4: return ("Branches & geofence", "الفروع والنطاق", "map", .setup, ["branches.manage"])
        case .acc19: return ("Worker account & location", "حساب وموقع العامل", "person.badge.key", .setup, ["workers.update"])
        case .services: return ("Services & prices", "الخدمات والأسعار", "slider.horizontal.3", .setup, ["catalog.manage"])
        case .tax: return ("Tax & permissions", "الضريبة والصلاحيات", "percent", .setup, ["tax.manage"])
        case .roles: return ("Custom roles", "أدوار مخصصة", "person.badge.shield.checkmark", .setup, ["roles.manage"])
        case .excel: return ("Excel import & export", "استيراد وتصدير Excel", "tablecells", .system, ["data.export"])
        case .reports: return ("Accounting reports", "التقارير المحاسبية", "doc.text.magnifyingglass", .owner, ["data.export", "reports.finance"])
        case .activity: return ("Activity log", "سجل النشاط", "clock.arrow.circlepath", .system, ["audit.view"])
        case .notifications: return ("Notifications", "الإشعارات", "bell", .system, [])
        case .settings: return ("Settings", "الإعدادات", "gearshape", .system, ["settings.manage"])
        case .plan: return ("Plan & usage", "الباقة والاستخدام", "rosette", .system, ["settings.manage"])
        case .ai: return ("Station AI", "ذكاء المحطة", "sparkles", .system, ["settings.manage"])
        case .support: return ("Support access", "وصول الدعم", "person.wave.2", .system, ["support_access.grant"])
        case .offline: return ("Offline & sync", "العمل دون اتصال", "icloud.slash", .system, [])
        }
    }

    var title: String { l(info.en, info.ar) }

    /// Steps inside a flow (they need a car / order / worker picked first) - reached from their parent, not from More.
    static let flowSteps: Set<String> = ["04", "05", "08", "09", "10", "11", "12", "13", "14", "15", "22", "W3", "W4", "W5", "W6", "19"]
    var inMenu: Bool { !Screen.flowSteps.contains(code) }
}

enum Screen_Group: CaseIterable {
    case day, cars, owner, team, setup, system, account
    var title: String {
        switch self {
        case .day: return l("My day", "يومي")
        case .cars: return l("Cars & orders", "السيارات والطلبات")
        case .owner: return l("Owner & money", "المالك والمال")
        case .team: return l("Team", "الفريق")
        case .setup: return l("Station setup", "إعداد المحطة")
        case .system: return l("Data & system", "البيانات والنظام")
        case .account: return l("My account", "حسابي")
        }
    }
}

/// What the signed-in user may do (GET /auth/me). The UI only hides what would be refused - the server checks every call.
struct Access: Equatable {
    let permissions: Set<String>
    func can(_ needs: String...) -> Bool { needs.allSatisfy { permissions.contains($0) } }
    func can(_ screen: Screen) -> Bool { screen.info.needs.allSatisfy { permissions.contains($0) } }
    /// Home tab: dashboard for owners / managers, shift home for staff who check in, finance for the accountant.
    var home: Screen? {
        if can(.dashboard) { return .dashboard }
        if can("attendance.checkin") { return nil }
        if can(.finance) { return .finance }
        return nil
    }
}

/// A pushed screen plus what it is about (worker, car, customer, typed plate, order, plate scan).
struct Dest: Hashable {
    let screen: Screen
    var workerId: String? = nil
    var vehicleId: String? = nil
    var customerId: String? = nil
    var plateKey: String? = nil
    var orderId: String? = nil
    var scanId: String? = nil
    /// Extra one-off value (e.g. the receipt id on "Paid", the check-in result).
    var extra: String? = nil
}

/// Back stack for the station (Android `StationNav`). Context is copied forward so a pushed screen keeps it.
@MainActor
@Observable
final class Station_Nav {
    var path: [Dest] = []
    var tab: Home_Tab = .home
    /// Check-in result shared between 03 and 04 / 05.
    var lastCheck: CheckResult?
    var lastCheckKind: String = "in"

    private var top: Dest? { path.last }
    var workerId: String? { top?.workerId }
    var vehicleId: String? { top?.vehicleId }
    var customerId: String? { top?.customerId }
    var plateKey: String? { top?.plateKey }
    var orderId: String? { top?.orderId }
    var scanId: String? { top?.scanId }

    private func next(_ screen: Screen) -> Dest {
        var d = top ?? Dest(screen: screen)
        d = Dest(screen: screen, workerId: d.workerId, vehicleId: d.vehicleId, customerId: d.customerId, plateKey: d.plateKey, orderId: d.orderId, scanId: d.scanId)
        return d
    }

    func open(_ screen: Screen) { path.append(next(screen)) }
    func back() { if !path.isEmpty { path.removeLast() } }
    func replace(_ screen: Screen) { let d = next(screen); back(); path.append(d) }
    func home() { path.removeAll() }

    func openWorker(_ id: String, _ screen: Screen) { var d = next(screen); d.workerId = id; path.append(d) }
    func replaceWorker(_ id: String, _ screen: Screen) { var d = next(screen); d.workerId = id; back(); path.append(d) }
    func openVehicle(_ id: String, _ screen: Screen, replace: Bool = false, scanId: String? = nil) {
        var d = next(screen); d.vehicleId = id; if let scanId { d.scanId = scanId }
        if replace { back() }
        path.append(d)
    }
    func openCustomer(_ id: String, vehicle: String? = nil) {
        var d = next(.customer); d.customerId = id; d.vehicleId = vehicle; d.scanId = nil; path.append(d)
    }
    func newCar(plate: String, replace: Bool = true, scanId: String? = nil) {
        var d = next(.newCar); d.plateKey = plate; d.scanId = scanId
        if replace { back() }
        path.append(d)
    }
    /// scanId on an order screen = the plate was scanned again: the car is leaving (offer "Car out").
    func openOrder(_ id: String, _ screen: Screen, replace: Bool = false, extra: String? = nil, scanId: String? = nil) {
        var d = next(screen); d.orderId = id; d.extra = extra; d.scanId = scanId
        if replace { back() }
        path.append(d)
    }
}

enum Home_Tab: Hashable {
    case home, orders, cars, more
    var title: String {
        switch self {
        case .home: return l("Home", "الرئيسية")
        case .orders: return l("Orders", "الطلبات")
        case .cars: return l("Cars", "السيارات")
        case .more: return l("More", "المزيد")
        }
    }
    var icon: String {
        switch self {
        case .home: return "house"
        case .orders: return "list.bullet.rectangle"
        case .cars: return "car"
        case .more: return "square.grid.2x2"
        }
    }
}

/// Signed-in shell: loads the user's access, then four tabs + the floating scan orb.
struct Station_Shell: View {
    @Environment(App_State.self) private var app
    @State private var me: MeResponse?
    @State private var loadingMe = true
    @State private var lock = Feature_Lock_Signal()

    var body: some View {
        let access = Access(permissions: app.session.permissions)
        Group {
            if access.permissions.isEmpty {
                Access_Loading(loading: loadingMe, onRetry: { Task { await loadMe() } }, onSignOut: { Task { await signOut() } })
            } else {
                Station_Tabs(access: access, userName: me?.displayName ?? app.session.displayName ?? "",
                             stationName: me?.stationName ?? app.session.stationName ?? "", lock: lock, onSignOut: { await signOut() })
                    .environment(\.subscription, me?.subscription)
                    .environment(\.refreshSession, { await loadMe() })
            }
        }
        .task {
            let signal = lock
            app.api.onFeatureLocked = { _ in Task { @MainActor in signal.locked = true } }
            await loadMe()
        }
        .onAppear { app.offline.startLoop() }
        .onDisappear { app.offline.stopLoop() }
    }

    private func loadMe() async {
        loadingMe = true
        let result = await apiCall { try await app.api.me() }
        loadingMe = false
        if case .success(let user) = result {
            me = user
            app.store.savePermissions(user.permissions)
            if user.locale == "ar" || user.locale == "en", app.session.language != user.locale { app.store.setLanguage(user.locale) }
            await app.logo.syncSignedIn()
        }
    }

    private func signOut() async {
        await app.offline.flush()
        app.offline.clear()
        await app.auth.logout()
    }
}

private struct Station_Tabs: View {
    @Environment(App_State.self) private var app
    let access: Access
    let userName: String
    let stationName: String
    @Bindable var lock: Feature_Lock_Signal
    let onSignOut: () async -> Void
    @State private var nav = Station_Nav()
    @State private var pinger: Attendance_Pinger?

    private var tabs: [Home_Tab] {
        [Home_Tab.home] + (access.can("orders.view") ? [.orders] : []) + (access.can("customers.view") ? [.cars] : []) + [.more]
    }

    var body: some View {
        NavigationStack(path: $nav.path) {
            root
                .navigationDestination(for: Dest.self) { dest in
                    Group {
                        if access.can(dest.screen) { Screen_Host(dest: dest, userName: userName, onSignOut: onSignOut) }
                        else { No_Access_Screen() }
                    }
                    .navigationBarBackButtonHidden(true)
                }
        }
        .overlay(alignment: .bottom) {
            if nav.path.isEmpty {
                Floating_Nav_Bar(tabs: tabs, selected: $nav.tab, showScan: access.can(.scan), onScan: { nav.open(.scan) })
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Car_Shape.fade, value: nav.path.isEmpty)
        .sheet(isPresented: $lock.locked) {
            Feature_Locked_Sheet(canChoosePlan: access.can(.plan)) { nav.open(.plan) }
        }
        .environment(nav)
        .environment(\.access, access)
        .task {
            if access.can("attendance.checkin") && pinger == nil {
                let p = Attendance_Pinger(api: app.api)
                pinger = p
                await p.run()
            }
        }
    }

    @ViewBuilder private var root: some View {
        switch nav.tab {
        case .home:
            switch access.home {
            case .dashboard: Dashboard_Screen(userName: userName, stationName: stationName, isRoot: true)
            case .finance: Finance_Screen(isRoot: true)
            default: Worker_Home_Screen(userName: userName, stationName: stationName)
            }
        case .orders: Orders_Screen()
        case .cars: Customers_Screen()
        case .more: More_Screen(userName: userName, stationName: stationName, onSignOut: onSignOut)
        }
    }
}

/// Set by the API client when a call answers 402 FEATURE_NOT_IN_PLAN; the shell then shows the friendly lock sheet.
@MainActor
@Observable
final class Feature_Lock_Signal {
    var locked = false
}

private struct Access_Key: EnvironmentKey { static let defaultValue = Access(permissions: []) }
extension EnvironmentValues {
    var access: Access {
        get { self[Access_Key.self] }
        set { self[Access_Key.self] = newValue }
    }
}

/// Floating bottom bar with the centre scan orb.
struct Floating_Nav_Bar: View {
    let tabs: [Home_Tab]
    @Binding var selected: Home_Tab
    var showScan: Bool
    var onScan: () -> Void

    var body: some View {
        let half = (tabs.count + 1) / 2
        HStack(spacing: 0) {
            ForEach(Array(tabs.prefix(half)), id: \.self) { item($0) }
            if showScan {
                Button(action: onScan) {
                    VStack(spacing: 2) {
                        Image(systemName: "doc.viewfinder").font(.system(size: 24, weight: .bold)).foregroundStyle(.white)
                            .frame(width: 60, height: 60)
                            .background(LinearGradient(colors: [Car_Colors.teal, Car_Colors.tealDark], startPoint: .top, endPoint: .bottom), in: Circle())
                            .shadow(color: Car_Colors.teal.opacity(0.45), radius: 10, y: 4)
                        Text(l("Scan", "مسح")).font(Car_Font.tiny).foregroundStyle(Car_Colors.navy)
                    }
                    .offset(y: -14)
                }
                .accessibilityIdentifier("scan_orb")
                .frame(maxWidth: .infinity)
            }
            ForEach(Array(tabs.dropFirst(half)), id: \.self) { item($0) }
        }
        .padding(.horizontal, 8)
        .frame(height: 68)
        .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .shadow(color: Car_Colors.navy.opacity(0.12), radius: 16, y: 6)
        .padding(.horizontal, 16)
        .padding(.bottom, 6)
    }

    private func item(_ tab: Home_Tab) -> some View {
        Button { selected = tab } label: {
            VStack(spacing: 4) {
                Image(systemName: tab.icon).font(.system(size: 19, weight: selected == tab ? .bold : .regular))
                Text(tab.title).font(Car_Font.tiny)
            }
            .foregroundStyle(selected == tab ? Car_Colors.teal : Car_Colors.textSecondary)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("tab_\(tab)")
    }
}

/// Every pushed screen.
struct Screen_Host: View {
    let dest: Dest
    let userName: String
    let onSignOut: () async -> Void

    var body: some View {
        switch dest.screen {
        case .s2: Password_Screen()
        case .w7: My_Profile_Screen(userName: userName)
        case .checkIn: Check_In_Screen()
        case .checkInOk: Check_In_Result_Screen(ok: true)
        case .checkInRefused: Check_In_Result_Screen(ok: false)
        case .checkOut: Check_Out_Screen()
        case .scan: Scan_Plate_Screen()
        case .newCar: New_Car_Screen(dest: dest)
        case .returning: Returning_Car_Screen(dest: dest)
        case .history: History_Screen(dest: dest)
        case .repairs: New_Order_Screen(dest: dest)
        case .inProgress: Order_Screen(dest: dest)
        case .checkout: Checkout_Screen(dest: dest)
        case .payment: Payment_Screen(dest: dest)
        case .paid: Paid_Screen(dest: dest)
        case .customer: Customer_Profile_Screen(dest: dest)
        case .dashboard: Dashboard_Screen(userName: userName, stationName: "", isRoot: false)
        case .attendance: Attendance_Board_Screen()
        case .performance: Performance_Screen()
        case .finance: Finance_Screen(isRoot: false)
        case .payments: Payments_Screen()
        case .drawer: Cash_Drawer_Screen()
        case .w1: Workers_Screen()
        case .w2: Add_Worker_Screen()
        case .w3: Worker_Profile_Screen(dest: dest)
        case .w4: Face_Enroll_Screen(dest: dest)
        case .w5: Account_Security_Screen(dest: dest)
        case .w6: Deactivate_Screen(dest: dest)
        case .s3: Setup_Wizard_Screen()
        case .s4: Branches_Screen()
        case .acc19: Worker_Account_Screen(dest: dest)
        case .services: Services_Screen()
        case .tax: Tax_Permissions_Screen()
        case .roles: Roles_Screen()
        case .excel: Excel_Screen()
        case .activity: Activity_Screen()
        case .reports: Reports_Screen()
        case .notifications: Notifications_Screen()
        case .settings: Settings_Screen()
        case .plan: Plan_Screen()
        case .ai: Ai_Screen()
        case .support: Support_Screen()
        case .offline: Offline_Screen()
        }
    }
}

/// Shown while the first GET /auth/me is on its way, or when it failed and nothing is cached yet.
struct Access_Loading: View {
    let loading: Bool
    let onRetry: () -> Void
    let onSignOut: () -> Void
    var body: some View {
        Car_Page(title: l("Your station", "محطتك")) {
            Glass_Card {
                if loading {
                    ProgressView().tint(Car_Colors.teal).frame(maxWidth: .infinity)
                    Text(l("Loading your access…", "جارٍ تحميل صلاحياتك…")).font(Car_Font.body)
                } else {
                    Text(l("Couldn't reach the station. Check the connection and try again.", "تعذر الاتصال بالمحطة. تحقق من الاتصال وحاول مرة أخرى.")).font(Car_Font.body)
                    Car_Button(title: tr("try_again"), action: onRetry)
                    Car_Button(title: tr("sign_out"), color: Car_Colors.orange, action: onSignOut)
                }
            }
        }
    }
}

/// A screen the user's role does not include - the server would refuse its calls anyway.
struct No_Access_Screen: View {
    @Environment(Station_Nav.self) private var nav
    var body: some View {
        Car_Page(title: l("Not available", "غير متاح"), onBack: { nav.back() }) {
            Glass_Card {
                Text(l("Your role doesn't include this. Ask the station owner if you need it.", "دورك لا يشمل هذه الصفحة. اطلبها من مالك المحطة إذا احتجتها.")).font(Car_Font.body)
            }
        }
    }
}

/// The More tab: profile card, every screen the role allows (grouped), sign out.
struct More_Screen: View {
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let userName: String
    let stationName: String
    let onSignOut: () async -> Void
    @State private var confirmSignOut = false

    var body: some View {
        Car_Page(title: l("More", "المزيد")) {
            Navy_Card {
                HStack(spacing: 12) {
                    Avatar_View(name: userName, size: 50)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(userName).font(Car_Font.headline)
                        Text(stationName).font(Car_Font.small).foregroundStyle(Car_Colors.onNavyMuted)
                    }
                    Spacer()
                    Button { nav.open(.w7) } label: { Image(systemName: "chevron.forward").foregroundStyle(.white) }
                }
            }
            ForEach(Screen_Group.allCases, id: \.self) { group in
                let screens = Screen.allCases.filter { $0.info.group == group && $0.inMenu && access.can($0) }
                if !screens.isEmpty {
                    Section_Title(text: group.title)
                    Glass_Card(padding: 10) {
                        ForEach(screens, id: \.self) { screen in
                            Car_Row(title: screen.title, systemImage: screen.info.icon) { nav.open(screen) }
                        }
                    }
                }
            }
            Car_Button(title: tr("sign_out"), systemImage: "rectangle.portrait.and.arrow.right", color: Car_Colors.orange) { confirmSignOut = true }
                .accessibilityIdentifier("sign_out")
            Text("Warshtek · v\((Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.1.0")")
                .font(Car_Font.tiny).foregroundStyle(Car_Colors.textSecondary).frame(maxWidth: .infinity)
        }
        .confirmationDialog(tr("sign_out"), isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button(tr("sign_out"), role: .destructive) { Task { await onSignOut() } }
            Button(tr("cancel"), role: .cancel) {}
        }
    }
}
