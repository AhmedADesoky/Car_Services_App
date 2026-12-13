import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/// "5 min" / "3 h" / "12 Oct" from an ISO time.
func ago(_ iso: String?) -> String { Date_Format.ago(iso, arabic: Language_State.shared.isArabic) }

/* ===================================================================== 25 Excel export */

struct Export_Dataset: Hashable {
    let code: String
    let en: String
    let ar: String
    let needs: [String]
    let dated: Bool

    static let all: [Export_Dataset] = [
        Export_Dataset(code: "payments", en: "Payments", ar: "المدفوعات", needs: ["payments.view"], dated: true),
        Export_Dataset(code: "orders", en: "Orders", ar: "الطلبات", needs: ["orders.view"], dated: true),
        Export_Dataset(code: "journal", en: "Journal", ar: "القيود", needs: ["reports.finance"], dated: true),
        Export_Dataset(code: "customers", en: "Customers", ar: "العملاء", needs: ["customers.view"], dated: false),
        Export_Dataset(code: "services", en: "Price list", ar: "قائمة الأسعار", needs: [], dated: false),
        Export_Dataset(code: "workers", en: "Workers", ar: "العمال", needs: ["workers.view"], dated: false),
    ]
}

/// The exported bytes, handed to the system "Save to Files" sheet.
struct Export_File: FileDocument {
    static var readableContentTypes: [UTType] { [.data] }
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

/// 25 - export for the accountant. The server builds the file (xlsx / csv / finance PDF), checks the permission and the branch
/// scope, masks phone numbers for non-owners and writes an audit entry. The user saves it where they pick - nothing is kept by the app.
struct Excel_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @State private var what: Export_Dataset?
    @State private var format = 0        // 0 xlsx, 1 csv, 2 pdf
    @State private var range = 0         // 0 this month, 1 last month
    @State private var busy = false
    @State private var error: UiError?
    @State private var file: Export_File?
    @State private var fileName = ""
    @State private var exporting = false
    @State private var saved: String?

    private var sets: [Export_Dataset] { Export_Dataset.all.filter { $0.needs.allSatisfy(access.permissions.contains) } }

    var body: some View {
        let pdf = format == 2
        Car_Page(title: Screen.excel.title, onBack: { nav.back() }) {
            Segmented_Tabs(options: [(0, "Excel"), (1, "CSV")] + (access.can("reports.finance") ? [(2, l("Finance PDF", "PDF مالي"))] : []), selection: $format)
            if !pdf {
                Car_Picker(label: l("Data", "البيانات"), selection: $what, options: sets.map { (Optional($0), l($0.en, $0.ar)) })
            }
            if pdf || what?.dated == true {
                Pill_Tabs(options: [(0, l("This month", "هذا الشهر")), (1, l("Last month", "الشهر الماضي"))], selection: $range)
            }
            if let error { Error_Note(text: error.text) }
            if let saved { Info_Note(text: l("Saved: \(saved)", "تم الحفظ: \(saved)"), systemImage: "checkmark.icloud.fill") }
            Glass_Card(padding: 14) {
                Text(l("Amounts are in KWD with 3 decimals. Phone numbers are hidden except for the owner. Every export is recorded in the activity log.",
                       "المبالغ بالدينار بثلاث خانات عشرية. أرقام الهواتف مخفية إلا للمالك. كل تصدير يُسجل في سجل النشاط."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            }
            Glass_Card(padding: 8) {
                Car_Row(title: l("Import from Excel", "استيراد من Excel"), subtitle: l("Coming in a later update", "قريباً في تحديث لاحق"), systemImage: "square.and.arrow.down", showsChevron: false)
            }
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: busy ? l("Preparing…", "جارٍ التجهيز…") : l("Download file", "تنزيل الملف"), systemImage: pdf ? "doc.richtext" : "arrow.down.doc",
                           busy: busy, enabled: pdf || what != nil) { Task { await download() } }
            }
        }
        .onAppear { if what == nil { what = sets.first } }
        .fileExporter(isPresented: $exporting, document: file, contentType: .data, defaultFilename: fileName) { result in
            if case .success(let url) = result { saved = url.lastPathComponent }
            file = nil
        }
    }

