import Foundation

/// Kuwaiti dinar money. Amounts are kept in fils (1 KWD = 1000 fils) and shown with 3 decimals.
enum Money {
    /// 16000 -> "16.000 KWD" / "16.000 د.ك" (Western digits in both languages, like the Android app and the receipts).
    static func kwd(_ fils: Int, arabic: Bool = false) -> String {
        let n = amount(fils)
        return arabic ? "\(n) د.ك" : "\(n) KWD"
    }

    /// 1234567 -> "1,234.567"; -500 -> "-0.500"
    static func amount(_ fils: Int) -> String {
        let negative = fils < 0
        let abs = Swift.abs(fils)
        let whole = abs / 1000
        let frac = abs % 1000
        let grouped = groupThousands(String(whole))
        return (negative ? "-" : "") + grouped + "." + String(format: "%03d", frac)
    }

    /// Fils as a plain field value: 12500 -> "12.500" (no grouping, for text fields).
    static func plain(_ fils: Int) -> String {
        String(format: "%d.%03d", fils / 1000, Swift.abs(fils % 1000))
    }

    private static func groupThousands(_ digits: String) -> String {
        var out = ""
        for (i, ch) in digits.reversed().enumerated() {
            if i > 0 && i % 3 == 0 { out.append(",") }
            out.append(ch)
        }
        return String(out.reversed())
    }

    /// "12.5" / "12.500" / "١٢٫٥" / "12,5" -> fils. Up to 6 whole digits and 3 decimals; anything else -> nil.
    static func parseKwd(_ text: String) -> Int? {
        let t = Plate_Key.toWesternDigits(text.trimmingCharacters(in: .whitespacesAndNewlines))
            .replacingOccurrences(of: "٫", with: ".")
            .replacingOccurrences(of: ",", with: ".")
        guard t.range(of: #"^\d{1,6}(\.\d{0,3})?$"#, options: .regularExpression) != nil else { return nil }
        let parts = t.split(separator: ".", omittingEmptySubsequences: false)
        let whole = Int(parts[0]) ?? 0
        var frac = parts.count > 1 ? String(parts[1]) : ""
        while frac.count < 3 { frac += "0" }
        return whole * 1000 + (Int(frac.prefix(3)) ?? 0)
    }
}
