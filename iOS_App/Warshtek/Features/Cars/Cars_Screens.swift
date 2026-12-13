import SwiftUI

func shortDate(_ iso: String?) -> String { Date_Format.short(iso, arabic: Language_State.shared.isArabic) }

/* ===================================================================== 08 new car */

struct New_Car_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let dest: Dest
    @State private var vm: New_Car_View_Model?

    var body: some View {
        Car_Page(title: Screen.newCar.title, onBack: { nav.back() }) {
            if let vm { New_Car_Form(vm: vm) }
        } bottom: {
            if let vm {
                Floating_Action_Bar {
                    if let existing = vm.existingCustomer {
                        Car_Button(title: l("Add the car to \(existing.name)", "أضف السيارة إلى \(existing.name)"), systemImage: "person", busy: vm.busy) {
                            Task { await vm.save(customerId: existing.id) }
                        }
                        Ghost_Button(title: l("Change the mobile", "غيّر رقم الهاتف")) { vm.dismissExisting() }
                    } else {
                        Car_Button(title: vm.busy ? l("Saving…", "جارٍ الحفظ…") : l("Save & open order", "حفظ وفتح طلب"), busy: vm.busy, enabled: vm.plate != nil) {
                            Task { await vm.save() }
                        }
                        .accessibilityIdentifier("save_car")
                    }
                }
            }
        }
        .onAppear { if vm == nil { vm = New_Car_View_Model(api: app.api, plateKey: dest.plateKey) } }
        .onChange(of: vm?.saved?.id) { _, id in if let id { nav.openVehicle(id, .repairs, replace: true) } }
        .onChange(of: vm?.existingVehicleId) { _, id in if let id { nav.openVehicle(id, .returning, replace: true) } }
    }
}

private struct New_Car_Form: View {
    @Bindable var vm: New_Car_View_Model
    @Environment(\.access) private var access

    var body: some View {
        Kuwait_Plate(plateKey: "\(vm.code.isEmpty ? "–" : vm.code)-\(vm.number.isEmpty ? "–" : vm.number)", large: true).frame(maxWidth: .infinity)
        Plate_Fields(code: $vm.code, number: $vm.number)
        Car_Picker(label: l("Make", "الماركة"), selection: $vm.make,
                   options: [(String?.none, l("Choose", "اختر"))] + New_Car_View_Model.makes.map { (Optional($0), $0) })
        HStack(spacing: 10) {
            Soft_Field(label: l("Model", "الموديل"), text: $vm.model)
            Soft_Field(label: l("Year", "السنة"), text: $vm.year, keyboard: .numberPad).frame(width: 110)
        }
        HStack(spacing: 10) {
            Soft_Field(label: l("Colour", "اللون"), text: $vm.color)
            Soft_Field(label: l("Mileage (km)", "العداد (كم)"), text: $vm.mileage, keyboard: .numberPad)
        }
        Segmented_Tabs(options: [(0, l("Sedan", "سيدان")), (1, "SUV"), (2, l("Hatch", "هاتشباك")), (3, l("Pickup", "بيك أب"))], selection: $vm.body)
        Section_Title(text: l("Customer", "العميل"))
        Soft_Field(label: l("Name", "الاسم"), text: $vm.name, capitalization: .words)
        Soft_Field(label: l("Mobile", "الهاتف"), text: $vm.phone, placeholder: "+965 xxxx xxxx", keyboard: .phonePad)
        if access.can("feature.whatsapp_receipts") {
            Glass_Card(padding: 10) {
                Toggle_Row(title: l("Send receipts on WhatsApp", "إرسال الإيصالات على واتساب"), subtitle: l("Only if the customer agrees", "فقط بموافقة العميل"), isOn: $vm.whatsapp)
            }
        }
        if let c = vm.existingCustomer {
            Glass_Card {
                Car_Row(title: l("This mobile belongs to \(c.name)", "هذا الرقم يخص \(c.name)"),
                        subtitle: l("\(c.vehicles.count) cars · \(c.stats.visits) visits", "\(c.vehicles.count) سيارات · \(c.stats.visits) زيارة"), systemImage: "person.crop.circle")
            }
        }
        if let e = vm.error { Error_Note(text: e.text) }
    }
}

