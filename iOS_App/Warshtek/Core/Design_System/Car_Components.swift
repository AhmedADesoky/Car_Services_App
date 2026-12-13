import SwiftUI

/* Shared building blocks, mirroring Android `Car_Ui_Kit`. Every component reads its text from the caller,
   so the same views serve English and Arabic; layout flips automatically under `.rightToLeft`. */

// MARK: - Page

/// A screen: title bar with optional back + actions, scrollable content, optional bottom bar.
struct Car_Page<Content: View, Bottom: View>: View {
    let title: String
    var subtitle: String? = nil
    var onBack: (() -> Void)? = nil
    var actions: [Page_Action] = []
    var scrolls: Bool = true
    @ViewBuilder var content: () -> Content
    @ViewBuilder var bottom: () -> Bottom

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                if let onBack {
                    Button(action: onBack) {
                        Image(systemName: "chevron.backward")
                            .font(.system(size: 17, weight: .bold))
                            .foregroundStyle(Car_Colors.navy)
                            .frame(width: 40, height: 40)
                            .background(Car_Colors.surface, in: Circle())
                    }
                    .accessibilityLabel(tr("back"))
                    .accessibilityIdentifier("page_back")
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(Car_Font.title).foregroundStyle(Car_Colors.navy).lineLimit(1)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
                ForEach(actions) { action in
                    Button(action: action.run) {
                        Image(systemName: action.systemImage)
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Car_Colors.navy)
                            .frame(width: 40, height: 40)
                            .background(Car_Colors.surface, in: Circle())
                    }
                    .accessibilityLabel(action.label)
                }
            }
            .padding(.horizontal, 18)
            .padding(.top, 8)
            .padding(.bottom, 10)

            if scrolls {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) { content() }
                        .padding(.horizontal, 18)
                        .padding(.bottom, 120)
                }
                .scrollDismissesKeyboard(.interactively)
            } else {
                VStack(alignment: .leading, spacing: 14) { content() }
                    .padding(.horizontal, 18)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
        }
        .background(Car_Colors.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) { bottom() }
        .toolbar(.hidden, for: .navigationBar)
    }
}

extension Car_Page where Bottom == EmptyView {
    init(title: String, subtitle: String? = nil, onBack: (() -> Void)? = nil, actions: [Page_Action] = [], scrolls: Bool = true,
         @ViewBuilder content: @escaping () -> Content) {
        self.init(title: title, subtitle: subtitle, onBack: onBack, actions: actions, scrolls: scrolls, content: content, bottom: { EmptyView() })
    }
}

struct Page_Action: Identifiable {
    let id = UUID()
    let systemImage: String
    let label: String
    let run: () -> Void
}

// MARK: - Cards

struct Glass_Card<Content: View>: View {
    var padding: CGFloat = 16
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content() }
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: Car_Shape.card, style: .continuous))
            .shadow(color: Car_Colors.navy.opacity(0.06), radius: 12, x: 0, y: 4)
    }
}

struct Navy_Card<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content() }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(.white)
            .background(
                LinearGradient(colors: [Car_Colors.navy, Car_Colors.navyInk], startPoint: .topLeading, endPoint: .bottomTrailing),
                in: RoundedRectangle(cornerRadius: Car_Shape.card, style: .continuous))
    }
}

// MARK: - Buttons

struct Car_Button: View {
    let title: String
    var systemImage: String? = nil
    var busy: Bool = false
    var enabled: Bool = true
    var color: Color = Car_Colors.teal
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if busy { ProgressView().tint(.white) }
                else if let systemImage { Image(systemName: systemImage) }
                Text(title).font(Car_Font.bodyBold)
            }
            .frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(.white)
            .background((enabled && !busy) ? color : Car_Colors.outline, in: RoundedRectangle(cornerRadius: Car_Shape.button, style: .continuous))
        }
        .disabled(!enabled || busy)
    }
}

struct Ghost_Button: View {
    let title: String
    var systemImage: String? = nil
    var color: Color = Car_Colors.navy
    var enabled: Bool = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage { Image(systemName: systemImage) }
                Text(title).font(Car_Font.bodyBold)
            }
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(enabled ? color : Car_Colors.outline)
            .overlay(RoundedRectangle(cornerRadius: Car_Shape.button, style: .continuous).stroke(Car_Colors.divider, lineWidth: 1.5))
        }
        .disabled(!enabled)
    }
}

/// The bar pinned to the bottom of a page for its main action.
struct Floating_Action_Bar<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(spacing: 8) { content() }
            .padding(.horizontal, 18)
            .padding(.top, 10)
            .padding(.bottom, 8)
            .background(.ultraThinMaterial)
    }
}

