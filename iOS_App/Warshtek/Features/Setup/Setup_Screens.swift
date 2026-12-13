import SwiftUI
import MapKit

func governorateName(_ code: String) -> String {
    switch code {
    case "capital": return l("Capital (Al Asimah)", "العاصمة")
    case "hawalli": return l("Hawalli", "حولي")
    case "farwaniya": return l("Farwaniya", "الفروانية")
    case "mubarak_al_kabeer": return l("Mubarak Al-Kabeer", "مبارك الكبير")
    case "ahmadi": return l("Ahmadi", "الأحمدي")
    default: return l("Jahra", "الجهراء")
    }
}

func taxModeText(_ included: Bool) -> String { included ? l("included in prices", "ضمن السعر") : l("added on top", "تضاف على السعر") }

/// How the rate applies: the price already includes the tax, or the tax is added on top.
struct Tax_Mode_Picker: View {
    @Binding var included: Bool
    var body: some View {
        Glass_Card(padding: 8) {
            ForEach([false, true], id: \.self) { value in
                Button { included = value } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "percent").foregroundStyle(Car_Colors.teal).frame(width: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(value ? l("My prices already include tax", "أسعاري تشمل الضريبة") : l("Add tax on top of my prices", "أضف الضريبة فوق أسعاري"))
                                .font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                            Text(value ? l("The customer pays the listed price", "العميل يدفع السعر المعروض") : l("The customer pays price + tax", "العميل يدفع السعر + الضريبة"))
                                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                        }
                        Spacer()
                        Image(systemName: included == value ? "checkmark.circle.fill" : "circle").foregroundStyle(included == value ? Car_Colors.teal : Car_Colors.divider).font(.title3)
                    }
                    .padding(8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// A worked example on a 10.000 KWD service, with the same rounding as the server.
struct Tax_Example: View {
    let ratePct: Double
    let included: Bool
    var body: some View {
        let s = Tax_Math.split(grossFils: 10_000, ratePct: ratePct, included: included)
        Glass_Card {
            Text(l("Example: a service priced \(money(10_000))", "مثال: خدمة سعرها \(money(10_000))")).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            Key_Value(key: l("Before tax", "قبل الضريبة"), value: money(s.payFils - s.taxFils))
            Key_Value(key: l("Tax \(Tax_Math.pctText(ratePct))%", "الضريبة \(Tax_Math.pctText(ratePct))%"), value: money(s.taxFils))
            Key_Value(key: l("Customer pays", "يدفع العميل"), value: money(s.payFils), strong: true)
        }
    }
}

private struct Tax_Switch: View {
    @Binding var on: Bool
    var body: some View {
        Glass_Card(padding: 8) {
            Button { on.toggle() } label: {
                HStack {
                    Image(systemName: "percent").foregroundStyle(Car_Colors.teal).frame(width: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l("Charge tax on receipts", "إضافة ضريبة على الإيصالات")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                    }
                    Spacer()
                    Status_Pill(text: on ? l("On", "مفعّلة") : l("Off", "متوقفة"), color: on ? Car_Colors.orange : Car_Colors.teal)
                }
                .padding(8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/* ===================================================================== S3 setup wizard */

/// S3: station details -> tax -> first branch -> done. Resumes at the first unfinished step (from the server).
struct Setup_Wizard_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Station_Setup_View_Model?
    @State private var step = -1
    @State private var nameAr = ""
    @State private var phone = "+965"
    @State private var governorate = "capital"
    @State private var address = ""
    @State private var taxOn = false
    @State private var rate = "5"
    @State private var included = false
    @State private var branchName = ""
    @State private var branchAddress = ""

    var body: some View {
        let setup = vm?.setup
        let shown = min(max(step, 0), 3)
        let busy = vm?.busy == true || vm?.loading != false
        Car_Page(title: Screen.s3.title, subtitle: setup.map { "\($0.station.displayName) · \(shown + 1)/4" },
                 onBack: { if shown > 0 { step = shown - 1 } else { nav.back() } }) {
            Step_Dots(current: shown, total: 4)
            if let e = vm?.error { Error_Note(text: e.text) }
            switch shown {
            case 0:
                Text(l("Your station", "محطتك")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Glass_Card {
                    Key_Value(key: l("Station code", "رمز المحطة"), value: setup?.station.code ?? "—", strong: true)
                    Key_Value(key: l("Name", "الاسم"), value: setup?.station.displayName ?? "—")
                }
                Soft_Field(label: l("Name in Arabic", "الاسم بالعربية"), text: $nameAr)
                Soft_Field(label: l("Station phone", "هاتف المحطة"), text: $phone, placeholder: "+965 2xxx xxxx", keyboard: .phonePad)
                Car_Picker(label: l("Governorate", "المحافظة"), selection: $governorate, options: Station_Setup_View_Model.governorates.map { ($0, governorateName($0)) })
                Soft_Field(label: l("Address", "العنوان"), text: $address, placeholder: l("Block, street, area", "القطعة، الشارع، المنطقة"))
            case 1:
                Text(l("Tax", "الضريبة")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Text(l("Kuwait has no VAT today. Turn it on only if your accountant tells you to.", "لا توجد ضريبة قيمة مضافة في الكويت حالياً. فعّلها فقط إذا طلب محاسبك ذلك."))
                    .font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
                Tax_Switch(on: $taxOn)
                if taxOn {
                    Soft_Field(label: l("Rate %", "النسبة %"), text: Binding(get: { rate }, set: { rate = String($0.filter { $0.isNumber || $0 == "." || $0 == "," }.prefix(5)) }), keyboard: .decimalPad)
                    Tax_Mode_Picker(included: $included)
                    Tax_Example(ratePct: Tax_Math.parseRate(rate) ?? 0, included: included)
                }
            case 2:
                Text(l("First branch", "الفرع الأول")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                if setup?.steps.branch == true {
                    Glass_Card { Text(l("You already have a branch with a check-in area.", "لديك فرع بنطاق حضور بالفعل.")).foregroundStyle(Car_Colors.teal) }
                } else {
                    Soft_Field(label: l("Branch name", "اسم الفرع"), text: $branchName, placeholder: l("Shuwaikh", "الشويخ"))
                    Soft_Field(label: l("Address", "العنوان"), text: $branchAddress)
                    Text(l("Next you set the exact check-in area on the branches screen.", "بعد ذلك تحدد نطاق الحضور بدقة في شاشة الفروع."))
                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                }
            default:
                Text(setup?.completedAt != nil ? l("Set-up is complete", "اكتمل الإعداد") : l("Ready", "جاهز")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                Glass_Card {
                    Key_Value(key: l("Details", "البيانات"), value: setup?.steps.details == true ? "✓" : "—")
                    Key_Value(key: l("Tax", "الضريبة"), value: setup.map { $0.tax.enabled ? "\(Tax_Math.pctText($0.tax.ratePct))% · \(taxModeText($0.tax.pricesIncludeTax))" : l("No VAT", "بدون ضريبة") } ?? "—")
                    Key_Value(key: l("Branch with check-in area", "فرع بنطاق حضور"), value: setup?.steps.branch == true ? "✓" : "—")
                }
                Text(l("Next: adjust the check-in area, then add your team.", "التالي: اضبط نطاق الحضور ثم أضف فريقك.")).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            }
        } bottom: {
            Floating_Action_Bar {
                switch shown {
                case 0:
                    Car_Button(title: l("Save & continue", "حفظ ومتابعة"), busy: vm?.busy == true,
                               enabled: !busy && nameAr.trimmingCharacters(in: .whitespaces).count >= 2 && phone.count >= 8) {
                        Task { await vm?.saveProfile(nameAr: nameAr, phone: phone, governorate: governorate, address: address); advance() }
                    }
                case 1:
                    Car_Button(title: l("Save & continue", "حفظ ومتابعة"), busy: vm?.busy == true,
                               enabled: !busy && Tax_Math.isValidRate(taxOn ? Tax_Math.parseRate(rate) : 0, taxOn: taxOn)) {
                        Task { await vm?.saveTax(enabled: taxOn, ratePct: Tax_Math.parseRate(rate) ?? 0, pricesIncludeTax: included); advance() }
                    }
                case 2:
                    if setup?.steps.branch == true {
                        Car_Button(title: l("Continue", "متابعة")) { step = 3 }
                    } else {
                        Car_Button(title: l("Create branch", "إنشاء الفرع"), busy: vm?.busy == true, enabled: !busy && branchName.trimmingCharacters(in: .whitespaces).count >= 2) {
                            let c = Branches_View_Model.kuwaitCity
                            Task { await vm?.createBranch(name: branchName, address: branchAddress, lat: c.lat, lng: c.lng); advance() }
                        }
                    }
                default:
                    Car_Button(title: setup?.completedAt != nil ? l("Open branches", "فتح الفروع") : l("Finish setup", "إنهاء الإعداد"), enabled: !busy) {
                        if setup?.completedAt != nil { nav.replace(.s4) } else {
                            Task {
                                await vm?.finish()
                                if vm?.finished == true { nav.replace(.s4) }
                            }
                        }
                    }
                }
            }
        }
        .task {
            if vm == nil {
                let m = Station_Setup_View_Model(api: app.api)
                vm = m
                await m.load()
                fill(from: m.setup)
                if let s = m.setup, step == -1 {
                    switch s.nextStep { case "details": step = 0; case "tax": step = 1; case "branch": step = 2; default: step = 3 }
                }
            }
        }
    }

    private func fill(from s: SetupState?) {
        guard let s else { return }
        nameAr = s.profile.displayNameAr ?? ""
        phone = s.profile.phone ?? "+965"
        governorate = s.profile.governorate ?? "capital"
        address = s.profile.address ?? ""
        taxOn = s.tax.enabled
        rate = s.tax.ratePct > 0 ? Tax_Math.pctText(s.tax.ratePct) : "5"
        included = s.tax.pricesIncludeTax
    }

    /// Advance when the server confirms a step.
    private func advance() {
        guard let st = vm?.setup?.steps, vm?.error == nil else { return }
        if step == 0 && st.details { step = 1 } else if step == 1 && st.tax { step = 2 } else if step == 2 && st.branch { step = 3 }
    }
}

/* ===================================================================== S4 branches + geofence */

/// S4: one tab per branch; centre ("use my location") + radius 30-1000 m; saved with the branch version (If-Match).
struct Branches_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Branches_View_Model?
    @State private var location = Location_Fix()
    @State private var adding = false
    @State private var newName = ""
    @State private var located: Bool?

    var body: some View {
        Car_Page(title: Screen.s4.title,
                 subtitle: vm?.usage.limit.map { l("\(vm?.usage.used ?? 0) / \($0) branches", "\(vm?.usage.used ?? 0) / \($0) فروع") },
                 onBack: { nav.back() },
                 actions: [Page_Action(systemImage: "plus", label: l("Add branch", "إضافة فرع")) { adding.toggle() }]) {
            if let vm {
                if let e = vm.error { Error_Note(text: e.text) }
                if adding {
                    Glass_Card {
                        Soft_Field(label: l("New branch name", "اسم الفرع الجديد"), text: $newName, placeholder: l("Salmiya", "السالمية"))
                        Car_Button(title: l("Create", "إنشاء"), enabled: newName.trimmingCharacters(in: .whitespaces).count >= 2 && !vm.busy) {
                            let name = newName
                            adding = false
                            newName = ""
                            Task { await vm.create(name: name) }
                        }
                    }
                }
                if !vm.branches.isEmpty {
                    Pill_Tabs(options: vm.branches.indices.map { ($0, vm.branches[$0].name) }, selection: Binding(get: { vm.selected }, set: { vm.select($0) }))
                } else if !vm.loading {
                    Text(l("No branches yet. Tap + to add one.", "لا توجد فروع بعد. اضغط + للإضافة.")).foregroundStyle(Car_Colors.textSecondary)
                }
                if let branch = vm.branch, let draft = vm.draft {
                    Geofence_Map(geofence: draft) { lat, lng in vm.centre(lat: lat, lng: lng) }
                    Glass_Card {
                        HStack {
                            Text(l("Check-in radius", "نطاق الحضور")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                            Spacer()
                            Text("\(draft.radiusM) m").font(Car_Font.headline).foregroundStyle(Car_Colors.teal)
                        }
                        Slider(value: Binding(get: { Double(draft.radiusM) }, set: { vm.radius(Int($0)) }), in: 30...1000, step: 10).tint(Car_Colors.teal)
                        if draft.radiusM < 50 {
                            Status_Pill(text: l("Under 50 m: phone GPS may refuse real workers", "أقل من ٥٠ م: قد يرفض GPS عمالاً حقيقيين"), color: Car_Colors.orange)
                        }
                        Key_Value(key: l("Centre", "المركز"), value: String(format: "%.5f, %.5f", draft.lat, draft.lng))
                        Key_Value(key: l("Workers in this branch", "عمال هذا الفرع"), value: "\(branch.workers)")
                    }
                    ForEach(vm.warnings, id: \.self) { w in Info_Note(text: w, color: Car_Colors.orange) }
                    Glass_Card(padding: 8) {
                        Car_Row(title: l("Use my current location as centre", "استخدم موقعي الحالي كمركز"),
                                subtitle: located == true ? l("Centre updated - save to keep it", "تم تحديث المركز - احفظ للتثبيت")
                                    : located == false ? l("No location yet - turn on location and try again", "لا يوجد موقع - فعّل الموقع وحاول مجدداً")
                                    : l("Stand at the branch entrance, or long-press the map", "قف عند مدخل الفرع، أو اضغط مطولاً على الخريطة"),
                                systemImage: "location") {
                            Task {
                                _ = await location.requestAccess()
                                if let fix = await location.current() { vm.centre(lat: fix.lat, lng: fix.lng); located = true } else { located = false }
                            }
                        }
                    }
                }
            } else {
                Loading_View()
            }
        } bottom: {
            if let vm, vm.branch != nil {
                Floating_Action_Bar {
                    Car_Button(title: vm.busy ? l("Saving…", "جارٍ الحفظ…") : vm.saved ? l("Saved", "تم الحفظ") : l("Save check-in area", "حفظ نطاق الحضور"),
                               systemImage: "checkmark", busy: vm.busy, enabled: !vm.saved, color: vm.saved ? Car_Colors.teal : Car_Colors.navy) {
                        Task { await vm.save() }
                    }
                }
            }
        }
        .task {
            if vm == nil { vm = Branches_View_Model(api: app.api) }
            await vm?.load()
        }
    }
}

/// MapKit map with the branch pin and the check-in circle. Long-press moves the centre.
struct Geofence_Map: View {
    let geofence: Geofence
    let onMove: (Double, Double) -> Void
    @State private var position: MapCameraPosition = .automatic

    var body: some View {
        let centre = CLLocationCoordinate2D(latitude: geofence.lat, longitude: geofence.lng)
        MapReader { proxy in
            Map(position: $position) {
                MapCircle(center: centre, radius: CLLocationDistance(geofence.radiusM))
                    .foregroundStyle(Car_Colors.teal.opacity(0.16))
                    .stroke(Car_Colors.teal, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                Annotation("", coordinate: centre) {
                    Image(systemName: "storefront.fill").foregroundStyle(Car_Colors.amber)
                        .frame(width: 38, height: 38).background(Car_Colors.navy, in: Circle())
                }
            }
            .gesture(LongPressGesture(minimumDuration: 0.5).sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .local))
                .onEnded { value in
                    if case .second(true, let drag?) = value, let c = proxy.convert(drag.location, from: .local) {
                        onMove(c.latitude, c.longitude)
                    }
                })
        }
        .frame(height: 280)
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .environment(\.layoutDirection, .leftToRight)
        .onAppear { recenter() }
        .onChange(of: geofence) { _, _ in recenter() }
    }

    private func recenter() {
        let span = max(0.004, Double(geofence.radiusM) / 111_000 * 3.2)
        position = .region(MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: geofence.lat, longitude: geofence.lng),
                                              span: MKCoordinateSpan(latitudeDelta: span, longitudeDelta: span)))
    }
}

/* ===================================================================== 19 worker account + location */

/// 19 - a worker's role and the branches where they may check in (the geofence of each branch decides).
struct Worker_Account_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let dest: Dest
    @State private var vm: Worker_Account_View_Model?

    var body: some View {
        let w = vm?.worker
        Car_Page(title: Screen.acc19.title, subtitle: w?.fullNameEn, onBack: { nav.back() }) {
            if let vm {
                if let e = vm.error { Error_Note(text: e.text) }
                if vm.saved {
                    Info_Note(text: l("Saved. New rights apply at their next request.", "تم الحفظ. تطبق الصلاحيات الجديدة من الطلب التالي."), systemImage: "checkmark.circle.fill")
                }
                if let w {
                    Glass_Card {
                        Key_Value(key: l("Username", "اسم المستخدم"), value: w.username)
                        Key_Value(key: l("Role", "الدور"), value: w.roles.isEmpty ? "—" : w.roles.map(roleLabel).joined(separator: ", "))
                        Key_Value(key: l("2-step verification", "التحقق بخطوتين"),
                                  value: w.roles.contains { $0 == "owner" || $0 == "accountant" } ? l("Required", "مطلوب") : l("Not required", "غير مطلوب"))
                    }
                }
                if !vm.roles.isEmpty {
                    Section_Title(text: l("Role", "الدور"))
                    let choices = vm.roles.filter { !($0.isSystem && $0.name == "owner") || w?.roles.contains("owner") == true }
                    Car_Picker(label: l("Role", "الدور"), selection: Binding(get: { vm.roleId }, set: { vm.roleId = $0 }),
                               options: choices.map { (Optional($0.id), ($0.isSystem ? roleLabel($0.name) : $0.name) + " · " + l("\($0.permissions.count) permissions", "\($0.permissions.count) صلاحية")) })
                }
                Section_Title(text: l("Where can they check in?", "أين يمكنه تسجيل الحضور؟"))
                Glass_Card(padding: 8) {
                    if vm.branches.isEmpty { Text(l("No branches yet.", "لا توجد فروع بعد.")).foregroundStyle(Car_Colors.textSecondary).padding(10) }
                    ForEach(vm.branches) { b in
                        let on = vm.chosen.contains(b.id)
                        Button { vm.toggle(b.id) } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "mappin.and.ellipse").foregroundStyle(Car_Colors.teal).frame(width: 32)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(b.name).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                                    Text(b.id == vm.primary ? l("Main branch", "الفرع الرئيسي")
                                         : b.geofence.map { l("Geofence \($0.radiusM) m", "نطاق \($0.radiusM) م") } ?? l("No geofence yet", "لا يوجد نطاق بعد"))
                                        .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                                }
                                Spacer()
                                Image(systemName: on ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(on ? Car_Colors.teal : Car_Colors.divider)
                            }
                            .padding(8)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                if vm.chosen.count > 1 {
                    Car_Picker(label: l("Main branch", "الفرع الرئيسي"), selection: Binding(get: { vm.primary }, set: { vm.primary = $0 }),
                               options: vm.branches.filter { vm.chosen.contains($0.id) }.map { (Optional($0.id), $0.name) })
                }
                Text(l("Location is only checked at check-in and while the shift is open - never after check-out.", "يُتحقق من الموقع عند الحضور وأثناء الوردية فقط - وليس بعد الانصراف."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            } else {
                Loading_View()
            }
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: vm?.busy == true ? l("Saving…", "جارٍ الحفظ…") : tr("save"), busy: vm?.busy == true, enabled: vm?.canSave == true) {
                    Task { await vm?.save() }
                }
            }
        }
        .task {
            guard let id = dest.workerId else { nav.back(); return }
            if vm == nil { vm = Worker_Account_View_Model(api: app.api, workerId: id, canManageRoles: access.can("roles.manage")) }
            await vm?.load()
        }
    }
}

/* ===================================================================== 21 tax & permissions */

/// 21 - tax (Kuwait: 0 % today). A change applies to new orders from now (open orders keep their tax).
struct Tax_Permissions_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @State private var vm: Tax_View_Model?

    var body: some View {
        Car_Page(title: Screen.tax.title, onBack: { nav.back() }) {
            if let vm { Tax_Body(vm: vm) } else { Loading_View() }
        }
        .task {
            if vm == nil { vm = Tax_View_Model(api: app.api); await vm?.load(withRoles: access.can("roles.manage")) }
        }
    }
}

private struct Tax_Body: View {
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @Bindable var vm: Tax_View_Model

    var body: some View {
        if let e = vm.error { Error_Note(text: e.text) }
        Glass_Card {
            Key_Value(key: l("Tax now", "الضريبة الآن"), value: vm.pct == 0 ? l("Off", "متوقفة") : "\(Tax_Math.pctText(vm.pct))%", strong: true)
            Key_Value(key: l("How it applies", "طريقة التطبيق"),
                      value: vm.pct == 0 ? l("Not applied (Kuwait has no VAT today)", "غير مطبقة (لا ضريبة في الكويت حالياً)") : taxModeText(vm.current?.pricesIncludeTax == true))
            if let c = vm.current { Key_Value(key: l("Since", "منذ"), value: shortDate(c.effectiveFrom)) }
        }
        if access.can("tax.manage") {
            Section_Title(text: l("Change tax", "تغيير الضريبة"))
            Tax_Switch(on: $vm.taxOn)
            if vm.taxOn {
                Soft_Field(label: l("Rate %", "النسبة %"), text: Binding(get: { vm.input }, set: { vm.input = String($0.filter { $0.isNumber || $0 == "." || $0 == "," }.prefix(5)) }),
                           placeholder: "5", keyboard: .decimalPad, identifier: "tax_rate")
                Tax_Mode_Picker(included: $vm.included)
                Tax_Example(ratePct: vm.typed ?? 0, included: vm.included)
            }
            Car_Button(title: l("Apply from now", "تطبيق من الآن"), busy: vm.busy, enabled: vm.changed) { Task { await vm.apply() } }
            Text(vm.saved ? l("Saved. New orders use it from now.", "تم الحفظ. الطلبات الجديدة تستخدمها من الآن.")
                 : l("Applies to new orders from now. Open and paid orders keep their tax. Ask your accountant before changing it.",
                     "تطبق على الطلبات الجديدة من الآن. الطلبات المفتوحة والمدفوعة تحتفظ بضريبتها. استشر محاسبك قبل التغيير."))
                .font(Car_Font.small).foregroundStyle(vm.saved ? Car_Colors.teal : Car_Colors.textSecondary)
        }
        if vm.history.count > 1 {
            Section_Title(text: l("History", "السجل"))
            Glass_Card {
                ForEach(Array(vm.history.enumerated()), id: \.offset) { _, r in
                    Key_Value(key: "\(shortDate(r.effectiveFrom)) → \(r.effectiveTo.map(shortDate) ?? l("now", "الآن"))",
                              value: r.ratePct == 0 ? l("Off", "متوقفة") : "\(Tax_Math.pctText(r.ratePct))% · \(taxModeText(r.pricesIncludeTax))")
                }
            }
        }
        if !vm.roles.isEmpty {
            Section_Title(text: l("Permissions", "الصلاحيات"), trailing: access.can(.roles) ? l("Edit roles", "تعديل الأدوار") : nil, onTrailing: { nav.open(.roles) })
            Permission_Grid(roles: Array(vm.roles.filter { !($0.isSystem && $0.name == "owner") }.prefix(5)))
        }
    }
}

private struct Permission_Grid: View {
    let roles: [StationRole]
    var body: some View {
        let shown: [(String, String)] = [
            ("orders.create", l("Open orders", "فتح طلبات")), ("payments.record", l("Take payments", "تحصيل")), ("finance.correct", l("Refunds", "مرتجعات")),
            ("reports.finance", l("See revenue", "رؤية الإيراد")), ("workers.update", l("Manage workers", "إدارة العمال")), ("cash.close", l("Close the drawer", "إغلاق الخزينة")),
        ]
        Glass_Card {
            Grid(horizontalSpacing: 6, verticalSpacing: 12) {
                GridRow {
                    Color.clear.frame(height: 1).gridCellColumns(1)
                    ForEach(roles) { r in
                        Text(r.isSystem ? roleLabel(r.name) : r.name).font(Car_Font.tiny).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center).lineLimit(2)
                    }
                }
                ForEach(shown, id: \.0) { code, label in
                    GridRow {
                        Text(label).font(Car_Font.small).foregroundStyle(Car_Colors.navyInk).frame(maxWidth: .infinity, alignment: .leading)
                        ForEach(roles) { r in
                            let on = r.permissions.contains(code)
                            Image(systemName: on ? "checkmark.square.fill" : "square").foregroundStyle(on ? Car_Colors.teal : Car_Colors.divider).font(.title3)
                        }
                    }
                }
            }
        }
    }
}

/* ===================================================================== S12 custom roles */

/// S12 - roles and their permissions. Built-in roles can be tuned (not the owner); custom roles need the Pro plan.
struct Roles_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @State private var vm: Roles_View_Model?

    var body: some View {
        Car_Page(title: Screen.roles.title, onBack: { nav.back() },
                 actions: [Page_Action(systemImage: "plus", label: l("New role", "دور جديد")) { vm?.edit("new", permissions: []) }]) {
            if let vm { Roles_Body(vm: vm, mine: access.permissions) } else { Loading_View() }
        }
        .task {
            if vm == nil { vm = Roles_View_Model(api: app.api); await vm?.load() }
        }
    }
}

private struct Roles_Body: View {
    @Bindable var vm: Roles_View_Model
    let mine: Set<String>

    var body: some View {
        if let e = vm.error { Error_Note(text: e.text) }
        if let open = vm.open {
            Glass_Card {
                if open == "new" {
                    Soft_Field(label: l("Role name", "اسم الدور"), text: Binding(get: { vm.name }, set: { vm.name = String($0.prefix(40)) }))
                } else if let r = vm.roles.first(where: { $0.id == open }) {
                    Text(r.isSystem ? roleLabel(r.name) : r.name).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                }
                ForEach(vm.catalogue) { p in
                    let on = vm.picked.contains(p.code)
                    // the server refuses giving rights you don't hold
                    let grantable = mine.contains(p.code)
                    Button {
                        if on { vm.picked.remove(p.code) } else { vm.picked.insert(p.code) }
                    } label: {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.description).font(Car_Font.body).foregroundStyle(Car_Colors.navyInk)
                                Text(p.code).font(Car_Font.tiny).foregroundStyle(Car_Colors.textSecondary)
                            }
                            Spacer()
                            Image(systemName: on ? "checkmark.square.fill" : "square").foregroundStyle(on ? Car_Colors.teal : Car_Colors.divider).font(.title3)
                        }
                        .padding(.vertical, 6)
                        .opacity(grantable ? 1 : 0.45)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!grantable)
                }
                HStack(spacing: 10) {
                    Ghost_Button(title: tr("cancel")) { vm.open = nil }
                    Car_Button(title: tr("save"), busy: vm.busy, enabled: vm.canSave) { Task { await vm.save() } }
                }
            }
        }
        ForEach(vm.roles) { r in
            let locked = r.isSystem && r.name == "owner"
            Glass_Card(padding: 10) {
                HStack {
                    Car_Row(title: r.isSystem ? roleLabel(r.name) : r.name,
                            subtitle: l("\(r.users) people · \(r.permissions.count) permissions", "\(r.users) أشخاص · \(r.permissions.count) صلاحيات") + (locked ? l(" · always everything", " · كل الصلاحيات دائماً") : ""),
                            systemImage: "lock", showsChevron: !locked,
                            action: locked ? nil : { vm.edit(r.id, permissions: r.permissions) })
                    if !r.isSystem && r.users == 0 {
                        Button(l("Delete", "حذف")) { Task { await vm.delete(r.id) } }
                            .font(Car_Font.label).foregroundStyle(Car_Colors.orange)
                    }
                }
            }
        }
        Info_Note(text: l("New rights apply to the role's people at their next action. Custom roles are part of the Pro plan.",
                          "تطبق الصلاحيات الجديدة على أصحاب الدور من إجرائهم التالي. الأدوار المخصصة ضمن باقة Pro."),
                  systemImage: "exclamationmark.triangle.fill", color: Car_Colors.orange)
    }
}