/* ===================================================================== 09 returning car */

struct Returning_Car_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let dest: Dest
    @State private var vm: Vehicle_View_Model?

    var body: some View {
        Car_Page(title: Screen.returning.title, onBack: { nav.back() }) {
            if let vm, let id = dest.vehicleId { content(vm, id) }
            else if dest.vehicleId == nil { Empty_Hint(systemImage: "car", title: l("No car selected.", "لم يتم اختيار سيارة.")) }
        } bottom: {
            if let id = dest.vehicleId {
                Floating_Action_Bar {
                    Car_Button(title: l("Start new order", "بدء طلب جديد"), systemImage: "plus", enabled: vm?.vehicle != nil) { nav.openVehicle(id, .repairs, replace: true) }
                        .accessibilityIdentifier("start_order")
                }
            }
        }
        .task {
            guard let id = dest.vehicleId else { return }
            if vm == nil { vm = Vehicle_View_Model(api: app.api, vehicleId: id) }
            await vm?.refresh()
        }
    }

    @ViewBuilder private func content(_ vm: Vehicle_View_Model, _ id: String) -> some View {
        if vm.loading && vm.vehicle == nil { Loading_View() }
        if let v = vm.vehicle {
            Navy_Card {
                HStack(spacing: 14) {
                    Kuwait_Plate(plateKey: v.plateKey)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(v.title).font(Car_Font.headline)
                        let line = [v.color, v.mileage.map { "\($0.formatted()) km" }].compactMap { $0 }.joined(separator: " · ")
                        Text(line.isEmpty ? v.plateKey : line).font(Car_Font.small).foregroundStyle(.white.opacity(0.6))
                    }
                }
                if let c = vm.customer {
                    HStack(spacing: 10) {
                        Avatar_View(name: c.name, size: 40)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.name).font(Car_Font.bodyBold)
                            Text(l("\(c.stats.visits) visits · since \(shortDate(c.createdAt))", "\(c.stats.visits) زيارة · منذ \(shortDate(c.createdAt))")).font(Car_Font.label).foregroundStyle(Car_Colors.tealGlow)
                        }
                        Spacer()
                        Button(l("Profile", "الملف")) { nav.openCustomer(c.id, vehicle: v.id) }.font(Car_Font.label).foregroundStyle(.white)
                    }
                    .padding(.top, 8)
                } else {
                    Text(l("No customer linked to this car.", "لا يوجد عميل مرتبط بهذه السيارة.")).font(Car_Font.small).foregroundStyle(.white.opacity(0.7))
                }
            }
        }
        if vm.history.hasPendingFollowUp {
            Glass_Card {
                Car_Row(title: l("Follow-up due", "متابعة مستحقة"), subtitle: vm.history.items.flatMap(\.followUps).first, systemImage: "exclamationmark.triangle", tint: Car_Colors.orange)
            }
        }
        if let e = vm.error { Error_Note(text: e.text) }
        Section_Title(text: l("Last visits", "آخر الزيارات"), trailing: l("Full history", "السجل الكامل"), onTrailing: { nav.openVehicle(id, .history) })
        if !vm.loading && vm.history.items.isEmpty { Empty_Hint(systemImage: "clock.arrow.circlepath", title: l("First visit for this car.", "أول زيارة لهذه السيارة.")) }
        ForEach(Array(vm.history.items.prefix(3))) { visit in
            Glass_Card(padding: 8) {
                let services = visit.services.joined(separator: " · ")
                Car_Row(title: services.isEmpty ? visit.number : services, subtitle: shortDate(visit.openedAt), systemImage: "clock.arrow.circlepath",
                        trailing: money(visit.totalFils)) { nav.openVehicle(id, .history) }
            }
        }
    }
}

/* ===================================================================== 10 history */

