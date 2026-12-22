import SwiftUI
import UniformTypeIdentifiers

/* ===================================================================== subscription in the shell */

/// The station's trial / paid month from GET /auth/me, and a way to reload it (after paying, after switching plan).
private struct Subscription_Key: EnvironmentKey { static let defaultValue: Subscription? = nil }
private struct Refresh_Session_Key: EnvironmentKey { static let defaultValue: @MainActor () async -> Void = {} }
extension EnvironmentValues {
    var subscription: Subscription? {
        get { self[Subscription_Key.self] }
        set { self[Subscription_Key.self] = newValue }
    }
    var refreshSession: @MainActor () async -> Void {
        get { self[Refresh_Session_Key.self] }
        set { self[Refresh_Session_Key.self] = newValue }
    }
}

/// What the banner says, worked out from the subscription (nil = nothing to show).
struct Banner_State: Equatable {
    let text: String
    let urgent: Bool

    static func from(_ s: Subscription?) -> Banner_State? {
        guard let s else { return nil }
        if let t = s.trial {
            let days = t.daysLeft ?? 0
            switch t.phase {
            case "active":
                return Banner_State(text: days <= 1 ? l("Free trial: last day", "التجربة المجانية: آخر يوم")
                                                    : l("Free trial: \(days) days left", "التجربة المجانية: باقي \(days) يوم"), urgent: days <= 3)
            case "grace":
                return Banner_State(text: l("The trial ended. Choose a plan to keep every feature.", "انتهت التجربة. اختر باقة للاحتفاظ بكل المميزات."), urgent: true)
            case "ended":
                return Banner_State(text: l("You are on the Free plan. Paid features are hidden until you subscribe.", "أنت على الباقة المجانية. المميزات المدفوعة مخفية حتى تشترك."), urgent: true)
            default: break
            }
        }
        if let p = s.paid {
            let days = p.daysLeft ?? 0
            switch p.phase {
            case "due": return Banner_State(text: l("Your plan renews in \(days) days. Pay the invoice to keep it.", "تتجدد باقتك خلال \(days) يوم. ادفع الفاتورة للاحتفاظ بها."), urgent: days <= 3)
            case "grace": return Banner_State(text: l("Your plan's month ended. Pay now to keep every feature.", "انتهى شهر باقتك. ادفع الآن للاحتفاظ بكل المميزات."), urgent: true)
            case "ended": return Banner_State(text: l("You are on the Free plan. Paid features are hidden until you pay.", "أنت على الباقة المجانية. المميزات المدفوعة مخفية حتى تدفع."), urgent: true)
            default: break
            }
        }
        return nil
    }
}

/// Banner with the days left / "choose a plan". The owner (settings.manage) can tap it to open the plan screen.
struct Subscription_Banner: View {
    @Environment(\.subscription) private var subscription
    @Environment(\.access) private var access
    @Environment(Station_Nav.self) private var nav

    var body: some View {
        if let b = Banner_State.from(subscription) {
            let canPay = access.can(.plan)
            Button { if canPay { nav.open(.plan) } } label: {
                HStack(spacing: 10) {
                    Image(systemName: b.urgent ? "exclamationmark.triangle.fill" : "gift.fill")
                    Text(b.text).font(Car_Font.label).multilineTextAlignment(.leading)
                    Spacer(minLength: 4)
                    if canPay { Text(l("Choose a plan", "اختر باقة")).font(Car_Font.label.bold()) }
                }
                .foregroundStyle(.white)
                .padding(12)
                .background(b.urgent ? Car_Colors.orange : Car_Colors.teal, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("subscription_banner")
        }
    }
}

/// Friendly screen when a call was refused because the feature is not in the plan (402 FEATURE_NOT_IN_PLAN).
struct Feature_Locked_Sheet: View {
    @Environment(\.dismiss) private var dismiss
    let canChoosePlan: Bool
    let onChoosePlan: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.circle.fill").font(.system(size: 54)).foregroundStyle(Car_Colors.teal)
            Text(l("Not in your plan", "ليست ضمن باقتك")).font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
            Text(canChoosePlan ? l("This feature is part of a paid plan. Choose a plan to turn it on - your data is kept.",
                                   "هذه الميزة ضمن باقة مدفوعة. اختر باقة لتفعيلها - بياناتك محفوظة.")
                               : l("This feature is part of a paid plan. Ask the station owner to choose a plan.",
                                   "هذه الميزة ضمن باقة مدفوعة. اطلب من مالك المحطة اختيار باقة."))
                .font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center)
            if canChoosePlan {
                Car_Button(title: l("Choose a plan", "اختر باقة"), systemImage: "rosette") { dismiss(); onChoosePlan() }
            }
            Ghost_Button(title: l("Not now", "ليس الآن")) { dismiss() }
        }
        .padding(24)
        .presentationDetents([.medium])
    }
}

