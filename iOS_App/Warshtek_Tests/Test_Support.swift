import Foundation
import XCTest
@testable import Warshtek

/// Answers every request of a test URLSession from a handler, and records what was sent.
final class Stub_Url_Protocol: URLProtocol {
    struct Reply {
        var status: Int = 200
        var json: String = "{}"
        var headers: [String: String] = [:]
        /// Simulate "no connection".
        var offline = false
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var handler: ((URLRequest, Data?) -> Reply)?
    nonisolated(unsafe) private static var sent: [(URLRequest, Data?)] = []

    static func reset(_ h: @escaping (URLRequest, Data?) -> Reply) {
        lock.lock(); handler = h; sent = []; lock.unlock()
    }

    static var requests: [(request: URLRequest, body: Data?)] {
        lock.lock(); defer { lock.unlock() }
        return sent.map { (request: $0.0, body: $0.1) }
    }

    /// Path after /v1/, e.g. "orders".
    static func path(_ r: URLRequest) -> String {
        let p = r.url?.path ?? ""
        if let range = p.range(of: "/v1/") { return String(p[range.upperBound...]) }
        return p
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let body = request.httpBody ?? request.httpBodyStream.map(Ui_Stub_Protocol.read)
        Self.lock.lock()
        Self.sent.append((request, body))
        let h = Self.handler
        Self.lock.unlock()
        let reply = h?(request, body) ?? Reply(status: 404, json: #"{"code":"NOT_STUBBED"}"#)
        if reply.offline {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        var headers = reply.headers
        headers["Content-Type"] = headers["Content-Type"] ?? (reply.status >= 400 ? "application/problem+json" : "application/json")
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// A fresh session store (memory "Keychain", private UserDefaults) and an API client wired to the stub.
@MainActor
enum Test_Env {
    static func store(bound: Bool = true, signedIn: Bool = true, language: String = "en") -> Session_Store {
        let suite = "warshtek.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        let store = Session_Store(secure: Memory_Store(), defaults: defaults)
        store.setLanguage(language)
        if bound || signedIn {
            store.saveBinding(stationCode: "DEMO01", stationName: "Demo Station", deviceId: "dev-1")
        }
        if signedIn {
            store.saveTokens(access: "access-1", refresh: "refresh-1", displayName: "Sara")
        }
        return store
    }

    static func client(_ store: Session_Store) -> Api_Client {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Stub_Url_Protocol.self]
        return Api_Client(baseURL: URL(string: "https://api.test/v1/")!, tokens: store, appVersion: "ios-test", session: URLSession(configuration: config))
    }

    static func state(bound: Bool = true, signedIn: Bool = true) -> App_State {
        let s = store(bound: bound, signedIn: signedIn)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("offline_\(UUID().uuidString).json")
        return App_State(store: s, api: client(s), appVersion: "ios-test", offlineFile: file)
    }
}

enum Fixture {
    /// Raw JSON from Warshtek_Tests/Fixtures (copied into the test bundle by XcodeGen).
    static func data(_ name: String, file: StaticString = #filePath, line: UInt = #line) -> Data {
        let bundle = Bundle(for: Stub_Url_Protocol.self)
        guard let url = bundle.url(forResource: name, withExtension: "json") else {
            XCTFail("Missing fixture \(name).json", file: file, line: line)
            return Data()
        }
        return (try? Data(contentsOf: url)) ?? Data()
    }

    static func text(_ name: String) -> String { String(data: data(name), encoding: .utf8) ?? "{}" }

    static func decode<T: Decodable>(_ type: T.Type, _ name: String, file: StaticString = #filePath, line: UInt = #line) throws -> T {
        try Api_Client.decoder.decode(T.self, from: data(name, file: file, line: line))
    }
}

/// A recorded request body as a JSON object (URLProtocol sees bodies as streams, so use the recorded Data).
func jsonObject(_ data: Data?) -> [String: Any]? {
    guard let data else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}
