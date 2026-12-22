import SwiftUI
import Charts

/// Station-local "today" (Kuwait), YYYY-MM-DD. The server decides the real business day; this only picks ranges.
func stationDay(offsetDays: Int = 0, firstOfMonth: Bool = false) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = Date_Format.kuwait
    var date = cal.date(byAdding: .day, value: offsetDays, to: Date()) ?? Date()
    if firstOfMonth { date = cal.date(from: cal.dateComponents([.year, .month], from: date)) ?? date }
    return Date_Format.day(date)
}

/// Branches the user can pick (empty while loading).
@MainActor
func loadBranches(_ api: Api_Client) async -> [Branch] { await apiCall { try await api.branches() }.value?.items ?? [] }

/* ===================================================================== 16 owner dashboard */

struct Dashboard_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let userName: String
    let stationName: String
    let isRoot: Bool
    @State private var range = "today"
    @State private var branchId: String?
    @State private var branches: [Branch] = []
    @State private var data: OwnerDashboard?
    @State private var error: UiError?

    var body: some View {
        let d = data
        let first = userName.split(separator: " ").first.map(String.init) ?? ""
        Car_Page(title: isRoot ? [l("Hello", "أهلاً"), first].filter { !$0.isEmpty }.joined(separator: ", ") : Screen.dashboard.title,
                 subtitle: isRoot ? (stationName.isEmpty ? l("Owner dashboard", "لوحة المالك") : stationName) : nil,
                 onBack: isRoot ? nil : { nav.back() },
                 actions: [Page_Action(systemImage: "bell", label: l("Notifications", "الإشعارات")) { nav.open(.notifications) }]) {
            if isRoot { Subscription_Banner() }
            Segmented_Tabs(options: [("today", l("Today", "اليوم")), ("week", l("Week", "الأسبوع")), ("month", l("Month", "الشهر"))], selection: $range)
            if let error { Error_Note(text: error.text) { Task { await load() } } }
            Button { if access.can(.finance) { nav.open(.finance) } } label: {
                Navy_Card {
                    Text(range == "today" ? l("Revenue today", "إيراد اليوم") : range == "week" ? l("Revenue · 7 days", "الإيراد · ٧ أيام") : l("Revenue · 30 days", "الإيراد · ٣٠ يوماً"))
                        .font(Car_Font.label).foregroundStyle(Car_Colors.tealGlow)
                    HStack(alignment: .lastTextBaseline, spacing: 10) {
                        Text(money(d?.revenueFils ?? 0)).font(.system(size: 32, weight: .heavy))
                        if let pct = d?.changePct {
                            Text((pct >= 0 ? "+" : "") + String(format: "%.1f%%", pct)).font(Car_Font.bodyBold).foregroundStyle(pct >= 0 ? Car_Colors.amber : Car_Colors.orange)
                        }
                    }
                    let trend = d?.trend ?? []
                    if trend.count > 1 {
                        Chart(Array(trend.enumerated()), id: \.offset) { item in
                            LineMark(x: .value("day", item.offset), y: .value("KWD", Double(item.element.revenueFils) / 1000))
                                .interpolationMethod(.catmullRom).foregroundStyle(Car_Colors.tealGlow)
                        }
                        .chartXAxis(.hidden).chartYAxis(.hidden)
                        .frame(height: 50)
                    }
                }
            }
            .buttonStyle(.plain)
            HStack(spacing: 12) {
                Stat_Tile(label: l("Cars paid", "سيارات مدفوعة"), value: "\(d?.receipts ?? 0)", systemImage: "car")
                Stat_Tile(label: l("Avg bill", "متوسط الفاتورة"), value: money(d?.averageTicketFils ?? 0), systemImage: "doc.text")
            }
            HStack(spacing: 12) {
                let a = d?.attendance
                Stat_Tile(label: l("On site today", "حضور اليوم") + ((a?.late ?? 0) > 0 ? " · \(a?.late ?? 0) \(l("late", "متأخر"))" : ""),
                          value: "\(a?.present ?? 0)/\(a?.team ?? 0)", systemImage: "person.3")
                Stat_Tile(label: l("Avg order time", "متوسط وقت الطلب"), value: d?.averageOrderMinutes.map { "\($0) \(l("min", "د"))" } ?? "—", systemImage: "timer", tint: Car_Colors.amber)
            }
            Glass_Card(padding: 14) {
                HStack(spacing: 8) {
                    Status_Pill(text: "\(d?.orders.open ?? 0) \(l("waiting", "بالانتظار"))", color: Car_Colors.navy)
                    Status_Pill(text: "\(d?.orders.working ?? 0) \(l("working", "قيد العمل"))", color: Car_Colors.teal)
                    Status_Pill(text: "\(d?.orders.ready ?? 0) \(l("ready", "جاهزة"))", color: Car_Colors.amber)
                }
            }
            if branches.count > 1 {
                Car_Picker(label: l("Branch", "الفرع"), selection: $branchId, options: [(String?.none, l("All branches", "كل الفروع"))] + branches.map { (Optional($0.id), $0.name) })
            }
            Glass_Card {
                HStack {
                    Text(l("Daily revenue", "الإيراد اليومي")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                    Spacer()
                    Text(l("KWD", "د.ك")).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                }
                let last7 = Array((d?.trend ?? []).suffix(7))
                if !last7.isEmpty {
                    Chart(last7, id: \.day) { p in
                        BarMark(x: .value("day", weekday(p.day)), y: .value("KWD", Double(p.revenueFils) / 1000))
                            .foregroundStyle(Car_Colors.teal).cornerRadius(6)
                    }
                    .frame(height: 160)
                }
            }
            Section_Title(text: l("Top services", "أكثر الخدمات"))
            Glass_Card {
                let top = d?.topServices ?? []
                let maxRevenue = max(1, top.map(\.revenueFils).max() ?? 1)
                if top.isEmpty { Text(l("No sales in this period yet.", "لا توجد مبيعات في هذه الفترة بعد.")).foregroundStyle(Car_Colors.textSecondary) }
                ForEach(top, id: \.serviceId) { s in
                    HStack(spacing: 10) {
                        Text(l(s.nameEn, s.nameAr ?? s.nameEn)).font(Car_Font.small).foregroundStyle(Car_Colors.navyInk).frame(width: 110, alignment: .leading).lineLimit(1)
                        Meter_Bar(fraction: Double(s.revenueFils) / Double(maxRevenue))
                        Text("\(s.qty)").font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary).frame(width: 28)
                    }
                }
            }
            HStack(spacing: 10) {
                ForEach([Screen.attendance, .performance, .drawer].filter { access.can($0) }, id: \.self) { s in
                    Button { nav.open(s) } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            Image(systemName: s.info.icon).foregroundStyle(Car_Colors.teal).frame(width: 36, height: 36).background(Car_Colors.tealLight, in: Circle())
                            Text(s.title).font(Car_Font.label).foregroundStyle(Car_Colors.navyInk).lineLimit(2).multilineTextAlignment(.leading)
                        }
                        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: 18))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .task(id: "\(range)-\(branchId ?? "")") { await load() }
        .task { branches = await loadBranches(app.api) }
    }

    private func load() async {
        let r = await apiCall { try await app.api.ownerDashboard(range: range, branchId: branchId) }
        if let v = r.value { data = v }
        error = r.error
    }

    private func weekday(_ day: String) -> String {
        guard let date = Date_Format.dayFormatter.date(from: day) else { return day }
        let f = DateFormatter()
        f.locale = Language_State.shared.language.locale
        f.timeZone = Date_Format.kuwait
        f.dateFormat = "EEE"
        return f.string(from: date)
    }
}

