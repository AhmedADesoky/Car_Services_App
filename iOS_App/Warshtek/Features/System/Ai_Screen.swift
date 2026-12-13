import SwiftUI
import Observation

/* ===================================================================== S8 station AI */

@MainActor
@Observable
final class Ai_View_Model {
    private let api: Api_Client
    private let owner: Bool
    private(set) var loading = true
    private(set) var consent = AiConsent()
    private(set) var ai: StationAi?
    private(set) var busy = false
    private(set) var error: UiError?

    init(api: Api_Client, owner: Bool = true) { self.api = api; self.owner = owner }

    func load() async {
        let r = await apiCall { try await self.api.aiConsent() }
        loading = false
        if let c = r.value { consent = c }
        error = r.error
        if owner { await refresh() }
    }

    func refresh() async {
        if let v = await apiCall({ try await self.api.stationAi() }).value { ai = v }
    }

    /// Plate-photo sharing for training. Off deletes photos not used yet.
    func set(_ on: Bool) async {
        guard !busy, !loading else { return }
        busy = true
        error = nil
        let body = AiConsentRequest(plateTraining: on, acceptText: on ? consent.textVersion : nil)
        let r = await apiCall { try await self.api.setAiConsent(body) }
        busy = false
        if let c = r.value { consent = c; if owner { await refresh() } } else { error = r.error }
    }

    /// Owner switch: donate to Warshtek's anonymised training pool. Off deletes what was not used yet.
    func setDonation(_ on: Bool) async {
        guard !busy, !loading else { return }
        busy = true
        error = nil
        let body = AiConsentRequest(plateTraining: consent.plateTraining, dataDonation: on, acceptDonationText: on ? consent.donationTextVersion : nil)
        let r = await apiCall { try await self.api.setAiConsent(body) }
        busy = false
        if let c = r.value { consent = c } else { error = r.error }
    }

    /// Request training, cancel, use a model, set it aside, go back: every answer is the fresh S8 state.
    func act(_ block: () async throws -> StationAi) async {
        guard !busy else { return }
        busy = true
        error = nil
        let r = await apiCall(block)
        busy = false
        if let v = r.value { ai = v } else { error = r.error }
    }

    func requestTraining() async { await act { try await self.api.requestTraining() } }
    func cancelTraining(_ id: String) async { await act { try await self.api.cancelTraining(id) } }
    func promote(_ id: String) async { await act { try await self.api.promoteModel(id) } }
    func reject(_ id: String) async { await act { try await self.api.rejectModel(id) } }
    func rollback() async { await act { try await self.api.rollbackModel() } }
}

func aiPct(_ v: Double?) -> String {
    guard let v else { return "—" }
    var s = String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), v * 100)
    if s.hasSuffix(".0") { s.removeLast(2) }
    return s + "%"
}

struct Ai_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @State private var vm: Ai_View_Model?

    var body: some View {
        Car_Page(title: Screen.ai.title, onBack: { nav.back() }) {
            Navy_Card {
                HStack(spacing: 14) {
                    Image(systemName: "sparkles").font(.title).foregroundStyle(Car_Colors.amber)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l("Plate reading", "قراءة اللوحات")).font(Car_Font.headline)
                        Text(l("On this phone: Apple Vision (\(Plate_Reader.version))", "على هذا الهاتف: Apple Vision (\(Plate_Reader.version))")).foregroundStyle(Car_Colors.tealGlow)
                    }
                }
                Text(l("Not sure? The photo goes to the server reader. Every plate is confirmed by the worker.", "عند عدم التأكد تُرسل الصورة لقارئ الخادم. يؤكد العامل كل لوحة."))
                    .font(Car_Font.small).foregroundStyle(.white.opacity(0.7))
            }
            if let vm { Ai_Body(vm: vm) } else { Loading_View() }
        }
        .task {
            if vm == nil { vm = Ai_View_Model(api: app.api); await vm?.load() }
        }
    }
}

private struct Ai_Body: View {
    let vm: Ai_View_Model