struct History_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let dest: Dest
    @State private var vm: Vehicle_View_Model?

    var body: some View {
        let v = vm?.vehicle
        let visits = (vm?.history.items ?? []).filter { $0.status != "cancelled" }
        Car_Page(title: Screen.history.title, subtitle: v.map { "\($0.title) · \($0.plateCode) / \($0.plateNumber)" }, onBack: { nav.back() }) {
            if let vm {
                Glass_Card {
                    HStack {
                        stat("\(visits.count)", l("Visits", "زيارات"))
                        stat(money(visits.reduce(0) { $0 + $1.totalFils }), l("Spent", "إنفاق"))
                        stat(shortDate(visits.first?.openedAt), l("Last visit", "آخر زيارة"))
                    }
                }
                if let e = vm.error { Error_Note(text: e.text) }
                if !vm.loading && vm.history.items.isEmpty {
                    Empty_Hint(systemImage: "clock.arrow.circlepath", title: l("No visits yet. Orders for this car will show here.", "لا توجد زيارات بعد. ستظهر طلبات هذه السيارة هنا."))
                }
                ForEach(vm.history.items) { visit in Visit_Row(visit: visit) }
            }
        }
        .task {
            guard let id = dest.vehicleId else { return }
            if vm == nil { vm = Vehicle_View_Model(api: app.api, vehicleId: id) }
            await vm?.refresh()
        }
    }

    private func stat(_ value: String, _ label: String) -> some View {
        VStack(spacing: 2) {
            Text(value).font(Car_Font.headline).foregroundStyle(Car_Colors.navy).lineLimit(1).minimumScaleFactor(0.6)
            Text(label).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
        }
        .frame(maxWidth: .infinity)
    }
}

private struct Visit_Row: View {
    let visit: Visit
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(spacing: 0) {
                Circle().fill(Order_Status.color(visit.status)).frame(width: 8, height: 8).padding(.top, 22)
                Rectangle().fill(Car_Colors.divider).frame(width: 1)
            }
            .frame(width: 22)
            Glass_Card(padding: 14) {
                HStack {
                    Text("\(shortDate(visit.openedAt)) · \(visit.number)").font(Car_Font.label).foregroundStyle(Car_Colors.teal)
                    Spacer()
                    Status_Pill(text: Order_Status.label(visit.status), color: Order_Status.color(visit.status))
                }
                let services = visit.services.joined(separator: " · ")
                Text(services.isEmpty ? "—" : services).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                HStack {
                    let workers = visit.workers.joined(separator: ", ")
                    Text(workers.isEmpty ? (visit.mileage.map { "\($0.formatted()) km" } ?? "") : workers).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    Spacer()
                    Text(money(visit.totalFils)).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                }
                ForEach(visit.followUps, id: \.self) { f in Text("⚠ \(f)").font(Car_Font.small).foregroundStyle(Car_Colors.orange) }
            }
        }
    }
}

/* ===================================================================== Cars tab */

