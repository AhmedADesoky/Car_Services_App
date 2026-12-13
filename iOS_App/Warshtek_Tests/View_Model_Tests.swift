import XCTest
@testable import Warshtek

@MainActor
final class Auth_View_Model_Tests: XCTestCase {

    func testBindNeedsFourCharactersBeforeCallingTheServer() async {
        let app = Test_Env.state(bound: false, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("bind")) }
        let vm = Bind_View_Model(repository: app.auth)
        vm.stationCode = "AB"
        await vm.bind()
        XCTAssertEqual(vm.errorCode, "VALIDATION_FAILED")
        XCTAssertTrue(Stub_Url_Protocol.requests.isEmpty)
    }

    func testBindSavesTheStationAndUppercasesTheCode() async {
        let app = Test_Env.state(bound: false, signedIn: false)
        Stub_Url_Protocol.reset { req, _ in
            Stub_Url_Protocol.path(req) == "devices/bind" ? .init(json: Fixture.text("bind")) : .init(json: "{}")
        }
        let vm = Bind_View_Model(repository: app.auth)
        vm.stationCode = " demo01 "
        await vm.bind()
        XCTAssertTrue(vm.bound)
        XCTAssertEqual(app.store.current.stationCode, "DEMO01")
        XCTAssertEqual(app.store.current.deviceId, "dev-1")
        let bind = Stub_Url_Protocol.requests.first { Stub_Url_Protocol.path($0.request) == "devices/bind" }
        XCTAssertEqual(jsonObject(bind?.body)?["stationCode"] as? String, "DEMO01")
    }

    func testBindUnknownStationShowsTheError() async {
        let app = Test_Env.state(bound: false, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(status: 404, json: #"{"code":"STATION_NOT_FOUND"}"#) }
        let vm = Bind_View_Model(repository: app.auth)
        vm.stationCode = "NOPE99"
        await vm.bind()
        XCTAssertFalse(vm.bound)
        XCTAssertEqual(vm.errorCode, "STATION_NOT_FOUND")
        XCTAssertNotNil(vm.errorText)
        vm.stationCode = "NOPE9"
        XCTAssertNil(vm.errorCode, "typing clears the error")
    }

    func testLoginSavesTokensAndPermissions() async {
        let app = Test_Env.state(bound: true, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("login_signed_in")) }
        let vm = Login_View_Model(repository: app.auth)
        vm.username = " sara "
        vm.password = "secret"
        await vm.signIn()
        XCTAssertTrue(vm.signedIn)
        XCTAssertEqual(vm.password, "", "the password is not kept in memory")
        XCTAssertEqual(app.store.current.accessToken, "a1")
        XCTAssertTrue(app.store.current.permissions.contains("attendance.checkin"))
        let body = jsonObject(Stub_Url_Protocol.requests.first?.body)
        XCTAssertEqual(body?["username"] as? String, "sara")
        XCTAssertEqual(body?["deviceId"] as? String, "dev-1")
    }

    func testLoginWithEmailCodeAsksForTheCode() async {
        let app = Test_Env.state(bound: true, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("login_mfa_email")) }
        let vm = Login_View_Model(repository: app.auth)
        vm.username = "sara"; vm.password = "secret"
        await vm.signIn()
        XCTAssertFalse(vm.signedIn)
        XCTAssertEqual(vm.mfaToken, "m1")
        XCTAssertEqual(vm.mfaMethod, "email")
        XCTAssertEqual(vm.codeSentTo, "sa***@gmail.com")
        XCTAssertNil(app.store.current.accessToken)
        vm.cancelCode()
        XCTAssertNil(vm.mfaToken)
    }

    func testFirstSignInGoesToSetup() async {
        let app = Test_Env.state(bound: true, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("login_setup")) }
        let vm = Login_View_Model(repository: app.auth)
        vm.username = "owner"; vm.password = "Temp-1234"
        await vm.signIn()
        XCTAssertTrue(vm.needsSetup)
        XCTAssertNil(app.store.current.accessToken, "the restricted set-up token is never stored")
        XCTAssertNotNil(app.auth.pendingUser)
    }

    func testWrongPassword() async {
        let app = Test_Env.state(bound: true, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(status: 401, json: #"{"code":"INVALID_CREDENTIALS"}"#) }
        let vm = Login_View_Model(repository: app.auth)
        vm.username = "sara"; vm.password = "nope"
        await vm.signIn()
        XCTAssertEqual(vm.errorCode, "INVALID_CREDENTIALS")
        XCTAssertFalse(vm.signedIn)
    }

    func testOfflineSignIn() async {
        let app = Test_Env.state(bound: true, signedIn: false)
        Stub_Url_Protocol.reset { _, _ in .init(offline: true) }
        let vm = Login_View_Model(repository: app.auth)
        vm.username = "sara"; vm.password = "secret"
        await vm.signIn()
        XCTAssertEqual(vm.errorCode, "NETWORK")
    }
}

@MainActor
final class Station_View_Model_Tests: XCTestCase {

    func testOrdersLoadCounts() async {
        let app = Test_Env.state()
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("order_list")) }
        let vm = Orders_View_Model(api: app.api, mine: true)
        await vm.load()
        XCTAssertFalse(vm.loading)
        XCTAssertEqual(vm.items.count, 1)
        XCTAssertEqual(vm.counts["ready"], 1)
        let url = Stub_Url_Protocol.requests.first?.request.url?.absoluteString ?? ""
        XCTAssertTrue(url.contains("scope=active"), url)
        XCTAssertTrue(url.contains("mine=true"), url)
    }

    func testOrdersKeepTheListWhenOffline() async {
        let app = Test_Env.state()
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("order_list")) }
        let vm = Orders_View_Model(api: app.api)
        await vm.load()
        Stub_Url_Protocol.reset { _, _ in .init(offline: true) }
        await vm.load()
        XCTAssertEqual(vm.items.count, 1, "the last list stays on screen")
        XCTAssertEqual(vm.error?.code, "NETWORK")
    }

    func testTaxFormFollowsTheCurrentRate() async {
        let app = Test_Env.state()
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("tax_rates")) }
        let vm = Tax_View_Model(api: app.api)
        await vm.load(withRoles: false)
        XCTAssertEqual(vm.pct, 5)
        XCTAssertTrue(vm.taxOn)
        XCTAssertTrue(vm.included)
        XCTAssertEqual(vm.input, "5")
        XCTAssertFalse(vm.changed, "nothing typed yet")
        vm.input = "30"
        XCTAssertFalse(vm.valid, "above 25% is refused")
        vm.input = "2.5"
        XCTAssertTrue(vm.changed)
        vm.taxOn = false
        XCTAssertEqual(vm.newRate, 0)
        XCTAssertTrue(vm.valid)
    }

    func testTaxApplySendsTheRate() async {
        let app = Test_Env.state()
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("tax_rates")) }
        let vm = Tax_View_Model(api: app.api)
        await vm.load(withRoles: false)
        vm.input = "2,5"
        vm.included = false
        await vm.apply()
        let put = Stub_Url_Protocol.requests.last
        XCTAssertEqual(put?.request.httpMethod, "PUT")
        XCTAssertEqual(Stub_Url_Protocol.path(put!.request), "tax-rates/standard")
        XCTAssertEqual(jsonObject(put?.body)?["ratePct"] as? Double, 2.5)
        XCTAssertEqual(jsonObject(put?.body)?["pricesIncludeTax"] as? Bool, false)
        XCTAssertTrue(vm.saved)
    }

    func testGeofenceRadiusIsClampedAndSavedWithTheVersion() async {
        let app = Test_Env.state()
        Stub_Url_Protocol.reset { req, _ in
            req.httpMethod == "GET" ? .init(json: Fixture.text("branch_list"))
                : .init(json: #"{"id":"b-1","name":"Shuwaikh","version":3,"geofence":{"lat":29.3375,"lng":47.9333,"radiusM":1000}}"#)
        }
        let vm = Branches_View_Model(api: app.api)
        await vm.load()
        XCTAssertEqual(vm.draft?.radiusM, 120)
        vm.radius(5)
        XCTAssertEqual(vm.draft?.radiusM, 30)
        vm.radius(5000)
        XCTAssertEqual(vm.draft?.radiusM, 1000)
        await vm.save()
        let put = Stub_Url_Protocol.requests.last!.request
        XCTAssertEqual(put.value(forHTTPHeaderField: "If-Match"), "2")
        XCTAssertEqual(Stub_Url_Protocol.path(put), "branches/b-1/geofence")
    }

    func testNewBranchStartsInKuwaitCity() async {
        let app = Test_Env.state()
        Stub_Url_Protocol.reset { _, _ in .init(json: #"{"items":[{"id":"b-2","name":"Jahra"}],"usage":{"used":1,"limit":2}}"#) }
        let vm = Branches_View_Model(api: app.api)
        await vm.load()
        XCTAssertEqual(vm.draft, Branches_View_Model.kuwaitCity)
    }

    func testAddWorkerSteps() {
        var f = Add_Worker_Form()
        XCTAssertFalse(f.stepOk(0))
        f.fullNameEn = "Ali Hassan"
        f.phone = "+965 6123 4567"
        XCTAssertTrue(f.stepOk(0))
        XCTAssertFalse(f.stepOk(1), "a branch is required")
        XCTAssertNil(f.request())
        f.branchId = "b-1"
        XCTAssertTrue(f.stepOk(1))
        f.shiftStart = "17:00"; f.shiftEnd = "09:00"
        XCTAssertFalse(f.stepOk(3), "the shift must end after it starts")
        f.shiftStart = "08:00"; f.shiftEnd = "16:00"
        let r = f.request()
        XCTAssertEqual(r?.phone, "+96561234567")
        XCTAssertEqual(r?.primaryBranchId, "b-1")
        XCTAssertEqual(r?.schedule?.count, 6, "Friday is off by default")
        XCTAssertNil(r?.fullNameAr)
    }
}