    var body: some View {
        let c = vm.consent
        Glass_Card {
            Text(l("Help improve plate reading", "ساعد في تحسين قراءة اللوحات")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
            Text(l("When ON, after a worker confirms a scanned plate, that one photo and the confirmed plate are shared with Warshtek to train the Kuwaiti plate model. Photos are stored privately, used only for training, and you can switch this OFF at any time - photos not used yet are deleted at once. Tell your customers (sign at the entrance).",
                   "عند التفعيل، بعد أن يؤكد العامل لوحة ممسوحة، تُشارك تلك الصورة واللوحة المؤكدة مع ورشتك لتدريب نموذج اللوحات الكويتية. تُحفظ الصور بشكل خاص وتُستخدم للتدريب فقط، ويمكنك الإيقاف في أي وقت - تُحذف الصور غير المستخدمة فوراً. أبلغ عملاءك (لافتة عند المدخل)."))
                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            Toggle_Row(title: l("Share plate photos for training", "مشاركة صور اللوحات للتدريب"),
                       subtitle: c.setAt.map { l("Changed \(shortDate($0)) · text \(c.textVersion)", "تم التغيير \(shortDate($0)) · النص \(c.textVersion)") },
                       isOn: Binding(get: { c.plateTraining }, set: { v in Task { await vm.set(v) } }), enabled: !vm.busy && !vm.loading)
            if let e = vm.error { Error_Note(text: e.text) }
        }
        Glass_Card {
            Text(l("Help improve Warshtek", "ساعد في تحسين ورشتك")).font(Car_Font.headline).foregroundStyle(Car_Colors.navyInk)
            Text(l("When ON, Warshtek may add your shared plate photos to its anonymised training pool, and - only for workers who agree on their own phone - small face pictures from check-ins. The pool never keeps your station's name, workers' names, branches, location or exact times. It is used only to train Warshtek's AI. Switch it OFF at any time: everything not used in training yet is deleted at once.",
                   "عند التفعيل، يمكن لورشتك إضافة صور اللوحات التي تشاركها إلى مجموعة بيانات تدريب مجهولة الهوية، وصور وجه صغيرة من تسجيل الحضور فقط للعمال الذين يوافقون من هواتفهم. لا تحفظ المجموعة اسم محطتك أو أسماء العمال أو الفروع أو الموقع أو الأوقات الدقيقة. تُستخدم فقط لتدريب ذكاء ورشتك. يمكنك الإيقاف في أي وقت: يُحذف فوراً كل ما لم يُستخدم في التدريب."))
                .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            Toggle_Row(title: l("Donate anonymised data", "التبرع ببيانات مجهولة الهوية"),
                       subtitle: !c.plateTraining ? l("Plate photos are donated only while plate sharing is ON", "تُتبرع صور اللوحات فقط أثناء تفعيل مشاركة اللوحات")
                           : c.donationSetAt.map { l("Changed \(shortDate($0)) · text \(c.donationTextVersion)", "تم التغيير \(shortDate($0)) · النص \(c.donationTextVersion)") },
                       isOn: Binding(get: { c.dataDonation }, set: { v in Task { await vm.setDonation(v) } }), enabled: !vm.busy && !vm.loading)
                .accessibilityIdentifier("donate_data")
        }
        if let ai = vm.ai { Station_Model_Section(ai: ai, vm: vm) }
    }
}

/// S8 part 2 - the station's own plate model, used by the SERVER reader only.
private struct Station_Model_Section: View {
    let ai: StationAi
    let vm: Ai_View_Model

