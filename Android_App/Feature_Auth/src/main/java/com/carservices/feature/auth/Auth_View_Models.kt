package com.carservices.feature.auth

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.carservices.core.network.ApiResult
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class BindUiState(
    val stationCode: String = "",
    val loading: Boolean = false,
    val errorCode: String? = null,
    val bound: Boolean = false,
)

/** Screen S1 - station code binding. */
class BindViewModel(private val repository: AuthRepository) : ViewModel() {
    private val _state = MutableStateFlow(BindUiState())
    val state: StateFlow<BindUiState> = _state.asStateFlow()

    fun onCodeChange(value: String) = _state.update { it.copy(stationCode = value.take(12), errorCode = null) }

    fun bind() {
        val code = _state.value.stationCode
        if (code.trim().length < 4) {
            _state.update { it.copy(errorCode = "VALIDATION_FAILED") }
            return
        }
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val result = repository.bindDevice(code)) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, bound = true) }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = result.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    fun setLanguage(code: String) = viewModelScope.launch { repository.setLanguage(code) }
}

data class LoginUiState(
    val username: String = "",
    val password: String = "",
    val code: String = "",
    val mfaToken: String? = null,       // set -> show the 6-digit code step
    val mfaMethod: String = "totp",     // "email": the code was sent to [codeSentTo]
    val codeSentTo: String? = null,
    val resendIn: Int = 0,              // seconds until "send a new code" works
    val loading: Boolean = false,
    val errorCode: String? = null,
    val signedIn: Boolean = false,
    val needsSetup: Boolean = false,    // -> screen S2 (change password / 2-step set-up)
    val forgot: ForgotUi? = null,       // set -> "forgot password" steps
)

/** Forgot password: choose SMS or email, get a code, then choose a new password. */
data class ForgotUi(
    val channel: String = "sms",
    val codeSent: Boolean = false,
    val code: String = "",
    val newPassword: String = "",
    val confirm: String = "",
    val done: Boolean = false,
)

/** Screen 01 - Sign in, with the 2-step verification code step. */
class LoginViewModel(private val repository: AuthRepository) : ViewModel() {
    private val _state = MutableStateFlow(LoginUiState())
    val state: StateFlow<LoginUiState> = _state.asStateFlow()

    /** Bumps whenever the station logo on the phone changes; read the bytes with [stationLogoBytes]. */
    val stationLogoVersion: StateFlow<Long> = repository.stationLogo.version
    fun stationLogoBytes(): ByteArray? = repository.stationLogo.bytes()

    init { viewModelScope.launch { repository.refreshStationLogo() } }

    fun onUsernameChange(value: String) = _state.update { it.copy(username = value, errorCode = null) }
    fun onPasswordChange(value: String) = _state.update { it.copy(password = value, errorCode = null) }
    fun onCodeChange(value: String) = _state.update { it.copy(code = value.uppercase().filter { c -> c.isLetterOrDigit() || c == '-' }.take(9), errorCode = null) }

    fun signIn() {
        val s = _state.value
        if (s.username.isBlank() || s.password.isBlank()) {
            _state.update { it.copy(errorCode = "VALIDATION_FAILED") }
            return
        }
        runStep { repository.login(s.username, s.password) }
    }

    fun verifyCode() {
        val s = _state.value
        val token = s.mfaToken ?: return
        if (s.code.length < 6) { _state.update { it.copy(errorCode = "VALIDATION_FAILED") }; return }
        runStep { repository.verifyCode(token, s.code) }
    }

    /** Back from the code step to username + password. */
    fun cancelCode() = _state.update { it.copy(mfaToken = null, code = "", errorCode = null, password = "", resendIn = 0) }

