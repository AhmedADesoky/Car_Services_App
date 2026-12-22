import SwiftUI

/* Shared order helpers */

enum Car_Parts {
    static let outcomes = ["repaired", "replaced", "checked", "attention"]

    static func name(_ id: String) -> String {
        switch id {
        case "fb": return l("Front bumper", "الصدام الأمامي")
        case "hood": return l("Hood", "الكبوت")
        case "eng": return l("Engine", "المحرك")
        case "roof": return l("Roof / cabin", "السقف / المقصورة")
        case "dfl": return l("Front-left door", "الباب الأمامي الأيسر")
        case "drl": return l("Rear-left door", "الباب الخلفي الأيسر")
        case "dfr": return l("Front-right door", "الباب الأمامي الأيمن")
        case "drr": return l("Rear-right door", "الباب الخلفي الأيمن")
        case "trunk": return l("Trunk", "الشنطة")
        case "rb": return l("Rear bumper", "الصدام الخلفي")
        case "wfl": return l("Front-left wheel", "العجلة الأمامية اليسرى")
        case "wfr": return l("Front-right wheel", "العجلة الأمامية اليمنى")
        case "wrl": return l("Rear-left wheel", "العجلة الخلفية اليسرى")
        case "wrr": return l("Rear-right wheel", "العجلة الخلفية اليمنى")
        default: return id
        }
    }

    static func outcome(_ o: String) -> String {
        switch o {
        case "repaired": return l("Repaired", "تم الإصلاح")
        case "replaced": return l("Replaced", "تم الاستبدال")
        case "checked": return l("Checked", "تم الفحص")
        default: return l("Follow-up", "متابعة")
        }
    }
}

func money(_ fils: Int) -> String { Money.kwd(fils, arabic: Language_State.shared.isArabic) }

func paymentMethodName(_ m: String) -> String {
    switch m {
    case "cash": return l("Cash", "نقدي")
    case "knet": return l("KNET", "كي نت")
    default: return l("Card", "بطاقة")
    }
}

extension ServiceItem { var label: String { l(nameEn, nameAr ?? nameEn) } }

/// Ticks every second while visible.
struct Ticking<Content: View>: View {
    @ViewBuilder var content: (Date) -> Content
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in content(context.date) }
    }
}

/* ===================================================================== Orders tab */

struct Orders_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Orders_View_Model?

    var body: some View {
        let s = vm
        let counts = s?.counts ?? [:]
        let active = (counts["open"] ?? 0) + (counts["in_progress"] ?? 0) + (counts["ready"] ?? 0)
        Car_Page(title: l("Orders", "الطلبات"), subtitle: l("\(active) active", "\(active) نشطة"),
                 actions: [Page_Action(systemImage: "doc.viewfinder", label: l("Scan", "مسح")) { nav.open(.scan) }]) {
            if let s {
                Pill_Tabs(options: [("active", l("Active", "النشطة")),
                                    ("in_progress", l("In progress \(counts["in_progress"] ?? 0)", "قيد التنفيذ \(counts["in_progress"] ?? 0)")),
                                    ("ready", l("Ready \(counts["ready"] ?? 0)", "جاهز \(counts["ready"] ?? 0)")),
                                    ("open", l("Waiting \(counts["open"] ?? 0)", "انتظار \(counts["open"] ?? 0)")),
                                    ("today", l("Today", "اليوم"))],
                          selection: Binding(get: { s.filter }, set: { s.setFilter($0) }))
                if let e = s.error { Error_Note(text: e.text) { Task { await s.load() } } }
                if s.loading { Loading_View() }
                if !s.loading && s.items.isEmpty && s.error == nil {
                    Empty_Hint(systemImage: "list.bullet.rectangle", title: l("No orders here. Scan a car to open one.", "لا توجد طلبات. امسح سيارة لفتح طلب."))
                }
                Ticking { now in
                    VStack(spacing: 12) {
                        ForEach(s.items) { o in
                            Order_Card(order: o, tick: Int(now.timeIntervalSince(s.loadedAt))) { nav.openOrder(o.id, .inProgress) }
                        }
                    }
                }
            }
        }
        .task {
            if vm == nil { vm = Orders_View_Model(api: app.api) }
            await vm?.run()
        }
    }
}

struct Order_Card: View {
    let order: OrderSummary
    let tick: Int
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            Glass_Card {
                HStack(spacing: 12) {
                    Kuwait_Plate(plateKey: order.vehicle.plateKey)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(order.number) · \(order.vehicle.title)").font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk).lineLimit(1)
                        let line = order.services.joined(separator: " · ")
                        Text(line.isEmpty ? (order.customer?.name ?? "—") : line).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                HStack(spacing: 8) {
                    Status_Pill(text: Order_Status.label(order.status), color: Order_Status.color(order.status))
                    if order.status == "in_progress" {
                        Label(Date_Format.clock(order.elapsedSeconds + tick), systemImage: "timer").font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                    }
                    if order.progress.total > 0 {
                        Text("\(order.progress.done)/\(order.progress.total)").font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                    }
                    Spacer()
                    Text(money(order.totalFils)).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                }
            }
        }
        .buttonStyle(.plain)
    }
}