struct Customers_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Customers_View_Model?

    var body: some View {
        let mode = vm?.mode ?? "recent"
        let subtitle: String = {
            switch mode {
            case "phone": return l("By mobile number", "حسب رقم الهاتف")
            case "last4": return l("By last 4 digits", "حسب آخر ٤ أرقام")
            case "plate": return l("By plate", "حسب اللوحة")
            case "name": return l("By name", "حسب الاسم")
            default: return l("Most recent", "الأحدث")
            }
        }()
        Car_Page(title: l("Cars & customers", "السيارات والعملاء"), subtitle: subtitle) {
            if let vm {
                Soft_Field(label: l("Search", "بحث"), text: Binding(get: { vm.query }, set: { vm.search($0) }),
                           placeholder: l("Name, mobile, last 4 digits or plate 12-345", "الاسم أو الهاتف أو آخر ٤ أرقام أو اللوحة 12-345"))
                if let e = vm.error { Error_Note(text: e.text) }
                if !vm.loading && vm.items.isEmpty && vm.error == nil {
                    Empty_Hint(systemImage: "person.crop.circle.badge.questionmark",
                               title: vm.query.trimmingCharacters(in: .whitespaces).isEmpty
                               ? l("No customers yet. Scan a car to add the first one.", "لا يوجد عملاء بعد. امسح سيارة لإضافة أول عميل.")
                               : l("Nobody found. Try the full mobile number or the plate.", "لم يتم العثور على أحد. جرّب رقم الهاتف كاملاً أو اللوحة."))
                }
                ForEach(vm.items) { c in
                    Button { nav.openCustomer(c.id) } label: {
                        Glass_Card(padding: 14) {
                            HStack(spacing: 12) {
                                Avatar_View(name: c.name)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(c.name).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                                    Text([c.phone, c.vehicles == 1 ? l("1 car", "سيارة واحدة") : l("\(c.vehicles) cars", "\(c.vehicles) سيارات")].compactMap { $0 }.joined(separator: " · "))
                                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                                }
                                Spacer()
                                if let p = c.plates.first { Kuwait_Plate(plateKey: p) }
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .task {
            if vm == nil { vm = Customers_View_Model(api: app.api) }
            await vm?.load()
        }
    }
}

/* ===================================================================== 22 customer + car map */

private enum Part_State: CaseIterable {
    case ok, checked, repaired, replaced, attention
    static func of(_ outcome: String?) -> Part_State {
        switch outcome {
        case "repaired": return .repaired
        case "replaced": return .replaced
        case "attention": return .attention
        case "checked": return .checked
        default: return .ok
        }
    }
    var label: String {
        switch self {
        case .ok: return l("No record", "لا يوجد سجل")
        case .checked: return l("Checked", "تم الفحص")
        case .repaired: return l("Repaired", "تم الإصلاح")
        case .replaced: return l("Replaced", "تم الاستبدال")
        case .attention: return l("Needs attention", "يحتاج متابعة")
        }
    }
    var color: Color {
        switch self {
        case .ok: return Car_Colors.navy.opacity(0.06)
        case .checked: return Car_Colors.tealGlow
        case .repaired: return Car_Colors.teal
        case .replaced: return Car_Colors.navy
        case .attention: return Car_Colors.orange
        }
    }
}

/// A tappable part of the top-view car (server id from CAR_PARTS), in fractions of the drawing box.
struct Car_Zone: Equatable {
    let id: String
    let box: CGRect

    static let all: [Car_Zone] = [
        Car_Zone(id: "fb", box: CGRect(x: 0.22, y: 0.02, width: 0.56, height: 0.07)),
        Car_Zone(id: "hood", box: CGRect(x: 0.24, y: 0.10, width: 0.52, height: 0.09)),
        Car_Zone(id: "eng", box: CGRect(x: 0.24, y: 0.20, width: 0.52, height: 0.10)),
        Car_Zone(id: "wfl", box: CGRect(x: 0.06, y: 0.14, width: 0.14, height: 0.14)),
        Car_Zone(id: "wfr", box: CGRect(x: 0.80, y: 0.14, width: 0.14, height: 0.14)),
        Car_Zone(id: "dfl", box: CGRect(x: 0.19, y: 0.36, width: 0.09, height: 0.17)),
        Car_Zone(id: "drl", box: CGRect(x: 0.19, y: 0.54, width: 0.09, height: 0.16)),
        Car_Zone(id: "roof", box: CGRect(x: 0.29, y: 0.34, width: 0.42, height: 0.38)),
        Car_Zone(id: "dfr", box: CGRect(x: 0.72, y: 0.36, width: 0.09, height: 0.17)),
        Car_Zone(id: "drr", box: CGRect(x: 0.72, y: 0.54, width: 0.09, height: 0.16)),
        Car_Zone(id: "wrl", box: CGRect(x: 0.06, y: 0.70, width: 0.14, height: 0.14)),
        Car_Zone(id: "wrr", box: CGRect(x: 0.80, y: 0.70, width: 0.14, height: 0.14)),
        Car_Zone(id: "trunk", box: CGRect(x: 0.25, y: 0.76, width: 0.50, height: 0.14)),
        Car_Zone(id: "rb", box: CGRect(x: 0.22, y: 0.91, width: 0.56, height: 0.07)),
    ]

    /// The zone under a tap (fractions), the topmost (last) one when zones overlap.
    static func at(_ point: CGPoint) -> Car_Zone? { all.last { $0.box.contains(point) } }
}

struct Customer_Profile_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @Environment(\.openURL) private var openURL
    let dest: Dest
    @State private var vm: Customer_View_Model?
    @State private var selected = Car_Zone.all[0]

    var body: some View {
        let c = vm?.customer
        Car_Page(title: c?.name ?? l("Customer", "العميل"),
                 subtitle: c?.createdAt.map { l("Customer since \(shortDate($0))", "عميل منذ \(shortDate($0))") },
                 onBack: { nav.back() },
                 actions: (c?.phone).map { phone in [Page_Action(systemImage: "phone", label: l("Call", "اتصال")) {
                     if let url = URL(string: "tel:\(phone.replacingOccurrences(of: " ", with: ""))") { openURL(url) }
                 }] } ?? []) {
            if let vm { content(vm) }
            else if dest.customerId == nil { Empty_Hint(systemImage: "person", title: l("No customer selected.", "لم يتم اختيار عميل.")) }
        } bottom: {
            if let vm, let cust = vm.customer, cust.vehicles.indices.contains(vm.selectedVehicle) {
                Floating_Action_Bar {
                    Car_Button(title: l("Start new order", "بدء طلب جديد"), systemImage: "plus") { nav.openVehicle(cust.vehicles[vm.selectedVehicle].id, .repairs) }
                }
            }
        }
        .task {
            guard let id = dest.customerId else { return }
            if vm == nil { vm = Customer_View_Model(api: app.api, customerId: id, vehicleId: dest.vehicleId) }
            await vm?.refresh()
        }
    }

    @ViewBuilder private func content(_ vm: Customer_View_Model) -> some View {
        if let e = vm.error { Error_Note(text: e.text) }
        if vm.loading && vm.customer == nil { Loading_View() }
        if let c = vm.customer {
            let statuses = Dictionary(vm.map.parts.map { ($0.part, $0) }, uniquingKeysWith: { a, _ in a })
            Glass_Card(padding: 14) {
                HStack(spacing: 12) {
                    Avatar_View(name: c.name, size: 52)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(c.phone ?? l("No mobile", "لا يوجد هاتف")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                        Text(l("\(c.stats.visits) visits · \(money(c.stats.totalSpendFils))", "\(c.stats.visits) زيارة · \(money(c.stats.totalSpendFils))")).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    }
                }
                if c.phone != nil && access.can("feature.whatsapp_receipts") {
                    Toggle_Row(title: l("WhatsApp receipts", "إيصالات واتساب"), subtitle: l("Customer agreed", "وافق العميل"),
                               isOn: Binding(get: { c.whatsappOptIn }, set: { on in Task { await vm.setWhatsapp(on) } }))
                }
            }
            if c.vehicles.isEmpty {
                Empty_Hint(systemImage: "car", title: l("No cars for this customer.", "لا توجد سيارات لهذا العميل."))
            } else {
                Pill_Tabs(options: c.vehicles.indices.map { i in
                    let v = c.vehicles[i]
                    return (i, [v.model ?? v.make, "\(v.plateCode) / \(v.plateNumber)"].compactMap { $0 }.joined(separator: " · "))
                }, selection: Binding(get: { vm.selectedVehicle }, set: { vm.selectVehicle($0) }))
            }
            if c.vehicles.indices.contains(vm.selectedVehicle) {
                let v = c.vehicles[vm.selectedVehicle]
                Glass_Card {
                    HStack {
                        Text(l("Service map", "خريطة الخدمة")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                        Spacer()
                        Kuwait_Plate(plateKey: v.plateKey)
                    }
                    Car_Map(selected: selected, stateFor: { Part_State.of(statuses[$0.id]?.lastOutcome) }) { selected = $0 }
                    HStack {
                        ForEach([Part_State.repaired, .replaced, .attention], id: \.self) { st in
                            HStack(spacing: 6) {
                                Circle().fill(st.color).frame(width: 8, height: 8)
                                Text(st.label).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                }
                let status = statuses[selected.id]
                let st = Part_State.of(status?.lastOutcome)
                Glass_Card(padding: 14) {
                    HStack {
                        Text(Car_Parts.name(selected.id)).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                        Spacer()
                        Status_Pill(text: st.label, color: st == .ok ? Car_Colors.outline : st.color)
                    }
                    let events = status?.history ?? []
                    if events.isEmpty {
                        Text(l("Nothing recorded for this part yet.", "لا يوجد سجل لهذا الجزء بعد.")).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    }
                    ForEach(events.prefix(4).indices, id: \.self) { i in
                        let e = events[i]
                        let title = [e.service, e.note].compactMap { $0 }.joined(separator: " · ")
                        Car_Row(title: title.isEmpty ? Part_State.of(e.outcome).label : title,
                                subtitle: [shortDate(e.at), e.worker, e.orderNumber].compactMap { $0 }.joined(separator: " · "), systemImage: "wrench")
                    }
                }
                .animation(Car_Shape.fade, value: selected)
                Section_Title(text: l("Visits", "الزيارات"), trailing: l("History", "السجل"), onTrailing: { nav.openVehicle(v.id, .history) })
                let visits = vm.history.items.filter { $0.status != "cancelled" }
                Glass_Card {
                    Key_Value(key: l("Last visit", "آخر زيارة"), value: shortDate(visits.first?.openedAt))
                    Key_Value(key: l("Average bill", "متوسط الفاتورة"), value: visits.isEmpty ? "—" : money(visits.reduce(0) { $0 + $1.totalFils } / visits.count))
                    Key_Value(key: l("Favourite service", "الخدمة المفضلة"), value: c.stats.favouriteService ?? "—")
                }
            }
        }
    }
}

/// Top-view car: 14 tappable zones, "needs attention" parts pulse. Always drawn left-to-right (left = driver's left).
private struct Car_Map: View {
    let selected: Car_Zone
    let stateFor: (Car_Zone) -> Part_State
    let onSelect: (Car_Zone) -> Void
    @State private var pulse = false

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width, h = geo.size.height
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: w * 0.2)
                    .fill(Car_Colors.navy.opacity(0.04))
                    .overlay(RoundedRectangle(cornerRadius: w * 0.2).stroke(Car_Colors.navy.opacity(0.25), lineWidth: 1.5))
                    .frame(width: w * 0.64, height: h * 0.96)
                    .offset(x: w * 0.18, y: h * 0.02)
                ForEach(Car_Zone.all, id: \.id) { zone in
                    let state = stateFor(zone)
                    let fill: Color = state == .ok ? Car_Colors.navy.opacity(0.05)
                        : (state == .attention ? state.color.opacity(pulse ? 0.34 : 0.19) : state.color.opacity(0.22))
                    let outline: Color = zone == selected ? Car_Colors.navy : (state == .ok ? Car_Colors.navy.opacity(0.12) : state.color.opacity(0.7))
                    RoundedRectangle(cornerRadius: 10)
                        .fill(fill)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(outline, lineWidth: zone == selected ? 2.5 : 1.2))
                        .frame(width: zone.box.width * w, height: zone.box.height * h)
                        .offset(x: zone.box.minX * w, y: zone.box.minY * h)
                        .onTapGesture { onSelect(zone) }
                        .accessibilityLabel(Car_Parts.name(zone.id))
                        .accessibilityAddTraits(.isButton)
                }
            }
        }
        .frame(width: 230, height: 380)
        .frame(maxWidth: .infinity)
        .environment(\.layoutDirection, .leftToRight)
        .onAppear { withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { pulse = true } }
    }
}

/* ===================================================================== 20 services */

struct Services_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Services_View_Model?

    var body: some View {
        Car_Page(title: Screen.services.title, subtitle: vm.map { l("\($0.items.count) services", "\($0.items.count) خدمات") }, onBack: { nav.back() },
                 actions: [Page_Action(systemImage: "plus", label: l("Add service", "إضافة خدمة")) { vm?.creating = true }]) {
            if let vm {
                Soft_Field(label: "", text: Binding(get: { vm.query }, set: { vm.search($0) }), placeholder: l("Search", "بحث"))
                Button(vm.showRetired ? l("Hide retired", "إخفاء الموقوفة") : l("Show retired", "إظهار الموقوفة")) { vm.toggleRetired() }
                    .font(Car_Font.label).foregroundStyle(Car_Colors.teal)
                if let e = vm.error, vm.editing == nil, !vm.creating { Error_Note(text: e.text) }
                if !vm.loading && vm.items.isEmpty {
                    Empty_Hint(systemImage: "slider.horizontal.3", title: l("No services yet. Tap + to add the first one.", "لا توجد خدمات بعد. اضغط + لإضافة أول خدمة."))
                }
                Glass_Card(padding: 10) {
                    ForEach(vm.items) { s in
                        Car_Row(title: s.label, subtitle: s.retired ? l("Retired", "موقوفة") : "~\(s.durationMin) \(l("min", "د"))",
                                trailing: s.priceFils.map { money($0) } ?? l("No price yet", "لا يوجد سعر")) { Task { await vm.open(s) } }
                    }
                }
            }
        }
        .task {
            if vm == nil { vm = Services_View_Model(api: app.api) }
            await vm?.load()
        }
        .sheet(isPresented: Binding(get: { vm?.editing != nil }, set: { if !$0 { vm?.close() } })) {
            if let vm, let s = vm.editing { Service_Edit_Sheet(vm: vm, service: s) }
        }
        .sheet(isPresented: Binding(get: { vm?.creating ?? false }, set: { if !$0 { vm?.close() } })) {
            if let vm { Service_New_Sheet(vm: vm) }
        }
    }
}

private struct Service_Edit_Sheet: View {
    let vm: Services_View_Model
    let service: ServiceItem
    @State private var price = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(service.label).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Key_Value(key: l("Price (KWD)", "السعر (د.ك)"), value: service.priceFils.map { money($0) } ?? l("No price yet", "لا يوجد سعر"))
                if let since = service.priceSince { Text(l("Since \(shortDate(since))", "منذ \(shortDate(since))")).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary) }
                Soft_Field(label: l("New price (KWD)", "السعر الجديد (د.ك)"), text: $price, keyboard: .decimalPad)
                Info_Note(text: l("Price changes apply to new orders only; open orders keep their price.", "تغيير السعر يطبق على الطلبات الجديدة فقط."))
                if let e = vm.error { Error_Note(text: e.text) }
                Car_Button(title: tr("save"), busy: vm.busy, enabled: Money.parseKwd(price) != nil) { Task { await vm.setPrice(service, price: price) } }
                Section_Title(text: l("Price history", "سجل الأسعار"))
                ForEach(vm.prices) { p in
                    Key_Value(key: "\(shortDate(p.effectiveFrom)) → \(p.effectiveTo.map { shortDate($0) } ?? l("now", "الآن"))" + (p.branchName.map { " · \($0)" } ?? ""), value: money(p.priceFils))
                }
                if service.retired {
                    Ghost_Button(title: l("Bring back", "إعادة تفعيل"), systemImage: "arrow.uturn.backward") { Task { await vm.setRetired(service, retired: false) } }
                } else {
                    Ghost_Button(title: l("Retire service", "إيقاف الخدمة"), systemImage: "archivebox", color: Car_Colors.orange) { Task { await vm.setRetired(service, retired: true) } }
                }
                Ghost_Button(title: l("Close", "إغلاق")) { vm.close() }
            }
            .padding(22)
        }
        .presentationDetents([.large])
    }
}

