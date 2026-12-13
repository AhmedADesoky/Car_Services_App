#if DEBUG
import Foundation

/// UI tests launch the app with `-ui-testing`: no Keychain, a fresh UserDefaults suite, and every request answered
/// by this in-process URLProtocol, so the bind -> login -> home flow runs with no backend. Debug builds only.
enum Ui_Test_Stub {
    static let stationCode = "DEMO01"
    static let suite = "warshtek.ui-testing"

    @MainActor
    static func makeState(appVersion: String) -> App_State {
        UserDefaults().removePersistentDomain(forName: suite)
        let defaults = UserDefaults(suiteName: suite) ?? .standard
        let store = Session_Store(secure: Memory_Store(), defaults: defaults)
        if ProcessInfo.processInfo.arguments.contains("-ui-arabic") { store.setLanguage("ar") } else { store.setLanguage("en") }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Ui_Stub_Protocol.self]
        let api = Api_Client(baseURL: URL(string: "https://stub.warshtek.test/v1/")!, tokens: store, appVersion: appVersion, session: URLSession(configuration: config))
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("ui_test_offline_\(UUID().uuidString).json")
        return App_State(store: store, api: api, appVersion: appVersion, offlineFile: file)
    }

    static let user = """
    {"id":"u-1","username":"sara","displayName":"Sara Worker","roles":["worker"],
     "permissions":["orders.view","orders.create","attendance.checkin","customers.view"],"features":["feature.plate_scan"],
     "stationName":"Demo Station","locale":"en"}
    """

    /// (status, JSON body) for a method + path (path after /v1/).
    static func answer(method: String, path: String, body: Data?) -> (Int, String) {
        switch (method, path) {
        case ("POST", "devices/bind"):
            let text = body.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            if text.contains("\"\(stationCode)\"") {
                return (200, #"{"deviceId":"dev-1","stationCode":"DEMO01","stationName":"Demo Station","defaultLocale":"en"}"#)
            }
            return (404, #"{"code":"STATION_NOT_FOUND","title":"Station not found"}"#)
        case ("GET", "devices/branding"):
            return (200, #"{"stationName":"Demo Station"}"#)
        case ("POST", "auth/login"):
            let text = body.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            if text.contains("\"password\":\"Correct-Horse-1\"") {
                return (200, #"{"accessToken":"stub-access","refreshToken":"stub-refresh","expiresIn":900,"user":"# + user + "}")
            }
            return (401, #"{"code":"INVALID_CREDENTIALS","title":"Wrong username or password"}"#)
        case ("POST", "auth/refresh"):
            return (200, #"{"accessToken":"stub-access","refreshToken":"stub-refresh","expiresIn":900}"#)
        case ("GET", "auth/me"):
            return (200, user)
        case ("POST", "auth/logout"):
            return (200, "{}")
        case ("GET", "station/logo"):
            return (200, "{}")
        case ("GET", "orders"):
            return (200, #"{"items":[],"counts":{"open":2,"in_progress":1,"ready":1},"serverTime":"2026-12-14T08:00:00Z"}"#)
        case ("GET", "attendance/me"):
            return (200, #"{"today":"2026-12-14","checkedIn":false,"faceEnrolled":true,"branches":[{"id":"b-1","name":"Shuwaikh"}]}"#)
        case ("GET", "notifications/unread-count"):
            return (200, #"{"unread":0}"#)
        case ("GET", "notifications"):
            return (200, #"{"unread":0,"items":[]}"#)
        default:
            return (404, #"{"code":"NOT_FOUND","title":"Not stubbed"}"#)
        }
    }
}

final class Ui_Stub_Protocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        var path = url.path
        if let r = path.range(of: "/v1/") { path = String(path[r.upperBound...]) }
        let body = request.httpBody ?? request.httpBodyStream.map(Self.read)
        let (status, json) = Ui_Test_Stub.answer(method: request.httpMethod ?? "GET", path: path, body: body)
        let type = status >= 400 ? "application/problem+json" : "application/json"
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}
#endif