/// Worker home: my active jobs, or the whole branch.
struct Home_Orders: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var mine = true
    @State private var mineVm: Orders_View_Model?
    @State private var allVm: Orders_View_Model?

    var body: some View {
        let s = mine ? mineVm : allVm
        VStack(alignment: .leading, spacing: 10) {
            Section_Title(text: l("Active orders", "الطلبات النشطة"))
            Segmented_Tabs(options: [(true, l("Mine", "طلباتي")), (false, l("All branch", "كل الفرع"))], selection: $mine)
            if let s {
                if let e = s.error { Error_Note(text: e.text) }
                if !s.loading && s.items.isEmpty && s.error == nil {
                    Empty_Hint(systemImage: "car", title: l("No active orders. Tap Scan to start one.", "لا توجد طلبات نشطة. اضغط مسح للبدء."))
                }
                Ticking { now in
                    VStack(spacing: 12) {
                        ForEach(Array(s.items.prefix(5))) { o in
                            Order_Card(order: o, tick: Int(now.timeIntervalSince(s.loadedAt))) { nav.openOrder(o.id, .inProgress) }
                        }
                    }
                }
            }
        }
        .task(id: mine) {
            if mine {
                if mineVm == nil { mineVm = Orders_View_Model(api: app.api, mine: true) }
                await mineVm?.run()
            } else {
                if allVm == nil { allVm = Orders_View_Model(api: app.api, mine: false) }
                await allVm?.run()
            }
        }
    }
}

/* ===================================================================== 11 open an order */

struct New_Order_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let dest: Dest
    @State private var vm: New_Order_View_Model?

    var body: some View {
        if let vehicleId = dest.vehicleId {
            content(vehicleId)
        } else {
            Car_Page(title: Screen.repairs.title, onBack: { nav.back() }) {
                Empty_Hint(systemImage: "car", title: l("No car selected.", "لم يتم اختيار سيارة."))
            }
        }
    }

    @ViewBuilder private func content(_ vehicleId: String) -> some View {
        let v = vm?.vehicle
        Car_Page(title: Screen.repairs.title, subtitle: v.map { "\($0.plateCode) / \($0.plateNumber) · \($0.title)" }, onBack: { nav.back() }) {
            if let vm { New_Order_Form(vm: vm) } else { Loading_View() }
        } bottom: {
            if let vm {
                Floating_Action_Bar {
                    if let existing = vm.existingOrderId {
                        Car_Button(title: l("Open the current order", "افتح الطلب الحالي"), systemImage: "timer") { nav.openOrder(existing, .inProgress, replace: true) }
                    } else {
                        HStack {
                            Text("\(vm.picked.count) \(l("services", "خدمات"))").font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
                            Spacer()
                            Text(money(vm.totalFils)).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                        }
                        Car_Button(title: vm.busy ? l("Opening…", "جارٍ الفتح…") : l("Open the order", "افتح الطلب"), systemImage: "timer",
                                   busy: vm.busy, enabled: vm.vehicle != nil) { Task { await vm.create() } }
                    }
                }
            }
        }
        .task {
            if vm == nil {
                let model = New_Order_View_Model(api: app.api, vehicleId: vehicleId, plateScanId: dest.scanId)
                vm = model
                await model.load()
            }
        }
        .onChange(of: vm?.created?.id) { _, id in if let id { nav.openOrder(id, .inProgress, replace: true) } }
    }
}

private struct New_Order_Form: View {
    @Bindable var vm: New_Order_View_Model

    var body: some View {
        if let e = vm.error { Error_Note(text: e.text) }
        Soft_Field(label: l("What's the problem?", "ما المشكلة؟"), text: $vm.problem, placeholder: l("Noise when braking…", "صوت عند الفرملة…"), axis: .vertical)
        Soft_Field(label: l("Mileage (km)", "العداد (كم)"), text: $vm.mileage, keyboard: .numberPad)
        if !vm.assignees.isEmpty {
            Car_Picker(label: l("Assign to", "إسناد إلى"),
                       selection: Binding(get: { vm.assignee?.id ?? "" }, set: { id in vm.assignee = vm.assignees.first { $0.id == id } }),
                       options: vm.assignees.map { a in
                           (a.id, (a.isMe ? l("\(a.name) (me)", "\(a.name) (أنا)") : a.name) + " · " + l("\(a.openJobs) open jobs", "\(a.openJobs) أعمال مفتوحة"))
                       })
        }
        Section_Title(text: l("Services", "الخدمات"))
        Soft_Field(label: "", text: $vm.query, placeholder: l("Search services", "ابحث في الخدمات"))
        if !vm.loading && vm.services.isEmpty {
            Empty_Hint(systemImage: "list.bullet.rectangle", title: l("No services with a price yet. The owner adds them in Services & prices.", "لا توجد خدمات بأسعار بعد. يضيفها المالك في الخدمات والأسعار."))
        }
        ForEach(vm.filteredServices) { svc in
            Service_Pick(service: svc, on: vm.picked.contains(svc.id)) { vm.toggle(svc.id) }
        }
    }
}

