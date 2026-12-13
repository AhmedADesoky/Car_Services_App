import XCTest
import SwiftUI
@testable import Warshtek

/// Arabic and English tables must stay in step, and Arabic must flip the layout to right-to-left.
final class Strings_Tests: XCTestCase {
    override func tearDown() {
        Language_State.shared.language = .english
        super.tearDown()
    }

    func testEveryKeyHasBothLanguages() {
        XCTAssertEqual(Set(App_Strings.en.keys), Set(App_Strings.ar.keys))
        // the toggle names the OTHER language, so in Arabic it reads "English"
        for (key, value) in App_Strings.ar where key != "language_toggle" {
            XCTAssertFalse(value.isEmpty, "empty Arabic text for \(key)")
            XCTAssertTrue(value.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) } || value.contains("Warshtek") || value.count < 4,
                          "Arabic text for \(key) has no Arabic letters: \(value)")
        }
    }

    func testErrorTextsHaveBothLanguages() {
        for (code, t) in Ui_Error_Text.table {
            XCTAssertFalse(t.en.isEmpty, code)
            XCTAssertFalse(t.ar.isEmpty, code)
        }
        XCTAssertNotNil(Ui_Error_Text.authText(code: "NETWORK", arabic: true))
        XCTAssertNil(Ui_Error_Text.authText(code: nil, arabic: false))
        // an unknown code still says something
        XCTAssertFalse(Ui_Error_Text.text(code: "SOMETHING_NEW", detail: nil, arabic: false).isEmpty)
    }

    func testLanguageSwitchIsInstant() {
        Language_State.shared.language = .english
        XCTAssertEqual(l("Orders", "الطلبات"), "Orders")
        XCTAssertEqual(tr("sign_in"), App_Strings.en["sign_in"])
        Language_State.shared.language = .arabic
        XCTAssertEqual(l("Orders", "الطلبات"), "الطلبات")
        XCTAssertEqual(tr("sign_in"), App_Strings.ar["sign_in"])
    }

    func testRightToLeft() {
        XCTAssertEqual(App_Language.arabic.layoutDirection, .rightToLeft)
        XCTAssertEqual(App_Language.english.layoutDirection, .leftToRight)
        XCTAssertEqual(App_Language.from("ar"), .arabic)
        XCTAssertEqual(App_Language.from(nil), .english)
        XCTAssertEqual(App_Language.arabic.locale.identifier, "ar")
    }

    func testScreenTitlesInBothLanguages() {
        for screen in [Screen.checkIn, .dashboard, .tax, .ai, .w2, .s4] {
            XCTAssertFalse(screen.info.en.isEmpty)
            XCTAssertNotEqual(screen.info.en, screen.info.ar)
        }
    }

    func testRefusalReasonsAreTranslated() {
        Language_State.shared.language = .arabic
        let ar = refusalText("OUTSIDE_GEOFENCE")
        Language_State.shared.language = .english
        let en = refusalText("OUTSIDE_GEOFENCE")
        XCTAssertEqual(en.0, "You are outside the branch")
        XCTAssertNotEqual(ar.0, en.0)
    }
}
