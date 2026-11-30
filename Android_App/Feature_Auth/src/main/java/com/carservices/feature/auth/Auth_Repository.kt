package com.carservices.feature.auth

import android.os.Build
import com.carservices.core.network.ApiResult
import com.carservices.core.network.AuthRequestSession
import com.carservices.core.network.BindRequest
import com.carservices.core.network.Car_Services_Api
import com.carservices.core.network.LoginRequest
import com.carservices.core.network.LoginResponse
import com.carservices.core.network.MeResponse
import com.carservices.core.network.MfaEnableRequest
import com.carservices.core.network.MfaSetupResponse
import com.carservices.core.network.MfaVerifyRequest
import com.carservices.core.network.PasswordChangeRequest
import com.carservices.core.network.Problem
import com.carservices.core.network.SessionResponse
import com.carservices.core.network.SetupNeeds
import com.carservices.core.network.apiCall
import com.carservices.core.security.SessionStore

/** Where sign-in stands after a step. */
sealed interface SignInStep {
    /** Full session saved on the phone. */
    data class SignedIn(val user: MeResponse) : SignInStep
    /** Password was right; the 6-digit code is next. */
    data class NeedsCode(val mfaToken: String, val user: MeResponse) : SignInStep
    /** New account: change password and/or turn on 2-step verification first (screen S2). */
    data class NeedsSetup(val setup: SetupNeeds, val user: MeResponse) : SignInStep
}

/**
 * Repository layer: talks to the API and keeps the device session in sync.
 * The restricted set-up token is kept in memory only (never written to the phone).
 */
