import Foundation
import SwiftUI
import Observation

/// Everything the screens share: the session, the API client, sign-in, the offline queue, the language.
@MainActor
@Observable
final class App_State {
    let store: Session_Store
    let api: Api_Client
    let auth: Auth_Repository
    let logo: Station_Logo_Cache
    let offline: Offline_Queue
    let appVersion: String
    private(set) var session: Session

    var language: App_Language { App_Language.from(session.language) }

    init(store: Session_Store, api: Api_Client, appVersion: String, offlineFile: URL? = nil) {
        self.store = store
        self.api = api
        self.appVersion = appVersion
        logo = Station_Logo_Cache(api: api)
        auth = Auth_Repository(api: api, sessions: store, appVersion: appVersion, stationLogo: logo)
        offline = Offline_Queue(api: api, file: offlineFile)
        session = store.current
        Language_State.shared.language = App_Language.from(store.current.language)
        store.onChange = { [weak self] s in
            guard let self else { return }
            MainActor.assumeIsolated {
                let wasSignedIn = self.session.isSignedIn
                self.session = s
                Language_State.shared.language = App_Language.from(s.language)
                if wasSignedIn && !s.isSignedIn { self.offline.clear() }
            }
        }
    }

    func toggleLanguage() {
        store.setLanguage(language == .arabic ? "en" : "ar")
    }

    func hasPermission(_ code: String) -> Bool { session.permissions.contains(code) }

    /* ------------------------------------------------------------------ construction */

    /// The real app: Keychain + the base URL from Info.plist (Debug/Release xcconfig).
    /// Debug builds also accept `WARSHTEK_API_URL` from the scheme's environment, and `-ui-testing` (stubbed API).
    static func make() -> App_State {
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.1.0"
        let appVersion = "ios-\(version)"
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-ui-testing") {
            return Ui_Test_Stub.makeState(appVersion: appVersion)
        }
        #endif
        let store = Session_Store(secure: Keychain_Store())
        let api = Api_Client(baseURL: baseURL(), tokens: store, appVersion: appVersion)
        return App_State(store: store, api: api, appVersion: appVersion)
    }

    static func baseURL() -> URL {
        #if DEBUG
        if let env = ProcessInfo.processInfo.environment["WARSHTEK_API_URL"], let url = URL(string: env), !env.isEmpty { return url }
        #endif
        let fromPlist = (Bundle.main.object(forInfoDictionaryKey: "Warshtek_Api_Base_Url") as? String) ?? ""
        return URL(string: fromPlist) ?? URL(string: "https://api.carservices.app/v1/")!
    }
}
