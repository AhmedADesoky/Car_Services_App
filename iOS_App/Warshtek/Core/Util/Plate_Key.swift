import Foundation

/// Kuwaiti plate key - Swift port of Backend/src/Common/Plates/Plate_Key.ts (same rules as the server and
/// AI_Models/Common_Utils/Plate_Normalizer.py). A private plate is a CODE (1-99) and a NUMBER (1-5 digits);
/// the key "CODE-NUMBER" (e.g. "12-34567") is what the station stores and searches.
enum Plate_Key {
    private static let arabicIndic = Array("٠١٢٣٤٥٦٧٨٩")
    private static let eastern = Array("۰۱۲۳۴۵۶۷۸۹")

    /// "١٢٣" / "۱۲۳" -> "123". Other characters are kept.
    static func toWesternDigits(_ text: String) -> String {
        String(text.map { ch -> Character in
            if let i = arabicIndic.firstIndex(of: ch) { return Character(String(i)) }
            if let i = eastern.firstIndex(of: ch) { return Character(String(i)) }
            return ch
        })
    }

    static func isValid(code: String, number: String) -> Bool {
        guard code.range(of: #"^\d{1,2}$"#, options: .regularExpression) != nil,
              number.range(of: #"^\d{1,5}$"#, options: .regularExpression) != nil,
              let c = Int(code), let n = Int(number) else { return false }
        return c >= 1 && c <= 99 && n > 0
    }

    /// Typed / read text -> (code, number) or nil. "12 34567", "12-34567", "34567/12", "١٢ ٣٤٥٦٧", "1234567".
    /// `ordered` = the text is known to be "code then number" (the shorter group is the code otherwise).
    static func parse(_ text: String, ordered: Bool = false) -> (code: String, number: String)? {
        let western = toWesternDigits(text)
        let groups = western.split(whereSeparator: { !$0.isASCII || !$0.isNumber }).map(String.init).filter { !$0.isEmpty }
        var code: String
        var number: String
        if groups.count == 2 {
            if ordered || groups[0].count <= groups[1].count { code = groups[0]; number = groups[1] }
            else { code = groups[1]; number = groups[0] }
        } else if groups.count == 1 && groups[0].count > 5 {
            code = String(groups[0].dropLast(5))
            number = String(groups[0].suffix(5))
        } else {
            return nil
        }
        let trimmed = code.drop(while: { $0 == "0" })
        code = trimmed.isEmpty ? "0" : String(trimmed)
        return isValid(code: code, number: number) ? (code, number) : nil
    }

    /// "CODE-NUMBER" or "" when the text is not a valid Kuwaiti plate (server `plateKey`).
    static func key(_ text: String) -> String {
        guard let p = parse(text) else { return "" }
        return "\(p.code)-\(p.number)"
    }

    /// Start of a key typed so far ("12-34" or "12 34") for prefix search; nil when it is not plate-like.
    static func prefix(_ text: String) -> String? {
        let t = toWesternDigits(text.trimmingCharacters(in: .whitespaces))
        guard let regex = try? NSRegularExpression(pattern: #"^(\d{1,2})\s*[-/ ]\s*(\d{0,5})$"#),
              let m = regex.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)),
              let r1 = Range(m.range(at: 1), in: t), let r2 = Range(m.range(at: 2), in: t),
              let code = Int(t[r1]), code >= 1 else { return nil }
        return "\(code)-\(t[r2])"
    }

    /// The two plate fields on screen -> key, like Android `plateKeyOf`: code 1-99, number 1-5 digits, leading zeros dropped.
    static func of(code: String, number: String) -> String? {
        let c = String(toWesternDigits(code).trimmingCharacters(in: .whitespaces).drop(while: { $0 == "0" }))
        let n = String(toWesternDigits(number).trimmingCharacters(in: .whitespaces).drop(while: { $0 == "0" }))
        guard !c.isEmpty, !n.isEmpty, c.count <= 2, n.count <= 5, c.allSatisfy({ $0.isASCII && $0.isNumber }), n.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return "\(c)-\(n)"
    }

    /// "12-34567" -> ("12", "34567")
    static func split(_ key: String) -> (code: String, number: String) {
        let parts = key.split(separator: "-", maxSplits: 1).map(String.init)
        return (parts.first ?? "", parts.count > 1 ? parts[1] : "")
    }

    /// Kuwait-first phone normalisation: 8 local digits -> +965..., otherwise E.164. nil when not a phone.
    static func normalizePhone(_ text: String) -> String? {
        let t = toWesternDigits(text).replacingOccurrences(of: #"[\s()-]"#, with: "", options: .regularExpression)
        func m(_ p: String) -> Bool { t.range(of: p, options: .regularExpression) != nil }
        if m(#"^[4569]\d{7}$"#) { return "+965" + t }
        if m(#"^00[1-9]\d{7,14}$"#) { return "+" + t.dropFirst(2) }
        if m(#"^\+965[4569]\d{7}$"#) { return t }
        if m(#"^\+[1-9]\d{7,14}$"#) && !t.hasPrefix("+965") { return t }
        return nil
    }
}