private struct Service_Pick: View {
    let service: ServiceItem
    let on: Bool
    let toggle: () -> Void
    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 12) {
                ZStack {
                    Circle().stroke(on ? Car_Colors.teal : Car_Colors.outline, lineWidth: 1.5)
                    if on { Circle().fill(Car_Colors.teal); Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(.white) }
                }
                .frame(width: 24, height: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(service.label).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                    Text("~\(service.durationMin) \(l("min", "د"))").font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                }
                Spacer()
                Text(service.priceFils.map { money($0) } ?? "—").font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
            }
            .padding(14)
            .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(on ? Car_Colors.teal.opacity(0.6) : Car_Colors.navy.opacity(0.07), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .animation(Car_Shape.fade, value: on)
    }
}

/* ===================================================================== 12 order in progress */

struct Order_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let dest: Dest
    @State private var vm: Order_View_Model?
    @State private var cancelling = false
    @State private var reason = ""

    var body: some View {
        let o = vm?.order
        Car_Page(title: o.map { "\(l("Order", "طلب")) \($0.number)" } ?? l("Order", "طلب"), subtitle: o.map { Order_Status.label($0.status) }, onBack: { nav.back() }) {
            if let vm {
                if let e = vm.error { Error_Note(text: e.text) }
                if vm.loading && o == nil { Loading_View() }
                if let o {
                    if o.carOutAt == nil && o.status != "cancelled" {
                        Glass_Card {
                            Car_Row(title: dest.scanId != nil ? l("This car was scanned again", "تم مسح هذه السيارة مرة أخرى") : l("Car leaving?", "السيارة ستغادر؟"),
                                    subtitle: l("Record the time the car leaves the station", "سجّل وقت خروج السيارة من المحطة"),
                                    systemImage: "car.side", showsChevron: false)
                            Car_Button(title: l("Car out now", "خروج السيارة الآن"), systemImage: "arrow.right.circle", busy: vm.busy == "order",
                                       enabled: vm.busy == nil) { Task { await vm.carOut(scanId: dest.scanId) } }
                        }
                    }
                    details(vm, o)
                    Car_Times_Card(order: o)
                }
            } else if dest.orderId == nil {
                Empty_Hint(systemImage: "timer", title: l("No order selected.", "لم يتم اختيار طلب."))
            }
        } bottom: {
            if let vm, let o {
                Floating_Action_Bar {
                    switch o.status {
                    case "open":
                        Car_Button(title: l("Start the order", "ابدأ الطلب"), systemImage: "play.fill", busy: vm.busy == "order",
                                   enabled: vm.busy == nil && o.items.contains { $0.status != "removed" }) { Task { await vm.start() } }
                    case "in_progress":
                        Car_Button(title: l("Ready for checkout", "جاهز للدفع"), systemImage: "list.bullet.rectangle", busy: vm.busy == "order",
                                   enabled: vm.busy == nil && o.canMarkReady) { Task { await vm.ready() } }
                    case "ready":
                        Car_Button(title: l("Go to checkout", "اذهب للدفع"), systemImage: "list.bullet.rectangle") { nav.openOrder(o.id, .checkout) }
                        Ghost_Button(title: l("Add more work", "إضافة عمل آخر")) { Task { await vm.reopen() } }
                    case "closed":
                        Car_Button(title: l("View receipt", "عرض الإيصال"), systemImage: "doc.text") { nav.openOrder(o.id, .paid) }
                    default:
                        EmptyView()
                    }
                }
            }
        }
        .task {
            guard let id = dest.orderId else { return }
            if vm == nil { vm = Order_View_Model(api: app.api, queue: app.offline, orderId: id) }
            await vm?.run()
        }
    }

    @ViewBuilder private func details(_ vm: Order_View_Model, _ o: OrderDetail) -> some View {
        Ticking { now in
            let tick = Int(now.timeIntervalSince(vm.loadedAt))
            VStack(alignment: .leading, spacing: 14) {
                Navy_Card {
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            let running = o.status == "in_progress"
                            Text(running ? l("Timer running", "المؤقت يعمل") : Order_Status.label(o.status)).font(Car_Font.label).foregroundStyle(Car_Colors.tealGlow)
                            Text(Date_Format.clock(o.elapsedSeconds + (running ? tick : 0))).font(.system(size: 44, weight: .heavy, design: .rounded)).monospacedDigit()
                            Text([o.vehicle.title, o.customer?.name].compactMap { $0 }.joined(separator: " · ")).font(Car_Font.small).foregroundStyle(.white.opacity(0.6))
                        }
                        Spacer()
                        Kuwait_Plate(plateKey: o.vehicle.plateKey)
                    }
                    if let p = o.problem, !p.isEmpty { Text("“\(p)”").font(Car_Font.small).foregroundStyle(.white.opacity(0.8)) }
                }
                let editable = o.status == "open" || o.status == "in_progress"
                Section_Title(text: l("Jobs · \(o.progress.done)/\(o.progress.total)", "الأعمال · \(o.progress.done)/\(o.progress.total)"),
                              trailing: editable ? l("+ Add", "+ إضافة") : nil, onTrailing: { Task { await vm.openAdd(!vm.adding) } })
                if vm.adding {
                    let present = Set(o.items.filter { $0.status != "removed" && $0.kind != "stay_time" }.map(\.serviceId))
                    ForEach(vm.services.filter { !present.contains($0.id) }) { svc in
                        Glass_Card(padding: 8) {
                            Car_Row(title: svc.label, subtitle: svc.priceFils.map { money($0) }, systemImage: "plus") { Task { await vm.addService(svc.id) } }
                        }
                    }
                }
                ForEach(o.items.filter { $0.status != "removed" && $0.kind != "stay_time" }) { item in
                    Job_Card(vm: vm, item: item, orderStatus: o.status, tick: tick)
                }
                Order_Files(orderId: o.id, editable: ["open", "in_progress", "ready"].contains(o.status))
                Glass_Card {
                    Key_Value(key: l("Subtotal", "المجموع"), value: money(o.subtotalFils))
                    if o.taxFils > 0 { Key_Value(key: l("Tax", "الضريبة"), value: money(o.taxFils)) }
                    Divider()
                    Key_Value(key: l("Total", "الإجمالي"), value: money(o.totalFils), strong: true)
                }
                if o.permissions.cancel && ["open", "in_progress", "ready"].contains(o.status) {
                    if !cancelling {
                        Ghost_Button(title: l("Cancel the order", "إلغاء الطلب"), systemImage: "nosign", color: Car_Colors.orange) { cancelling = true }
                    } else {
                        Glass_Card {
                            Soft_Field(label: l("Why is it cancelled?", "سبب الإلغاء؟"), text: $reason)
                            HStack(spacing: 10) {
                                Ghost_Button(title: l("Keep it", "إبقاء")) { cancelling = false }
                                Car_Button(title: l("Cancel order", "إلغاء الطلب"), enabled: reason.trimmingCharacters(in: .whitespaces).count >= 3, color: Car_Colors.orange) {
                                    let r = reason.trimmingCharacters(in: .whitespaces)
                                    cancelling = false
                                    Task { await vm.cancel(reason: r) }
                                }
                            }
                        }
                    }
                }
                if o.status == "cancelled" {
                    Glass_Card { Car_Row(title: l("Cancelled", "ملغي"), subtitle: o.cancelReason, systemImage: "nosign") }
                }
            }
        }
    }
}

