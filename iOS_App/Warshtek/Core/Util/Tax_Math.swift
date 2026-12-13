import Foundation

/// Tax on a price, with the same rounding as the server (Backend Catalog_Service.splitTax):
///  - added on top: tax = round(gross * r / 100), the customer pays gross + tax
///  - included:     tax = round(gross * r / (100 + r)), net = gross - tax, the customer pays gross
/// Kuwait has no VAT today, so the rate is usually 0 (no tax).
enum Tax_Math {
    struct Split: Equatable {
        let netFils: Int
        let taxFils: Int
        /// What the customer pays for this line.
        let payFils: Int
    }

    static func split(grossFils: Int, ratePct: Double, included: Bool) -> Split {
        guard ratePct > 0 else { return Split(netFils: grossFils, taxFils: 0, payFils: grossFils) }
        let g = Double(grossFils)
        let tax = included ? roundHalfAwayFromZero(g * ratePct / (100 + ratePct)) : roundHalfAwayFromZero(g * ratePct / 100)
        return included ? Split(netFils: grossFils - tax, taxFils: tax, payFils: grossFils)
                        : Split(netFils: grossFils, taxFils: tax, payFils: grossFils + tax)
    }

    /// JavaScript Math.round / Postgres round() for the positive amounts used here (x.5 goes up).
    static func roundHalfAwayFromZero(_ x: Double) -> Int { Int((x).rounded(.toNearestOrAwayFromZero)) }

    /// 5 -> "5", 2.5 -> "2.5", 7.25 -> "7.25" (Android `pctText`).
    static func pctText(_ p: Double) -> String {
        var s = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), p)
        while s.hasSuffix("0") { s.removeLast() }
        if s.hasSuffix(".") { s.removeLast() }
        return s
    }

    /// A typed rate ("5", "2,5") -> percent; nil when it is not a number.
    static func parseRate(_ text: String) -> Double? {
        Double(Plate_Key.toWesternDigits(text).replacingOccurrences(of: ",", with: ".").replacingOccurrences(of: "٫", with: "."))
    }

    /// The tax screen's rule: 0.01 - 25 % when tax is on.
    static func isValidRate(_ rate: Double?, taxOn: Bool) -> Bool {
        guard let rate else { return false }
        return !taxOn || (rate >= 0.01 && rate <= 25)
    }
}
