import XCTest
@testable import Warshtek

@MainActor
final class Api_Client_Tests: XCTestCase {
    private var store: Session_Store!
    private var api: Api_Client!

    override func setUp() async throws {
        store = Test_Env.store(signedIn: true, language: "ar")
        api = Test_Env.client(store)
    }

    func testEveryCallCarriesLanguageVersionAndToken() async throws {
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("me")) }
        _ = try await api.me()
        let r = try XCTUnwrap(Stub_Url_Protocol.requests.first?.request)
        XCTAssertEqual(r.url?.absoluteString, "https://api.test/v1/auth/me")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Accept-Language"), "ar")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-App-Version"), "ios-test")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer access-1")
        XCTAssertNil(r.value(forHTTPHeaderField: "Idempotency-Key"), "GET has no idempotency key")
    }

    func testPostGetsAnIdempotencyKeyUnlessGiven() async throws {
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("cash_drawer_open")) }
        _ = try await api.closeDrawer(DrawerCloseRequest(branchId: "b-1", countedFils: 100), idempotencyKey: "fixed-key")
        _ = try? await api.markRead(ReadRequest(all: true))
        let reqs = Stub_Url_Protocol.requests
        XCTAssertEqual(reqs[0].request.value(forHTTPHeaderField: "Idempotency-Key"), "fixed-key")
        XCTAssertNotNil(reqs[1].request.value(forHTTPHeaderField: "Idempotency-Key"))
        XCTAssertEqual(jsonObject(reqs[0].body)?["countedFils"] as? Int, 100)
    }

    func testQueryValuesAreEncoded() async throws {
        Stub_Url_Protocol.reset { _, _ in .init(json: #"{"items":[]}"#) }
        _ = try await api.workers(q: "+965 5", status: "active")
        let url = try XCTUnwrap(Stub_Url_Protocol.requests.first?.request.url?.absoluteString)
        XCTAssertTrue(url.contains("q=%2B965%205"), url)
        XCTAssertTrue(url.contains("status=active"), url)
    }

    func testProblemJsonBecomesAProblem() async {
        Stub_Url_Protocol.reset { _, _ in .init(status: 409, json: Fixture.text("problem_version_conflict")) }
        let r = await apiCall { try await self.api.setup() }
        XCTAssertEqual(r.problem?.code, "VERSION_CONFLICT")
        XCTAssertEqual(r.error?.code, "VERSION_CONFLICT")
    }

    func testErrorWithoutBodyKeepsTheStatus() async {
        Stub_Url_Protocol.reset { _, _ in .init(status: 502, json: "") }
        let r = await apiCall { try await self.api.setup() }
        XCTAssertEqual(r.problem?.code, "HTTP_502")
        XCTAssertEqual(r.problem?.status, 502)
    }

    func testNoConnectionIsANetworkError() async {
        Stub_Url_Protocol.reset { _, _ in .init(offline: true) }
        let r = await apiCall { try await self.api.me() }
        guard case .networkError = r else { return XCTFail("expected networkError, got \(r)") }
        XCTAssertEqual(r.error?.code, "NETWORK")
    }

    func testExpiredTokenIsRefreshedOnceAndTheCallRetried() async throws {
        Stub_Url_Protocol.reset { req, _ in
            switch Stub_Url_Protocol.path(req) {
            case "auth/refresh": return .init(json: #"{"accessToken":"access-2","refreshToken":"refresh-2","expiresIn":900}"#)
            default:
                return req.value(forHTTPHeaderField: "Authorization") == "Bearer access-2"
                    ? .init(json: Fixture.text("me")) : .init(status: 401, json: #"{"code":"TOKEN_EXPIRED"}"#)
            }
        }
        let me = try await api.me()
        XCTAssertEqual(me.username, "sara")
        XCTAssertEqual(store.current.accessToken, "access-2")
        XCTAssertEqual(store.current.refreshToken, "refresh-2")
        let paths = Stub_Url_Protocol.requests.map { Stub_Url_Protocol.path($0.request) }
        XCTAssertEqual(paths, ["auth/me", "auth/refresh", "auth/me"])
        let refresh = Stub_Url_Protocol.requests[1].request
        XCTAssertNil(refresh.value(forHTTPHeaderField: "Authorization"), "refresh never sends the old access token")
    }

    func testRefusedRefreshSignsOut() async {
        Stub_Url_Protocol.reset { req, _ in
            Stub_Url_Protocol.path(req) == "auth/refresh"
                ? .init(status: 401, json: #"{"code":"REFRESH_INVALID"}"#) : .init(status: 401, json: #"{"code":"TOKEN_EXPIRED"}"#)
        }
        let r = await apiCall { try await self.api.me() }
        XCTAssertEqual(r.problem?.status, 401)
        XCTAssertNil(store.current.accessToken)
        XCTAssertFalse(store.current.isSignedIn)
        XCTAssertTrue(store.current.isBound, "signing out keeps the phone bound to the station")
    }

    func testParallelCallsShareOneRefresh() async throws {
        Stub_Url_Protocol.reset { req, _ in
            if Stub_Url_Protocol.path(req) == "auth/refresh" {
                return .init(json: #"{"accessToken":"access-2","refreshToken":"refresh-2","expiresIn":900}"#)
            }
            return req.value(forHTTPHeaderField: "Authorization") == "Bearer access-2" ? .init(json: #"{"unread":3}"#) : .init(status: 401, json: "{}")
        }
        async let a = api.unreadCount()
        async let b = api.unreadCount()
        async let c = api.unreadCount()
        let counts = try await [a, b, c].map(\.unread)
        XCTAssertEqual(counts, [3, 3, 3])
        let refreshes = Stub_Url_Protocol.requests.filter { Stub_Url_Protocol.path($0.request) == "auth/refresh" }
        XCTAssertEqual(refreshes.count, 1)
    }

    func testWrongPasswordNeverTriggersARefresh() async {
        Stub_Url_Protocol.reset { _, _ in .init(status: 401, json: #"{"code":"INVALID_CREDENTIALS"}"#) }
        let r = await apiCall { try await self.api.login(LoginRequest(stationCode: "DEMO01", deviceId: "dev-1", username: "sara", password: "x")) }
        XCTAssertEqual(r.problem?.code, "INVALID_CREDENTIALS")
        XCTAssertEqual(Stub_Url_Protocol.requests.count, 1)
        XCTAssertEqual(store.current.accessToken, "access-1", "a failed sign-in does not touch the stored session")
    }

    func testMultipartCheckInCarriesMetaAndFrames() async throws {
        Stub_Url_Protocol.reset { _, _ in .init(json: Fixture.text("check_result_refused")) }
        let meta = CheckMeta(challengeId: "c-1", nonce: "n-1", location: CheckLocation(lat: 29.3, lng: 47.9, accuracyM: 5, mock: false))
        let result = try await api.checkIn(meta: meta, frames: [Data([0xFF, 0xD8, 0x01]), Data([0xFF, 0xD8, 0x02])])
        XCTAssertEqual(result.reason, "OUTSIDE_GEOFENCE")
        let sent = try XCTUnwrap(Stub_Url_Protocol.requests.first)
        XCTAssertTrue(sent.request.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=") == true)
        let body = String(decoding: sent.body ?? Data(), as: UTF8.self)
        XCTAssertTrue(body.contains("name=\"meta\""))
        XCTAssertEqual(body.components(separatedBy: "name=\"frames\"").count - 1, 2)
        XCTAssertTrue(body.contains("\"challengeId\":\"c-1\""))
    }

    func testRawExportReturnsTheBytes() async throws {
        Stub_Url_Protocol.reset { _, _ in .init(json: "PK-fake-xlsx", headers: ["Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]) }
        let data = try await api.export(dataset: "payments", format: "xlsx", from: "2026-12-01", to: "2026-12-14", lang: "en")
        XCTAssertEqual(String(decoding: data, as: UTF8.self), "PK-fake-xlsx")
        let url = Stub_Url_Protocol.requests.first?.request.url?.absoluteString ?? ""
        XCTAssertTrue(url.contains("from=2026-12-01"), url)
    }
}
