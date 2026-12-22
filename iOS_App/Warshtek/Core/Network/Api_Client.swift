import Foundation

/// Where the network layer reads and writes tokens (implemented by `Token_Vault`). Called from any thread.
protocol Token_Provider: AnyObject, Sendable {
    func accessToken() -> String?
    func refreshToken() -> String?
    func language() -> String
    func onTokensRefreshed(accessToken: String, refreshToken: String)
    func onSessionExpired()
}

/// Why a call failed. `.problem` = the server answered with an error (problem+json); `.network` = no answer at all.
enum ApiError: Error, Equatable {
    case problem(Problem)
    case network
}

/// Result of one call, like Android's `ApiResult`.
enum ApiResult<T> {
    case success(T)
    /// The server answered with an error, e.g. code = "INVALID_CREDENTIALS".
    case failure(Problem)
    /// No connection to the server at all.
    case networkError

    var value: T? { if case .success(let v) = self { return v } else { return nil } }

    var problem: Problem? { if case .failure(let p) = self { return p } else { return nil } }

    /// A failure the user can read (nil on success).
    var error: UiError? {
        switch self {
        case .success: return nil
        case .failure(let p): return UiError(code: p.code, detail: p.detail)
        case .networkError: return UiError(code: "NETWORK")
        }
    }

    func map<R>(_ transform: (T) -> R) -> ApiResult<R> {
        switch self {
        case .success(let v): return .success(transform(v))
        case .failure(let p): return .failure(p)
        case .networkError: return .networkError
        }
    }
}

/// Wraps a throwing API call and turns the error into an `ApiResult` (Android `apiCall { }`).
func apiCall<T>(_ block: () async throws -> T) async -> ApiResult<T> {
    do { return .success(try await block()) }
    catch ApiError.problem(let p) { return .failure(p) }
    catch ApiError.network { return .networkError }
    catch is CancellationError { return .networkError }
    catch { return .failure(Problem(code: "UNEXPECTED_RESPONSE", detail: String(describing: error))) }
}

/// One part of a multipart/form-data body.
struct Multipart_Part {
    let name: String
    var filename: String? = nil
    let contentType: String
    let data: Data
}

/// HTTP request body variants.
enum Request_Body {
    case none
    case json(any Encodable)
    case raw(Data, contentType: String)
    case multipart([Multipart_Part])
}

/// The Core API client (Android NetworkFactory + interceptors + TokenAuthenticator) on URLSession.
///  - Accept-Language + X-App-Version on every call
///  - Authorization: Bearer <access token> unless the call sets its own (set-up calls carry the restricted token)
///  - Idempotency-Key on every POST (a caller can pass its own key to retry the SAME request safely)
///  - 401 -> rotate the refresh token once and retry; failure signs the user out
final class Api_Client: @unchecked Sendable {
    let baseURL: URL
    let session: URLSession
    let tokens: Token_Provider
    let appVersion: String
    private let refresher = Refresh_Coordinator()
    /// Called (on any thread) when a call is refused because the feature is not in the station's plan (402
    /// FEATURE_NOT_IN_PLAN): the shell shows a friendly "not in your plan" screen instead of a raw error.
    var onFeatureLocked: (@Sendable (Problem) -> Void)?

    /// These answer 401 for a wrong password / code: that is not an expired session, never refresh for them.
    static let credentialPaths = ["auth/login", "auth/mfa/verify", "auth/password", "auth/mfa/enable", "auth/mfa/setup", "auth/logout", "auth/refresh"]

    static let encoder: JSONEncoder = JSONEncoder()
    static let decoder: JSONDecoder = JSONDecoder()