/* ===================================================================== S7 plan: choose, pay, invoices */

struct Plan_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.openURL) private var openURL
    @Environment(\.refreshSession) private var refreshSession
    @State private var data: BillingOverview?
    @State private var invoices: [Invoice] = []
    @State private var planCode: String?
    @State private var picked: Set<String> = []
    @State private var busy = false
    @State private var error: UiError?
    @State private var note: String?
    @State private var waitingToken: String?
    @State private var file: Export_File?
    @State private var fileName = ""
    @State private var exporting = false

    private var plan: BillingPlan? { data?.plans.first { $0.code == planCode } }
    private var offered: [BillingFeature] {
        guard let p = plan, let d = data else { return [] }
        return d.features.filter { !p.includedFeatures.contains($0.code) && ($0.needsLimit.map { p.allows($0) } ?? true) }
    }
    private var total: Int {
        guard let p = plan else { return 0 }
        return p.priceMonthlyFils + offered.filter { picked.contains($0.code) }.reduce(0) { $0 + $1.priceMonthlyFils }
    }

    var body: some View {
        Car_Page(title: Screen.plan.title, onBack: { nav.back() }) {
            if let error { Error_Note(text: error.text) }
            if let note { Info_Note(text: note, systemImage: "checkmark.circle.fill") }
            if let d = data {
                currentCard(d)
                if d.payment.practice {
                    Info_Note(text: l("Practice payments: no real money is taken (the payment provider is not connected yet).",
                                      "دفع تجريبي: لا تُخصم أموال حقيقية (مزود الدفع غير متصل بعد)."), color: Car_Colors.amber)
                }
                ForEach(d.openInvoices) { inv in openInvoiceCard(inv) }
                Section_Title(text: l("Choose a plan", "اختر باقة"))
                ForEach(d.plans) { p in planCard(p, current: d.current.planCode == p.code) }
                if !offered.isEmpty {
                    Section_Title(text: l("Add features", "أضف مميزات"))
                    Glass_Card(padding: 8) {
                        ForEach(offered) { f in
                            Toggle_Row(title: "\(l(f.nameEn, f.nameAr)) · \(money(f.priceMonthlyFils))", subtitle: l(f.descriptionEn, f.descriptionAr),
                                       isOn: Binding(get: { picked.contains(f.code) }, set: { on in if on { picked.insert(f.code) } else { picked.remove(f.code) } }),
                                       enabled: !busy)
                        }
                    }
                }
                Plan_Usage_Card()
                if !invoices.isEmpty {
                    Section_Title(text: l("Invoices", "الفواتير"))
                    Glass_Card(padding: 8) {
                        ForEach(invoices) { inv in
                            Car_Row(title: "\(inv.number) · \(money(inv.amountFils))",
                                    subtitle: "\(invoiceStatus(inv.status)) · \(shortDate(inv.periodStart)) – \(shortDate(inv.periodEnd))",
                                    systemImage: "doc.text", trailing: "PDF") { Task { await downloadPdf(inv) } }
                        }
                    }
                }
                Text(l("Card details are typed only on the payment provider's secure page. Warshtek never sees or keeps the card number or CVV.",
                       "تُكتب بيانات البطاقة فقط في صفحة مزود الدفع الآمنة. ورشتك لا ترى ولا تحفظ رقم البطاقة أو رمز CVV."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            } else if error == nil { Loading_View() }
        } bottom: {
            if let p = plan, data?.current.planCode != p.code || !picked.isEmpty || data?.current.status != "active" || data?.current.trial != nil {
                Floating_Action_Bar {
                    Car_Button(title: p.priceMonthlyFils == 0 && picked.isEmpty ? l("Switch to \(l(p.name, p.nameAr ?? p.name))", "التحويل إلى \(l(p.name, p.nameAr ?? p.name))")
                                                                               : l("Pay \(money(total)) / month", "ادفع \(money(total)) شهرياً"),
                               systemImage: "creditcard", busy: busy) { Task { await checkout(p) } }
                }
            }
        }
        .task { await load() }
        .task(id: waitingToken) { await poll() }
        .fileExporter(isPresented: $exporting, document: file, contentType: .pdf, defaultFilename: fileName) { result in
            if case .success(let url) = result { note = l("Saved: \(url.lastPathComponent)", "تم الحفظ: \(url.lastPathComponent)") }
            file = nil
        }
    }

    private func currentCard(_ d: BillingOverview) -> some View {
        let cur = d.plans.first { $0.code == d.current.planCode }
        return Navy_Card {
            Text(l("Current plan", "الباقة الحالية")).font(Car_Font.label).foregroundStyle(Car_Colors.tealGlow)
            Text(cur.map { l($0.name, $0.nameAr ?? $0.name) } ?? d.current.planCode).font(.system(size: 32, weight: .heavy))
            if let t = d.current.trial, t.phase == "active" {
                Text(l("Free trial · \(t.daysLeft ?? 0) days left", "تجربة مجانية · باقي \(t.daysLeft ?? 0) يوم")).foregroundStyle(.white.opacity(0.7))
            } else if let p = d.current.paid, let until = p.paidUntil {
                Text(l("Paid until \(shortDate(until))", "مدفوعة حتى \(shortDate(until))")).foregroundStyle(.white.opacity(0.7))
            }
        }
    }

    private func openInvoiceCard(_ inv: Invoice) -> some View {
        Glass_Card {
            Text(l("Invoice to pay", "فاتورة للدفع")).font(Car_Font.label).foregroundStyle(Car_Colors.orange)
            Key_Value(key: inv.number, value: money(inv.amountFils), strong: true)
            Text("\(shortDate(inv.periodStart)) – \(shortDate(inv.periodEnd))").font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            Car_Button(title: l("Pay now", "ادفع الآن"), systemImage: "creditcard", busy: busy) { Task { await pay(inv) } }
        }
    }

    private func planCard(_ p: BillingPlan, current: Bool) -> some View {
        let selected = planCode == p.code
        return Button { planCode = p.code; picked = picked.filter { code in offered.contains { $0.code == code } } } label: {
            Glass_Card {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(l(p.name, p.nameAr ?? p.name)).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                            if current { Status_Pill(text: l("Current", "الحالية")) }
                        }
                        if let tag = l(p.taglineEn ?? "", p.taglineAr ?? p.taglineEn ?? "").nilIfEmpty {
                            Text(tag).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                        }
                    }
                    Spacer()
                    Text(p.priceMonthlyFils == 0 ? l("Free", "مجانية") : l("\(money(p.priceMonthlyFils)) / mo", "\(money(p.priceMonthlyFils)) / شهر"))
                        .font(Car_Font.bodyBold).foregroundStyle(Car_Colors.teal)
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle").foregroundStyle(selected ? Car_Colors.teal : Car_Colors.outline)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 22).stroke(selected ? Car_Colors.teal : .clear, lineWidth: 2))
        }
        .buttonStyle(.plain)
    }

    private func invoiceStatus(_ s: String) -> String {
        switch s {
        case "paid": return l("Paid", "مدفوعة")
        case "open": return l("To pay", "للدفع")
        case "void": return l("Replaced", "مستبدلة")
        case "expired": return l("Expired", "منتهية")
        default: return s
        }
    }

    private func load() async {
        async let o = apiCall { try await app.api.billing() }
        async let i = apiCall { try await app.api.invoices() }
        let (or, ir) = await (o, i)
        if let d = or.value {
            data = d
            if planCode == nil { planCode = d.current.planCode }
        }
        invoices = ir.value?.items ?? invoices
        error = or.error
    }

    private func checkout(_ p: BillingPlan) async {
        busy = true; error = nil; note = nil
        let body = CheckoutPlanRequest(planCode: p.code, features: picked.sorted())
        let r = await apiCall { try await app.api.checkoutPlan(body) }
        busy = false
        guard let res = r.value else { error = r.error; return }
        await handle(res)
    }

    private func pay(_ inv: Invoice) async {
        busy = true; error = nil; note = nil
        let id = inv.id
        let r = await apiCall { try await app.api.payInvoice(id) }
        busy = false
        guard let res = r.value else { error = r.error; return }
        await handle(res)
    }

    /// Free plan = switched at once. Otherwise the gateway's own page opens in the browser and we check the payment.
    private func handle(_ res: CheckoutPlanResult) async {
        if res.switched {
            note = l("Plan changed.", "تم تغيير الباقة.")
            await refreshSession(); await load()
            return
        }
        guard let link = res.paymentUrl, let url = URL(string: link), let token = res.paymentToken else { error = UiError(code: "NO_BROWSER"); return }
        openURL(url)
        note = l("Finish the payment in the browser, then come back here.", "أكمل الدفع في المتصفح ثم عد إلى هنا.")
        waitingToken = token
    }

    /// Checks the payment every 3 seconds for up to 10 minutes after the payment page opened.
    private func poll() async {
        guard let token = waitingToken else { return }
        for _ in 0..<200 {
            try? await Task.sleep(for: .seconds(3))
            if Task.isCancelled { return }
            let r = await apiCall { try await app.api.checkPayment(PaymentCheckRequest(token: token)) }
            guard let s = r.value else { continue }
            if s.status == "paid" {
                waitingToken = nil
                note = l("Payment received. Thank you! Invoice \(s.number ?? "").", "تم استلام الدفع. شكراً لك! الفاتورة \(s.number ?? "").")
                await refreshSession(); await load()
                return
            }
            if s.status == "failed" {
                waitingToken = nil
                note = nil
                error = UiError(code: "PAYMENT_FAILED", detail: l("The payment did not go through. No money was taken. Try again.", "لم يتم الدفع. لم يُخصم أي مبلغ. حاول مرة أخرى."))
                await load()
                return
            }
        }
        waitingToken = nil
    }

    private func downloadPdf(_ inv: Invoice) async {
        let id = inv.id
        let lang = Language_State.shared.isArabic ? "ar" : "en"
        let r = await apiCall { try await app.api.invoicePdf(id, lang: lang) }
        if let d = r.value { file = Export_File(data: d); fileName = "\(inv.number).pdf"; exporting = true } else { error = r.error }
    }
}