private struct Service_New_Sheet: View {
    let vm: Services_View_Model
    @State private var nameEn = ""
    @State private var nameAr = ""
    @State private var price = ""
    @State private var minutes = "30"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(l("New service", "خدمة جديدة")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Soft_Field(label: l("Name (English)", "الاسم (إنجليزي)"), text: $nameEn, capitalization: .sentences)
                Soft_Field(label: l("Name (Arabic)", "الاسم (عربي)"), text: $nameAr).environment(\.layoutDirection, .rightToLeft)
                HStack(spacing: 10) {
                    Soft_Field(label: l("Price (KWD)", "السعر (د.ك)"), text: $price, keyboard: .decimalPad)
                    Soft_Field(label: l("Minutes", "الدقائق"), text: $minutes, keyboard: .numberPad).frame(width: 110)
                }
                if let e = vm.error { Error_Note(text: e.text) }
                HStack(spacing: 10) {
                    Ghost_Button(title: l("Cancel", "إلغاء")) { vm.close() }
                    Car_Button(title: l("Add", "إضافة"), busy: vm.busy,
                               enabled: !nameEn.trimmingCharacters(in: .whitespaces).isEmpty && Money.parseKwd(price) != nil) {
                        Task { await vm.create(nameEn: nameEn, nameAr: nameAr, price: price, minutes: minutes) }
                    }
                }
            }
            .padding(22)
        }
    }
}