// MARK: - Fields

struct Soft_Field: View {
    let label: String
    @Binding var text: String
    var placeholder: String = ""
    var secure: Bool = false
    var keyboard: UIKeyboardType = .default
    var capitalization: TextInputAutocapitalization = .never
    var error: String? = nil
    var hint: String? = nil
    var axis: Axis = .horizontal
    var identifier: String? = nil
    @State private var reveal = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !label.isEmpty { Text(label).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary) }
            HStack {
                Group {
                    if secure && !reveal {
                        SecureField(placeholder, text: $text)
                    } else {
                        TextField(placeholder, text: $text, axis: axis)
                    }
                }
                .font(Car_Font.body)
                .keyboardType(keyboard)
                .textInputAutocapitalization(capitalization)
                .autocorrectionDisabled()
                .accessibilityIdentifier(identifier ?? label)
                if secure {
                    Button { reveal.toggle() } label: {
                        Image(systemName: reveal ? "eye.slash" : "eye").foregroundStyle(Car_Colors.textSecondary)
                    }
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: Car_Shape.field, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Car_Shape.field, style: .continuous)
                .stroke(error == nil ? Car_Colors.divider : Car_Colors.danger, lineWidth: 1.2))
            if let error { Text(error).font(Car_Font.small).foregroundStyle(Car_Colors.danger) }
            else if let hint { Text(hint).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary) }
        }
    }
}

/// A labelled picker from a fixed list.
struct Car_Picker<T: Hashable>: View {
    let label: String
    @Binding var selection: T
    let options: [(T, String)]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
            Menu {
                ForEach(options.indices, id: \.self) { i in
                    Button(options[i].1) { selection = options[i].0 }
                }
            } label: {
                HStack {
                    Text(options.first(where: { $0.0 == selection })?.1 ?? "").font(Car_Font.body).foregroundStyle(Car_Colors.navy)
                    Spacer()
                    Image(systemName: "chevron.down").foregroundStyle(Car_Colors.textSecondary)
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
                .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: Car_Shape.field, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Car_Shape.field, style: .continuous).stroke(Car_Colors.divider, lineWidth: 1.2))
            }
        }
    }
}

// MARK: - Rows and text

struct Section_Title: View {
    let text: String
    var trailing: String? = nil
    var onTrailing: (() -> Void)? = nil
    var body: some View {
        HStack {
            Text(text).font(Car_Font.headline).foregroundStyle(Car_Colors.navy)
            Spacer()
            if let trailing, let onTrailing {
                Button(trailing, action: onTrailing).font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            }
        }
        .padding(.top, 6)
    }
}

struct Key_Value: View {
    let key: String
    let value: String
    var strong: Bool = false
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(key).font(Car_Font.body).foregroundStyle(Car_Colors.textSecondary)
            Spacer(minLength: 12)
            Text(value).font(strong ? Car_Font.headline : Car_Font.bodyBold).foregroundStyle(Car_Colors.navy).multilineTextAlignment(.trailing)
        }
    }
}

struct Car_Row: View {
    let title: String
    var subtitle: String? = nil
    var systemImage: String? = nil
    var trailing: String? = nil
    var showsChevron: Bool = true
    var tint: Color = Car_Colors.teal
    var action: (() -> Void)? = nil

    var body: some View {
        let row = HStack(spacing: 12) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 38, height: 38)
                    .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy).multilineTextAlignment(.leading)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.leading)
                }
            }
            Spacer(minLength: 8)
            if let trailing { Text(trailing).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy) }
            if action != nil && showsChevron {
                Image(systemName: "chevron.forward").font(.system(size: 13, weight: .bold)).foregroundStyle(Car_Colors.outline)
            }
        }
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        if let action { Button(action: action) { row }.buttonStyle(.plain) } else { row }
    }
}

struct Toggle_Row: View {
    let title: String
    var subtitle: String? = nil
    @Binding var isOn: Bool
    var enabled: Bool = true
    var body: some View {
        Toggle(isOn: $isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                if let subtitle { Text(subtitle).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary) }
            }
        }
        .tint(Car_Colors.teal)
        .disabled(!enabled)
        .padding(.vertical, 4)
    }
}

// MARK: - Status and tabs

struct Status_Pill: View {
    let text: String
    var color: Color = Car_Colors.teal
    var body: some View {
        Text(text)
            .font(Car_Font.tiny)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .foregroundStyle(color == Car_Colors.amber ? Car_Colors.orangeDark : color)
            .background(color.opacity(0.16), in: Capsule())
    }
}

