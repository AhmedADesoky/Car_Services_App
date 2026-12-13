import Foundation

/// Dates arrive as ISO-8601 strings (kept as strings in the models, like Android) and dates as "YYYY-MM-DD".
enum Date_Format {
    static let kuwait = TimeZone(identifier: "Asia/Kuwait") ?? .current

    private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let isoPlain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime]; return f
    }()

    static func parse(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        if let d = isoFractional.date(from: iso) ?? isoPlain.date(from: iso) { return d }
        if iso.count == 10 { return dayFormatter.date(from: iso) }
        return nil
    }

    static func iso(_ date: Date = Date()) -> String { isoFractional.string(from: date) }

    /// "YYYY-MM-DD" in Kuwait time.
    static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = kuwait
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func day(_ date: Date = Date()) -> String { dayFormatter.string(from: date) }

    /// "13 Dec 2026" / "١٣ ديسمبر ٢٠٢٦"; "—" when missing.
    static func short(_ iso: String?, arabic: Bool) -> String {
        guard let d = parse(iso) else { return "—" }
        let f = DateFormatter()
        f.locale = Locale(identifier: arabic ? "ar" : "en_GB")
        f.timeZone = kuwait
        f.setLocalizedDateFormatFromTemplate("dMMMy")
        return f.string(from: d)
    }

    /// "08:05" in the phone's time zone; "—" when missing.
    static func hhmm(_ iso: String?) -> String {
        guard let d = parse(iso) else { return "—" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f.string(from: d)
    }

    /// 75 -> "01:15", 3725 -> "1:02:05"
    static func clock(_ seconds: Int) -> String {
        let s = max(0, seconds)
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) : String(format: "%02d:%02d", s / 60, s % 60)
    }

    /// 485 minutes -> "8:05"
    static func hoursMinutes(_ minutes: Int) -> String { String(format: "%d:%02d", minutes / 60, minutes % 60) }

    /// "just now", "5 min ago", "3 h ago", "2 d ago" (and Arabic).
    static func ago(_ iso: String?, arabic: Bool, now: Date = Date()) -> String {
        guard let d = parse(iso) else { return "—" }
        let s = max(0, Int(now.timeIntervalSince(d)))
        switch s {
        case ..<60: return arabic ? "الآن" : "just now"
        case ..<3600: return arabic ? "قبل \(s / 60) د" : "\(s / 60) min ago"
        case ..<86400: return arabic ? "قبل \(s / 3600) س" : "\(s / 3600) h ago"
        case ..<(86400 * 7): return arabic ? "قبل \(s / 86400) يوم" : "\(s / 86400) d ago"
        default: return short(iso, arabic: arabic)
        }
    }

    /// "2026-12" -> "December 2026" / "ديسمبر ٢٠٢٦"
    static func monthName(_ period: String, arabic: Bool) -> String {
        guard let d = dayFormatter.date(from: period + "-01") else { return period }
        let f = DateFormatter()
        f.locale = Locale(identifier: arabic ? "ar" : "en_GB")
        f.timeZone = kuwait
        f.setLocalizedDateFormatFromTemplate("MMMMy")
        return f.string(from: d)
    }
}