private extension String { var nilIfEmpty: String? { isEmpty ? nil : self } }

/// Usage against the plan's limits (workers, branches, plate scans).
struct Plan_Usage_Card: View {
    @Environment(App_State.self) private var app
    @State private var plan: StationPlan?

    var body: some View {
        Group {
            if let p = plan {
                Glass_Card {
                    Text(l("Usage", "الاستخدام")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
                    usage(l("Workers", "العمال"), p.usage.workers)
                    usage(l("Branches", "الفروع"), p.usage.branches)
                    usage(l("Plate scans this month", "مسح اللوحات هذا الشهر"), p.usage.plateScansThisMonth)
                }
            }
        }
        .task { plan = await apiCall { try await app.api.stationPlan() }.value }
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

/* ===================================================================== 27 accounting reports */

struct Report_Kind: Hashable {
    let code: String
    let en: String
    let ar: String
    let detailEn: String
    let detailAr: String
    let formats: [String]

    static let all: [Report_Kind] = [
        Report_Kind(code: "financial-statements", en: "Financial statements", ar: "القوائم المالية",
                    detailEn: "Profit and loss + financial position (cash, KNET, tax payable, equity)",
                    detailAr: "الأرباح والخسائر + المركز المالي (النقد، كي نت، الضريبة المستحقة، حقوق الملكية)", formats: ["pdf", "xlsx", "xbrl"]),
        Report_Kind(code: "sales-summary", en: "Sales summary", ar: "ملخص المبيعات",
                    detailEn: "Per day: orders, sales, tax, refunds, cash and KNET", detailAr: "لكل يوم: الطلبات والمبيعات والضريبة والمرتجعات والنقد وكي نت", formats: ["pdf", "xlsx"]),
        Report_Kind(code: "trial-balance", en: "Trial balance", ar: "ميزان المراجعة",
                    detailEn: "Every account with debit, credit and balance", detailAr: "كل حساب مع المدين والدائن والرصيد", formats: ["pdf", "xlsx"]),
        Report_Kind(code: "journal", en: "General journal", ar: "دفتر اليومية",
                    detailEn: "Every journal entry with its lines", detailAr: "كل قيد مع بنوده", formats: ["pdf", "xlsx"]),
        Report_Kind(code: "payments", en: "Payments", ar: "المدفوعات",
                    detailEn: "Every payment and refund with method and receipt", detailAr: "كل دفعة ومرتجع مع الطريقة والإيصال", formats: ["pdf", "xlsx"]),
        Report_Kind(code: "orders", en: "Orders and car times", ar: "الطلبات وأوقات السيارات",
                    detailEn: "Car in, started, finished, car out, repair and station time, services, time charge, total",
                    detailAr: "دخول السيارة والبدء والانتهاء والخروج ووقت الإصلاح والبقاء والخدمات ورسوم الوقت والإجمالي", formats: ["pdf", "xlsx"]),
    ]
}

struct Reports_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var report = Report_Kind.all[0]
    @State private var format = "pdf"
    @State private var range = 0          // 0 this month, 1 last month, 2 this year, 3 custom
    @State private var from = Date()
    @State private var to = Date()
    @State private var busy = false
    @State private var error: UiError?
    @State private var saved: String?
    @State private var file: Export_File?
    @State private var fileName = ""
    @State private var exporting = false

    var body: some View {
        Car_Page(title: Screen.reports.title, onBack: { nav.back() }) {
            Glass_Card(padding: 8) {
                ForEach(Report_Kind.all, id: \.self) { r in
                    Button { report = r; if !r.formats.contains(format) { format = "pdf" } } label: {
                        HStack(spacing: 12) {
                            Image(systemName: report == r ? "largecircle.fill.circle" : "circle").foregroundStyle(Car_Colors.teal)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(l(r.en, r.ar)).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navyInk)
                                Text(l(r.detailEn, r.detailAr)).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
                            }
                            Spacer()
                        }
                        .padding(8)
                    }
                    .buttonStyle(.plain)
                }
            }
            Segmented_Tabs(options: report.formats.map { ($0, $0 == "xlsx" ? "Excel" : $0.uppercased()) }, selection: $format)
            if format == "xbrl" {
                Info_Note(text: l("XBRL 2.1 with IFRS tags, in KWD, for accountants and auditors.", "XBRL 2.1 بوسوم IFRS، بالدينار، للمحاسبين والمدققين."))
            }
            Pill_Tabs(options: [(0, l("This month", "هذا الشهر")), (1, l("Last month", "الشهر الماضي")), (2, l("This year", "هذه السنة")), (3, l("Pick dates", "اختر التواريخ"))],
                      selection: $range)
            if range == 3 {
                Glass_Card {
                    DatePicker(l("From", "من"), selection: $from, displayedComponents: .date)
                    DatePicker(l("To", "إلى"), selection: $to, in: from..., displayedComponents: .date)
                }
            }
            if let error { Error_Note(text: error.text) }
            if let saved { Info_Note(text: l("Saved: \(saved)", "تم الحفظ: \(saved)"), systemImage: "checkmark.icloud.fill") }
            Text(l("Amounts in KWD (3 decimals), Kuwait time. Up to 400 days per report. Every download is recorded in the activity log.",
                   "المبالغ بالدينار (٣ خانات)، بتوقيت الكويت. حتى ٤٠٠ يوم لكل تقرير. كل تنزيل يُسجل في سجل النشاط."))
                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
        } bottom: {
            Floating_Action_Bar {
                Car_Button(title: busy ? l("Preparing…", "جارٍ التجهيز…") : l("Download", "تنزيل"), systemImage: "arrow.down.doc", busy: busy) { Task { await download() } }
            }
        }
        .fileExporter(isPresented: $exporting, document: file, contentType: .data, defaultFilename: fileName) { result in
            if case .success(let url) = result { saved = url.lastPathComponent }
            file = nil
        }
    }

