import XCTest

/// bind -> sign in -> worker home, against the in-app stub API (`-ui-testing`, Debug builds only; see Ui_Test_Stub.swift).
/// No backend, Keychain or network is touched.
final class Smoke_Flow_UI_Tests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-ui-testing"]
    }

    func testBindThenSignInReachesHome() {
        app.launch()

        // S1: station code
        let code = app.textFields["station_code"]
        XCTAssertTrue(code.waitForExistence(timeout: 10), "bind screen")
        code.tap()
        code.typeText("DEMO01")
        app.buttons["bind_continue"].tap()

        // 01: sign in
        let username = app.textFields["username"]
        XCTAssertTrue(username.waitForExistence(timeout: 10), "sign-in screen")
        username.tap()
        username.typeText("sara")
        let password = app.secureTextFields["password"]
        password.tap()
        password.typeText("Correct-Horse-1")
        app.buttons["sign_in"].tap()

        // Home: the shift card (worker can check in) and the order tiles from the stubbed counts
        let shift = app.descendants(matching: .any)["shift_card"]
        XCTAssertTrue(shift.waitForExistence(timeout: 10), "worker home")
        XCTAssertTrue(app.staticTexts["Active orders"].exists)
    }

    func testUnknownStationCodeShowsAnError() {
        app.launch()
        let code = app.textFields["station_code"]
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        code.tap()
        code.typeText("WRONG1")
        app.buttons["bind_continue"].tap()
        // still on the bind screen, no sign-in fields
        XCTAssertFalse(app.textFields["username"].waitForExistence(timeout: 3))
        XCTAssertTrue(code.exists)
    }

    func testWrongPasswordStaysOnSignIn() {
        app.launch()
        let code = app.textFields["station_code"]
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        code.tap()
        code.typeText("DEMO01")
        app.buttons["bind_continue"].tap()
        let username = app.textFields["username"]
        XCTAssertTrue(username.waitForExistence(timeout: 10))
        username.tap()
        username.typeText("sara")
        let password = app.secureTextFields["password"]
        password.tap()
        password.typeText("wrong")
        app.buttons["sign_in"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["shift_card"].waitForExistence(timeout: 3))
        XCTAssertTrue(username.exists)
    }
}