    /** Email accounts: a new sign-in code (one a minute). */
    fun resendCode() {
        val token = _state.value.mfaToken ?: return
        if (_state.value.resendIn > 0) return
        viewModelScope.launch {
            when (val r = repository.resendSigninCode(token)) {
                is ApiResult.Success -> { _state.update { it.copy(codeSentTo = r.value.sentTo, errorCode = null, code = "") }; countdown(r.value.resendInSeconds) }
                is ApiResult.Failure -> _state.update { it.copy(errorCode = r.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(errorCode = "NETWORK") }
            }
        }
    }

    private var ticker: kotlinx.coroutines.Job? = null
    private fun countdown(seconds: Int) {
        ticker?.cancel()
        _state.update { it.copy(resendIn = seconds) }
        ticker = viewModelScope.launch {
            while (_state.value.resendIn > 0) { kotlinx.coroutines.delay(1000); _state.update { it.copy(resendIn = (it.resendIn - 1).coerceAtLeast(0)) } }
        }
    }

    fun setupHandled() = _state.update { it.copy(needsSetup = false) }

    /* ---------------------------------------------------------------- forgot password */
    fun openForgot() = _state.update { it.copy(forgot = ForgotUi(), errorCode = null) }
    fun closeForgot() = _state.update { it.copy(forgot = null, errorCode = null, password = "") }
    fun editForgot(change: (ForgotUi) -> ForgotUi) = _state.update { s -> s.copy(forgot = s.forgot?.let(change), errorCode = null) }

    fun sendResetCode() {
        val s = _state.value
        val f = s.forgot ?: return
        if (s.username.isBlank()) { _state.update { it.copy(errorCode = "VALIDATION_FAILED") }; return }
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val r = repository.forgotPassword(s.username, f.channel)) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, forgot = it.forgot?.copy(codeSent = true, code = "")) }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = r.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    fun submitNewPassword() {
        val s = _state.value
        val f = s.forgot ?: return
        if (f.code.length < 6 || f.newPassword.isBlank()) { _state.update { it.copy(errorCode = "VALIDATION_FAILED") }; return }
        if (f.newPassword != f.confirm) { _state.update { it.copy(errorCode = "PASSWORD_MISMATCH") }; return }
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val r = repository.resetPassword(s.username, f.code, f.newPassword)) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, forgot = it.forgot?.copy(done = true, code = "", newPassword = "", confirm = "")) }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = r.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    private fun runStep(call: suspend () -> ApiResult<SignInStep>) {
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val result = call()) {
                is ApiResult.Success -> when (val step = result.value) {
                    is SignInStep.SignedIn -> _state.update { it.copy(loading = false, signedIn = true, password = "", code = "", mfaToken = null) }
                    is SignInStep.NeedsCode -> {
                        _state.update { it.copy(loading = false, mfaToken = step.mfaToken, code = "", mfaMethod = step.method, codeSentTo = step.code?.sentTo,
                            errorCode = if (step.code?.error != null) "EMAIL_NOT_SENT" else null) }
                        if (step.method == "email") countdown(step.code?.resendInSeconds ?: 0)
                    }
                    is SignInStep.NeedsSetup -> _state.update { it.copy(loading = false, needsSetup = true, password = "", code = "", mfaToken = null) }
                }
                is ApiResult.Failure -> _state.update {
                    // an expired 2FA challenge sends the person back to the password step
                    if (result.problem.code == "MFA_EXPIRED") it.copy(loading = false, errorCode = "MFA_EXPIRED", mfaToken = null, code = "", password = "")
                    else it.copy(loading = false, errorCode = result.problem.code, code = if (it.mfaToken != null) "" else it.code)
                }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    fun changeStation() = viewModelScope.launch { repository.changeStation() }
    fun setLanguage(code: String) = viewModelScope.launch { repository.setLanguage(code) }
}

enum class SetupStep { Password, TwoStepIntro, TwoStepCode, RecoveryCodes, Done }

data class SetupUiState(
    val step: SetupStep = SetupStep.Password,
    val currentPassword: String = "",
    val newPassword: String = "",
    val confirmPassword: String = "",
    val secret: String? = null,
    val otpauthUri: String? = null,
    val code: String = "",
    val method: String = "totp",         // "email" or "totp" (authenticator app)
    val codeSentTo: String? = null,
    val resendIn: Int = 0,
    val recoveryCodes: List<String> = emptyList(),
    val savedCodes: Boolean = false,
    val loading: Boolean = false,
    val errorCode: String? = null,
)

