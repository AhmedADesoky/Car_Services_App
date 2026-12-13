import SwiftUI
import Observation

/// The app's language. Switching is instant (no restart), like the EN / عربي toggle on Android.
enum App_Language: String, CaseIterable {
    case english = "en"
    case arabic = "ar"

    static func from(_ code: String?) -> App_Language { code == "ar" ? .arabic : .english }

    var layoutDirection: LayoutDirection { self == .arabic ? .rightToLeft : .leftToRight }
    var locale: Locale { Locale(identifier: rawValue) }
    var isArabic: Bool { self == .arabic }
}

/// The current language, observed by every view that reads it (Observation tracks this singleton inside `body`).
@Observable
final class Language_State {
    static let shared = Language_State()
    var language: App_Language = .english
    var isArabic: Bool { language == .arabic }
}

/// Inline bilingual text, like Android's `l("Orders", "الطلبات")`. Read inside `body`, it updates when the language changes.
func l(_ en: String, _ ar: String) -> String { Language_State.shared.isArabic ? ar : en }

/// Shared strings by key (Android AppStrings). Screen-specific text uses `l(en, ar)` inline.
enum App_Strings {
    static let en: [String: String] = [
        "station": "Station",
        "bind_title": "Connect this phone",
        "bind_subtitle": "Type the station code your owner gave you, or scan the station QR.",
        "station_code": "Station code",
        "continue": "Continue",
        "welcome_back": "Welcome back",
        "signin_subtitle": "Sign in to start your day at the station.",
        "username": "Username",
        "password": "Password",
        "forgot_password": "Forgot password?",
        "forgot_password_help": "Ask your station owner or manager to reset it from Workers → Account & security.",
        "sign_in": "Sign in",
        "or": "or",
        "not_your_station": "Not your station?",
        "change_station": "Change station",
        "good_morning": "Good morning",
        "server": "Server",
        "server_ok": "Connected",
        "server_down": "Not reachable",
        "active_orders": "Active orders",
        "jobs_done": "Jobs done today",
        "ready_checkout": "Ready to check out",
        "scan_plate": "Scan plate",
        "sign_out": "Sign out",
        "roles": "Roles",
        "not_checked_in": "Not checked in yet",
        "check_in_hint": "Check in with your face at the station to start your shift.",
        "check_in": "Check in",
        "verification_code": "Verification code",
        "code_from_app": "Type the 6-digit code from your authenticator app, or a recovery code.",
        "code_sent_to": "We sent a 6-digit code to",
        "send_new_code": "Send a new code",
        "verify": "Verify",
        "back": "Back",
        "cancel": "Cancel",
        "save": "Save",
        "done": "Done",
        "try_again": "Try again",
        "loading": "Loading…",
        "error_network": "Cannot reach the server. Check Wi-Fi and that the backend is running.",
        "language_toggle": "عربي",
    ]

    static let ar: [String: String] = [
        "station": "المحطة",
        "bind_title": "ربط هذا الهاتف",
        "bind_subtitle": "اكتب كود المحطة الذي أعطاك إياه المالك، أو امسح رمز QR.",
        "station_code": "كود المحطة",
        "continue": "متابعة",
        "welcome_back": "مرحبًا بعودتك",
        "signin_subtitle": "سجّل الدخول لبدء يومك في المحطة.",
        "username": "اسم المستخدم",
        "password": "كلمة المرور",
        "forgot_password": "نسيت كلمة المرور؟",
        "forgot_password_help": "اطلب من مالك المحطة أو المدير إعادة تعيينها من العمال ← الحساب والأمان.",
        "sign_in": "تسجيل الدخول",
        "or": "أو",
        "not_your_station": "ليست محطتك؟",
        "change_station": "تغيير المحطة",
        "good_morning": "صباح الخير",
        "server": "الخادم",
        "server_ok": "متصل",
        "server_down": "غير متاح",
        "active_orders": "الطلبات النشطة",
        "jobs_done": "أعمال اليوم",
        "ready_checkout": "جاهز للدفع",
        "scan_plate": "مسح اللوحة",
        "sign_out": "تسجيل الخروج",
        "roles": "الأدوار",
        "not_checked_in": "لم تسجّل الحضور بعد",
        "check_in_hint": "سجّل حضورك بالوجه في المحطة لبدء ورديتك.",
        "check_in": "تسجيل الحضور",
        "verification_code": "رمز التحقق",
        "code_from_app": "اكتب الرمز المكوّن من ٦ أرقام من تطبيق المصادقة، أو رمز استرداد.",
        "code_sent_to": "أرسلنا رمزاً من ٦ أرقام إلى",
        "send_new_code": "أرسل رمزاً جديداً",
        "verify": "تحقق",
        "back": "رجوع",
        "cancel": "إلغاء",
        "save": "حفظ",
        "done": "تم",
        "try_again": "حاول مرة أخرى",
        "loading": "جارٍ التحميل…",
        "error_network": "تعذّر الوصول إلى الخادم. تحقق من الشبكة وتشغيل الخادم.",
        "language_toggle": "English",
    ]

    static func get(_ key: String, _ language: App_Language) -> String {
        (language == .arabic ? ar[key] : en[key]) ?? en[key] ?? key
    }
}

/// `tr("sign_in")` - a shared string in the current language.
func tr(_ key: String) -> String { App_Strings.get(key, Language_State.shared.language) }
