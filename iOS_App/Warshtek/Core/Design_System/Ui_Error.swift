import Foundation

/// A failure the user can read, in the current language (Android `UiError`).
struct UiError: Equatable, Error {
    let code: String
    var detail: String? = nil

    var text: String { Ui_Error_Text.text(code: code, detail: detail, arabic: Language_State.shared.isArabic) }
}

/// Every backend problem code the app explains, in English and Arabic (Android `UiError.text()` + auth `errorText`).
enum Ui_Error_Text {
    static let table: [String: (en: String, ar: String)] = [
        // sign-in (Feature_Auth errorText)
        "STATION_NOT_FOUND": ("Station code not found.", "كود المحطة غير صحيح."),
        "STATION_SUSPENDED": ("This station is suspended.", "هذه المحطة موقوفة."),
        "INVALID_CREDENTIALS": ("Username or password is incorrect.", "اسم المستخدم أو كلمة المرور غير صحيحة."),
        "ACCOUNT_LOCKED": ("Too many attempts. Try again in 15 minutes.", "محاولات كثيرة. حاول بعد 15 دقيقة."),
        "DEVICE_NOT_BOUND": ("This phone is not bound to the station.", "هذا الهاتف غير مربوط بالمحطة."),
        "MFA_INVALID": ("That code is not correct or has expired.", "الرمز غير صحيح أو انتهت صلاحيته."),
        "CODE_RECENTLY_SENT": ("A code was just sent. Wait a minute before asking for a new one.", "أُرسل رمز قبل قليل. انتظر دقيقة ثم اطلب رمزاً جديداً."),
        "TOO_MANY_CODES": ("Too many codes asked for. Try again in an hour or use a recovery code.", "طلبت رموزاً كثيرة. حاول بعد ساعة أو استخدم رمز استرداد."),
        "EMAIL_NOT_SENT": ("The email could not be sent. Ask for a new code in a moment.", "تعذّر إرسال البريد. اطلب رمزاً جديداً بعد قليل."),
        "NO_EMAIL": ("This account has no email. Use an authenticator app.", "لا يوجد بريد إلكتروني لهذا الحساب. استخدم تطبيق مصادقة."),
        "MFA_EXPIRED": ("This step timed out. Please sign in again.", "انتهت المهلة. سجّل الدخول مرة أخرى."),
        "SETUP_EXPIRED": ("This step timed out. Please sign in again.", "انتهت المهلة. سجّل الدخول مرة أخرى."),
        "TOKEN_STALE": ("This step timed out. Please sign in again.", "انتهت المهلة. سجّل الدخول مرة أخرى."),
        "PASSWORD_POLICY": ("The new password does not meet the rules below.", "كلمة المرور لا تطابق الشروط بالأسفل."),
        "PASSWORD_MISMATCH": ("The two passwords do not match.", "كلمتا المرور غير متطابقتين."),
        "SIGNED_OUT": ("You were signed out on this phone.", "تم تسجيل خروجك من هذا الهاتف."),
        // forgot password / account links
        "RESET_INVALID": ("The code is wrong or expired. Ask for a new code.", "الرمز غير صحيح أو منتهي. اطلب رمزاً جديداً."),
        "RESET_LOCKED": ("Too many wrong codes. Ask for a new code.", "رموز خاطئة كثيرة. اطلب رمزاً جديداً."),
        "SESSION_EXPIRED": ("Your session ended. Sign in again.", "انتهت الجلسة. سجّل الدخول مرة أخرى."),
        "MFA_ALREADY_ENABLED": ("2-step verification is already on.", "التحقق بخطوتين مفعّل بالفعل."),
        // subscription, reports, car times
        "FEATURE_NOT_IN_PLAN": ("This feature is not in your current plan. The owner can choose a plan under Settings > Plan.", "هذه الميزة ليست ضمن باقتك الحالية. يمكن للمالك اختيار باقة من الإعدادات ← الباقة."),
        "NO_BROWSER": ("The payment page could not be opened.", "تعذر فتح صفحة الدفع."),
        "DATES_INVALID": ("Pick dates at most 400 days apart.", "اختر تواريخ بفارق ٤٠٠ يوم كحد أقصى."),
        "PAYMENTS_NOT_SET_UP": ("Online payment is not set up yet. Contact Warshtek support.", "الدفع الإلكتروني غير مُعد بعد. تواصل مع دعم ورشتك."),
        "PAYMENT_GATEWAY_DOWN": ("The payment page did not open. Try again in a minute.", "لم تفتح صفحة الدفع. حاول بعد دقيقة."),
        "PAYMENT_GATEWAY_ERROR": ("The payment page did not open. Try again in a minute.", "لم تفتح صفحة الدفع. حاول بعد دقيقة."),
        "NOTHING_TO_PAY": ("This plan has no price. Choose the Free plan instead.", "هذه الباقة بلا سعر. اختر الباقة المجانية."),
        "INVOICE_NOT_OPEN": ("This invoice is already paid or replaced.", "هذه الفاتورة مدفوعة أو مستبدلة."),
        "STATION_NOT_ACTIVE": ("The plan can't be changed now. Contact support.", "لا يمكن تغيير الباقة الآن. تواصل مع الدعم."),
        "STAY_PRICE_REQUIRED": ("Type the price per hour first.", "اكتب السعر لكل ساعة أولاً."),
        "STAY_LINE_AUTOMATIC": ("The time charge is calculated automatically.", "رسوم الوقت تُحسب تلقائياً."),
        "ORDER_NOT_FINISHED": ("The work on this car is not finished yet. Finish or skip every job first.", "لم ينتهِ العمل على هذه السيارة. أنهِ أو تخطَّ كل الأعمال أولاً."),
        "SCAN_OTHER_CAR": ("That scan is of another car.", "هذا المسح لسيارة أخرى."),
        "FORMAT_NOT_AVAILABLE": ("This report is not available in that format.", "هذا التقرير غير متاح بهذه الصيغة."),
        // station screens
        "QUEUED": ("No connection - saved on this phone. It is sent when the internet is back.", "لا يوجد اتصال - تم الحفظ على الهاتف. يُرسل عند عودة الإنترنت."),
        "SAVE_FAILED": ("The file could not be saved there. Pick another place.", "تعذر حفظ الملف هناك. اختر مكاناً آخر."),
        "PDF_UNAVAILABLE": ("PDF export is not set up on the server yet. Use Excel.", "تصدير PDF غير مُعد على الخادم بعد. استخدم Excel."),
        "SUPPORT_ACCESS_ACTIVE": ("Support access is already on. End it first.", "وصول الدعم مفعل بالفعل. أنهِه أولاً."),
        "PLAN_LIMIT": ("Custom roles are part of the Pro plan.", "الأدوار المخصصة ضمن باقة Pro."),
        "OWNER_ROLE_LOCKED": ("The owner role always has every permission.", "دور المالك لديه كل الصلاحيات دائماً."),
        "OWNER_ONLY": ("Only an owner can make someone an owner.", "فقط المالك يمكنه تعيين مالك."),
        "ROLE_IN_USE": ("Move the people in this role to another role first.", "انقل أصحاب هذا الدور إلى دور آخر أولاً."),
        "ROLE_EXISTS": ("A role with this name already exists.", "يوجد دور بنفس الاسم."),
        "CONSENT_OFF": ("Switch on plate photo sharing first.", "فعّل مشاركة صور اللوحات أولاً."),
        "PLAN_NO_FINE_TUNE": ("Your own plate model is part of the Pro and Enterprise plans.", "نموذج اللوحات الخاص بك ضمن باقتي Pro و Enterprise."),
        "NOT_ENOUGH_SAMPLES": ("At least 300 new confirmed plate photos are needed.", "يلزم ٣٠٠ صورة لوحة مؤكدة جديدة على الأقل."),
        "JOB_OPEN": ("A training request is already in progress.", "يوجد طلب تدريب قيد التنفيذ."),
        "TOO_SOON": ("Your plan allows one training per period. Try again later.", "باقتك تسمح بتدريب واحد في كل فترة. حاول لاحقاً."),
        "JOB_STARTED": ("Training has already started and cannot be cancelled.", "بدأ التدريب ولا يمكن إلغاؤه."),
        "NOT_ELIGIBLE": ("This model is not better than the current one.", "هذا النموذج ليس أفضل من الحالي."),
        "NOT_CANDIDATE": ("This model is no longer waiting for a decision.", "هذا النموذج لم يعد بانتظار قرار."),
        "NOTHING_TO_ROLL_BACK": ("The station already uses the platform model.", "المحطة تستخدم نموذج المنصة بالفعل."),
        "NETWORK": ("No connection. Check the internet and try again.", "لا يوجد اتصال. تحقق من الإنترنت وحاول مرة أخرى."),
        "PLAN_LIMIT_REACHED": ("Your plan is full. Upgrade the plan or deactivate someone first.", "باقتك ممتلئة. قم بترقية الباقة أو إيقاف أحد الموظفين أولاً."),
        "USERNAME_TAKEN": ("This username is already used. Try another one.", "اسم المستخدم مستخدم بالفعل. جرّب اسماً آخر."),
        "VERSION_CONFLICT": ("Someone else changed this just now. It was reloaded - check and save again.", "قام شخص آخر بتعديل هذا للتو. تم التحديث - راجع واحفظ مرة أخرى."),
        "FACE_BELONGS_TO_OTHER_WORKER": ("This face is already enrolled for another worker.", "هذا الوجه مسجل بالفعل لعامل آخر."),
        "FACE_FRAMES_REJECTED": ("The frames were not good enough. Try again in better light.", "اللقطات ليست جيدة بما يكفي. حاول مرة أخرى في إضاءة أفضل."),
        "FACE_FRAMES_INCONSISTENT": ("The frames were not good enough. Try again in better light.", "اللقطات ليست جيدة بما يكفي. حاول مرة أخرى في إضاءة أفضل."),
        "GEOFENCE_INVALID": ("The check-in area is not valid.", "نطاق الحضور غير صالح."),
        "BRANCH_NAME_TAKEN": ("Another branch already has this name.", "يوجد فرع آخر بنفس الاسم."),
        "SETUP_INCOMPLETE": ("Finish every step first.", "أكمل جميع الخطوات أولاً."),
        "FORBIDDEN": ("You don't have permission for this.", "ليس لديك صلاحية لهذا الإجراء."),
        "CANNOT_GRANT": ("You don't have permission for this.", "ليس لديك صلاحية لهذا الإجراء."),
        "FIELD_NOT_ALLOWED": ("You don't have permission for this.", "ليس لديك صلاحية لهذا الإجراء."),
        "NOT_FOUND": ("Not found. It may have been removed.", "غير موجود. ربما تم حذفه."),
        "VALIDATION_FAILED": ("Some fields are not valid. Check them and try again.", "بعض الحقول غير صحيحة. راجعها وحاول مرة أخرى."),
        "PLATE_INVALID": ("Not a Kuwaiti plate: code 1–99 and a number up to 5 digits.", "ليست لوحة كويتية: رمز من ١ إلى ٩٩ ورقم حتى ٥ خانات."),
        "PLATE_EXISTS": ("This plate is already registered. Opening that car.", "هذه اللوحة مسجلة بالفعل. سيتم فتح السيارة."),
        "NAME_REQUIRED": ("Type the customer's name too.", "اكتب اسم العميل أيضاً."),
        "PHONE_INVALID": ("The mobile number is not valid (8 digits, starting 4, 5, 6 or 9).", "رقم الهاتف غير صحيح (٨ أرقام تبدأ بـ ٤ أو ٥ أو ٦ أو ٩)."),
        "CUSTOMER_EXISTS": ("A customer with this mobile already exists.", "يوجد عميل بنفس رقم الهاتف."),
        "PRICE_INVALID": ("Type the price in KWD, e.g. 12.500", "اكتب السعر بالدينار، مثل 12.500"),
        "SERVICE_NAME_TAKEN": ("Another service already has this name.", "توجد خدمة أخرى بنفس الاسم."),
        "FUTURE_PRICE_EXISTS": ("A later price is already scheduled for this service.", "يوجد سعر لاحق مجدول لهذه الخدمة."),
        "SERVICE_RETIRED": ("This service is retired.", "هذه الخدمة موقوفة."),
        "NO_PRICE": ("This service has no price yet. Set a price first.", "لا يوجد سعر لهذه الخدمة. حدد السعر أولاً."),
        "PDF_NOT_READY": ("The PDF is still being prepared. Try again in a few seconds.", "ملف PDF قيد التجهيز. حاول بعد ثوانٍ."),
        "TOTAL_CHANGED": ("The bill changed. Go back and check it again.", "تغيرت الفاتورة. ارجع وراجعها مرة أخرى."),
        "AMOUNT_MISMATCH": ("The payments must add up to the total.", "يجب أن يساوي مجموع الدفعات الإجمالي."),
        "PAYMENT_INCOMPLETE": ("The payments must add up to the total.", "يجب أن يساوي مجموع الدفعات الإجمالي."),
        "TENDERED_TOO_LOW": ("Cash received is less than the amount due.", "المبلغ المستلم أقل من المستحق."),
        "CARD_DATA_REFUSED": ("Never type the card number. Use the approval number on the terminal receipt.", "لا تكتب رقم البطاقة أبداً. استخدم رقم الموافقة من إيصال الجهاز."),
        "REFERENCE_REQUIRED": ("Type the reference number from the terminal receipt.", "اكتب رقم المرجع من إيصال الجهاز."),
        "ORDER_ALREADY_PAID": ("This order is already paid.", "تم دفع هذا الطلب بالفعل."),
        "REFUND_TOO_LARGE": ("More than what is left to refund.", "أكثر من المبلغ المتبقي للاسترجاع."),
        "NO_WHATSAPP_CONSENT": ("The customer did not agree to WhatsApp.", "لم يوافق العميل على واتساب."),
        "FILE_TOO_LARGE": ("Files up to 5 MB.", "الملفات حتى ٥ ميجابايت."),
        "FILE_TYPE": ("This file type is not allowed.", "نوع الملف غير مسموح."),
        "FILE_REJECTED": ("This file type is not allowed.", "نوع الملف غير مسموح."),
        "STORAGE_UNAVAILABLE": ("File storage is not available right now.", "تخزين الملفات غير متاح حالياً."),
        "ORDER_STATE": ("This order cannot be changed in its current state.", "لا يمكن تعديل هذا الطلب في حالته الحالية."),
        "JOBS_NOT_DONE": ("Finish or skip every job first.", "أنهِ أو تخطَّ كل الأعمال أولاً."),
        "ORDER_ALREADY_OPEN": ("This car already has an open order.", "هذه السيارة لديها طلب مفتوح بالفعل."),
        "LOCATION_UNAVAILABLE": ("Location is off or not allowed. Turn on Location Services and allow Warshtek.", "الموقع مغلق أو غير مسموح. شغّل خدمات الموقع واسمح لورشتك."),
        "CAMERA_UNAVAILABLE": ("The camera did not start. Close other camera apps and try again.", "لم تعمل الكاميرا. أغلق تطبيقات الكاميرا الأخرى وحاول مرة أخرى."),
        "FACE_NOT_ENROLLED": ("Your face is not enrolled yet. Ask your manager.", "وجهك غير مسجل بعد. راجع المدير."),
        "FACE_REENROL_REQUIRED": ("Your face must be enrolled again with the new face check. Ask your manager.", "يجب إعادة تسجيل وجهك بنظام التحقق الجديد. راجع المدير."),
        "FACE_SERVICE_UNAVAILABLE": ("Face check is not available right now. Ask your manager to check you in.", "التحقق بالوجه غير متاح الآن. اطلب من المدير تسجيلك."),
        "ALREADY_CHECKED_IN": ("You are already checked in.", "أنت مسجل الحضور بالفعل."),
        "NOT_CHECKED_IN": ("Not checked in.", "لم يتم تسجيل الحضور."),
        "CHALLENGE_USED": ("That took too long. Start again.", "استغرق ذلك وقتاً طويلاً. ابدأ من جديد."),
        "CHALLENGE_EXPIRED": ("That took too long. Start again.", "استغرق ذلك وقتاً طويلاً. ابدأ من جديد."),
        "CHALLENGE_INVALID": ("That took too long. Start again.", "استغرق ذلك وقتاً طويلاً. ابدأ من جديد."),
        "NO_BRANCH": ("No branch is assigned.", "لا يوجد فرع مخصص."),
        "LIVENESS_FAILED": ("We could not confirm a live face. Try again in good light.", "لم نتأكد من وجه حي. حاول مرة أخرى في إضاءة جيدة."),
        "SELF_CORRECTION": ("Someone else must do this for you.", "يجب أن يقوم شخص آخر بهذا لك."),
        "NOT_YOURSELF": ("You can't do this to your own account.", "لا يمكنك فعل هذا لحسابك."),
        "UNEXPECTED_RESPONSE": ("The server answered in a way this app version does not understand. Update the app.", "رد الخادم بطريقة لا يفهمها إصدار التطبيق هذا. حدّث التطبيق."),
    ]

    /// Sign-in screens show NETWORK with the longer "is the backend running" text (Android auth errorText).
    static func authText(code: String?, arabic: Bool) -> String? {
        guard let code else { return nil }
        if code == "NETWORK" { return arabic ? App_Strings.ar["error_network"] : App_Strings.en["error_network"] }
        if code == "VALIDATION_FAILED" { return arabic ? "أكمل الحقول المطلوبة." : "Please fill in the required fields." }
        return text(code: code, detail: nil, arabic: arabic)
    }

    static func text(code: String, detail: String?, arabic: Bool) -> String {
        if let row = table[code] { return arabic ? row.ar : row.en }
        if let detail, !detail.isEmpty { return detail }
        return arabic ? "حدث خطأ (\(code))." : "Something went wrong (\(code))."
    }
}