/** Screen S2 - first sign-in set-up: new password, then 2-step verification with recovery codes. */
class SetupViewModel(private val repository: AuthRepository) : ViewModel() {
    private val needs = repository.setupNeeds
    /** Masked email for emailed codes; null = only an authenticator app is possible for this account. */
    val emailHint: String? = needs?.emailHint
    private val _state = MutableStateFlow(SetupUiState(step = if (needs?.password == true) SetupStep.Password else SetupStep.TwoStepIntro,
        method = if (needs?.emailHint != null) "email" else "totp"))
    val state: StateFlow<SetupUiState> = _state.asStateFlow()

    val username: String = repository.pendingUser?.username ?: ""
    val displayName: String = repository.pendingUser?.displayName ?: ""
    val minLength: Int = if (repository.pendingUser?.roles?.any { it == "owner" || it == "accountant" } == true) 10 else 8
    val needsTwoStep: Boolean = needs?.mfa == true
    val hadPasswordStep: Boolean = needs?.password == true
    val expired: Boolean = needs == null

    fun onCurrent(v: String) = _state.update { it.copy(currentPassword = v, errorCode = null) }
    fun onNew(v: String) = _state.update { it.copy(newPassword = v, errorCode = null) }
    fun onConfirm(v: String) = _state.update { it.copy(confirmPassword = v, errorCode = null) }
    fun onCode(v: String) = _state.update { it.copy(code = v.filter(Char::isDigit).take(6), errorCode = null) }
    fun onSavedCodes(v: Boolean) = _state.update { it.copy(savedCodes = v) }

    fun savePassword() {
        val s = _state.value
        if (s.newPassword != s.confirmPassword) { _state.update { it.copy(errorCode = "PASSWORD_MISMATCH") }; return }
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val r = repository.changePassword(s.currentPassword, s.newPassword)) {
                is ApiResult.Success -> _state.update {
                    it.copy(loading = false, currentPassword = "", newPassword = "", confirmPassword = "",
                        step = if (r.value?.mfa == true) SetupStep.TwoStepIntro else SetupStep.Done)
                }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = r.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    fun useMethod(method: String) = _state.update { it.copy(method = if (method == "email" && emailHint == null) "totp" else method, errorCode = null, code = "") }

    fun startTwoStep() {
        _state.update { it.copy(loading = true, errorCode = null) }
        if (_state.value.method == "email") { sendEmailCode(); return }
        viewModelScope.launch {
            when (val r = repository.startTwoStep()) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, secret = r.value.secret, otpauthUri = r.value.otpauthUri, step = SetupStep.TwoStepCode) }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = r.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    /** Email method: send (or re-send) the set-up code. */
    fun sendEmailCode() {
        if (_state.value.resendIn > 0) return
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val r = repository.startEmailTwoStep()) {
                is ApiResult.Success -> { _state.update { it.copy(loading = false, codeSentTo = r.value.sentTo, code = "", step = SetupStep.TwoStepCode) }; countdown(r.value.resendInSeconds) }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = r.problem.code) }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    private var ticker: kotlinx.coroutines.Job? = null
    private fun countdown(seconds: Int) {
        ticker?.cancel()
        _state.update { it.copy(resendIn = seconds) }
        ticker = viewModelScope.launch {
            while (_state.value.resendIn > 0) { kotlinx.coroutines.delay(1000); _state.update { it.copy(resendIn = (it.resendIn - 1).coerceAtLeast(0)) } }
        }
    }