    private func span() -> (String, String)? {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = Date_Format.kuwait
        let now = Date()
        let startMonth = cal.date(from: cal.dateComponents([.year, .month], from: now)) ?? now
        switch range {
        case 0: return (Date_Format.day(startMonth), Date_Format.day(now))
        case 1:
            let s = cal.date(byAdding: .month, value: -1, to: startMonth) ?? startMonth
            let e = cal.date(byAdding: .day, value: -1, to: startMonth) ?? startMonth
            return (Date_Format.day(s), Date_Format.day(e))
        case 2: return (Date_Format.day(cal.date(from: cal.dateComponents([.year], from: now)) ?? now), Date_Format.day(now))
        default:
            let days = cal.dateComponents([.day], from: from, to: to).day ?? 0
            guard days >= 0 && days <= 400 else { return nil }
            return (Date_Format.day(from), Date_Format.day(to))
        }
    }

    private func download() async {
        guard let dates = span() else { error = UiError(code: "DATES_INVALID"); return }
        let (f, t) = dates
        busy = true; error = nil; saved = nil
        let lang = Language_State.shared.isArabic ? "ar" : "en"
        let code = report.code, fmt = format
        let r = await apiCall { try await app.api.report(code, format: fmt, from: f, to: t, lang: lang) }
        busy = false
        if let data = r.value {
            let ext = fmt == "xbrl" ? "xbrl" : fmt
            fileName = "\(code)_\(f)_\(t).\(ext)"
            file = Export_File(data: data); exporting = true
        } else { error = r.error }
    }
}