private struct Job_Card: View {
    let vm: Order_View_Model
    let item: OrderItem
    let orderStatus: String
    let tick: Int

    var body: some View {
        let active = orderStatus == "open" || orderStatus == "in_progress"
        let busy = vm.busy == item.id
        let state: (String, Color) = {
            if item.status == "done" { return (l("Done", "منجز"), Car_Colors.teal) }
            if item.status == "skipped" { return (l("Skipped", "تم التخطي"), Car_Colors.outline) }
            if item.status == "working" { return (l("Working", "جارٍ"), Car_Colors.amber) }
            if item.paused { return (l("Paused", "متوقف"), Car_Colors.orange) }
            return (l("Not started", "لم يبدأ"), Car_Colors.outline)
        }()
        Glass_Card(padding: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(l(item.nameEn, item.nameAr ?? item.nameEn)).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                    let worked = (item.workedSeconds > 0 || item.running) ? Date_Format.clock(item.workedSeconds + (item.running ? tick : 0)) : nil
                    Text([item.assignee?.name, worked, money(item.lineTotalFils)].compactMap { $0 }.joined(separator: " · "))
                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                }
                Spacer()
                Status_Pill(text: state.0, color: state.1)
            }
            if !item.outcomes.isEmpty {
                Text(item.outcomes.map { "\(Car_Parts.name($0.part)): \(Car_Parts.outcome($0.outcome))" }.joined(separator: " · "))
                    .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
            }
            if item.status == "skipped", let note = item.note { Text(note).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary) }
            if active && (item.status == "pending" || item.status == "working") {
                HStack(spacing: 8) {
                    if item.status == "working" {
                        Ghost_Button(title: l("Pause", "إيقاف"), systemImage: "pause.fill") { Task { await vm.pauseItem(item.id) } }
                    } else {
                        Ghost_Button(title: item.paused ? l("Resume", "استئناف") : l("Start", "ابدأ"), systemImage: "play.fill") { Task { await vm.startItem(item.id) } }
                    }
                    Car_Button(title: l("Done", "تم"), systemImage: "checkmark.circle", enabled: !busy) {
                        vm.doneFor = vm.doneFor == item.id ? nil : item.id
                    }
                }
                if vm.doneFor == item.id { Done_Panel(vm: vm, item: item, busy: busy) }
            }
        }
    }
}