/// Order status label + colour (Android `statusLabel`).
enum Order_Status {
    static func label(_ status: String) -> String {
        switch status {
        case "open": return l("Waiting", "بالانتظار")
        case "in_progress": return l("In progress", "قيد العمل")
        case "ready": return l("Ready to pay", "جاهز للدفع")
        case "closed": return l("Paid", "مدفوع")
        case "cancelled": return l("Cancelled", "ملغي")
        default: return status
        }
    }
    static func color(_ status: String) -> Color {
        switch status {
        case "open": return Car_Colors.amber
        case "in_progress": return Car_Colors.teal
        case "ready": return Car_Colors.orange
        case "closed": return Car_Colors.navy
        default: return Car_Colors.outline
        }
    }
}

/// Horizontal capsule filters ("Active / Waiting / In progress …").
struct Pill_Tabs<T: Hashable>: View {
    let options: [(T, String)]
    @Binding var selection: T
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(options.indices, id: \.self) { i in
                    let selected = options[i].0 == selection
                    Button { selection = options[i].0 } label: {
                        Text(options[i].1)
                            .font(Car_Font.label)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 9)
                            .foregroundStyle(selected ? .white : Car_Colors.navy)
                            .background(selected ? Car_Colors.navy : Car_Colors.surface, in: Capsule())
                    }
                }
            }
        }
    }
}

/// Equal-width segments (two to four choices).
struct Segmented_Tabs<T: Hashable>: View {
    let options: [(T, String)]
    @Binding var selection: T
    var body: some View {
        HStack(spacing: 4) {
            ForEach(options.indices, id: \.self) { i in
                let selected = options[i].0 == selection
                Button { selection = options[i].0 } label: {
                    Text(options[i].1)
                        .font(Car_Font.label)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .foregroundStyle(selected ? .white : Car_Colors.navy)
                        .background(selected ? Car_Colors.teal : Color.clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
        .padding(4)
        .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

// MARK: - Figures

struct Stat_Tile: View {
    let label: String
    let value: String
    var systemImage: String? = nil
    var tint: Color = Car_Colors.teal
    var action: (() -> Void)? = nil
    var body: some View {
        let tile = VStack(alignment: .leading, spacing: 6) {
            if let systemImage { Image(systemName: systemImage).foregroundStyle(tint) }
            Text(value).font(Car_Font.title).foregroundStyle(Car_Colors.navy).lineLimit(1).minimumScaleFactor(0.6)
            Text(label).font(Car_Font.tiny).foregroundStyle(Car_Colors.textSecondary).lineLimit(2)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Car_Colors.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        if let action { Button(action: action) { tile }.buttonStyle(.plain) } else { tile }
    }
}

struct Ring_Progress: View {
    let fraction: Double
    var lineWidth: CGFloat = 10
    var color: Color = Car_Colors.teal
    var track: Color = Car_Colors.divider
    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: lineWidth)
            Circle().trim(from: 0, to: max(0, min(1, fraction)))
                .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
    }
}

struct Meter_Bar: View {
    let fraction: Double
    var color: Color = Car_Colors.teal
    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Car_Colors.divider)
                Capsule().fill(color).frame(width: geo.size.width * max(0, min(1, fraction)))
            }
        }
        .frame(height: 8)
    }
}

struct Avatar_View: View {
    let name: String
    var size: CGFloat = 44
    var initials: String {
        let parts = name.split(separator: " ").prefix(2)
        return parts.compactMap { $0.first.map(String.init) }.joined().uppercased()
    }
    var body: some View {
        Text(initials.isEmpty ? "?" : initials)
            .font(.system(size: size * 0.36, weight: .bold))
            .foregroundStyle(Car_Colors.tealDark)
            .frame(width: size, height: size)
            .background(Car_Colors.tealLight, in: Circle())
    }
}

/// A Kuwaiti plate: the code box and the number, always left-to-right (plates read the same in both languages).
struct Kuwait_Plate: View {
    let plateKey: String
    var large: Bool = false
    var body: some View {
        let parts = Plate_Key.split(plateKey)
        HStack(spacing: 0) {
            Text(parts.code)
                .font(.system(size: large ? 26 : 15, weight: .heavy, design: .monospaced))
                .padding(.horizontal, large ? 12 : 7)
                .frame(maxHeight: .infinity)
                .background(Car_Colors.blueTint)
            Rectangle().fill(Car_Colors.navy).frame(width: 1.5)
            Text(parts.number)
                .font(.system(size: large ? 26 : 15, weight: .heavy, design: .monospaced))
                .padding(.horizontal, large ? 14 : 8)
        }
        .foregroundStyle(Car_Colors.navy)
        .fixedSize()
        .frame(height: large ? 52 : 28)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: large ? 10 : 6, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: large ? 10 : 6, style: .continuous).stroke(Car_Colors.navy, lineWidth: 1.5))
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityLabel(plateKey)
    }
}