/* ===================================================================== time at the station (owner setting) */

/// Price per started hour for the time a car stays at the station, after some free minutes. Applies to new car-outs.
struct Stay_Pricing_Card: View {
    let pricing: StayPricing
    let busy: Bool
    let onSave: (StayPricing) -> Void
    @State private var enabled = false
    @State private var price = ""
    @State private var free = "60"
    @State private var loaded = false

    var body: some View {
        Glass_Card {
            Toggle_Row(title: l("Charge for time at the station", "رسوم وقت بقاء السيارة"),
                       subtitle: l("Added to the order when the car leaves (second plate scan)", "تُضاف للطلب عند خروج السيارة (المسح الثاني للوحة)"),
                       isOn: $enabled, enabled: !busy)
            if enabled {
                Soft_Field(label: l("Price per hour (KWD)", "السعر لكل ساعة (د.ك)"), text: $price, placeholder: "0.500", keyboard: .decimalPad)
                Soft_Field(label: l("Free minutes first", "دقائق مجانية أولاً"), text: $free, placeholder: "60", keyboard: .numberPad)
                Text(l("Every started hour after the free minutes is charged.", "تُحسب كل ساعة بدأت بعد الدقائق المجانية."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            }
            Car_Button(title: l("Save", "حفظ"), busy: busy, enabled: !enabled || fils != nil) {
                onSave(StayPricing(enabled: enabled, hourlyFils: fils ?? 0, freeMinutes: Int(Plate_Key.toWesternDigits(free)) ?? 0))
            }
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            enabled = pricing.enabled
            price = pricing.hourlyFils > 0 ? String(format: "%.3f", Double(pricing.hourlyFils) / 1000) : ""
            free = String(pricing.freeMinutes)
        }
    }

    private var fils: Int? {
        let v = Double(Plate_Key.toWesternDigits(price).replacingOccurrences(of: ",", with: ".")) ?? 0
        return v > 0 && v <= 1000 ? Int((v * 1000).rounded()) : nil
    }
}

/* ===================================================================== car times on the order */

func durationText(_ seconds: Int?) -> String {
    guard let s = seconds, s >= 0 else { return "—" }
    let m = s / 60
    return m >= 60 ? l("\(m / 60) h \(m % 60) min", "\(m / 60) س \(m % 60) د") : l("\(m) min", "\(m) د")
}

/// Car in (first scan) → car out (second scan), repair time and the time charge.
struct Car_Times_Card: View {
    let order: OrderDetail

    var body: some View {
        Glass_Card {
            Text(l("Car times", "أوقات السيارة")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
            Key_Value(key: l("Car in", "دخول السيارة"), value: order.carInAt.map { "\(shortDate($0)) \(Date_Format.hhmm($0))" } ?? "—")
            Key_Value(key: l("Work started", "بدء العمل"), value: order.startedAt.map { Date_Format.hhmm($0) } ?? "—")
            Key_Value(key: l("Work finished", "انتهاء العمل"), value: order.readyAt.map { Date_Format.hhmm($0) } ?? "—")
            Key_Value(key: l("Car out", "خروج السيارة"), value: order.carOutAt.map { "\(shortDate($0)) \(Date_Format.hhmm($0))" } ?? l("Still here", "ما زالت هنا"))
            Key_Value(key: l("Repair time", "وقت الإصلاح"), value: durationText(order.repairSeconds))
            Key_Value(key: l("Time at the station", "وقت البقاء"), value: durationText(order.stationSeconds), strong: true)
            if let stay = order.stay, stay.amountFils > 0 {
                Key_Value(key: l("Time charge (\(stay.hours) h × \(money(stay.hourlyFils)))", "رسوم الوقت (\(stay.hours) س × \(money(stay.hourlyFils)))"), value: money(stay.amountFils), strong: true)
            }
        }
    }
}