    private func span() -> (String, String) {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = Date_Format.kuwait
        let now = Date()
        let startThis = cal.date(from: cal.dateComponents([.year, .month], from: now)) ?? now
        if range == 0 { return (Date_Format.day(startThis), Date_Format.day(now)) }
        let startLast = cal.date(byAdding: .month, value: -1, to: startThis) ?? startThis
        let endLast = cal.date(byAdding: .day, value: -1, to: startThis) ?? startThis
        return (Date_Format.day(startLast), Date_Format.day(endLast))
    }

    private func download() async {
        busy = true
        error = nil
        saved = nil
        let (from, to) = span()
        let lang = Language_State.shared.isArabic ? "ar" : "en"
        let pdf = format == 2
        let ext = pdf ? "pdf" : (format == 1 ? "csv" : "xlsx")
        let r: ApiResult<Data>
        if pdf {
            r = await apiCall { try await app.api.financePdf(from: from, to: to, lang: lang) }
            fileName = "finance_\(from)_\(to).\(ext)"
        } else if let d = what {
            r = await apiCall { try await app.api.export(dataset: d.code, format: ext, from: d.dated ? from : nil, to: d.dated ? to : nil, lang: lang) }
            fileName = "\(d.code)_\(d.dated ? "\(from)_\(to)" : to).\(ext)"
        } else { busy = false; return }
        busy = false
        if let data = r.value { file = Export_File(data: data); exporting = true } else { error = r.error }
    }
}

/* ===================================================================== 26 activity log */

private func auditText(_ e: AuditEntry) -> (String, String) {
    let a = e.action
    let icon: String
    if a.hasPrefix("receipt.") || a.hasPrefix("cash.") || a.hasPrefix("journal.") { icon = "banknote" }
    else if a.hasPrefix("session.") || a.hasPrefix("auth.") { icon = "person.badge.key" }
    else if ["worker.", "staff.", "user.", "role.", "attendance."].contains(where: a.hasPrefix) { icon = "person.2" }
    else if a.hasPrefix("data.") { icon = "arrow.down.doc" }
    else if a.contains("refund") { icon = "arrow.uturn.backward" }
    else { icon = "pencil" }
    let nice = a.replacingOccurrences(of: "_", with: " ").split(separator: ".").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " · ")
    return (nice, icon)
}

struct Activity_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var category: String?
    @State private var items: [AuditEntry] = []
    @State private var next: Int?
    @State private var error: UiError?
    @State private var loading = true

    var body: some View {
        Car_Page(title: Screen.activity.title, onBack: { nav.back() }) {
            Pill_Tabs(options: [(String?.none, l("All", "الكل")), ("money", l("Money", "المال")), ("team", l("Team", "الفريق")), ("sign_ins", l("Sign-ins", "الدخول")), ("settings", l("Settings", "الإعدادات"))],
                      selection: $category)
            if let error { Error_Note(text: error.text) }
            if !loading && items.isEmpty && error == nil { Empty_Hint(systemImage: "slider.horizontal.3", title: l("Nothing recorded yet.", "لا يوجد شيء مسجل بعد.")) }
            ForEach(items) { e in
                let t = auditText(e)
                Glass_Card(padding: 8) {
                    Car_Row(title: t.0, subtitle: "\(e.actorName ?? l("System", "النظام")) · \(ago(e.at))", systemImage: t.1, showsChevron: false)
                }
            }
            if next != nil {
                Ghost_Button(title: loading ? tr("loading") : l("Show older", "عرض الأقدم")) { if !loading { Task { await load(more: true) } } }
            }
        }
        .task(id: category) { await load(more: false) }
    }

    private func load(more: Bool) async {
        loading = true
        let before = more ? next : nil
        let r = await apiCall { try await app.api.audit(category: category, beforeSeq: before) }
        if let page = r.value { items = more ? items + page.items : page.items; next = page.nextBeforeSeq }
        error = r.error
        loading = false
    }
}

/* ===================================================================== S5 notifications */

private func notificationIcon(_ kind: String) -> String {
    switch kind {
    case "order.ready": return "car"
    case "attendance.late": return "clock"
    case "receipt.refund": return "arrow.uturn.backward"
    case "drawer.not_closed": return "banknote"
    default: return "bell"
    }
}