    var body: some View {
        Section_Title(text: l("Your own plate model", "نموذج اللوحات الخاص بك"))
        Glass_Card {
            Key_Value(key: l("Server reader now", "قارئ الخادم الآن"),
                      value: ai.activeVersion.map { l("Your model \($0)", "نموذجك \($0)") } ?? l("Platform model \(ai.platformVersion)", "نموذج المنصة \(ai.platformVersion)"), strong: true)
            if ai.fineTune == nil {
                Text(l("Training a model on your own plates is part of the Pro and Enterprise plans.", "تدريب نموذج على لوحاتك ضمن باقتي Pro و Enterprise."))
                    .font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary)
            } else {
                let n = min(ai.samples.new, ai.samples.needed)
                Text(l("New confirmed photos: \(ai.samples.new) / \(ai.samples.needed)", "صور مؤكدة جديدة: \(ai.samples.new) / \(ai.samples.needed)"))
                    .font(Car_Font.body).foregroundStyle(Car_Colors.navyInk)
                Meter_Bar(fraction: Double(n) / Double(max(1, ai.samples.needed)))
                Text(ai.fineTune == "monthly" ? l("Your plan: one training a month.", "باقتك: تدريب واحد كل شهر.") : l("Your plan: one training every 3 months.", "باقتك: تدريب واحد كل ٣ أشهر."))
                    .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
                if ai.openJob == nil {
                    Car_Button(title: l("Train my model", "درّب نموذجي"), systemImage: "sparkles", busy: vm.busy, enabled: ai.canRequest) { Task { await vm.requestTraining() } }
                    if let why = blocker(n) { Text(why).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary) }
                }
            }
        }
        if let j = ai.openJob {
            Glass_Card(padding: 12) {
                HStack {
                    Car_Row(title: j.status == "queued" ? l("Waiting for training", "بانتظار التدريب") : l("Training in progress", "التدريب جارٍ"),
                            subtitle: l("\(j.samples) photos · asked \(shortDate(j.createdAt)) · usually within a few days", "\(j.samples) صورة · طُلب \(shortDate(j.createdAt)) · عادةً خلال أيام"),
                            systemImage: "clock", showsChevron: false)
                    if j.status == "queued" {
                        Button(tr("cancel")) { Task { await vm.cancelTraining(j.id) } }.font(Car_Font.label).foregroundStyle(Car_Colors.orange).disabled(vm.busy)
                    }
                }
            }
        }
        ForEach(ai.models.filter { $0.status == "candidate" }) { m in
            Navy_Card {
                Text(l("New model \(m.version) is ready", "النموذج الجديد \(m.version) جاهز")).font(Car_Font.headline)
                compare(l("Your station's test photos (\(m.metrics.stationTest?.n ?? 0))", "صور اختبار محطتك (\(m.metrics.stationTest?.n ?? 0))"), m.metrics.stationTest)
                compare(l("Kuwait plates check (\(m.metrics.platformTest?.n ?? 0))", "فحص لوحات الكويت (\(m.metrics.platformTest?.n ?? 0))"), m.metrics.platformTest)
                if m.eligible {
                    HStack(spacing: 10) {
                        Ghost_Button(title: l("Not now", "ليس الآن"), color: .white) { Task { await vm.reject(m.id) } }
                        Car_Button(title: l("Use it", "استخدمه"), busy: vm.busy) { Task { await vm.promote(m.id) } }
                    }
                    Text(l("Used by the server reader at once. You can go back with one tap.", "يستخدمه قارئ الخادم فوراً. يمكنك الرجوع بلمسة واحدة."))
                        .font(Car_Font.label).foregroundStyle(.white.opacity(0.7))
                } else {
                    Text(l("Not better than the model you use now, so it can't be used. Your station keeps the current model.", "ليس أفضل من النموذج الحالي، لذلك لا يمكن استخدامه. تحتفظ محطتك بالنموذج الحالي."))
                        .font(Car_Font.small).foregroundStyle(Car_Colors.tealGlow)
                    Ghost_Button(title: l("OK", "حسناً"), color: .white) { Task { await vm.reject(m.id) } }
                }
            }
        }
        if ai.activeVersion != nil {
            let previous = ai.models.first { $0.status == "previous" }
            Glass_Card(padding: 12) {
                Car_Row(title: l("Go back to the earlier model", "الرجوع للنموذج السابق"),
                        subtitle: previous.map { l("Back to \($0.version)", "العودة إلى \($0.version)") } ?? l("Back to the platform model \(ai.platformVersion)", "العودة لنموذج المنصة \(ai.platformVersion)"),
                        systemImage: "arrow.uturn.backward", action: vm.busy ? nil : { Task { await vm.rollback() } })
            }
        }
        let weeks = ai.accuracy.weekly.filter { $0.scans > 0 }
        if !weeks.isEmpty {
            Section_Title(text: l("Reading accuracy (plates not corrected by the worker)", "دقة القراءة (لوحات لم يصححها العامل)"))
            Glass_Card {
                ForEach(Array(weeks.suffix(8)), id: \.week) { w in
                    HStack(spacing: 8) {
                        Text(shortDate(w.week)).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary).frame(width: 72, alignment: .leading)
                        Meter_Bar(fraction: w.accuracy ?? 0)
                        Text(aiPct(w.accuracy)).font(Car_Font.label).foregroundStyle(Car_Colors.navyInk).frame(width: 56, alignment: .trailing)
                    }
                }
                ForEach(Array(ai.accuracy.byVersion.prefix(3)), id: \.version) { v in
                    Key_Value(key: l("Model \(v.version)", "النموذج \(v.version)"), value: l("\(aiPct(v.accuracy)) of \(v.scans) scans", "\(aiPct(v.accuracy)) من \(v.scans) مسح"))
                }
                Text(l("If accuracy falls 5 points in a week, you get a notification.", "إذا انخفضت الدقة ٥ نقاط في أسبوع ستصلك إشعار."))
                    .font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
            }
        }
    }

    private func blocker(_ n: Int) -> String? {
        guard let b = ai.blockers.first(where: { $0 != "JOB_OPEN" }) else { return nil }
        switch b {
        case "CONSENT_OFF": return l("Switch on photo sharing above to collect photos.", "فعّل مشاركة الصور أعلاه لجمع الصور.")
        case "NOT_ENOUGH_SAMPLES": return l("\(ai.samples.needed - n) more confirmed scans needed.", "يلزم \(ai.samples.needed - n) مسح مؤكد إضافي.")
        case "TOO_SOON": return l("Next training possible on \(shortDate(ai.nextAllowedAt)).", "التدريب التالي ممكن في \(shortDate(ai.nextAllowedAt)).")
        default: return nil
        }
    }

    private func compare(_ label: String, _ s: AiScore?) -> some View {
        HStack {
            Text(label).font(Car_Font.small).foregroundStyle(.white.opacity(0.8))
            Spacer()
            Text("\(aiPct(s?.baseExact)) → ").font(Car_Font.small).foregroundStyle(.white.opacity(0.7))
            Text(aiPct(s?.newExact)).font(Car_Font.bodyBold)
                .foregroundStyle((s?.newExact ?? 0) >= (s?.baseExact ?? 0) ? Car_Colors.tealGlow : Car_Colors.amber)
        }
    }
}
