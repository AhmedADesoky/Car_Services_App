import Foundation
import Observation

/// What the app knows about this device: its station binding, the signed-in user, the language (Android `Session`).
struct Session: Equatable {
    var stationCode: String? = nil
    var stationName: String? = nil
    var deviceId: String? = nil
    var accessToken: String? = nil
    var refreshToken: String? = nil
    var language: String = "en"
    var displayName: String? = nil
    /// Last permission list the server sent (GET /auth/me) - menus follow it, the server still checks every call.
    var permissions: Set<String> = []

    var isBound: Bool { stationCode != nil && deviceId != nil }
    var isSignedIn: Bool { isBound && accessToken != nil }
}

/// Device binding + tokens. A device belongs to ONE station; unbinding wipes everything.
///  - tokens live in the Keychain (`Secure_Storage`), everything else in UserDefaults
///  - thread-safe: the network layer reads tokens from background tasks
///  - `onChange` tells the UI (on the main actor) whenever the session changes
final class Session_Store: Token_Provider, @unchecked Sendable {
    private let secure: Secure_Storage
    private let defaults: UserDefaults
    private let lock = NSLock()
    private var cached: Session
    /// Called on the main queue after every change.
    var onChange: ((Session) -> Void)?

    private enum K {
        static let stationCode = "station_code", stationName = "station_name", deviceId = "device_id"
        static let language = "language", displayName = "display_name", permissions = "permissions"
        static let access = "access_token", refresh = "refresh_token"
    }

    init(secure: Secure_Storage, defaults: UserDefaults = .standard) {
        self.secure = secure
        self.defaults = defaults
        cached = Session(
            stationCode: defaults.string(forKey: K.stationCode),
            stationName: defaults.string(forKey: K.stationName),
            deviceId: defaults.string(forKey: K.deviceId),
            accessToken: secure.read(K.access),
            refreshToken: secure.read(K.refresh),
            language: defaults.string(forKey: K.language) ?? Session_Store.systemLanguage(),
            displayName: defaults.string(forKey: K.displayName),
            permissions: Set((defaults.string(forKey: K.permissions) ?? "").split(separator: ",").map(String.init).filter { !$0.isEmpty })
        )
        // A fresh install after a delete keeps Keychain items on iOS: no binding = no tokens.
        if cached.deviceId == nil && (cached.accessToken != nil || cached.refreshToken != nil) {
            secure.removeAll()
            cached.accessToken = nil
            cached.refreshToken = nil
        }
    }

    /// Arabic phones start in Arabic, everything else in English (the user can switch on Bind / Sign in).
    static func systemLanguage() -> String {
        (Locale.preferredLanguages.first ?? "en").hasPrefix("ar") ? "ar" : "en"
    }

    var current: Session { lock.lock(); defer { lock.unlock() }; return cached }

    func saveBinding(stationCode: String, stationName: String, deviceId: String) {
        update { s in
            s.stationCode = stationCode; s.stationName = stationName; s.deviceId = deviceId
            defaults.set(stationCode, forKey: K.stationCode); defaults.set(stationName, forKey: K.stationName); defaults.set(deviceId, forKey: K.deviceId)
        }
    }

    func saveTokens(access: String, refresh: String, displayName: String? = nil) {
        update { s in
            s.accessToken = access; s.refreshToken = refresh
            secure.write(K.access, access); secure.write(K.refresh, refresh)
            if let displayName { s.displayName = displayName; defaults.set(displayName, forKey: K.displayName) }
        }
    }

    func savePermissions(_ permissions: [String]) {
        update { s in
            s.permissions = Set(permissions)
            defaults.set(permissions.sorted().joined(separator: ","), forKey: K.permissions)
        }
    }

    func setLanguage(_ code: String) {
        update { s in s.language = code; defaults.set(code, forKey: K.language) }
    }

    /// Logout: tokens go, the station binding stays.
    func signOut() {
        update { s in
            s.accessToken = nil; s.refreshToken = nil; s.displayName = nil; s.permissions = []
            secure.write(K.access, nil); secure.write(K.refresh, nil)
            defaults.removeObject(forKey: K.displayName); defaults.removeObject(forKey: K.permissions)
        }
    }

    /// "Change station": wipe this tenant's data from the phone completely (the language stays).
    func unbind() {
        update { s in
            let language = s.language
            s = Session(language: language)
            secure.removeAll()
            for key in [K.stationCode, K.stationName, K.deviceId, K.displayName, K.permissions] { defaults.removeObject(forKey: key) }
        }
    }

    private func update(_ change: (inout Session) -> Void) {
        lock.lock()
        change(&cached)
        let snapshot = cached
        lock.unlock()
        if let onChange {
            if Thread.isMainThread { onChange(snapshot) } else { DispatchQueue.main.async { onChange(snapshot) } }
        }
    }

    /* ---------------------------------------------------------------------- Token_Provider */

    func accessToken() -> String? { current.accessToken }
    func refreshToken() -> String? { current.refreshToken }
    func language() -> String { current.language }
    func onTokensRefreshed(accessToken: String, refreshToken: String) { saveTokens(access: accessToken, refresh: refreshToken) }
    func onSessionExpired() { signOut() }
}
