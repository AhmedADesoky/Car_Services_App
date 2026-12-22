import SwiftUI

extension Color_Token {
    var color: Color {
        switch self {
        case .teal: return Car_Colors.teal
        case .orange: return Car_Colors.orange
        case .amber: return Car_Colors.amber
        case .navy: return Car_Colors.navy
        case .muted: return Car_Colors.textSecondary
        }
    }
}

/// A screen that needs a worker id from the nav stack; goes back when it has none.
private struct Needs_Worker<Content: View>: View {
    @Environment(Station_Nav.self) private var nav
    let dest: Dest
    @ViewBuilder let content: (String) -> Content
    var body: some View {
        if let id = dest.workerId { content(id) } else { Color.clear.onAppear { nav.back() } }
    }
}

/* ===================================================================== W1 workers */

struct Workers_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    @State private var vm: Workers_View_Model?
    @State private var filter: String? = nil

    var body: some View {
        Group {
            if let vm { content(vm) } else { Loading_View() }
        }
        .task {
            if vm == nil { vm = Workers_View_Model(api: app.api) }
            await vm?.refresh()
        }
    }

    private func content(_ vm: Workers_View_Model) -> some View {
        let limit = vm.seats.limit
        return Car_Page(title: Screen.w1.title,
                        subtitle: limit.map { l("\(vm.seats.used) / \($0) seats used", "\(vm.seats.used) / \($0) مقاعد مستخدمة") } ?? l("\(vm.seats.used) people", "\(vm.seats.used) موظف"),
                        onBack: { nav.back() },
                        actions: access.can(.w2) ? [Page_Action(systemImage: "person.badge.plus", label: Screen.w2.title) { nav.open(.w2) }] : []) {
            if let limit, limit > 0 {
                Meter_Bar(fraction: Double(vm.seats.used) / Double(limit), color: vm.seats.used >= limit ? Car_Colors.orange : Car_Colors.teal)
            }
            Soft_Field(label: l("Search", "بحث"), text: Binding(get: { vm.query }, set: { vm.search($0) }),
                       placeholder: l("Name, username, code or phone", "الاسم أو اسم المستخدم أو الرقم أو الهاتف"))
            Pill_Tabs(options: [(String?.none, l("All", "الكل")), ("active", l("Active", "نشط")), ("suspended", l("Suspended", "موقوف")), ("deactivated", l("Left", "غادر"))],
                      selection: Binding(get: { filter }, set: { v in filter = v; Task { await vm.filter(v) } }))
            if let e = vm.error { Error_Note(text: e.text) { Task { await vm.refresh() } } }
            if !vm.loading && vm.items.isEmpty && vm.error == nil {
                Empty_Hint(systemImage: "person.badge.plus", title: l("No workers yet. Tap + to add the first one.", "لا يوجد موظفون بعد. اضغط + لإضافة أول موظف."))
            }
            ForEach(vm.items) { w in
                let status = workerStatusLabel(w.status)
                Button { nav.openWorker(w.id, .w3) } label: {
                    Glass_Card(padding: 10) {
                        HStack(spacing: 12) {
                            Avatar_View(name: w.fullNameEn, size: 40)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(w.fullNameEn).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                                Text([w.jobTitle ?? roleLabel(w.roles.first ?? "worker"), w.primaryBranch?.name].compactMap { $0 }.joined(separator: " · "))
                                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                            }
                            Spacer()
                            VStack(alignment: .trailing, spacing: 4) {
                                Status_Pill(text: status.0, color: status.1.color)
                                if !w.faceEnrolled && w.status == "active" {
                                    Text(l("No face yet", "بدون وجه")).font(Car_Font.tiny).foregroundStyle(Car_Colors.orange)
                                }
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
            }
            if vm.nextCursor != nil {
                Ghost_Button(title: l("Load more", "تحميل المزيد")) { Task { await vm.loadMore() } }
            }
        }
    }
}

/* ===================================================================== W2 add worker wizard */

struct Add_Worker_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Add_Worker_View_Model?
    @State private var step = 0

    var body: some View {
        Group {
            if let vm {
                if let created = vm.created { createdPage(created) } else { Add_Worker_Wizard(vm: vm, step: $step) }
            } else { Loading_View() }
        }
        .task {
            if vm == nil { vm = Add_Worker_View_Model(api: app.api); await vm?.load() }
        }
    }

    private func createdPage(_ created: WorkerCreated) -> some View {
        Car_Page(title: l("Worker added", "تمت إضافة الموظف"), subtitle: created.worker.fullNameEn, onBack: { nav.back() }) {
            Glass_Card {
                Key_Value(key: l("Username", "اسم المستخدم"), value: created.worker.username, strong: true)
                Key_Value(key: l("Employee code", "رقم الموظف"), value: created.worker.employeeCode)
                Key_Value(key: l("Seats", "المقاعد"), value: "\(created.seats.used) / \(created.seats.limit.map(String.init) ?? "∞")")
            }
            Glass_Card {
                Car_Row(title: created.invitation.sentBy == "email" ? l("Activation link sent by email", "تم إرسال رابط التفعيل بالبريد")
                                                                    : l("Activation link sent by SMS", "تم إرسال رابط التفعيل برسالة نصية"),
                        subtitle: l("Valid until \(shortDate(created.invitation.expiresAt))", "صالح حتى \(shortDate(created.invitation.expiresAt))"),
                        systemImage: created.invitation.sentBy == "email" ? "envelope" : "message")
                Text(l("The worker opens the link, chooses their own password, then signs in with the station code and username. Nobody else ever sees the password.",
                       "يفتح الموظف الرابط ويختار كلمة المرور بنفسه، ثم يدخل برمز المحطة واسم المستخدم. لا يرى أحد غيره كلمة المرور."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            }
            Ghost_Button(title: l("Back to workers", "العودة للموظفين")) { nav.back() }
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: l("Enroll face now", "سجّل الوجه الآن"), systemImage: "faceid") { nav.replaceWorker(created.worker.id, .w4) }
            }
        }
    }
}

private struct Add_Worker_Wizard: View {
    @Environment(Station_Nav.self) private var nav
    @Bindable var vm: Add_Worker_View_Model
    @Binding var step: Int

    var body: some View {
        let titles = [l("Personal", "بيانات شخصية"), l("Job & branch", "الوظيفة والفرع"), l("Account & role", "الحساب والدور"), l("Schedule", "المواعيد"), l("Review", "مراجعة")]
        let f = vm.form
        Car_Page(title: Screen.w2.title, subtitle: "\(step + 1)/5 · \(titles[step])", onBack: { if step > 0 { step -= 1 } else { nav.back() } }) {
            Step_Dots(current: step, total: 5)
            if let e = vm.error { Error_Note(text: e.text) }
            Group {
                switch step {
                case 0:
                    Soft_Field(label: l("Full name (English)", "الاسم بالإنجليزية"), text: $vm.form.fullNameEn, capitalization: .words, identifier: "worker_name_en")
                    Soft_Field(label: l("Full name (Arabic)", "الاسم بالعربية"), text: $vm.form.fullNameAr)
                    Soft_Field(label: l("Mobile", "الهاتف"), text: $vm.form.phone, placeholder: "+965 5xxx xxxx", keyboard: .phonePad,
                               error: f.phone.count > 5 && !f.phoneOk ? l("Use the international format, e.g. +96551234567", "استخدم الصيغة الدولية مثل +96551234567") : nil)
                    Soft_Field(label: l("Civil ID (owner / accountant only)", "الرقم المدني (للمالك والمحاسب فقط)"),
                               text: Binding(get: { vm.form.nationalId }, set: { vm.form.nationalId = String(Plate_Key.toWesternDigits($0).filter(\.isNumber).prefix(12)) }),
                               placeholder: l("12 digits", "١٢ رقماً"), keyboard: .numberPad)
                case 1:
                    Soft_Field(label: l("Job title", "المسمى الوظيفي"), text: $vm.form.jobTitle, placeholder: l("Mechanic, washer, cashier…", "ميكانيكي، غسيل، كاشير…"))
                    Car_Picker(label: l("Employment", "نوع التوظيف"), selection: $vm.form.employmentType,
                               options: [("full_time", l("Full time", "دوام كامل")), ("part_time", l("Part time", "دوام جزئي")), ("contract", l("Contract", "عقد"))])
                    if vm.branches.isEmpty {
                        Info_Note(text: l("Add a branch first (Station setup).", "أضف فرعاً أولاً (إعداد المحطة)."), color: Car_Colors.orange)
                    } else {
                        Car_Picker(label: l("Branch", "الفرع"), selection: $vm.form.branchId, options: vm.branches.map { (Optional($0.id), $0.name) })
                        if let b = vm.branches.first(where: { $0.id == f.branchId }) {
                            Text(b.geofence.map { l("Check-in area \($0.radiusM) m", "نطاق الحضور \($0.radiusM) م") } ?? l("No check-in area yet", "لا يوجد نطاق بعد"))
                                .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                        }
                    }
                case 2:
                    Soft_Field(label: l("Username (empty = suggested)", "اسم المستخدم (فارغ = مقترح)"),
                               text: Binding(get: { vm.form.username }, set: { vm.form.username = $0.lowercased().trimmingCharacters(in: .whitespaces) }))
                    Soft_Field(label: l("Email (optional)", "البريد الإلكتروني (اختياري)"), text: $vm.form.email, placeholder: "name@example.com", keyboard: .emailAddress,
                               error: !f.emailOk ? l("Type a valid email to send the link by email.", "اكتب بريداً صحيحاً لإرسال الرابط عبره.") : nil)
                    Car_Picker(label: l("Send the activation link by", "إرسال رابط التفعيل عبر"), selection: $vm.form.inviteBy,
                               options: [("sms", l("SMS to the mobile", "رسالة نصية للهاتف")), ("email", l("Email", "البريد الإلكتروني"))])
                    Car_Picker(label: l("Access role", "دور الصلاحيات"), selection: $vm.form.role,
                               options: ["worker", "branch_manager", "accountant"].map { ($0, roleLabel($0)) })
                    Text(f.role == "worker" ? l("Check-in, own orders", "الحضور وطلباته")
                         : f.role == "branch_manager" ? l("Whole branch, team", "الفرع والفريق")
                         : l("Money and reports (needs 2-step)", "المال والتقارير (يتطلب التحقق بخطوتين)"))
                        .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                case 3:
                    Glass_Card {
                        Text(l("Work days", "أيام العمل")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                        let days: [(Int, String)] = [(6, l("Sat", "السبت")), (0, l("Sun", "الأحد")), (1, l("Mon", "الاثنين")), (2, l("Tue", "الثلاثاء")), (3, l("Wed", "الأربعاء")), (4, l("Thu", "الخميس")), (5, l("Fri", "الجمعة"))]
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 8) {
                            ForEach(days, id: \.0) { d in
                                let on = f.workDays.contains(d.0)
                                Button {
                                    if on { vm.form.workDays.remove(d.0) } else { vm.form.workDays.insert(d.0) }
                                } label: {
                                    Text(d.1).font(Car_Font.label).frame(maxWidth: .infinity, minHeight: 38)
                                        .foregroundStyle(on ? .white : Car_Colors.textSecondary)
                                        .background(on ? Car_Colors.teal : Car_Colors.background, in: RoundedRectangle(cornerRadius: 12))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        HStack(spacing: 10) {
                            Soft_Field(label: l("Starts", "يبدأ"), text: Binding(get: { vm.form.shiftStart }, set: { vm.form.shiftStart = String($0.prefix(5)) }), placeholder: "08:00", keyboard: .numbersAndPunctuation)
                            Soft_Field(label: l("Ends", "ينتهي"), text: Binding(get: { vm.form.shiftEnd }, set: { vm.form.shiftEnd = String($0.prefix(5)) }), placeholder: "16:00", keyboard: .numbersAndPunctuation)
                        }
                    }
                default:
                    Glass_Card {
                        Key_Value(key: l("Name", "الاسم"), value: f.fullNameEn)
                        Key_Value(key: l("Mobile", "الهاتف"), value: f.phone)
                        Key_Value(key: l("Job", "الوظيفة"), value: f.jobTitle.isEmpty ? "—" : f.jobTitle)
                        Key_Value(key: l("Branch", "الفرع"), value: vm.branches.first { $0.id == f.branchId }?.name ?? "—")
                        Key_Value(key: l("Access", "الصلاحية"), value: roleLabel(f.role))
                        Key_Value(key: l("Shift", "الوردية"), value: "\(f.shiftStart) – \(f.shiftEnd) · \(f.workDays.count) \(l("days", "أيام"))")
                        Key_Value(key: l("Activation link", "رابط التفعيل"), value: f.inviteBy == "email" ? f.cleanEmail : f.phone)
                        Text(l("They get a one-time link (it expires) to choose their own password, with the station code and username. Face enrolment is next.",
                               "يصلهم رابط لمرة واحدة (تنتهي صلاحيته) لاختيار كلمة المرور بأنفسهم، مع رمز المحطة واسم المستخدم. ثم تسجيل الوجه."))
                            .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    }
                }
            }
            .transition(.opacity)
        } bottom: {
            Floating_Action_Bar {
                if step < 4 {
                    Car_Button(title: l("Next", "التالي"), enabled: f.stepOk(step)) {
                        if step == 2 { Task { await vm.suggestUsername() } }
                        withAnimation(Car_Shape.screenMotion) { step += 1 }
                    }
                } else {
                    Car_Button(title: vm.busy ? l("Sending…", "جارٍ الإرسال…") : l("Add & send invite", "إضافة وإرسال الدعوة"), systemImage: "person.badge.plus", busy: vm.busy) {
                        Task { await vm.submit() }
                    }
                }
            }
        }
    }
}

/* ===================================================================== W3 profile */

struct Worker_Profile_Screen: View {
    let dest: Dest
    var body: some View { Needs_Worker(dest: dest) { Worker_Profile_Body(workerId: $0) } }
}

private struct Worker_Profile_Body: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let workerId: String
    @State private var vm: Worker_View_Model?
    @State private var tab = 0

    var body: some View {
        let w = vm?.worker
        Car_Page(title: w?.fullNameEn ?? Screen.w3.title,
                 subtitle: w.map { [$0.jobTitle, $0.primaryBranch?.name].compactMap { $0 }.joined(separator: " · ") },
                 onBack: { nav.back() },
                 actions: [Page_Action(systemImage: "arrow.clockwise", label: l("Reload", "تحديث")) { Task { await vm?.load() } }]) {
            if let e = vm?.error { Error_Note(text: e.text) }
            if let w, let vm {
                HStack(spacing: 16) {
                    Avatar_View(name: w.fullNameEn, size: 72)
                    VStack(alignment: .leading, spacing: 6) {
                        let s = workerStatusLabel(w.status)
                        Status_Pill(text: s.0, color: s.1.color)
                        Text("@\(w.username) · \(w.employeeCode)").font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                    }
                    Spacer()
                }
                Pill_Tabs(options: [(0, l("Overview", "نظرة عامة")), (1, l("Schedule", "المواعيد")), (2, l("Security", "الأمان"))],
                          selection: Binding(get: { tab }, set: { if $0 == 2 { nav.open(.w5) } else { tab = $0 } }))
                Glass_Card {
                    if tab == 0 {
                        Key_Value(key: l("Role", "الدور"), value: w.roles.map(roleLabel).joined(separator: ", "))
                        Key_Value(key: l("Mobile", "الهاتف"), value: w.phone ?? "—")
                        Key_Value(key: l("Branches", "الفروع"), value: w.branches.map(\.name).joined(separator: ", "))
                        Key_Value(key: l("Face", "الوجه"), value: vm.face?.enrolled == true ? l("Enrolled", "مسجل") : l("Not enrolled", "غير مسجل"))
                        Key_Value(key: l("First password changed", "تم تغيير أول كلمة مرور"), value: w.mustChangePassword ? l("Not yet", "ليس بعد") : l("Yes", "نعم"))
                        if let c = w.confidential {
                            Key_Value(key: l("Civil ID", "الرقم المدني"), value: c.nationalId ?? "—")
                            Key_Value(key: l("Base pay", "الراتب الأساسي"), value: c.payBase.map { String(format: "%.3f KWD", $0) } ?? "—")
                        }
                    } else if w.schedule.isEmpty {
                        Text(l("No schedule", "لا يوجد جدول")).foregroundStyle(Car_Colors.textSecondary)
                    } else {
                        ForEach(Array(w.schedule.enumerated()), id: \.offset) { _, sh in
                            Key_Value(key: dayName(sh.weekday), value: "\(sh.start) – \(sh.end)")
                        }
                    }
                }
                if w.status == "active" {
                    HStack(spacing: 10) {
                        Ghost_Button(title: vm.face?.enrolled == true ? l("Re-enroll face", "إعادة تسجيل الوجه") : l("Enroll face", "تسجيل الوجه"), systemImage: "faceid") { nav.open(.w4) }
                        Ghost_Button(title: l("Deactivate", "إيقاف"), systemImage: "nosign", color: Car_Colors.orange) { nav.open(.w6) }
                    }
                }
            } else if vm?.loading != false {
                Loading_View()
            }
        }
        .task {
            if vm == nil { vm = Worker_View_Model(api: app.api, workerId: workerId) }
            await vm?.load()
        }
    }
}

/* ===================================================================== W4 face enrollment */

struct Face_Enroll_Screen: View {
    let dest: Dest
    var body: some View { Needs_Worker(dest: dest) { Face_Enroll_Body(workerId: $0) } }
}

private struct Face_Enroll_Body: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let workerId: String
    @State private var vm: Worker_View_Model?
    @State private var camera = Camera_Session(position: .front)
    @State private var consent = false
    @State private var cameraOk = false
    /// 0 idle, 1...4 capturing, 5 sending / done.
    @State private var captured = 0

    var body: some View {
        let done = vm?.done == true && vm?.face?.enrolled == true && captured == 5
        let prompt: String = {
            if done { return l("Face template saved (encrypted)", "تم حفظ قالب الوجه (مشفّر)") }
            if captured == 0 { return l("Ask the worker to look straight at the camera", "اطلب من الموظف النظر مباشرة إلى الكاميرا") }
            if captured >= 5 { return l("Checking on the server…", "جارٍ التحقق على الخادم…") }
            return l("Hold still and look at the camera", "اثبت وانظر إلى الكاميرا")
        }()
        Car_Page(title: Screen.w4.title, subtitle: vm?.worker?.fullNameEn, onBack: { nav.back() }) {
            HStack(spacing: 8) {
                Scan_Chip(text: l("Server face model", "نموذج الوجه على الخادم"), color: Car_Colors.teal, live: (1...4).contains(captured))
                if consent { Scan_Chip(text: l("Consent given", "تمت الموافقة"), color: Car_Colors.teal) }
            }
            .frame(maxWidth: .infinity)
            if let e = vm?.error { Error_Note(text: e.text) }
            if !consent {
                Glass_Card {
                    Text(l("Consent (read it to the worker)", "الموافقة (اقرأها للموظف)")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                    Text(l("Your face is used only to confirm your attendance at this station. We keep a mathematical template, never your photo. It is encrypted, never shared with other stations, and deleted 30 days after you leave. You can ask to delete it at any time.",
                           "يُستخدم وجهك فقط لتأكيد حضورك في هذه المحطة. نحتفظ بقالب رياضي وليس بصورتك. القالب مشفّر ولا يُشارك مع أي محطة أخرى، ويُحذف بعد ٣٠ يوماً من مغادرتك. يمكنك طلب حذفه في أي وقت."))
                        .font(Car_Font.body).foregroundStyle(Car_Colors.navyInk)
                }
            } else {
                if cameraOk && !done {
                    Camera_Preview(session: camera.session)
                        .clipShape(Circle())
                        .aspectRatio(1, contentMode: .fit)
                        .padding(.horizontal, 40)
                }
                Text(prompt).font(Car_Font.headline).foregroundStyle(Car_Colors.navy).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                Glass_Card(padding: 14) {
                    ForEach([l("One face only", "وجه واحد فقط"), l("Sharp & well lit", "واضح ومضاء"), l("Looking straight", "ينظر للأمام"), l("Live person", "شخص حي")], id: \.self) { c in
                        Verify_Row(ok: done ? true : nil, text: c + " · " + l("checked on the server", "يُتحقق منه على الخادم"))
                    }
                    Text(l("Only an encrypted face template is stored, never the photo.", "يُحفظ قالب الوجه مشفراً فقط، وليس الصورة."))
                        .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                }
            }
        } bottom: {
            Floating_Action_Bar {
                if done {
                    Car_Button(title: tr("done"), systemImage: "checkmark.circle") { nav.back() }
                } else if !consent {
                    Car_Button(title: l("The worker agrees", "الموظف موافق"), systemImage: "checkmark.circle") {
                        consent = true
                        Task { await openCamera() }
                    }
                } else if !cameraOk {
                    Car_Button(title: l("Allow the camera", "اسمح بالكاميرا"), systemImage: "camera") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                } else if captured == 0 {
                    Car_Button(title: l("Start enrollment", "ابدأ التسجيل"), systemImage: "faceid") { Task { await capture() } }
                } else {
                    Car_Button(title: l("Capturing…", "جارٍ الالتقاط…"), busy: true) {}
                }
            }
        }
        .task {
            if vm == nil { vm = Worker_View_Model(api: app.api, workerId: workerId) }
            await vm?.load()
        }
        .onDisappear { camera.stop() }
    }

    private func openCamera() async {
        cameraOk = await Camera_Session.requestAccess()
        if cameraOk { _ = await camera.start() }
    }

    /// 4 frontal shots: 900 ms, then every 500 ms. At least 3 are needed.
    private func capture() async {
        captured = 1
        var frames: [Data] = []
        for i in 0..<4 {
            try? await Task.sleep(nanoseconds: (i == 0 ? 900 : 500) * 1_000_000)
            if let shot = await faceShot(camera) { frames.append(shot) }
            captured = i + 1
        }
        captured = 5
        guard frames.count >= 3, let vm else { captured = 0; return }
        await vm.enrolFace(frames)
        if vm.error != nil { captured = 0 }
    }
}

/* ===================================================================== W5 account & security */

struct Account_Security_Screen: View {
    let dest: Dest
    var body: some View { Needs_Worker(dest: dest) { Account_Security_Body(workerId: $0) } }
}

private struct Account_Security_Body: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let workerId: String
    @State private var vm: Worker_View_Model?

    var body: some View {
        let w = vm?.worker
        Car_Page(title: Screen.w5.title, subtitle: w?.fullNameEn, onBack: { nav.back() }) {
            if let vm {
                if let e = vm.error { Error_Note(text: e.text) }
                if let sent = vm.linkSent {
                    Glass_Card {
                        Car_Row(title: sent.sentBy == "email" ? l("New-password link sent by email", "تم إرسال رابط كلمة المرور بالبريد") : l("New-password link sent by SMS", "تم إرسال رابط كلمة المرور برسالة نصية"),
                                subtitle: l("They were signed out everywhere. Valid until \(shortDate(sent.expiresAt)).", "تم تسجيل خروجه من كل الأجهزة. صالح حتى \(shortDate(sent.expiresAt))."),
                                systemImage: "checkmark.circle")
                        Ghost_Button(title: l("OK", "حسناً")) { vm.dismissLink() }
                    }
                }
                Glass_Card(padding: 8) {
                    Car_Row(title: l("Send new-password link by SMS", "إرسال رابط كلمة مرور جديدة برسالة"), subtitle: l("They choose their own password", "يختار كلمة المرور بنفسه"), systemImage: "message") {
                        if !vm.busy { Task { await vm.resetPassword(by: "sms") } }
                    }
                    Car_Row(title: l("Send new-password link by email", "إرسال رابط كلمة مرور جديدة بالبريد"), subtitle: l("Needs an email on the account", "يتطلب بريداً في الحساب"), systemImage: "envelope") {
                        if !vm.busy { Task { await vm.resetPassword(by: "email") } }
                    }
                    Car_Row(title: l("Reset face", "إعادة تعيين الوجه"),
                            subtitle: vm.face?.enrolled == true ? l("Deletes the template; enroll again", "يحذف القالب؛ سجّل مرة أخرى") : l("Not enrolled", "غير مسجل"),
                            systemImage: "faceid") {
                        if vm.face?.enrolled == true { Task { await vm.removeFace() } } else { nav.open(.w4) }
                    }
                    if access.can(.acc19) {
                        Car_Row(title: Screen.acc19.title, subtitle: l("Role and check-in branches", "الدور وفروع الحضور"), systemImage: Screen.acc19.info.icon) { nav.open(.acc19) }
                    }
                }
                Section_Title(text: l("Phones", "الأجهزة"))
                Glass_Card(padding: 8) {
                    if vm.devices.isEmpty {
                        Text(l("Not signed in on any phone", "غير مسجل الدخول على أي جهاز")).foregroundStyle(Car_Colors.textSecondary).padding(10)
                    }
                    ForEach(vm.devices) { d in
                        Car_Row(title: d.model ?? d.platform, subtitle: d.signedIn ? l("Signed in", "مسجل الدخول") : l("Signed out", "تم الخروج"),
                                systemImage: "iphone", trailing: d.signedIn ? l("Sign out", "خروج") : nil, showsChevron: false,
                                action: d.signedIn ? { Task { await vm.signOutDevice(d.deviceId) } } : nil)
                    }
                }
                if let w {
                    Section_Title(text: l("Danger zone", "منطقة الخطر"))
                    Glass_Card(padding: 8) {
                        if w.status == "suspended" {
                            Car_Row(title: l("Reactivate", "إعادة التفعيل"), subtitle: l("They can sign in again", "يمكنه الدخول مجدداً"), systemImage: "checkmark.circle") {
                                Task { await vm.reactivate() }
                            }
                        } else if w.status == "active" {
                            Car_Row(title: l("Suspend", "إيقاف مؤقت"), subtitle: l("Signs out everywhere immediately", "يسجل الخروج من كل الأجهزة فوراً"), systemImage: "exclamationmark.triangle", tint: Car_Colors.orange) {
                                Task { await vm.suspend("suspended from app") }
                            }
                        }
                        if w.status != "deactivated" {
                            Car_Row(title: l("Deactivate", "إلغاء التفعيل"), subtitle: l("End of employment; frees the seat", "انتهاء العمل؛ يحرر المقعد"), systemImage: "nosign", tint: Car_Colors.orange) {
                                nav.open(.w6)
                            }
                        }
                    }
                }
            } else {
                Loading_View()
            }
        }
        .task {
            if vm == nil { vm = Worker_View_Model(api: app.api, workerId: workerId) }
            await vm?.load()
        }
    }
}

/* ===================================================================== W6 deactivate */

struct Deactivate_Screen: View {
    let dest: Dest
    var body: some View { Needs_Worker(dest: dest) { Deactivate_Body(workerId: $0) } }
}

private struct Deactivate_Body: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    let workerId: String
    @State private var vm: Worker_View_Model?
    @State private var reason: String?
    @State private var endDate = Date_Format.day()

    var body: some View {
        let dateOk = endDate.range(of: "^\\d{4}-\\d{2}-\\d{2}$", options: .regularExpression) != nil
        Car_Page(title: Screen.w6.title, subtitle: vm?.worker?.fullNameEn, onBack: { nav.back() }) {
            if let e = vm?.error { Error_Note(text: e.text) }
            Car_Picker(label: l("Reason", "السبب"), selection: $reason,
                       options: [(String?.none, "—"), ("Resigned", l("Resigned", "استقال")), ("Contract ended", l("Contract ended", "انتهى العقد")),
                                 ("Dismissed", l("Dismissed", "فُصل")), ("Other", l("Other", "أخرى"))])
            Soft_Field(label: l("Last working day (YYYY-MM-DD)", "آخر يوم عمل (سنة-شهر-يوم)"),
                       text: Binding(get: { endDate }, set: { endDate = String(Plate_Key.toWesternDigits($0).prefix(10)) }), keyboard: .numbersAndPunctuation)
            Glass_Card {
                Key_Value(key: l("Open orders to reassign", "طلبات مفتوحة لإعادة الإسناد"), value: "0")
                Text(l("The server refuses deactivation while a job is still open.", "الخادم يرفض الإيقاف إذا وُجد عمل مفتوح."))
                    .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
            }
            Text(l("They are signed out on every phone, the seat is freed and the face template is deleted after 30 days. History stays for reports.",
                   "سيتم تسجيل خروجه من كل الأجهزة وتحرير المقعد وحذف قالب الوجه بعد ٣٠ يوماً. يبقى السجل للتقارير."))
                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center).frame(maxWidth: .infinity)
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: vm?.busy == true ? l("Saving…", "جارٍ الحفظ…") : l("Deactivate account", "إلغاء تفعيل الحساب"), busy: vm?.busy == true,
                           enabled: reason != nil && dateOk, color: Car_Colors.orange) {
                    guard let r = reason, let vm else { return }
                    Task {
                        await vm.deactivate(endDate: endDate, reason: r)
                        if vm.done && vm.worker?.status == "deactivated" { nav.back(); nav.back() }
                    }
                }
            }
        }
        .task {
            if vm == nil { vm = Worker_View_Model(api: app.api, workerId: workerId) }
            await vm?.load()
        }
    }
}
