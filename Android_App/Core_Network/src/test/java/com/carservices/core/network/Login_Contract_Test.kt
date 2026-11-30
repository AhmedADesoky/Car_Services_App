package com.carservices.core.network

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class LoginContractTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val profile = """{"id":"fixture-user","username":"fixture","displayName":"Fixture",
        "roles":["worker"],"stationName":"Fixture Station","locale":"en","permissions":[]}"""

    @Test
    fun legacyWorkerResponseRetainsTheTokenPair() {
        val result = json.decodeFromString<LoginResponse>(
            """{"accessToken":"fixture-access","refreshToken":"fixture-refresh","expiresIn":900,"user":$profile}""",
        )
        assertEquals("fixture-access", result.accessToken)
        assertEquals("fixture-refresh", result.refreshToken)
        assertFalse(result.mfaRequired)
        assertNull(result.setup)
    }

    @Test
    fun restrictedSetupDecodesWithoutARefreshToken() {
        val result = json.decodeFromString<LoginResponse>(
            """{"accessToken":"fixture-setup","refreshToken":null,"expiresIn":900,"setup":{"password":false,"mfa":true},"user":$profile}""",
        )
        assertEquals("fixture-setup", result.accessToken)
        assertNull(result.refreshToken)
        assertEquals(SetupNeeds(mfa = true), result.setup)
    }

    @Test
    fun challengeDecodesWithoutEitherSessionToken() {
        val result = json.decodeFromString<LoginResponse>(
            """{"mfaRequired":true,"mfaToken":"fixture-challenge","user":$profile}""",
        )
        assertTrue(result.mfaRequired)
        assertEquals("fixture-challenge", result.mfaToken)
        assertNull(result.accessToken)
        assertNull(result.refreshToken)
    }

    @Test
    fun passwordChangeCanTransitionToMfaWithoutIssuingARefreshToken() {
        val result = json.decodeFromString<SessionResponse>(
            """{"accessToken":"fixture-setup","refreshToken":null,"expiresIn":900,"setup":{"password":false,"mfa":true}}""",
        )
        assertEquals(SetupNeeds(mfa = true), result.setup)
        assertNull(result.refreshToken)
        assertEquals(900, result.expiresIn)
    }

    @Test
    fun completingMfaCanDecodeAFullSessionAndRecoveryCodes() {
        val result = json.decodeFromString<SessionResponse>(
            """{"accessToken":"fixture-access","refreshToken":"fixture-refresh","expiresIn":900,"recoveryCodes":["fixture-code"]}""",
        )
        assertEquals("fixture-refresh", result.refreshToken)
        assertEquals(listOf("fixture-code"), result.recoveryCodes)
        assertNull(result.setup)
    }

    @Test
    fun problemResponsePreservesBackendErrorCodeAndStatus() = runBlocking {
        val body = """{"type":"https://errors.carservices.app/ACCOUNT_LOCKED","title":"LOCKED","status":423,
            "code":"ACCOUNT_LOCKED","detail":"Account is locked"}"""
        val result = apiFailure(423, body, "application/problem+json")
        assertEquals("ACCOUNT_LOCKED", result.problem.code)
        assertEquals(423, result.problem.status)
    }

    @Test
    fun invalidProblemResponseFallsBackToHttpStatus() = runBlocking {
        for (body in listOf("Service unavailable", "{}", """{"status":401,"code":"SIGNED_OUT"}""")) {
            val result = apiFailure(503, body, "application/problem+json")
            assertEquals(Problem(code = "HTTP_503", status = 503), result.problem)
        }
    }

    private suspend fun apiFailure(status: Int, body: String, mediaType: String): ApiResult.Failure =
        apiCall<Unit> {
            throw HttpException(Response.error<Unit>(status, body.toResponseBody(mediaType.toMediaType())))
        } as ApiResult.Failure
}