struct Notifications_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @State private var items: [AppNotification] = []
    @State private var unread = 0
    @State private var next: String?
    @State private var error: UiError?
    @State private var loading = true

    var body: some View {
        Car_Page(title: Screen.notifications.title, subtitle: unread > 0 ? l("\(unread) unread", "\(unread) غير مقروء") : nil, onBack: { nav.back() }) {
            Section_Title(text: l("Latest", "الأحدث"), trailing: unread > 0 ? l("Mark all read", "تعليم الكل كمقروء") : nil) {
                Task {
                    if await apiCall({ try await app.api.markRead(ReadRequest(all: true)) }).value != nil { await load(more: false) }
                }
            }
            if let error { Error_Note(text: error.text) }
            if !loading && items.isEmpty && error == nil { Empty_Hint(systemImage: "bell", title: l("No notifications yet.", "لا توجد إشعارات بعد.")) }
            ForEach(items) { n in
                Glass_Card(padding: 8) {
                    HStack {
                        Car_Row(title: l(n.titleEn, n.titleAr), subtitle: ago(n.createdAt), systemImage: notificationIcon(n.kind)) { open(n) }
                        if n.readAt == nil { Circle().fill(Car_Colors.orange).frame(width: 8, height: 8) }
                    }
                }
            }
            if next != nil {
                Ghost_Button(title: l("Show older", "عرض الأقدم")) { if !loading { Task { await load(more: true) } } }
            }
        }
        .task { await load(more: false) }
    }

    private func load(more: Bool) async {
        loading = true
        let cursor = more ? next : nil
        let r = await apiCall { try await app.api.notifications(cursor: cursor) }
        if let page = r.value { items = more ? items + page.items : page.items; next = page.nextCursor; unread = page.unread }
        error = r.error
        loading = false
    }

    private func open(_ n: AppNotification) {
        if n.readAt == nil {
            Task {
                if await apiCall({ try await app.api.markRead(ReadRequest(ids: [n.id])) }).value != nil,
                   let i = items.firstIndex(where: { $0.id == n.id }) {
                    items[i].readAt = "now"
                    unread = max(0, unread - 1)
                }
            }
        }
        switch n.kind {
        case "order.ready":
            if let id = n.data["orderId"] { nav.openOrder(id, access.can(.checkout) ? .checkout : .inProgress) }
        case "attendance.late": if access.can(.attendance) { nav.open(.attendance) }
        case "receipt.refund": if access.can(.payments) { nav.open(.payments) }
        case "drawer.not_closed": if access.can(.drawer) { nav.open(.drawer) }
        default: break
        }
    }
}

/* ===================================================================== S6 settings */