// MARK: - Feedback

struct Empty_Hint: View {
    let systemImage: String
    let title: String
    var detail: String? = nil
    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: systemImage).font(.system(size: 34)).foregroundStyle(Car_Colors.outline)
            Text(title).font(Car_Font.headline).foregroundStyle(Car_Colors.navy).multilineTextAlignment(.center)
            if let detail { Text(detail).font(Car_Font.small).foregroundStyle(Car_Colors.textSecondary).multilineTextAlignment(.center) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
    }
}

struct Error_Note: View {
    let text: String
    var onRetry: (() -> Void)? = nil
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Car_Colors.danger)
            Text(text).font(Car_Font.small).foregroundStyle(Car_Colors.navy).frame(maxWidth: .infinity, alignment: .leading)
            if let onRetry {
                Button(tr("try_again"), action: onRetry).font(Car_Font.label).foregroundStyle(Car_Colors.teal)
            }
        }
        .padding(12)
        .background(Car_Colors.dangerLight, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityIdentifier("error_note")
    }
}

struct Info_Note: View {
    let text: String
    var systemImage: String = "info.circle.fill"
    var color: Color = Car_Colors.teal
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: systemImage).foregroundStyle(color)
            Text(text).font(Car_Font.small).foregroundStyle(Car_Colors.navy).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// A secret shown once (temporary password, recovery codes): big, selectable, with copy.
struct One_Time_Secret: View {
    let title: String
    let lines: [String]
    var body: some View {
        Glass_Card {
            Text(title).font(Car_Font.label).foregroundStyle(Car_Colors.textSecondary)
            ForEach(lines, id: \.self) { line in
                Text(line).font(.system(size: 20, weight: .bold, design: .monospaced)).foregroundStyle(Car_Colors.navy).textSelection(.enabled)
            }
            Button {
                UIPasteboard.general.string = lines.joined(separator: "\n")
            } label: {
                Label(l("Copy", "نسخ"), systemImage: "doc.on.doc").font(Car_Font.label)
            }
            .tint(Car_Colors.teal)
        }
        .environment(\.layoutDirection, .leftToRight)
    }
}

/// "Step 2 of 5" dots.
struct Step_Dots: View {
    let current: Int
    let total: Int
    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<total, id: \.self) { i in
                Capsule().fill(i <= current ? Car_Colors.teal : Car_Colors.divider)
                    .frame(width: i == current ? 26 : 10, height: 8)
            }
        }
    }
}

/// One check line on the attendance result: icon + text.
struct Verify_Row: View {
    let ok: Bool?
    let text: String
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: ok == nil ? "minus.circle" : (ok! ? "checkmark.circle.fill" : "xmark.circle.fill"))
                .foregroundStyle(ok == nil ? Car_Colors.outline : (ok! ? Car_Colors.teal : Car_Colors.danger))
            Text(text).font(Car_Font.body).foregroundStyle(Car_Colors.navy)
            Spacer()
        }
    }
}

struct Loading_View: View {
    var body: some View {
        ProgressView().tint(Car_Colors.teal).frame(maxWidth: .infinity).padding(.vertical, 30)
    }
}

/// The language switch used on Bind and Sign in (EN ⇄ عربي).
struct Language_Toggle: View {
    let onToggle: () -> Void
    var body: some View {
        Button(action: onToggle) {
            Text(tr("language_toggle"))
                .font(Car_Font.label)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .foregroundStyle(Car_Colors.navy)
                .background(Car_Colors.surface, in: Capsule())
        }
        .accessibilityIdentifier("language_toggle")
    }
}

/// Warshtek logo mark (vector asset) + wordmark.
struct Warshtek_Logo: View {
    var size: CGFloat = 64
    var showsName: Bool = true
    var body: some View {
        VStack(spacing: 8) {
            Image("Warshtek_Logo").resizable().scaledToFit().frame(width: size, height: size)
            if showsName {
                Text(l("Warshtek", "ورشتك")).font(Car_Font.title).foregroundStyle(Car_Colors.navy)
            }
        }
    }
}
