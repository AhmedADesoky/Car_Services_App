import Foundation
import UIKit
import Observation

/// The bound station's logo, kept on the phone so sign-in shows it offline (Android `StationLogoCache`).
/// Public branding (`GET devices/branding`) before sign-in, `GET station/logo` after.
@MainActor
@Observable
final class Station_Logo_Cache {
    private(set) var image: UIImage?
    private let api: Api_Client
    private let file: URL

    init(api: Api_Client) {
        self.api = api
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        file = dir.appendingPathComponent("station_logo.png")
        if let data = try? Data(contentsOf: file) { image = UIImage(data: data) }
    }

    func clear() {
        image = nil
        try? FileManager.default.removeItem(at: file)
    }

    func syncPublic(stationCode: String) async {
        guard case .success(let branding) = await apiCall({ try await self.api.stationBranding(stationCode: stationCode) }) else { return }
        await store(url: branding.logoUrl)
    }

    func syncSignedIn() async {
        guard case .success(let logo) = await apiCall({ try await self.api.stationLogo() }) else { return }
        await store(url: logo.logoUrl)
    }

    /// After the owner uploads or removes the logo in Settings.
    func store(url: String?) async {
        guard let url else { clear(); return }
        guard let data = await Signed_Uploader.get(url), let picture = UIImage(data: data) else { return }
        image = picture
        try? data.write(to: file, options: .atomic)
    }
}