/* ===================================================================== 18 performance */

struct Performance_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var range = 6
    @State private var data: PerformanceReport?
    @State private var error: UiError?

    var body: some View {
        let workers = data?.workers ?? []
        let best = max(1, workers.map(\.serviceRevenueFils).max() ?? 1)
        Car_Page(title: Screen.performance.title, subtitle: data.map { "\($0.from) → \($0.to)" }, onBack: { nav.back() }) {
            Segmented_Tabs(options: [(6, l("Week", "أسبوع")), (29, l("Month", "شهر")), (89, l("Quarter", "ربع سنة"))], selection: $range)
            if let error { Error_Note(text: error.text) }
            if data != nil && workers.isEmpty {
                Glass_Card { Text(l("No team members in your branches.", "لا يوجد موظفون في فروعك.")).foregroundStyle(Car_Colors.textSecondary) }
            }
            ForEach(workers) { w in
                Glass_Card(padding: 14) {
                    HStack(spacing: 12) {
                        Avatar_View(name: w.name)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(w.name).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                            Text("\(w.servicesDone) \(l("services", "خدمة")) · \(w.daysPresent) \(l("days", "يوم"))" + (w.lateDays > 0 ? " · \(w.lateDays) \(l("late", "تأخير"))" : ""))
                                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                        }
                        Spacer()
                        Text(money(w.serviceRevenueFils)).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                    }
                    HStack {
                        Text(w.averageServiceMinutes.map { "\($0) \(l("min/job", "د/عمل"))" } ?? "—").font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary).frame(width: 80, alignment: .leading)
                        Meter_Bar(fraction: Double(w.serviceRevenueFils) / Double(best))
                    }
                }
            }
        }
        .task(id: range) {
            let r = await apiCall { try await app.api.performance(from: stationDay(offsetDays: -range), to: stationDay()) }
            if let v = r.value { data = v }
            error = r.error
        }
    }
}