struct Settings_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @State private var settings: StationSettings?
    @State private var error: UiError?
    @State private var busy = false

    var body: some View {
        Car_Page(title: Screen.settings.title, onBack: { nav.back() }) {
            if let error { Error_Note(text: error.text) }
            Section_Title(text: l("Brand", "الهوية"))
            Station_Logo_Card()
            if let st = settings {
                Section_Title(text: l("Receipts", "الإيصالات"))
                Glass_Card(padding: 8) {
                    Toggle_Row(title: l("Logo on receipts", "الشعار على الإيصالات"), isOn: bind(st.receiptLogo) { SettingsPatch(receiptLogo: $0) }, enabled: !busy)
                    Toggle_Row(title: l("Ask for rating after payment", "طلب تقييم بعد الدفع"), isOn: bind(st.askRating) { SettingsPatch(askRating: $0) }, enabled: !busy)
                }
                Section_Title(text: l("Notifications for the team", "إشعارات الفريق"))
                Glass_Card(padding: 8) {
                    Toggle_Row(title: l("Car ready to pay", "سيارة جاهزة للدفع"), subtitle: l("To who takes payments in that branch", "لمن يحصّل في ذلك الفرع"),
                               isOn: notify(st, \.orderReady), enabled: !busy)
                    Toggle_Row(title: l("Late check-in", "حضور متأخر"), subtitle: l("To who sees attendance", "لمن يرى الحضور"), isOn: notify(st, \.lateCheckIn), enabled: !busy)
                    Toggle_Row(title: l("Refunds", "المرتجعات"), subtitle: l("To finance", "للمالية"), isOn: notify(st, \.refunds), enabled: !busy)
                    Toggle_Row(title: l("Cash drawer not closed", "الخزينة لم تُغلق"), subtitle: l("Next morning", "صباح اليوم التالي"), isOn: notify(st, \.drawerReminder), enabled: !busy)
                    Toggle_Row(title: l("Plate model updates", "تحديثات نموذج اللوحات"), subtitle: l("New model ready, accuracy drop - to the owner", "نموذج جديد جاهز، انخفاض الدقة - للمالك"),
                               isOn: notify(st, \.aiModels), enabled: !busy)
                }
                Section_Title(text: l("Connections", "الاتصالات"))
                Glass_Card(padding: 8) {
                    connection("WhatsApp Business", l("Receipts to customers", "إيصالات للعملاء"), "bubble.left.and.bubble.right",
                               st.whatsapp.configured ? (l("Connected", "متصل"), Car_Colors.teal) : (l("Not set up", "غير مُعد"), Car_Colors.amber))
                    connection(l("KNET terminal", "جهاز كي نت"), l("Type the approval number from the terminal slip", "اكتب رقم الموافقة من إيصال الجهاز"), "creditcard",
                               (l("Manual", "يدوي"), Car_Colors.amber))
                    connection(l("Push notifications", "الإشعارات الفورية"), "Android · iPhone", "bell.badge",
                               st.push.android || st.push.ios ? (l("On", "مفعلة"), Car_Colors.teal) : (l("In the app only", "داخل التطبيق فقط"), Car_Colors.amber))
                }
            }
            Glass_Card(padding: 8) {
                if access.can(.support) { Car_Row(title: Screen.support.title, systemImage: Screen.support.info.icon) { nav.open(.support) } }
                Car_Row(title: Screen.offline.title, systemImage: Screen.offline.info.icon) { nav.open(.offline) }
                if access.can(.plan) { Car_Row(title: Screen.plan.title, systemImage: Screen.plan.info.icon) { nav.open(.plan) } }
            }
        }
        .task {
            let r = await apiCall { try await app.api.stationSettings() }
            if let v = r.value { settings = v }
            error = r.error
        }
    }

    private func connection(_ title: String, _ subtitle: String, _ icon: String, _ pill: (String, Color)) -> some View {
        HStack {
            Car_Row(title: title, subtitle: subtitle, systemImage: icon, showsChevron: false)
            Status_Pill(text: pill.0, color: pill.1)
        }
    }

    private func bind(_ value: Bool, _ patch: @escaping (Bool) -> SettingsPatch) -> Binding<Bool> {
        Binding(get: { value }, set: { v in Task { await save(patch(v)) } })
    }

    private func notify(_ st: StationSettings, _ key: WritableKeyPath<NotifyPrefs, Bool>) -> Binding<Bool> {
        Binding(get: { st.notify[keyPath: key] }, set: { v in
            var n = st.notify
            n[keyPath: key] = v
            Task { await save(SettingsPatch(notify: n)) }
        })
    }

    private func save(_ patch: SettingsPatch) async {
        guard let cur = settings, !busy else { return }
        busy = true
        var p = patch
        p.version = cur.version
        let body = p
        let r = await apiCall { try await app.api.updateStationSettings(body) }
        if let v = r.value {
            settings = v
            error = nil
        } else {
            error = r.error
            if r.problem?.code == "VERSION_CONFLICT", let fresh = await apiCall({ try await app.api.stationSettings() }).value { settings = fresh }
        }
        busy = false
    }
}

/// The station logo shown at sign-in and on receipts: pick a photo (square-cropped to 512 px PNG) or remove it.
struct Station_Logo_Card: View {
    @Environment(App_State.self) private var app
    @Environment(\.access) private var access
    @State private var picked: PhotosPickerItem?
    @State private var busy = false
    @State private var error: UiError?

