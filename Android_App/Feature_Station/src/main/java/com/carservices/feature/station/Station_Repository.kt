package com.carservices.feature.station

import androidx.compose.runtime.Composable
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.Car_Services_Api
import com.carservices.core.network.Problem
import com.carservices.core.network.apiCall

/**
 * Phase 2 data access for the station screens (S3, S4, W1-W7). Every call returns ApiResult - the screens show the
 * server's answer, they never guess. Ids from another station are simply "not found" (the server enforces it).
 */
/** The signed-in session's tokens (password change / 2-step set-up return a new session that must replace the old one). */
interface SessionTokens {
    suspend fun accessToken(): String?
    suspend fun save(accessToken: String, refreshToken: String)
}

class StationRepository(val api: Car_Services_Api, val logo: com.carservices.core.network.StationLogoCache? = null, val tokens: SessionTokens? = null) {
    /** Set when the server answers 402 (a feature outside the plan, or the plan is full): the shell explains it kindly. */
    val locked = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

    suspend fun <T> call(block: suspend Car_Services_Api.() -> T): ApiResult<T> = apiCall { api.block() }.also { r ->
        if (r is ApiResult.Failure && r.problem.status == 402 && r.problem.code == "FEATURE_NOT_IN_PLAN") locked.value = r.problem.code
    }
}

/** A failure the user can read, in the current language. */
data class UiError(val code: String, val detail: String? = null)

fun ApiResult<*>.error(): UiError? = when (this) {
    is ApiResult.Failure -> UiError(problem.code, problem.detail)
    ApiResult.NetworkError -> UiError("NETWORK")
    else -> null
}

fun Problem.ui() = UiError(code, detail)