class AuthRepository(
    private val api: Car_Services_Api,
    private val sessions: SessionStore,
    private val appVersion: String,
) {
    private class Challenge(val generation: String, val token: String)
    private class Setup(val generation: String, val token: String, val user: MeResponse, val needs: SetupNeeds)
    private var pendingChallenge: Challenge? = null
    private var pendingSetup: Setup? = null
    val setupNeeds: SetupNeeds? get() = pendingSetup?.needs
    val pendingUser: MeResponse? get() = pendingSetup?.user

    suspend fun bindDevice(stationCode: String): ApiResult<Unit> {
        val generation = sessions.current().generation
        val result = apiCall {
            api.bind(BindRequest(stationCode = stationCode.trim().uppercase(), model = Build.MODEL, osVersion = Build.VERSION.RELEASE, appVersion = appVersion))
        }
        if (result is ApiResult.Success) {
            val bound = result.value
            if (!sessions.saveBinding(generation, bound.stationCode, bound.stationName, bound.deviceId)) return staleSession()
        }
        return result.map { }
    }

    suspend fun login(username: String, password: String): ApiResult<SignInStep> {
        cancelSetup()
        cancelCode()
        // Reserve a new login generation before making a request, even if the previous login never completed.
        val session = sessions.signOut() ?: return staleSession()
        val stationCode = session.stationCode ?: return ApiResult.Failure(Problem("DEVICE_NOT_BOUND"))
        val deviceId = session.deviceId ?: return ApiResult.Failure(Problem("DEVICE_NOT_BOUND"))
        return apiCall { api.login(LoginRequest(stationCode, deviceId, username.trim(), password)) }
            .andThen { handle(it, session.generation) }
    }

    /** 6-digit authenticator code, or a recovery code like ABCD-EF23. */
    suspend fun verifyCode(mfaToken: String, code: String): ApiResult<SignInStep> {
        val challenge = pendingChallenge
        if (challenge == null || challenge.token != mfaToken || sessions.current().generation != challenge.generation) {
            return ApiResult.Failure(Problem("MFA_EXPIRED"))
        }
        return apiCall { api.verifyMfa(MfaVerifyRequest(mfaToken, code.trim())) }.andThen {
            if (pendingChallenge !== challenge) ApiResult.Failure(Problem("MFA_EXPIRED")) else handle(it, challenge.generation)
        }
    }

    /** S2 step 1. */
    suspend fun changePassword(current: String, new: String): ApiResult<SetupNeeds?> {
        val setup = currentSetup() ?: return staleSession()
        return apiCall {
            api.changePassword("Bearer ${setup.token}", PasswordChangeRequest(current, new), AuthRequestSession(setup.generation))
        }.andThen { applySession(setup, it) }
    }

    /** S2 step 2a: secret + otpauth:// link for the authenticator app. */
    suspend fun startTwoStep(): ApiResult<MfaSetupResponse> {
        val setup = currentSetup() ?: return staleSession()
        return apiCall { api.startMfaSetup("Bearer ${setup.token}", AuthRequestSession(setup.generation)) }.andThen {
            if (currentSetup() === setup) ApiResult.Success(it) else staleSession()
        }
    }

    /** S2 step 2b: confirm with the first code -> recovery codes (shown once). */
    suspend fun enableTwoStep(code: String): ApiResult<List<String>> {
        val setup = currentSetup() ?: return staleSession()
        return apiCall {
            api.enableMfa("Bearer ${setup.token}", MfaEnableRequest(code.trim()), AuthRequestSession(setup.generation))
        }.andThen { resp ->
            // Android completes a required password change before starting enrollment.
            if (resp.setup != null || resp.recoveryCodes.isEmpty()) return@andThen unexpectedResponse()
            applySession(setup, resp).map { resp.recoveryCodes }
        }
    }

    fun cancelSetup() { pendingSetup = null }

    fun cancelCode() { pendingChallenge = null }

    suspend fun changeStation() {
        cancelSetup()
        cancelCode()
        sessions.unbind()
    }

    suspend fun setLanguage(code: String) = sessions.setLanguage(code)

    private suspend fun currentSetup(): Setup? {
        val setup = pendingSetup ?: return null
        return setup.takeIf { sessions.current().generation == it.generation && pendingSetup === it }
    }

    private fun staleSession() = ApiResult.Failure(Problem("SETUP_EXPIRED"))
    private fun unexpectedResponse() = ApiResult.Failure(Problem("UNEXPECTED_RESPONSE"))

    private suspend fun handle(resp: LoginResponse, generation: String): ApiResult<SignInStep> {
        if (sessions.current().generation != generation) return staleSession()
        val access = resp.accessToken
        val refresh = resp.refreshToken
        val challenge = resp.mfaToken
        val setup = resp.setup
        return when {
            resp.mfaRequired && !challenge.isNullOrBlank() && access == null && refresh == null && setup == null -> {
                pendingChallenge = Challenge(generation, challenge)
                ApiResult.Success(SignInStep.NeedsCode(challenge, resp.user))
            }
            !resp.mfaRequired && challenge == null && setup != null && (setup.password || setup.mfa) &&
                !access.isNullOrBlank() && refresh == null -> {
                cancelCode()
                pendingSetup = Setup(generation, access, resp.user, setup)
                ApiResult.Success(SignInStep.NeedsSetup(setup, resp.user))
            }
            !resp.mfaRequired && challenge == null && setup == null && !access.isNullOrBlank() && !refresh.isNullOrBlank() -> {
                if (!sessions.saveTokens(generation, access, refresh, resp.user.displayName)) return staleSession()
                cancelCode()
                cancelSetup()
                ApiResult.Success(SignInStep.SignedIn(resp.user))
            }
            else -> unexpectedResponse()
        }
    }

    /** After a set-up step: either more set-up (new restricted token) or the full session is saved. */
    private suspend fun applySession(setup: Setup, resp: SessionResponse): ApiResult<SetupNeeds?> {
        if (currentSetup() !== setup) return staleSession()
        val refresh = resp.refreshToken
        val needs = resp.setup
        if (resp.accessToken.isBlank() || (needs == null && refresh.isNullOrBlank()) ||
            (needs != null && (refresh != null || (!needs.password && !needs.mfa)))) {
            return unexpectedResponse()
        }
        return if (resp.setup == null && refresh != null) {
            if (!sessions.saveTokens(setup.generation, resp.accessToken, refresh, setup.user.displayName)) return staleSession()
            cancelSetup()
            ApiResult.Success(null)
        } else {
            if (needs == null) return unexpectedResponse()
            pendingSetup = Setup(setup.generation, resp.accessToken, setup.user, needs)
            ApiResult.Success(needs)
        }
    }
}

private inline fun <T, R> ApiResult<T>.map(transform: (T) -> R): ApiResult<R> = when (this) {
    is ApiResult.Success -> ApiResult.Success(transform(value))
    is ApiResult.Failure -> this
    ApiResult.NetworkError -> ApiResult.NetworkError
}

private inline fun <T, R> ApiResult<T>.andThen(next: (T) -> ApiResult<R>): ApiResult<R> = when (this) {
    is ApiResult.Success -> next(value)
    is ApiResult.Failure -> this
    ApiResult.NetworkError -> ApiResult.NetworkError
}