    var body: some View {
        let canEdit = access.can("settings.manage")
        Glass_Card {
            HStack(spacing: 14) {
                Group {
                    if let image = app.logo.image { Image(uiImage: image).resizable().scaledToFill() }
                    else { Image(systemName: "storefront").font(.title).foregroundStyle(Car_Colors.teal) }
                }
                .frame(width: 72, height: 72)
                .background(Car_Colors.tealLight)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                VStack(alignment: .leading, spacing: 4) {
                    Text(l("Station logo", "شعار المحطة")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                    Text(l("Shown on the sign-in screen and on receipts. Square, PNG or JPEG.", "يظهر في شاشة الدخول وعلى الإيصالات. مربع، PNG أو JPEG."))
                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                }
            }
            if canEdit {
                HStack(spacing: 10) {
                    PhotosPicker(selection: $picked, matching: .images) {
                        Label(app.logo.image == nil ? l("Add logo", "إضافة شعار") : l("Change", "تغيير"), systemImage: "photo")
                            .font(Car_Font.bodyBold).frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(Car_Colors.navy)
                            .background(Car_Colors.background, in: RoundedRectangle(cornerRadius: Car_Shape.button))
                    }
                    .disabled(busy)
                    if app.logo.image != nil {
                        Ghost_Button(title: l("Remove", "إزالة"), systemImage: "trash", color: Car_Colors.orangeDark, enabled: !busy) { Task { await remove() } }
                    }
                }
            }
            if busy { ProgressView().frame(maxWidth: .infinity) }
            if let error {
                Text(error.code == "LOGO_TYPE" ? l("Use a PNG or JPEG image.", "استخدم صورة PNG أو JPEG.")
                     : error.code == "LOGO_TOO_LARGE" ? l("That image is too large.", "الصورة كبيرة جدًا.")
                     : error.code == "NETWORK" ? l("No connection. Try again.", "لا يوجد اتصال. حاول مرة أخرى.")
                     : (error.detail ?? l("Could not save the logo.", "تعذّر حفظ الشعار.")))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.orangeDark)
            }
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            Task { await upload(item) }
        }
    }

    private func upload(_ item: PhotosPickerItem) async {
        busy = true
        error = nil
        defer { busy = false; picked = nil }
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data), let png = Self.squareLogo(image) else {
            error = UiError(code: "LOGO_TYPE")
            return
        }
        let r = await apiCall { try await app.api.uploadStationLogo(png: png) }
        if let v = r.value { await app.logo.store(url: v.logoUrl) } else { error = r.error }
    }

    private func remove() async {
        busy = true
        error = nil
        let r = await apiCall { try await app.api.removeStationLogo() }
        if r.value != nil { app.logo.clear() } else { error = r.error }
        busy = false
    }

    /// Centre-crops to a square and scales to at most 512 px, PNG.
    static func squareLogo(_ image: UIImage) -> Data? {
        let side = min(image.size.width, image.size.height)
        guard side > 0 else { return nil }
        let target = min(512, side)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: target, height: target), format: format)
        let scale = target / side
        let drawn = renderer.image { _ in
            let w = image.size.width * scale, h = image.size.height * scale
            image.draw(in: CGRect(x: (target - w) / 2, y: (target - h) / 2, width: w, height: h))
        }
        return drawn.pngData()
    }
}

/* ===================================================================== S7 plan & usage */