    fun enableTwoStep() {
        val code = _state.value.code
        if (code.length != 6) { _state.update { it.copy(errorCode = "VALIDATION_FAILED") }; return }
        _state.update { it.copy(loading = true, errorCode = null) }
        viewModelScope.launch {
            when (val r = if (_state.value.method == "email") repository.enableEmailTwoStep(code) else repository.enableTwoStep(code)) {
                is ApiResult.Success -> _state.update { it.copy(loading = false, recoveryCodes = r.value, code = "", step = SetupStep.RecoveryCodes) }
                is ApiResult.Failure -> _state.update { it.copy(loading = false, errorCode = r.problem.code, code = "") }
                ApiResult.NetworkError -> _state.update { it.copy(loading = false, errorCode = "NETWORK") }
            }
        }
    }

    fun finish() = _state.update { it.copy(step = SetupStep.Done, recoveryCodes = emptyList()) }
    fun cancel() = repository.cancelSetup()
}

/** Maps backend problem codes to readable text in both languages. */
internal fun errorText(code: String?, arabic: Boolean): String? = when (code) {
    null -> null
    "NETWORK" -> if (arabic) "تعذّر الوصول إلى الخادم. تحقق من الشبكة وتشغيل الخادم." else "Cannot reach the server. Check Wi-Fi and that the backend is running."
    "STATION_NOT_FOUND" -> if (arabic) "كود المحطة غير صحيح." else "Station code not found."
    "STATION_SUSPENDED" -> if (arabic) "هذه المحطة موقوفة." else "This station is suspended."
    "INVALID_CREDENTIALS" -> if (arabic) "اسم المستخدم أو كلمة المرور غير صحيحة." else "Username or password is incorrect."
    "ACCOUNT_LOCKED" -> if (arabic) "محاولات كثيرة. حاول بعد 15 دقيقة." else "Too many attempts. Try again in 15 minutes."
    "DEVICE_NOT_BOUND" -> if (arabic) "هذا الهاتف غير مربوط بالمحطة." else "This phone is not bound to the station."
    "VALIDATION_FAILED" -> if (arabic) "أكمل الحقول المطلوبة." else "Please fill in the required fields."
    "MFA_INVALID" -> if (arabic) "الرمز غير صحيح أو انتهت صلاحيته." else "That code is not correct or has expired."
    "CODE_RECENTLY_SENT" -> if (arabic) "أُرسل رمز قبل قليل. انتظر دقيقة ثم اطلب رمزاً جديداً." else "A code was just sent. Wait a minute before asking for a new one."
    "TOO_MANY_CODES" -> if (arabic) "طلبت رموزاً كثيرة. حاول بعد ساعة أو استخدم رمز استرداد." else "Too many codes asked for. Try again in an hour or use a recovery code."
    "EMAIL_NOT_SENT" -> if (arabic) "تعذّر إرسال البريد. اطلب رمزاً جديداً بعد قليل." else "The email could not be sent. Ask for a new code in a moment."
    "NO_EMAIL" -> if (arabic) "لا يوجد بريد إلكتروني لهذا الحساب. استخدم تطبيق مصادقة." else "This account has no email. Use an authenticator app."
    "MFA_EXPIRED", "SETUP_EXPIRED", "TOKEN_STALE" -> if (arabic) "انتهت المهلة. سجّل الدخول مرة أخرى." else "This step timed out. Please sign in again."
    "PASSWORD_POLICY" -> if (arabic) "كلمة المرور لا تطابق الشروط بالأسفل." else "The new password does not meet the rules below."
    "PASSWORD_MISMATCH" -> if (arabic) "كلمتا المرور غير متطابقتين." else "The two passwords do not match."
    "RESET_INVALID" -> if (arabic) "الرمز غير صحيح أو انتهت صلاحيته. اطلب رمزاً جديداً." else "The code is wrong or expired. Ask for a new code."
    "RESET_LOCKED" -> if (arabic) "محاولات خاطئة كثيرة. اطلب رمزاً جديداً." else "Too many wrong codes. Ask for a new code."
    "SIGNED_OUT" -> if (arabic) "تم تسجيل خروجك من هذا الهاتف." else "You were signed out on this phone."
    else -> if (arabic) "حدث خطأ ($code)." else "Something went wrong ($code)."
}
