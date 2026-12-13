import XCTest
@testable import Warshtek

final class Tax_Math_Tests: XCTestCase {
    func testNoTaxInKuwaitToday() {
        XCTAssertEqual(Tax_Math.split(grossFils: 10_000, ratePct: 0, included: false), .init(netFils: 10_000, taxFils: 0, payFils: 10_000))
    }

    func testAddedOnTop() {
        let s = Tax_Math.split(grossFils: 10_000, ratePct: 5, included: false)
        XCTAssertEqual(s.taxFils, 500)
        XCTAssertEqual(s.payFils, 10_500)
    }

    func testIncludedInPrice() {
        // round(10000 * 5 / 105) = 476
        let s = Tax_Math.split(grossFils: 10_000, ratePct: 5, included: true)
        XCTAssertEqual(s.taxFils, 476)
        XCTAssertEqual(s.netFils, 9_524)
        XCTAssertEqual(s.payFils, 10_000)
    }

    func testHalfRoundsUpLikeTheServer() {
        // 1 fils * 50% = 0.5 -> 1
        XCTAssertEqual(Tax_Math.split(grossFils: 1, ratePct: 50, included: false).taxFils, 1)
        XCTAssertEqual(Tax_Math.roundHalfAwayFromZero(2.5), 3)
    }

    func testRateTextAndParsing() {
        XCTAssertEqual(Tax_Math.pctText(5), "5")
        XCTAssertEqual(Tax_Math.pctText(2.5), "2.5")
        XCTAssertEqual(Tax_Math.pctText(7.25), "7.25")
        XCTAssertEqual(Tax_Math.parseRate("2,5"), 2.5)
        XCTAssertEqual(Tax_Math.parseRate("٥"), 5)
        XCTAssertNil(Tax_Math.parseRate("abc"))
    }

    func testRateRule() {
        XCTAssertTrue(Tax_Math.isValidRate(0, taxOn: false))
        XCTAssertFalse(Tax_Math.isValidRate(0, taxOn: true))
        XCTAssertTrue(Tax_Math.isValidRate(0.01, taxOn: true))
        XCTAssertTrue(Tax_Math.isValidRate(25, taxOn: true))
        XCTAssertFalse(Tax_Math.isValidRate(25.01, taxOn: true))
        XCTAssertFalse(Tax_Math.isValidRate(nil, taxOn: true))
    }
}

final class Plate_Key_Tests: XCTestCase {
    func testKeysFromTypedText() {
        XCTAssertEqual(Plate_Key.key("12 34567"), "12-34567")
        XCTAssertEqual(Plate_Key.key("12-34567"), "12-34567")
        XCTAssertEqual(Plate_Key.key("34567/12"), "12-34567", "shorter group is the code")
        XCTAssertEqual(Plate_Key.key("١٢ ٣٤٥٦٧"), "12-34567")
        XCTAssertEqual(Plate_Key.key("1234567"), "12-34567")
        XCTAssertEqual(Plate_Key.key("05 123"), "5-123")
    }

    func testInvalidPlates() {
        XCTAssertEqual(Plate_Key.key("0 1234"), "")
        XCTAssertEqual(Plate_Key.key("100 1234"), "")
        XCTAssertEqual(Plate_Key.key("12 123456"), "")
        XCTAssertEqual(Plate_Key.key("hello"), "")
        XCTAssertFalse(Plate_Key.isValid(code: "12", number: "0"))
    }

    func testFieldsAndPrefix() {
        XCTAssertEqual(Plate_Key.of(code: "012", number: "00345"), "12-345")
        XCTAssertNil(Plate_Key.of(code: "", number: "345"))
        XCTAssertNil(Plate_Key.of(code: "123", number: "345"))
        XCTAssertEqual(Plate_Key.prefix("12 34"), "12-34")
        XCTAssertEqual(Plate_Key.prefix("12-"), "12-")
        XCTAssertNil(Plate_Key.prefix("abc"))
        XCTAssertEqual(Plate_Key.split("12-34567").code, "12")
        XCTAssertEqual(Plate_Key.split("12-34567").number, "34567")
    }

    func testKuwaitPhones() {
        XCTAssertEqual(Plate_Key.normalizePhone("5123 4567"), "+96551234567")
        XCTAssertEqual(Plate_Key.normalizePhone("+96551234567"), "+96551234567")
        XCTAssertEqual(Plate_Key.normalizePhone("00971501234567"), "+971501234567")
        XCTAssertNil(Plate_Key.normalizePhone("+96512345678"), "Kuwaiti mobiles start 4/5/6/9")
        XCTAssertNil(Plate_Key.normalizePhone("123"))
    }

    func testAddWorkerPhoneRule() {
        var f = Add_Worker_Form()
        f.phone = "+965 5123 4567"
        XCTAssertTrue(f.phoneOk)
        f.phone = "+96512345678"
        XCTAssertFalse(f.phoneOk)
        f.phone = "+447700900123"
        XCTAssertTrue(f.phoneOk)
        f.nationalId = "123"
        XCTAssertFalse(f.civilIdOk)
        f.nationalId = "123456789012"
        XCTAssertTrue(f.civilIdOk)
    }
}

final class Money_Format_Tests: XCTestCase {
    func testThreeDecimals() {
        XCTAssertEqual(Money.kwd(16_000), "16.000 KWD")
        XCTAssertEqual(Money.kwd(16_000, arabic: true), "16.000 د.ك")
        XCTAssertEqual(Money.amount(1_234_567), "1,234.567")
        XCTAssertEqual(Money.amount(-500), "-0.500")
        XCTAssertEqual(Money.plain(12_500), "12.500")
    }

    func testParsing() {
        XCTAssertEqual(Money.parseKwd("12.5"), 12_500)
        XCTAssertEqual(Money.parseKwd("12,500"), 12_500)
        XCTAssertEqual(Money.parseKwd("١٢٫٥"), 12_500)
        XCTAssertEqual(Money.parseKwd("0.001"), 1)
        XCTAssertNil(Money.parseKwd("12.3456"))
        XCTAssertNil(Money.parseKwd("abc"))
        XCTAssertNil(Money.parseKwd(""))
    }
}

final class Date_Format_Tests: XCTestCase {
    func testParseBothIsoForms() {
        XCTAssertNotNil(Date_Format.parse("2026-12-14T06:10:00.000Z"))
        XCTAssertNotNil(Date_Format.parse("2026-12-14T06:10:00Z"))
        XCTAssertNil(Date_Format.parse("yesterday"))
        XCTAssertEqual(Date_Format.hhmm(nil), "—")
    }

    func testDurations() {
        XCTAssertEqual(Date_Format.clock(75), "01:15")
        XCTAssertEqual(Date_Format.clock(3725), "1:02:05")
        XCTAssertEqual(Date_Format.hoursMinutes(485), "8:05")
    }

    func testAgo() {
        let now = Date_Format.parse("2026-12-14T08:00:00Z")!
        XCTAssertEqual(Date_Format.ago("2026-12-14T07:55:00Z", arabic: false, now: now), "5 min ago")
        XCTAssertEqual(Date_Format.ago("2026-12-14T05:00:00Z", arabic: false, now: now), "3 h ago")
        XCTAssertEqual(Date_Format.ago("2026-12-14T07:59:30Z", arabic: true, now: now), "الآن")
    }

    func testKuwaitDays() {
        // 22:30 UTC on the 13th is already the 14th in Kuwait (UTC+3)
        let d = Date_Format.parse("2026-12-13T22:30:00Z")!
        XCTAssertEqual(Date_Format.day(d), "2026-12-14")
    }
}