/// "What was done": one outcome per car part of the service (feeds the car map and next visit's follow-ups).
private struct Done_Panel: View {
    let vm: Order_View_Model
    let item: OrderItem
    let busy: Bool
    @State private var chosen: [String: String] = [:]
    @State private var note = ""
    @State private var skipping = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            ForEach(item.partIds, id: \.self) { part in
                Text(Car_Parts.name(part)).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                Segmented_Tabs(options: Car_Parts.outcomes.map { ($0, Car_Parts.outcome($0)) },
                               selection: Binding(get: { chosen[part] ?? "repaired" }, set: { chosen[part] = $0 }))
            }
            Soft_Field(label: l("Note (e.g. rear pads at 30%)", "ملاحظة (مثل: الفحمات الخلفية ٣٠٪)"), text: $note, axis: .vertical)
            let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
            if !skipping {
                Car_Button(title: l("Save as done", "حفظ كمنجز"), systemImage: "checkmark", enabled: !busy) {
                    let outcomes = item.partIds.map { p -> PartOutcome in
                        let o = chosen[p] ?? "repaired"
                        return PartOutcome(part: p, outcome: o, note: (o == "attention" && !trimmed.isEmpty) ? trimmed : nil)
                    }
                    Task { await vm.doneItem(item.id, outcomes: outcomes, note: trimmed.isEmpty ? nil : trimmed) }
                }
                HStack(spacing: 8) {
                    Ghost_Button(title: l("Customer declined", "رفض العميل"), systemImage: "forward.end") { skipping = true }
                    if item.status == "pending" && item.workedSeconds == 0 {
                        Ghost_Button(title: l("Remove", "حذف"), color: Car_Colors.orange) { Task { await vm.removeItem(item.id) } }
                    }
                }
            } else {
                Text(l("The job stays on the order but is not charged.", "يبقى العمل في الطلب لكن بدون تحصيل.")).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                HStack(spacing: 8) {
                    Ghost_Button(title: tr("back")) { skipping = false }
                    Car_Button(title: l("Skip job", "تخطي العمل"), enabled: !busy, color: Car_Colors.orange) {
                        Task { await vm.skipItem(item.id, reason: trimmed.isEmpty ? "Customer declined" : trimmed) }
                    }
                }
            }
        }
        .padding(.top, 8)
    }
}

/* ===================================================================== 13 checkout */

/// One checkout model shared by 13 and 14 (same order) - like Android's shared view-model key.
@MainActor
enum Checkout_Store {
    private static var models: [String: Checkout_View_Model] = [:]
    static func model(api: Api_Client, orderId: String) -> Checkout_View_Model {
        if let m = models[orderId] { return m }
        let m = Checkout_View_Model(api: api, orderId: orderId)
        models[orderId] = m
        return m
    }
    static func forget(_ orderId: String) { models[orderId] = nil }
}

