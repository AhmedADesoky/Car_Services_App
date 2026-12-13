import SwiftUI
import UIKit

/// Colours from `Design_Tokens/Design_Tokens.json` (same values as Android `CarColors`).
enum Car_Colors {
    static let navy = Color(hex: 0x0B2545)
    static let navyInk = Color(hex: 0x0B1B2E)
    static let teal = Color(hex: 0x0E8A86)
    static let tealDark = Color(hex: 0x08534F)
    static let tealLight = Color(hex: 0xDDF2F1)
    static let tealGlow = Color(hex: 0x7FD3CF)
    static let amber = Color(hex: 0xF2B544)
    static let orange = Color(hex: 0xE8833A)
    static let orangeDark = Color(hex: 0x8A3D0C)
    static let orangeLight = Color(hex: 0xFFE9D8)
    static let blueLight = Color(hex: 0xCFE0F1)
    static let blueTint = Color(hex: 0xDCE7F3)
    static let background = Color(hex: 0xF3F6FA)
    static let surface = Color(hex: 0xFFFFFF)
    static let textPrimary = Color(hex: 0x0B2545)
    static let textSecondary = Color(hex: 0x5A6B7D)
    static let textTertiary = Color(hex: 0x3E5368)
    static let outline = Color(hex: 0x8A9AAD)
    static let divider = Color(hex: 0xE3E9EF)
    static let onNavyMuted = Color(hex: 0xC9D6E5)
    static let danger = Color(hex: 0xB3261E)
    static let dangerLight = Color(hex: 0xFBE3E1)
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: alpha)
    }
}

/// Sizes from the tokens: radii card 22, button 18, field 16, sheet 28; motion 300 / 200 ms.
enum Car_Shape {
    static let card: CGFloat = 22
    static let button: CGFloat = 18
    static let field: CGFloat = 16
    static let sheet: CGFloat = 28
    static let screenMotion = Animation.easeInOut(duration: 0.3)
    static let fade = Animation.easeInOut(duration: 0.2)
}

/// Type scale: Display 30/800, Title 20/800, Body 15/400, Label 12/600.
/// Latin text uses SF Pro (system). Arabic uses IBM Plex Sans Arabic when the font files are bundled
/// (see README), otherwise the system Arabic font.
enum Car_Font {
    static let arabicFamily = "IBMPlexSansArabic"
    private static let hasArabicFont: Bool = UIFont(name: "IBMPlexSansArabic-Bold", size: 12) != nil

    static func make(_ size: CGFloat, _ weight: Font.Weight) -> Font {
        if Language_State.shared.isArabic && hasArabicFont {
            let name: String
            switch weight {
            case .heavy, .black, .bold: name = "IBMPlexSansArabic-Bold"
            case .semibold: name = "IBMPlexSansArabic-SemiBold"
            case .medium: name = "IBMPlexSansArabic-Medium"
            default: name = "IBMPlexSansArabic-Regular"
            }
            return .custom(name, size: size, relativeTo: .body)
        }
        return .system(size: size, weight: weight)
    }

    static var display: Font { make(30, .heavy) }
    static var title: Font { make(20, .heavy) }
    static var headline: Font { make(17, .bold) }
    static var body: Font { make(15, .regular) }
    static var bodyBold: Font { make(15, .semibold) }
    static var small: Font { make(13, .regular) }
    static var label: Font { make(12, .semibold) }
    static var tiny: Font { make(11, .semibold) }
}
