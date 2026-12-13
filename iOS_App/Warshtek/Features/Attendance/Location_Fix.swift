import Foundation
import CoreLocation

/// One fresh GPS fix (15 s at most), like Android `currentFix`.
/// mock = iOS says the location is simulated by software (`CLLocationSourceInformation.isSimulatedBySoftware`).
@MainActor
final class Location_Fix: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var fixContinuation: CheckedContinuation<CLLocation?, Never>?
    private var authContinuation: CheckedContinuation<Void, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    var authorized: Bool {
        let s = manager.authorizationStatus
        return s == .authorizedWhenInUse || s == .authorizedAlways
    }

    /// Asks for "while using the app" when not decided yet. Returns whether location may be used.
    func requestAccess() async -> Bool {
        if manager.authorizationStatus == .notDetermined {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                authContinuation = c
                manager.requestWhenInUseAuthorization()
            }
        }
        return authorized
    }

    func current(timeout: TimeInterval = 15) async -> CheckLocation? {
        guard authorized else { return nil }
        let location: CLLocation? = await withCheckedContinuation { c in
            fixContinuation = c
            manager.requestLocation()
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                self?.finish(nil)
            }
        }
        guard let location else { return nil }
        let mock = location.sourceInformation?.isSimulatedBySoftware ?? false
        return CheckLocation(lat: location.coordinate.latitude, lng: location.coordinate.longitude,
                             accuracyM: max(1, location.horizontalAccuracy), mock: mock)
    }

    private func finish(_ location: CLLocation?) {
        fixContinuation?.resume(returning: location)
        fixContinuation = nil
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let last = locations.last
        Task { @MainActor in self.finish(last) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finish(nil) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            if manager.authorizationStatus != .notDetermined {
                self.authContinuation?.resume()
                self.authContinuation = nil
            }
        }
    }
}

/// A cheap jailbreak hint. Only ever counts AGAINST the phone (sent as `rooted: true`, never as false).
enum Device_Integrity {
    static var looksJailbroken: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        let paths = ["/Applications/Cydia.app", "/Library/MobileSubstrate/MobileSubstrate.dylib", "/bin/bash", "/usr/sbin/sshd", "/etc/apt", "/private/var/lib/apt/"]
        if paths.contains(where: { FileManager.default.fileExists(atPath: $0) }) { return true }
        let probe = "/private/warshtek_probe.txt"
        if (try? "x".write(toFile: probe, atomically: true, encoding: .utf8)) != nil {
            try? FileManager.default.removeItem(atPath: probe)
            return true
        }
        return false
        #endif
    }
}