struct Checkout_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let dest: Dest
    @State private var vm: Checkout_View_Model?

    var body: some View {
        let o = vm?.order
        Car_Page(title: Screen.checkout.title, subtitle: o.map { "\($0.number) · \($0.vehicle.plateCode) / \($0.vehicle.plateNumber)" }, onBack: { nav.back() }) {
            if let vm {
                if let e = vm.error { Error_Note(text: e.text) }
                if vm.loading { Loading_View() }
                if let o { bill(vm, o) }
            } else if dest.orderId == nil {
                Empty_Hint(systemImage: "list.bullet.rectangle", title: l("No order selected.", "لم يتم اختيار طلب."))
            }
        } bottom: {
            if let o {
                Floating_Action_Bar {
                    HStack {
                        Text(l("Total", "الإجمالي")).foregroundStyle(Car_Colors.textSecondary)
                        Spacer()
                        Text(money(o.totalFils)).font(.system(size: 26, weight: .heavy)).foregroundStyle(Car_Colors.navy)
                    }
                    Car_Button(title: l("Take payment", "تحصيل المبلغ"), systemImage: "creditcard", enabled: o.status == "ready") { nav.open(.payment) }
                }
            }
        }
        .task {
            guard let id = dest.orderId, vm == nil else { return }
            let m = Checkout_Store.model(api: app.api, orderId: id)
            vm = m
            if m.order == nil { await m.load() }
        }
    }

    @ViewBuilder private func bill(_ vm: Checkout_View_Model, _ o: OrderDetail) -> some View {
        if o.status != "ready" {
            Info_Note(text: l("Mark the order ready first.", "اجعل الطلب جاهزاً أولاً."), systemImage: "exclamationmark.triangle", color: Car_Colors.orange)
        }
        Glass_Card {
            Car_Row(title: l("Bill", "الفاتورة"), subtitle: [o.vehicle.title, o.customer?.name].compactMap { $0 }.joined(separator: " · "), systemImage: "doc.text")
            Divider()
            ForEach(o.items.filter { ["done", "pending", "working"].contains($0.status) }) { it in
                Key_Value(key: l(it.nameEn, it.nameAr ?? it.nameEn) + (it.qty > 1 ? " ×\(it.qty)" : ""), value: money(it.lineTotalFils))
            }
            ForEach(o.items.filter { $0.status == "skipped" }) { it in
                Key_Value(key: "\(l(it.nameEn, it.nameAr ?? it.nameEn)) · \(l("declined", "مرفوض"))", value: money(0))
            }
            Divider()
            Key_Value(key: l("Subtotal", "المجموع"), value: money(o.subtotalFils))
            if o.taxFils > 0 { Key_Value(key: l("Tax", "الضريبة"), value: money(o.taxFils)) }
            Key_Value(key: l("Total", "الإجمالي"), value: money(o.totalFils), strong: true)
        }
        Glass_Card(padding: 10) {
            if vm.whatsappAvailable && access.can("feature.whatsapp_receipts") {
                Toggle_Row(title: l("Send on WhatsApp", "إرسال على واتساب"), subtitle: l("Customer agreed", "وافق العميل"),
                           isOn: Binding(get: { vm.sendWhatsapp }, set: { vm.sendWhatsapp = $0 }))
            } else {
                Car_Row(title: l("No WhatsApp receipt", "لا يوجد إيصال واتساب"), subtitle: l("The customer has no mobile or did not agree", "لا يوجد رقم للعميل أو لم يوافق"), systemImage: "message")
            }
        }
    }
}

/* ===================================================================== 14 payment */

struct Payment_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let dest: Dest
    @State private var vm: Checkout_View_Model?

    var body: some View {
        Car_Page(title: Screen.payment.title, subtitle: vm?.order?.number, onBack: { nav.back() }) {
            if let vm { Payment_Form(vm: vm, canWhatsapp: access.can("feature.whatsapp_receipts")) }
        } bottom: {
            if let vm {
                Floating_Action_Bar {
                    Car_Button(title: vm.busy ? l("Saving…", "جارٍ الحفظ…") : l("Confirm payment", "تأكيد الدفع"), systemImage: "checkmark", busy: vm.busy,
                               enabled: vm.order != nil && vm.payments() != nil && (vm.change() ?? 0) >= 0) { Task { await vm.pay() } }
                        .accessibilityIdentifier("confirm_payment")
                }
            }
        }
        .task {
            guard let id = dest.orderId, vm == nil else { return }
            let m = Checkout_Store.model(api: app.api, orderId: id)
            vm = m
            if m.order == nil { await m.load() }
        }
        .onChange(of: vm?.receipt?.id) { _, rid in
            guard rid != nil, let id = dest.orderId else { return }
            Checkout_Store.forget(id)
            nav.home()
            nav.openOrder(id, .paid)
        }
    }
}

private struct Payment_Form: View {
    @Bindable var vm: Checkout_View_Model
    let canWhatsapp: Bool