struct Plan_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var plan: StationPlan?
    @State private var error: UiError?

    var body: some View {
        Car_Page(title: Screen.plan.title, onBack: { nav.back() }) {
            if let error { Error_Note(text: error.text) }
            if let p = plan {
                Navy_Card {
                    Text(l("Current plan", "الباقة الحالية")).font(Car_Font.label).foregroundStyle(Car_Colors.tealGlow)
                    Text(p.plan.name).font(.system(size: 34, weight: .heavy))
                    Text(p.totalMonthly > 0 ? l(String(format: "%.3f %@ / month", p.totalMonthly, p.plan.currency), String(format: "%.3f %@ شهرياً", p.totalMonthly, p.plan.currency))
                         : l("Status: \(p.status)", "الحالة: \(p.status)"))
                        .foregroundStyle(.white.opacity(0.6))
                }
                Glass_Card {
                    usage(l("Workers", "العمال"), p.usage.workers)
                    usage(l("Branches", "الفروع"), p.usage.branches)
                    usage(l("Plate scans this month", "مسح اللوحات هذا الشهر"), p.usage.plateScansThisMonth)
                    Key_Value(key: l("Custom roles", "أدوار مخصصة"), value: p.customRoles ? l("Included", "متاحة") : l("Pro plan and above", "في باقة Pro وأعلى"))
                }
                Glass_Card {
                    Text(l("Your features", "مميزاتك")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                    if p.features.isEmpty { Text(l("Core features only.", "المميزات الأساسية فقط.")).foregroundStyle(Car_Colors.textSecondary) }
                    ForEach(p.features) { f in
                        Key_Value(key: l(f.nameEn, f.nameAr), value: f.priceMonthly > 0 ? String(format: "%.3f %@", f.priceMonthly, p.plan.currency) : l("Included", "مشمولة"))
                    }
                }
                Text(l("To add a feature or change the plan, contact Warshtek support.", "لإضافة ميزة أو تغيير الباقة تواصل مع دعم ورشتك."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            }
        }
        .task {
            let r = await apiCall { try await app.api.stationPlan() }
            if let v = r.value { plan = v }
            error = r.error
        }
    }

    private func usage(_ label: String, _ u: UsageCount) -> some View {
        let p = u.limit.flatMap { $0 > 0 ? Double(u.used) / Double($0) : nil } ?? 0
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(label).foregroundStyle(Car_Colors.navyInk)
                Spacer()
                Text(u.limit.map { "\(u.used) / \($0)" } ?? l("\(u.used) · no limit", "\(u.used) · بلا حد")).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
            }
            if u.limit != nil { Meter_Bar(fraction: min(1, max(0, p)), color: p > 0.85 ? Car_Colors.orange : Car_Colors.teal) }
        }
        .padding(.vertical, 6)
    }
}

/* ===================================================================== S9 support access */

struct Support_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var data: SupportAccess?
    @State private var error: UiError?
    @State private var busy = false
    @State private var minutes = 120
    @State private var readOnly = true
    @State private var includeMoney = false

    var body: some View {
        let active = data?.active
        Car_Page(title: Screen.support.title, onBack: { nav.back() }) {
            Glass_Card {
                HStack(spacing: 14) {
                    Image(systemName: "shield.lefthalf.filled").font(.title).foregroundStyle(Car_Colors.teal)
                    Text(l("Our team can't see your data unless you allow it here. It ends by itself, and you can end it any time. Every step is in the activity log.",
                           "فريقنا لا يرى بياناتك إلا إذا سمحت هنا. ينتهي الوصول تلقائياً ويمكنك إنهاؤه في أي وقت. كل خطوة في سجل النشاط."))
                        .font(Car_Font.body).foregroundStyle(Car_Colors.navyInk)
                }
            }
            if let error { Error_Note(text: error.text) }
            if let active {
                Navy_Card {
                    HStack(spacing: 8) {
                        Circle().fill(Car_Colors.amber).frame(width: 8, height: 8)
                        Text(l("Support access is ON", "وصول الدعم مفعل")).font(Car_Font.bodyBold)
                    }
                    Text(l("Until \(shortDate(active.expiresAt)) \(Date_Format.hhmm(active.expiresAt))", "حتى \(shortDate(active.expiresAt)) \(Date_Format.hhmm(active.expiresAt))"))
                        .foregroundStyle(Car_Colors.tealGlow)
                    Text([active.readOnly ? l("Read-only", "للقراءة فقط") : l("Can change data", "يمكنه التعديل"),
                          active.includeMoney ? l("with money screens", "مع شاشات المال") : l("no money screens", "بدون شاشات المال")].joined(separator: " · "))
                        .foregroundStyle(.white.opacity(0.7))
                }
            } else {
                Car_Picker(label: l("For how long?", "لأي مدة؟"), selection: $minutes,
                           options: [(30, l("30 minutes", "٣٠ دقيقة")), (120, l("2 hours", "ساعتان")), (1440, l("24 hours", "٢٤ ساعة"))])
                Glass_Card(padding: 8) {
                    Toggle_Row(title: l("Read-only", "للقراءة فقط"), isOn: $readOnly)
                    Toggle_Row(title: l("Include money screens", "تضمين شاشات المال"), isOn: $includeMoney)
                }
            }
            let past = (data?.history ?? []).filter { $0.id != active?.id }
            if !past.isEmpty {
                Section_Title(text: l("Earlier", "سابقاً"))
                ForEach(Array(past.prefix(5))) { g in
                    Glass_Card(padding: 8) {
                        Car_Row(title: shortDate(g.grantedAt),
                                subtitle: [g.grantedBy, g.revokedAt != nil ? l("ended early", "أُنهي مبكراً") : l("expired", "انتهى")].compactMap { $0 }.joined(separator: " · "),
                                systemImage: "person.wave.2", showsChevron: false)
                    }
                }
            }
        } bottom: {
            Floating_Action_Bar {
                if active != nil {
                    Car_Button(title: l("End access now", "إنهاء الوصول الآن"), systemImage: "shield", busy: busy, color: Car_Colors.orange) {
                        Task { await run { try await app.api.revokeSupport() } }
                    }
                } else {
                    Car_Button(title: l("Grant access", "منح الوصول"), systemImage: "shield", busy: busy, enabled: data != nil) {
                        let body = SupportGrantRequest(minutes: minutes, readOnly: readOnly, includeMoney: includeMoney)
                        Task { await run { try await app.api.grantSupport(body) } }
                    }
                }
            }
        }
        .task {
            let r = await apiCall { try await app.api.supportAccess() }
            if let v = r.value { data = v }
            error = r.error
        }
    }

    private func run(_ block: () async throws -> SupportAccess) async {
        busy = true
        let r = await apiCall(block)
        if let v = r.value { data = v }
        error = r.error
        busy = false
    }
}