/* ===================================================================== 23 finance */

struct Finance_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let isRoot: Bool
    @State private var data: FinanceDashboard?
    @State private var error: UiError?

    var body: some View {
        let d = data
        let today = stationDay()
        Car_Page(title: Screen.finance.title, subtitle: Date_Format.monthName(String(today.prefix(7)), arabic: Language_State.shared.isArabic),
                 onBack: isRoot ? nil : { nav.back() }) {
            if isRoot { Subscription_Banner() }
            if let error { Error_Note(text: error.text) }
            Navy_Card {
                Text(l("Revenue after refunds", "الإيراد بعد المرتجعات")).font(Car_Font.label).foregroundStyle(Car_Colors.tealGlow)
                Text(money(d?.netAfterRefundsFils ?? 0)).font(.system(size: 32, weight: .heavy))
                HStack {
                    mini(l("Cash", "نقدي"), money(d?.byMethod.cashFils ?? 0))
                    mini(l("KNET & card", "كي نت وبطاقة"), money((d?.byMethod.knetFils ?? 0) + (d?.byMethod.cardFils ?? 0)))
                }
            }
            HStack(spacing: 12) {
                let gross = max(1, d?.grossFils ?? 0)
                Stat_Tile(label: l("Paid by KNET", "مدفوع بـ كي نت"), value: "\((d?.byMethod.knetFils ?? 0) * 100 / gross)%", systemImage: "creditcard")
                Stat_Tile(label: l("Refunds", "مرتجعات"), value: money(d?.refundsFils ?? 0), systemImage: "arrow.uturn.backward", tint: Car_Colors.orange)
            }
            if let d, d.byBranch.count > 1 {
                Glass_Card {
                    Text(l("By branch", "حسب الفرع")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                    ForEach(d.byBranch, id: \.branchId) { b in Key_Value(key: b.branch, value: money(b.revenueFils)) }
                }
            }
            if let d, d.taxFils > 0 {
                Glass_Card {
                    Key_Value(key: l("Sales before tax", "المبيعات قبل الضريبة"), value: money(d.netSalesFils))
                    Key_Value(key: l("Tax collected", "الضريبة المحصلة"), value: money(d.taxFils))
                }
            }
            Glass_Card {
                Text(l("Cash drawer this month", "الخزينة هذا الشهر")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                Key_Value(key: l("Closes", "إغلاقات"), value: "\(d?.drawer.closes ?? 0)")
                Key_Value(key: l("Short", "عجز"), value: money(abs(d?.drawer.shortFils ?? 0)))
                Key_Value(key: l("Over", "زيادة"), value: money(d?.drawer.overFils ?? 0))
            }
            Glass_Card(padding: 10) {
                if access.can(.payments) {
                    Car_Row(title: Screen.payments.title, subtitle: l("\(d?.receipts ?? 0) receipts · \(d?.refunds ?? 0) refunds", "\(d?.receipts ?? 0) فاتورة · \(d?.refunds ?? 0) مرتجع"), systemImage: "creditcard") { nav.open(.payments) }
                }
                if access.can(.drawer) {
                    Car_Row(title: Screen.drawer.title, subtitle: l("Count and close today's cash", "عدّ وإغلاق نقد اليوم"), systemImage: "tray.full") { nav.open(.drawer) }
                }
                if access.can(.excel) {
                    Car_Row(title: l("Export for accountant", "تصدير للمحاسب"), subtitle: "Excel · PDF", systemImage: "tablecells") { nav.open(.excel) }
                }
            }
        }
        .task {
            let r = await apiCall { try await app.api.financeDashboard(from: stationDay(firstOfMonth: true), to: stationDay()) }
            if let v = r.value { data = v }
            error = r.error
        }
    }

    private func mini(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(Car_Font.label).foregroundStyle(.white.opacity(0.6))
            Text(value).font(Car_Font.bodyBold)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/* ===================================================================== 24 payments & corrections */

struct Payments_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var kind = "all"
    @State private var items: [Movement] = []
    @State private var cursor: String?
    @State private var error: UiError?

    var body: some View {
        Car_Page(title: Screen.payments.title, onBack: { nav.back() }) {
            Pill_Tabs(options: [("all", l("All", "الكل")), ("cash", l("Cash", "نقدي")), ("knet", l("KNET", "كي نت")), ("card", l("Card", "بطاقة")), ("refunds", l("Refunds", "مرتجعات"))], selection: $kind)
            if let error { Error_Note(text: error.text) }
            ForEach(items, id: \.rowId) { m in
                let refund = m.kind == "refund"
                Glass_Card(padding: 10) {
                    HStack {
                        Car_Row(title: refund ? (m.refundNumber ?? m.receipt) : m.receipt,
                                subtitle: [m.plateKey.isEmpty ? nil : m.plateKey, Date_Format.hhmm(m.at), m.by, m.reason].compactMap { $0 }.joined(separator: " · "),
                                systemImage: refund ? "arrow.uturn.backward" : (m.method == "cash" ? "banknote" : "creditcard"),
                                tint: refund ? Car_Colors.orange : Car_Colors.teal)
                        VStack(alignment: .trailing, spacing: 2) {
                            Text((refund ? "-" : "") + money(m.amountFils)).font(Car_Font.bodyBold).foregroundStyle(refund ? Car_Colors.orange : Car_Colors.navy)
                            Text(paymentMethodName(m.method)).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                        }
                    }
                }
            }
            if let c = cursor {
                Car_Button(title: l("Show more", "عرض المزيد")) {
                    Task {
                        let r = await apiCall { try await app.api.movements(kind: kind, cursor: c) }
                        if let page = r.value { items += page.items; cursor = page.nextCursor }
                        error = r.error
                    }
                }
            }
            if items.isEmpty && error == nil {
                Glass_Card { Text(l("Nothing here yet.", "لا يوجد شيء بعد.")).foregroundStyle(Car_Colors.textSecondary) }
            }
        }
        .task(id: kind) {
            items = []; cursor = nil
            let r = await apiCall { try await app.api.movements(kind: kind) }
            if let page = r.value { items = page.items; cursor = page.nextCursor }
            error = r.error
        }
    }
}

private extension Movement { var rowId: String { kind + id } }

/* ===================================================================== S11 cash drawer */

struct Cash_Drawer_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var branches: [Branch] = []
    @State private var branchId: String?
    @State private var drawer: CashDrawer?
    @State private var error: UiError?
    @State private var counted = ""
    @State private var opening = ""
    @State private var left = ""
    @State private var note = ""
    @State private var busy = false
    /// One per close attempt: a retry never closes twice.
    @State private var closeKey = UUID().uuidString.lowercased()

    var body: some View {
        let d = drawer
        let open = d?.status == "open"
        let openingFils = d?.previousLeftFils ?? Money.parseKwd(opening) ?? 0
        let expected = open ? openingFils + (d?.cashSalesFils ?? 0) - (d?.cashRefundsFils ?? 0) : (d?.expectedFils ?? 0)
        let countedFils = Money.parseKwd(counted)
        let diff: Int? = open ? countedFils.map { $0 - expected } : d?.differenceFils
        let needsNote = open && diff != nil && abs(diff!) > (d?.noteAboveFils ?? 1000) && note.trimmingCharacters(in: .whitespaces).isEmpty
        let branchName = branches.first { $0.id == branchId }?.name
        Car_Page(title: Screen.drawer.title, subtitle: [d?.date, branchName].compactMap { $0 }.joined(separator: " · "), onBack: { nav.back() }) {
            if branches.count > 1 {
                Car_Picker(label: l("Branch", "الفرع"), selection: $branchId, options: branches.map { (Optional($0.id), $0.name) })
            }
            if let error { Error_Note(text: error.text) }
            Glass_Card {
                if d?.status == "closed" { Status_Pill(text: l("Closed", "مغلقة") + (d?.closedBy.map { " · \($0)" } ?? ""), color: Car_Colors.teal) }
                Key_Value(key: l("Opening float", "رصيد الافتتاح"), value: money(open ? openingFils : (d?.openingFloatFils ?? 0)))
                Key_Value(key: l("Cash sales", "مبيعات نقدية"), value: money(d?.cashSalesFils ?? 0))
                Key_Value(key: l("Cash refunds", "مرتجعات نقدية"), value: "-" + money(d?.cashRefundsFils ?? 0))
                Divider()
                Key_Value(key: l("Expected in drawer", "المتوقع في الخزينة"), value: money(expected), strong: true)
                Key_Value(key: l("KNET · card (not in drawer)", "كي نت · بطاقة (خارج الخزينة)"), value: money((d?.knetFils ?? 0) + (d?.cardFils ?? 0)))
                Key_Value(key: l("Receipts", "الفواتير"), value: "\(d?.receipts ?? 0)")
            }
            if open && d?.previousLeftFils == nil {
                Soft_Field(label: l("Opening float (first close)", "رصيد الافتتاح (أول إغلاق)"), text: $opening, placeholder: "0.000", keyboard: .decimalPad)
            }
            if open { Soft_Field(label: l("Counted cash", "النقد المعدود"), text: $counted, placeholder: "0.000", keyboard: .decimalPad) }
            if let d, d.status == "closed" {
                Glass_Card {
                    Key_Value(key: l("Counted cash", "النقد المعدود"), value: money(d.countedFils ?? 0), strong: true)
                    Key_Value(key: l("Left in drawer", "المتروك في الخزينة"), value: money(d.leftFils ?? 0))
                }
            }
            Glass_Card(padding: 14) {
                HStack {
                    Text(l("Difference", "الفرق")).foregroundStyle(Car_Colors.textSecondary)
                    Spacer()
                    Text(diff.map { ($0 > 0 ? "+" : $0 < 0 ? "-" : "") + money(abs($0)) } ?? "—").font(Car_Font.headline)
                        .foregroundStyle(diff == nil || diff == 0 ? Car_Colors.teal : (diff! < 0 ? Car_Colors.orange : Car_Colors.amber))
                }
                Text(l("A note is required for differences over 1 KWD.", "يلزم كتابة ملاحظة للفروق أكبر من ١ د.ك.")).font(Car_Font.small)
                    .foregroundStyle(needsNote ? Car_Colors.orange : Car_Colors.textSecondary)
            }
            if open {
                Soft_Field(label: l("Left in drawer for tomorrow", "المتروك في الخزينة للغد"), text: $left, placeholder: "0.000", keyboard: .decimalPad)
                Soft_Field(label: l("Note", "ملاحظة"), text: $note, placeholder: l("e.g. change given to customer", "مثال: فكة للعميل"), axis: .vertical)
            }
            if let d, d.status == "closed", let n = d.note, !n.isEmpty { Glass_Card { Text(n).foregroundStyle(Car_Colors.navyInk) } }
        } bottom: {
            if open {
                Floating_Action_Bar {
                    Car_Button(title: busy ? l("Closing…", "جارٍ الإغلاق…") : l("Close the drawer", "إغلاق الخزينة"), systemImage: "lock", busy: busy,
                               enabled: countedFils != nil && !needsNote) {
                        guard let b = branchId, let c = countedFils else { return }
                        Task {
                            busy = true
                            let n = note.trimmingCharacters(in: .whitespaces)
                            let body = DrawerCloseRequest(branchId: b, countedFils: c, leftFils: Money.parseKwd(left),
                                                          openingFloatFils: d?.previousLeftFils == nil ? openingFils : nil, note: n.isEmpty ? nil : n)
                            let r = await apiCall { try await app.api.closeDrawer(body, idempotencyKey: closeKey) }
                            if let v = r.value { drawer = v }
                            error = r.error
                            busy = false
                        }
                    }
                }
            }
        }
        .task {
            branches = await loadBranches(app.api)
            if branchId == nil { branchId = branches.first?.id }
        }
        .task(id: branchId) {
            guard let b = branchId else { return }
            closeKey = UUID().uuidString.lowercased()
            let r = await apiCall { try await app.api.cashDrawer(branchId: b) }
            if let v = r.value { drawer = v }
            error = r.error
        }
    }
}