@Composable
fun UiError.text(): String = when (code) {
    "QUEUED" -> l("No connection - saved on this phone. It is sent when the internet is back.", "لا يوجد اتصال - تم الحفظ على الهاتف. يُرسل عند عودة الإنترنت.")
    "SAVE_FAILED" -> l("The file could not be saved there. Pick another place.", "تعذر حفظ الملف هناك. اختر مكاناً آخر.")
    "PDF_UNAVAILABLE" -> l("PDF export is not set up on the server yet. Use Excel.", "تصدير PDF غير مُعد على الخادم بعد. استخدم Excel.")
    "SUPPORT_ACCESS_ACTIVE" -> l("Support access is already on. End it first.", "وصول الدعم مفعل بالفعل. أنهِه أولاً.")
    "PLAN_LIMIT" -> l("Custom roles are part of the Pro plan.", "الأدوار المخصصة ضمن باقة Pro.")
    "OWNER_ROLE_LOCKED" -> l("The owner role always has every permission.", "دور المالك لديه كل الصلاحيات دائماً.")
    "OWNER_ONLY" -> l("Only an owner can make someone an owner.", "فقط المالك يمكنه تعيين مالك.")
    "ROLE_IN_USE" -> l("Move the people in this role to another role first.", "انقل أصحاب هذا الدور إلى دور آخر أولاً.")
    "ROLE_EXISTS" -> l("A role with this name already exists.", "يوجد دور بنفس الاسم.")
    "CONSENT_OFF" -> l("Switch on plate photo sharing first.", "فعّل مشاركة صور اللوحات أولاً.")
    "PLAN_NO_FINE_TUNE" -> l("Your own plate model is part of the Pro and Enterprise plans.", "نموذج اللوحات الخاص بك ضمن باقتي Pro و Enterprise.")
    "NOT_ENOUGH_SAMPLES" -> l("At least 300 new confirmed plate photos are needed.", "يلزم ٣٠٠ صورة لوحة مؤكدة جديدة على الأقل.")
    "JOB_OPEN" -> l("A training request is already in progress.", "يوجد طلب تدريب قيد التنفيذ.")
    "TOO_SOON" -> l("Your plan allows one training per period. Try again later.", "باقتك تسمح بتدريب واحد في كل فترة. حاول لاحقاً.")
    "JOB_STARTED" -> l("Training has already started and cannot be cancelled.", "بدأ التدريب ولا يمكن إلغاؤه.")
    "NOT_ELIGIBLE" -> l("This model is not better than the current one.", "هذا النموذج ليس أفضل من الحالي.")
    "NOT_CANDIDATE" -> l("This model is no longer waiting for a decision.", "هذا النموذج لم يعد بانتظار قرار.")
    "NOTHING_TO_ROLL_BACK" -> l("The station already uses the platform model.", "المحطة تستخدم نموذج المنصة بالفعل.")
    "INVALID_CREDENTIALS" -> l("The current password is not right.", "كلمة المرور الحالية غير صحيحة.")
    "PASSWORD_POLICY" -> l("The new password is too weak or the same as before. Use 10+ characters with letters, numbers and a symbol.", "كلمة المرور الجديدة ضعيفة أو مطابقة للقديمة. استخدم ١٠ أحرف فأكثر مع حروف وأرقام ورمز.")
    "MFA_INVALID" -> l("That code is not right. Check the time on your phone and try again.", "الرمز غير صحيح. تحقق من الوقت على هاتفك وحاول مرة أخرى.")
    "MFA_EXPIRED", "MFA_NOT_STARTED" -> l("The code expired. Start again.", "انتهت صلاحية الرمز. ابدأ من جديد.")
    "MFA_ALREADY_ENABLED" -> l("2-step verification is already on.", "التحقق بخطوتين مفعّل بالفعل.")
    "CODE_RECENTLY_SENT" -> l("A code was sent less than a minute ago. Check your email.", "تم إرسال رمز قبل أقل من دقيقة. تحقق من بريدك.")
    "SESSION_EXPIRED" -> l("Your session ended. Sign in again.", "انتهت الجلسة. سجّل الدخول مرة أخرى.")
    "NO_BROWSER" -> l("No browser app was found to open the payment page.", "لم يتم العثور على متصفح لفتح صفحة الدفع.")
    "DATES_INVALID" -> l("Type the dates as YYYY-MM-DD, at most 400 days apart.", "اكتب التواريخ بصيغة سنة-شهر-يوم، بفارق ٤٠٠ يوم كحد أقصى.")
    "PAYMENTS_NOT_SET_UP" -> l("Online payment is not set up yet. Contact Warshtek support.", "الدفع الإلكتروني غير مُعد بعد. تواصل مع دعم ورشتك.")
    "PAYMENT_GATEWAY_DOWN", "PAYMENT_GATEWAY_ERROR" -> l("The payment page did not open. Try again in a minute.", "لم تفتح صفحة الدفع. حاول بعد دقيقة.")
    "NOTHING_TO_PAY" -> l("This plan has no price. Choose the Free plan instead.", "هذه الباقة بلا سعر. اختر الباقة المجانية.")
    "INVOICE_NOT_OPEN" -> l("This invoice is already paid or replaced.", "هذه الفاتورة مدفوعة أو مستبدلة.")
    "STATION_NOT_ACTIVE" -> l("The plan can't be changed now. Contact support.", "لا يمكن تغيير الباقة الآن. تواصل مع الدعم.")
    "STAY_PRICE_REQUIRED" -> l("Type the price per hour first.", "اكتب السعر لكل ساعة أولاً.")
    "STAY_LINE_AUTOMATIC" -> l("The time charge is calculated automatically.", "رسوم الوقت تُحسب تلقائياً.")
    "ORDER_NOT_FINISHED" -> l("The work on this car is not finished yet. Finish or skip every job first.", "لم ينتهِ العمل على هذه السيارة. أنهِ أو تخطَّ كل الأعمال أولاً.")
    "SCAN_OTHER_CAR" -> l("That scan is of another car.", "هذا المسح لسيارة أخرى.")
    "FORMAT_NOT_AVAILABLE" -> l("This report is not available in that format.", "هذا التقرير غير متاح بهذه الصيغة.")
    "NETWORK" -> l("No connection. Check the internet and try again.", "لا يوجد اتصال. تحقق من الإنترنت وحاول مرة أخرى.")
    "PLAN_LIMIT_REACHED" -> l("Your plan is full. Upgrade the plan or deactivate someone first.", "باقتك ممتلئة. قم بترقية الباقة أو إيقاف أحد الموظفين أولاً.")
    "FEATURE_NOT_IN_PLAN" -> l("This feature is not in your current plan. The owner can choose a plan under Settings > Plan.", "هذه الميزة ليست ضمن باقتك الحالية. يمكن للمالك اختيار باقة من الإعدادات ← الباقة.")
    "USERNAME_TAKEN" -> l("This username is already used. Try another one.", "اسم المستخدم مستخدم بالفعل. جرّب اسماً آخر.")
    "VERSION_CONFLICT" -> l("Someone else changed this just now. It was reloaded - check and save again.", "قام شخص آخر بتعديل هذا للتو. تم التحديث - راجع واحفظ مرة أخرى.")
    "FACE_BELONGS_TO_OTHER_WORKER" -> l("This face is already enrolled for another worker.", "هذا الوجه مسجل بالفعل لعامل آخر.")
    "FACE_FRAMES_REJECTED", "FACE_FRAMES_INCONSISTENT" -> l("The frames were not good enough. Try again in better light.", "اللقطات ليست جيدة بما يكفي. حاول مرة أخرى في إضاءة أفضل.")
    "GEOFENCE_INVALID" -> l("The check-in area is not valid.", "نطاق الحضور غير صالح.")
    "BRANCH_NAME_TAKEN" -> l("Another branch already has this name.", "يوجد فرع آخر بنفس الاسم.")
    "SETUP_INCOMPLETE" -> l("Finish every step first.", "أكمل جميع الخطوات أولاً.")
    "FORBIDDEN", "CANNOT_GRANT", "FIELD_NOT_ALLOWED" -> l("You don't have permission for this.", "ليس لديك صلاحية لهذا الإجراء.")
    "NOT_FOUND" -> l("Not found. It may have been removed.", "غير موجود. ربما تم حذفه.")
    "VALIDATION_FAILED" -> l("Some fields are not valid. Check them and try again.", "بعض الحقول غير صحيحة. راجعها وحاول مرة أخرى.")
    "PLATE_INVALID" -> l("Not a Kuwaiti plate: code 1–99 and a number up to 5 digits.", "ليست لوحة كويتية: رمز من ١ إلى ٩٩ ورقم حتى ٥ خانات.")
    "PLATE_EXISTS" -> l("This plate is already registered. Opening that car.", "هذه اللوحة مسجلة بالفعل. سيتم فتح السيارة.")
    "NAME_REQUIRED" -> l("Type the customer's name too.", "اكتب اسم العميل أيضاً.")
    "PHONE_INVALID" -> l("The mobile number is not valid (8 digits, starting 4, 5, 6 or 9).", "رقم الهاتف غير صحيح (٨ أرقام تبدأ بـ ٤ أو ٥ أو ٦ أو ٩).")
    "CUSTOMER_EXISTS" -> l("A customer with this mobile already exists.", "يوجد عميل بنفس رقم الهاتف.")
    "PRICE_INVALID" -> l("Type the price in KWD, e.g. 12.500", "اكتب السعر بالدينار، مثل 12.500")
    "SERVICE_NAME_TAKEN" -> l("Another service already has this name.", "توجد خدمة أخرى بنفس الاسم.")
    "FUTURE_PRICE_EXISTS" -> l("A later price is already scheduled for this service.", "يوجد سعر لاحق مجدول لهذه الخدمة.")
    "SERVICE_RETIRED" -> l("This service is retired.", "هذه الخدمة موقوفة.")
    "NO_PRICE" -> l("This service has no price yet. Set a price first.", "لا يوجد سعر لهذه الخدمة. حدد السعر أولاً.")
    "PDF_NOT_READY" -> l("The PDF is still being prepared. Try again in a few seconds.", "ملف PDF قيد التجهيز. حاول بعد ثوانٍ.")
    "TOTAL_CHANGED" -> l("The bill changed. Go back and check it again.", "تغيرت الفاتورة. ارجع وراجعها مرة أخرى.")
    "AMOUNT_MISMATCH", "PAYMENT_INCOMPLETE" -> l("The payments must add up to the total.", "يجب أن يساوي مجموع الدفعات الإجمالي.")
    "TENDERED_TOO_LOW" -> l("Cash received is less than the amount due.", "المبلغ المستلم أقل من المستحق.")
    "CARD_DATA_REFUSED" -> l("Never type the card number. Use the approval number on the terminal receipt.", "لا تكتب رقم البطاقة أبداً. استخدم رقم الموافقة من إيصال الجهاز.")
    "REFERENCE_REQUIRED" -> l("Type the reference number from the terminal receipt.", "اكتب رقم المرجع من إيصال الجهاز.")
    "ORDER_ALREADY_PAID" -> l("This order is already paid.", "تم دفع هذا الطلب بالفعل.")
    "REFUND_TOO_LARGE" -> l("More than what is left to refund.", "أكثر من المبلغ المتبقي للاسترجاع.")
    "NO_WHATSAPP_CONSENT" -> l("The customer did not agree to WhatsApp.", "لم يوافق العميل على واتساب.")
    "FILE_TOO_LARGE" -> l("Files up to 5 MB.", "الملفات حتى ٥ ميجابايت.")
    "FILE_TYPE", "FILE_REJECTED" -> l("This file type is not allowed.", "نوع الملف غير مسموح.")
    "STORAGE_UNAVAILABLE" -> l("File storage is not available right now.", "تخزين الملفات غير متاح حالياً.")
    "ORDER_STATE" -> l("This order cannot be changed in its current state.", "لا يمكن تعديل هذا الطلب في حالته الحالية.")
    "JOBS_NOT_DONE" -> l("Finish or skip every job first.", "أنهِ أو تخطَّ كل الأعمال أولاً.")
    "ORDER_ALREADY_OPEN" -> l("This car already has an open order.", "هذه السيارة لديها طلب مفتوح بالفعل.")
    "LOCATION_UNAVAILABLE" -> l("Location is off or not allowed. Turn on GPS and allow location.", "الموقع مغلق أو غير مسموح. شغّل GPS واسمح بالموقع.")
    "CAMERA_UNAVAILABLE" -> l("The camera did not start. Close other camera apps and try again.", "لم تعمل الكاميرا. أغلق تطبيقات الكاميرا الأخرى وحاول مرة أخرى.")
    "FACE_NOT_ENROLLED" -> l("Your face is not enrolled yet. Ask your manager.", "وجهك غير مسجل بعد. راجع المدير.")
    "FACE_REENROL_REQUIRED" -> l("Your face must be enrolled again with the new face check. Ask your manager.", "يجب إعادة تسجيل وجهك بنظام التحقق الجديد. راجع المدير.")
    "FACE_SERVICE_UNAVAILABLE" -> l("Face check is not available right now. Ask your manager to check you in.", "التحقق بالوجه غير متاح الآن. اطلب من المدير تسجيلك.")
    "ALREADY_CHECKED_IN" -> l("You are already checked in.", "أنت مسجل الحضور بالفعل.")
    "NOT_CHECKED_IN" -> l("Not checked in.", "لم يتم تسجيل الحضور.")
    "CHALLENGE_USED", "CHALLENGE_EXPIRED", "CHALLENGE_INVALID" -> l("That took too long. Start again.", "استغرق ذلك وقتاً طويلاً. ابدأ من جديد.")
    "NO_BRANCH" -> l("No branch is assigned.", "لا يوجد فرع مخصص.")
    "LIVENESS_FAILED" -> l("We could not confirm a live face. Try again in good light.", "لم نتأكد من وجه حي. حاول مرة أخرى في إضاءة جيدة.")
    "SELF_CORRECTION" -> l("Someone else must do this for you.", "يجب أن يقوم شخص آخر بهذا لك.")
    "NOT_YOURSELF" -> l("You can't do this to your own account.", "لا يمكنك فعل هذا لحسابك.")
    else -> detail ?: l("Something went wrong ($code).", "حدث خطأ ($code).")
}