/* ===================================================================== S10 offline & sync */

struct Offline_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var syncing = false

    var body: some View {
        let queue = app.offline
        let waiting = queue.waiting
        let refused = queue.refused
        Car_Page(title: Screen.offline.title, onBack: { nav.back() }) {
            Glass_Card {
                HStack(spacing: 14) {
                    Image(systemName: waiting.isEmpty ? "checkmark.icloud" : "icloud.and.arrow.up").font(.title).foregroundStyle(waiting.isEmpty ? Car_Colors.teal : Car_Colors.amber)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(waiting.isEmpty ? l("Everything is sent", "تم إرسال كل شيء") : l("\(waiting.count) waiting to send", "\(waiting.count) في انتظار الإرسال"))
                            .font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                        Text(queue.lastSync.map { l("Last sync \(ago(Date_Format.iso($0)))", "آخر مزامنة \(ago(Date_Format.iso($0)))") }
                             ?? l("Nothing sent from this phone yet", "لم يُرسل شيء من هذا الهاتف بعد"))
                            .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    }
                }
            }
            if !waiting.isEmpty {
                Section_Title(text: l("Waiting to send", "في انتظار الإرسال"))
                ForEach(waiting) { a in
                    Glass_Card(padding: 8) { Car_Row(title: a.label, subtitle: ago(Date_Format.iso(a.createdAt)), systemImage: "icloud.and.arrow.up", showsChevron: false) }
                }
            }
            if !refused.isEmpty {
                Section_Title(text: l("Not accepted by the station", "لم تقبلها المحطة"))
                ForEach(refused) { a in
                    Glass_Card(padding: 8) {
                        Car_Row(title: a.label, subtitle: UiError(code: a.failed ?? "").text, systemImage: "exclamationmark.triangle", trailing: l("Dismiss", "إخفاء"), showsChevron: false) {
                            queue.discard(a.id)
                        }
                    }
                }
            }
            Info_Note(text: l("Without internet you can keep starting, pausing and finishing jobs - they are sent when the connection is back. Check-in, payments, new orders and changes to people need the internet.",
                              "بدون إنترنت يمكنك بدء الأعمال وإيقافها وإنهاؤها - تُرسل عند عودة الاتصال. الحضور والدفع والطلبات الجديدة وتعديل الموظفين تحتاج إنترنت."),
                      systemImage: "icloud.slash", color: Car_Colors.amber)
            Ghost_Button(title: syncing ? l("Sending…", "جارٍ الإرسال…") : l("Sync now", "زامن الآن"), systemImage: "arrow.triangle.2.circlepath", enabled: !syncing) {
                Task { syncing = true; _ = await queue.flush(); syncing = false }
            }
        }
    }
}