    var body: some View {
        let change = vm.change()
        let changeText = change.map { $0 >= 0 ? money($0) : l("not enough", "غير كافٍ") } ?? "—"
        VStack(spacing: 4) {
            Text(l("Amount due", "المبلغ المستحق")).foregroundStyle(Car_Colors.textSecondary)
            Text(money(vm.total)).font(.system(size: 40, weight: .heavy)).foregroundStyle(Car_Colors.navy)
        }
        .frame(maxWidth: .infinity)
        Segmented_Tabs(options: [(0, l("Cash", "نقدي")), (1, l("KNET", "كي نت")), (2, l("Card", "بطاقة")), (3, l("Split", "مقسّم"))], selection: $vm.method)
        Glass_Card {
            switch vm.method {
            case 0:
                Soft_Field(label: l("Cash received (KWD)", "المبلغ المستلم (د.ك)"), text: $vm.tendered, keyboard: .decimalPad, identifier: "tendered")
                HStack {
                    Text(l("Change", "الباقي")).foregroundStyle(Car_Colors.textSecondary)
                    Spacer()
                    Text(changeText).font(Car_Font.headline).foregroundStyle((change ?? 0) < 0 ? Car_Colors.orange : Car_Colors.teal)
                }
            case 1, 2:
                Car_Row(title: vm.method == 1 ? l("Use the KNET terminal", "استخدم جهاز كي نت") : l("Use the card terminal", "استخدم جهاز البطاقات"),
                        subtitle: l("Then type the approval / reference number - never the card number", "ثم اكتب رقم الموافقة / المرجع - وليس رقم البطاقة"), systemImage: "creditcard")
                Soft_Field(label: l("Reference", "المرجع"), text: $vm.reference, placeholder: "e.g. 512345", keyboard: .asciiCapable, identifier: "reference")
            default:
                Soft_Field(label: l("Cash part (KWD)", "الجزء النقدي (د.ك)"), text: $vm.splitCash, keyboard: .decimalPad)
                Soft_Field(label: l("Cash received (KWD)", "المبلغ المستلم (د.ك)"), text: $vm.tendered, keyboard: .decimalPad)
                Soft_Field(label: l("KNET reference", "مرجع كي نت"), text: $vm.reference, keyboard: .asciiCapable)
                Key_Value(key: l("KNET part", "جزء كي نت"), value: Money.parseKwd(vm.splitCash).map { money(max(0, vm.total - $0)) } ?? "—")
                Key_Value(key: l("Change", "الباقي"), value: changeText)
            }
        }
        if let e = vm.error { Error_Note(text: e.text) }
        if vm.whatsappAvailable && canWhatsapp {
            Glass_Card(padding: 10) {
                Toggle_Row(title: l("WhatsApp receipt", "إيصال واتساب"), subtitle: l("Sent after the payment is saved", "يُرسل بعد حفظ الدفع"), isOn: $vm.sendWhatsapp)
            }
        }
    }
}

/* ===================================================================== 15 paid + receipt */

struct Paid_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.openURL) private var openURL
    let dest: Dest
    @State private var vm: Receipt_View_Model?
    @State private var shown = false

    var body: some View {
        let r = vm?.receipt
        Car_Page(title: Screen.paid.title, subtitle: r?.number, onBack: { nav.back() }) {
            if let vm {
                if let e = vm.error { Error_Note(text: e.text) }
                if vm.loading { Loading_View() }
                if let r { receipt(vm, r) }
            }
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: l("Next car", "السيارة التالية"), systemImage: "car") { nav.home(); nav.open(.scan) }
                if let r {
                    ShareLink(item: Receipt_View_Model.text(r)) {
                        Label(l("Share receipt", "مشاركة الإيصال"), systemImage: "square.and.arrow.up")
                            .font(Car_Font.bodyBold).frame(maxWidth: .infinity, minHeight: 44).foregroundStyle(Car_Colors.navy)
                    }
                }
            }
        }
        .task {
            guard let id = dest.orderId else { return }
            if vm == nil { vm = Receipt_View_Model(api: app.api, orderId: id) }
            shown = true
            await vm?.run()
        }
        .onChange(of: vm?.pdfUrl) { _, url in
            if let url { openURL(url); vm?.pdfUrl = nil }
        }
    }

    @ViewBuilder private func receipt(_ vm: Receipt_View_Model, _ r: Receipt) -> some View {
        let paidWith = r.payments.map { "\(paymentMethodName($0.method)) \(money($0.amountFils))" }.joined(separator: " + ")
        VStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill").font(.system(size: 96)).foregroundStyle(Car_Colors.teal)
                .scaleEffect(shown ? 1 : 0.3).animation(.spring(response: 0.5, dampingFraction: 0.45), value: shown)
            Text(money(r.totalFils)).font(.system(size: 34, weight: .heavy)).foregroundStyle(Car_Colors.navy)
            Text(paidWith + (r.changeFils > 0 ? " · " + l("change \(Money.kwd(r.changeFils))", "الباقي \(Money.kwd(r.changeFils, arabic: true))") : ""))
                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 20)
        Receipt_Card(r: r)
        if !r.refunds.isEmpty {
            Glass_Card {
                Text(l("Refunds", "المرتجعات")).font(Car_Font.bodyBold)
                ForEach(r.refunds, id: \.number) { f in
                    Car_Row(title: "\(f.number) · \(money(f.amountFils))", subtitle: "\(paymentMethodName(f.method)) · \(f.reason)", systemImage: "arrow.uturn.backward")
                }
            }
        }
        if r.permissions.refund && r.refundableFils > 0 { Refund_Card(vm: vm, r: r) }
        Glass_Card(padding: 14) {
            switch r.whatsappStatus {
            case "sent": Car_Row(title: l("Receipt sent on WhatsApp", "تم إرسال الإيصال على واتساب"), subtitle: l("With the PDF link", "مع رابط PDF"), systemImage: "message")
            case "sending": Car_Row(title: l("Sending the WhatsApp receipt…", "جارٍ إرسال إيصال واتساب…"), subtitle: l("Usually within a few seconds", "عادة خلال ثوانٍ"), systemImage: "message")
            case "failed": Car_Row(title: l("WhatsApp receipt not delivered", "لم يصل إيصال واتساب"), subtitle: l("Send again or share the PDF", "أرسل مرة أخرى أو شارك ملف PDF"), systemImage: "message")
            default: Car_Row(title: l("No WhatsApp receipt", "لا يوجد إيصال واتساب"), subtitle: l("Share it instead", "شاركه بدلاً من ذلك"), systemImage: "message")
            }
            Ghost_Button(title: r.pdfReady ? l("Open the PDF", "افتح ملف PDF") : l("Preparing the PDF…", "جارٍ تجهيز ملف PDF…"), systemImage: "doc.richtext") { Task { await vm.openPdf() } }
            if vm.message == "RESENT" { Text(l("Sent again.", "تم الإرسال مرة أخرى.")).foregroundStyle(Car_Colors.teal) }
            if r.whatsappQueued { Ghost_Button(title: l("Send again", "أرسل مرة أخرى")) { Task { await vm.resend() } } }
        }
    }
}