    init(baseURL: URL, tokens: Token_Provider, appVersion: String, session: URLSession? = nil) {
        self.baseURL = baseURL
        self.tokens = tokens
        self.appVersion = appVersion
        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.default
            config.timeoutIntervalForRequest = 30
            config.timeoutIntervalForResource = 120
            config.waitsForConnectivity = false
            config.urlCache = nil       // tokens, customer data: nothing is cached on disk
            self.session = URLSession(configuration: config)
        }
    }

    /* ------------------------------------------------------------------------------ requests */

    /// Sends a request and decodes the JSON answer.
    func send<T: Decodable>(_ method: String, _ path: String, query: [String: String?] = [:], body: Request_Body = .none,
                            headers: [String: String] = [:], as type: T.Type = T.self) async throws -> T {
        let (data, _) = try await sendRaw(method, path, query: query, body: body, headers: headers)
        if T.self == EmptyResponse.self { return EmptyResponse() as! T }
        do {
            return try Self.decoder.decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
        } catch {
            throw ApiError.problem(Problem(code: "UNEXPECTED_RESPONSE", detail: String(describing: error), status: 200))
        }
    }

    /// Sends a request and returns the raw body (exports, PDFs).
    func sendRaw(_ method: String, _ path: String, query: [String: String?] = [:], body: Request_Body = .none,
                 headers: [String: String] = [:]) async throws -> (Data, HTTPURLResponse) {
        var request = try buildRequest(method, path, query: query, body: body, headers: headers)
        let (data, response) = try await perform(request)
        if response.statusCode == 401 && !Self.credentialPaths.contains(where: { path.hasSuffix($0) }) {
            if let retryToken = await tokenForRetry(sent: request.value(forHTTPHeaderField: "Authorization")) {
                request.setValue("Bearer \(retryToken)", forHTTPHeaderField: "Authorization")
                let (data2, response2) = try await perform(request)
                return try check(data2, response2)
            }
        }
        return try check(data, response)
    }

    func buildRequest(_ method: String, _ path: String, query: [String: String?], body: Request_Body, headers: [String: String],
                      authorize: Bool = true) throws -> URLRequest {
        let base = baseURL.absoluteString.hasSuffix("/") ? baseURL.absoluteString : baseURL.absoluteString + "/"
        guard var components = URLComponents(string: base + path) else { throw ApiError.problem(Problem(code: "BAD_URL")) }
        let items = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }.sorted { $0.name < $1.name }
        if !items.isEmpty { components.queryItems = items }
        // "+" in a query value means a space to many servers: send it encoded
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = components.url else { throw ApiError.problem(Problem(code: "BAD_URL")) }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(tokens.language(), forHTTPHeaderField: "Accept-Language")
        request.setValue(appVersion, forHTTPHeaderField: "X-App-Version")
        if method == "POST" && headers["Idempotency-Key"] == nil {
            request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key")
        }
        if authorize, headers["Authorization"] == nil, let token = tokens.accessToken() {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }

        switch body {
        case .none:
            break
        case .json(let value):
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try Self.encoder.encode(value)
        case .raw(let data, let type):
            request.setValue(type, forHTTPHeaderField: "Content-Type")
            request.httpBody = data
        case .multipart(let parts):
            let boundary = "Warshtek-\(UUID().uuidString)"
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            request.httpBody = Self.multipartBody(parts, boundary: boundary)
        }
        return request
    }

    static func multipartBody(_ parts: [Multipart_Part], boundary: String) -> Data {
        var body = Data()
        for part in parts {
            body.append(Data("--\(boundary)\r\n".utf8))
            var disposition = "Content-Disposition: form-data; name=\"\(part.name)\""
            if let filename = part.filename { disposition += "; filename=\"\(filename)\"" }
            body.append(Data("\(disposition)\r\n".utf8))
            body.append(Data("Content-Type: \(part.contentType)\r\n\r\n".utf8))
            body.append(part.data)
            body.append(Data("\r\n".utf8))
        }
        body.append(Data("--\(boundary)--\r\n".utf8))
        return body
    }

    private func perform(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw ApiError.network }
            return (data, http)
        } catch let error as ApiError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw ApiError.network
        }
    }

    private func check(_ data: Data, _ response: HTTPURLResponse) throws -> (Data, HTTPURLResponse) {
        guard (200..<300).contains(response.statusCode) else {
            var problem = (try? Self.decoder.decode(Problem.self, from: data)) ?? Problem(code: "HTTP_\(response.statusCode)")
            if problem.status == 0 { problem.status = response.statusCode }
            if response.statusCode == 402 && problem.code == "FEATURE_NOT_IN_PLAN" { onFeatureLocked?(problem) }
            throw ApiError.problem(problem)
        }
        return (data, response)
    }

    /// After a 401: a newer token another call already got, or a freshly refreshed one; nil = signed out.
    private func tokenForRetry(sent: String?) async -> String? {
        let sentToken = sent?.replacingOccurrences(of: "Bearer ", with: "")
        if let current = tokens.accessToken(), current != sentToken { return current }
        let refreshed = await refresher.refresh { [weak self] in await self?.rotateTokens() ?? false }
        return refreshed ? tokens.accessToken() : nil
    }

    /// POST auth/refresh with the stored refresh token. Never goes through the 401 retry itself.
    private func rotateTokens() async -> Bool {
        guard let refresh = tokens.refreshToken() else { tokens.onSessionExpired(); return false }
        do {
            let request = try buildRequest("POST", "auth/refresh", query: [:], body: .json(RefreshRequest(refreshToken: refresh)), headers: [:], authorize: false)
            let (data, response) = try await perform(request)
            guard (200..<300).contains(response.statusCode), let pair = try? Self.decoder.decode(TokenPair.self, from: data) else {
                if response.statusCode >= 400 && response.statusCode < 500 { tokens.onSessionExpired() }
                return false
            }
            tokens.onTokensRefreshed(accessToken: pair.accessToken, refreshToken: pair.refreshToken)
            return true
        } catch {
            return false        // offline: keep the session, the next call tries again
        }
    }
}

/// Only one refresh runs at a time; callers that arrive meanwhile wait for its answer.
actor Refresh_Coordinator {
    private var running: Task<Bool, Never>?

    func refresh(_ work: @escaping @Sendable () async -> Bool) async -> Bool {
        if let running { return await running.value }
        let task = Task { await work() }
        running = task
        let ok = await task.value
        running = nil
        return ok
    }
}

/// Uploads to storage with a SIGNED URL. A separate plain session: our API token is never sent to the storage host.
enum Signed_Uploader {
    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 60
        return URLSession(configuration: c)
    }()

    static func put(_ url: String, data: Data, contentType: String) async -> Bool {
        guard let u = URL(string: url) else { return false }
        var request = URLRequest(url: u)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        guard let (_, response) = try? await session.upload(for: request, from: data) else { return false }
        return ((response as? HTTPURLResponse)?.statusCode ?? 500) < 300
    }

    static func get(_ url: String) async -> Data? {
        guard let u = URL(string: url), let (data, response) = try? await session.data(from: u),
              ((response as? HTTPURLResponse)?.statusCode ?? 500) < 300 else { return nil }
        return data
    }
}
