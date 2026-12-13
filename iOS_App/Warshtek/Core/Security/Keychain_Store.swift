import Foundation
import Security

/// Small secret store. The app keeps only its own backend tokens here (never Supabase keys or passwords).
protocol Secure_Storage: AnyObject {
    func read(_ key: String) -> String?
    func write(_ key: String, _ value: String?)
    func removeAll()
}

/// Keychain implementation: generic passwords, this device only, readable after the first unlock
/// (so a background refresh still works), never synced to iCloud or restored to another phone.
final class Keychain_Store: Secure_Storage {
    private let service: String

    init(service: String = (Bundle.main.bundleIdentifier ?? "com.carservices.app") + ".session") {
        self.service = service
    }

    func read(_ key: String) -> String? {
        var query = base(key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func write(_ key: String, _ value: String?) {
        SecItemDelete(base(key) as CFDictionary)
        guard let value else { return }
        var item = base(key)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    func removeAll() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(query as CFDictionary)
    }

    private func base(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
    }
}

/// In-memory store for unit tests and the UI-test stub (nothing touches the real Keychain).
final class Memory_Store: Secure_Storage {
    private var values: [String: String] = [:]
    private let lock = NSLock()

    func read(_ key: String) -> String? { lock.lock(); defer { lock.unlock() }; return values[key] }
    func write(_ key: String, _ value: String?) { lock.lock(); values[key] = value; lock.unlock() }
    func removeAll() { lock.lock(); values.removeAll(); lock.unlock() }
}