private struct Receipt_Card: View {
    let r: Receipt
    var body: some View {
        Glass_Card {
            Car_Row(title: r.number, subtitle: "\(r.station) · \(r.branch) · \(Date_Format.short(r.issuedAt, arabic: Language_State.shared.isArabic))", systemImage: "doc.text")
            Divider()
            ForEach(r.lines.indices, id: \.self) { i in
                let line = r.lines[i]
                Key_Value(key: l(line.name, line.nameAr ?? line.name) + (line.qty > 1 ? " ×\(line.qty)" : ""), value: money(line.lineFils))
            }
            Divider()
            if r.taxFils > 0 { Key_Value(key: l("Tax", "الضريبة"), value: money(r.taxFils)) }
            Key_Value(key: l("Total", "الإجمالي"), value: money(r.totalFils), strong: true)
            ForEach(r.payments.indices, id: \.self) { i in
                let p = r.payments[i]
                Key_Value(key: paymentMethodName(p.method) + (p.reference.map { " · \($0)" } ?? ""), value: money(p.amountFils))
            }
            Text(l("Numbered without gaps · \(r.orderNumber) · \(r.plateKey)", "ترقيم بدون فجوات · \(r.orderNumber) · \(r.plateKey)"))
                .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
        }
    }
}

private struct Refund_Card: View {
    let vm: Receipt_View_Model
    let r: Receipt
    @State private var open = false
    @State private var amount = ""
    @State private var method = "cash"
    @State private var reason = ""
    @State private var reference = ""

    var body: some View {
        if !open {
            Ghost_Button(title: l("Refund…", "استرجاع…"), systemImage: "arrow.uturn.backward", color: Car_Colors.orange) { open = true }
        } else {
            Glass_Card {
                Section_Title(text: l("Refund · up to \(Money.kwd(r.refundableFils))", "استرجاع · حتى \(Money.kwd(r.refundableFils, arabic: true))"))
                Soft_Field(label: l("Amount (KWD)", "المبلغ (د.ك)"), text: $amount, keyboard: .decimalPad)
                Segmented_Tabs(options: [("cash", l("Cash", "نقدي")), ("knet", l("KNET", "كي نت")), ("card", l("Card", "بطاقة"))], selection: $method)
                if method != "cash" { Soft_Field(label: l("Terminal reference", "مرجع الجهاز"), text: $reference) }
                Soft_Field(label: l("Reason (kept in the audit log)", "السبب (يحفظ في سجل التدقيق)"), text: $reason)
                let fils = Money.parseKwd(amount) ?? 0
                HStack(spacing: 10) {
                    Ghost_Button(title: tr("cancel")) { open = false }
                    Car_Button(title: l("Refund", "استرجاع"),
                               enabled: !vm.busy && reason.trimmingCharacters(in: .whitespaces).count >= 3 && fils >= 1 && fils <= r.refundableFils && (method == "cash" || reference.count >= 3),
                               color: Car_Colors.orange) {
                        let a = amount, m = method, why = reason, ref = reference
                        open = false
                        Task { await vm.refund(amount: a, method: m, reason: why, reference: ref) }
                    }
                }
            }
        }
    }
}
