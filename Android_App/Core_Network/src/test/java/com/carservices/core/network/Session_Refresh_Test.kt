package com.carservices.core.network

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class SessionRefreshTest {
    private val original = AuthCredentials("station-a-login", "access-a", "refresh-a")
    private val anotherLogin = AuthCredentials("station-b-login", "access-b", "refresh-b")
    private val sameStationNewAccount = AuthCredentials("station-a-new-account", "access-a2", "refresh-a2")
    private val replacement = TokenPair("rotated-access", "rotated-refresh", 900)

    @Test
    fun delayedUnauthorizedRequestCannotUseNewLogin() {
        val store = TokenStore(anotherLogin)
        val retry = RefreshCoordinator(store).accessForRetry(original.generation, original.accessToken!!) {
            error("A request from the previous login cannot start a refresh")
        }
        assertNull(retry)
        assertEquals(anotherLogin, store.credentials())
    }

    @Test
    fun delayedRefreshCannotRestoreTokensAfterLogout() {
        val store = TokenStore(original)
        val signedOut = AuthCredentials("station-a-signed-out", null, null)
        val retry = duringRefresh(store) { store.changeSession(signedOut) }
        assertNull(retry)
        assertEquals(signedOut, store.credentials())
    }

    @Test
    fun delayedRefreshCannotOverwriteNewStationSession() {
        val store = TokenStore(original)
        val retry = duringRefresh(store) { store.changeSession(anotherLogin) }
        assertNull(retry)
        assertEquals(anotherLogin, store.credentials())
    }

    @Test
    fun delayedRefreshCannotOverwriteAReplacementAccountInTheSameStation() {
        val store = TokenStore(original)
        val retry = duringRefresh(store) { store.changeSession(sameStationNewAccount) }
        assertNull(retry)
        assertEquals(sameStationNewAccount, store.credentials())
    }

    @Test
    fun delayedRefreshFailureCannotExpireNewLogin() {
        val store = TokenStore(original)
        val retry = RefreshCoordinator(store).accessForRetry(original.generation, original.accessToken!!) {
            store.changeSession(anotherLogin)
            RefreshResult.SignInRequired
        }
        assertNull(retry)
        assertEquals(anotherLogin, store.credentials())
    }

    @Test
    fun onlyRejectionBeforeRotationLetsARequestClaimTheSameCredentialAgain() {
        val store = TokenStore(original)
        val coordinator = RefreshCoordinator(store)
        assertNull(coordinator.accessForRetry(original.generation, original.accessToken!!) { RefreshResult.RejectedBeforeRotation })
        assertEquals(original, store.credentials())

        val retry = coordinator.accessForRetry(original.generation, original.accessToken!!) { RefreshResult.Rotated(replacement) }
        assertEquals(replacement.accessToken, retry)
    }

    @Test
    fun restartedCoordinatorDoesNotResendAPreviouslyClaimedRefreshToken() {
        val store = TokenStore(original)
        // The durable claim survived the original request or an application exit before its reply was handled.
        assertTrue(store.claimRefresh(original))
        val retry = RefreshCoordinator(store).accessForRetry(original.generation, original.accessToken!!) {
            error("The server may already have consumed the claimed refresh token")
        }
        assertNull(retry)
        assertNull(store.credentials().accessToken)
        assertNull(store.credentials().refreshToken)
    }

    @Test
    fun authenticatorRequiresSignInWhenItCannotEstablishWhetherRotationSucceeded() {
        val cases = listOf(
            null to "{}", 429 to "{}", 503 to "{}", 500 to "{}", 200 to "{}",
            200 to """{"accessToken":"old","refreshToken":"${original.refreshToken}","expiresIn":900}""",
        )
        for ((status, body) in cases) {
            val store = TokenStore(original)
            assertNull(authenticate(store, status, body))
            assertNull(store.credentials().accessToken)
            assertNull(store.credentials().refreshToken)
        }
    }

    @Test
    fun authenticatorRetainsCredentialsOnConfirmedRateLimitAndConnectionAcquisitionFailure() {
        for ((status, code) in listOf(429 to "TOO_MANY_REQUESTS", 503 to "DATABASE_UNAVAILABLE")) {
            val store = TokenStore(original)
            val body = """{"type":"https://errors.carservices.app/$code","status":$status,"code":"$code"}"""
            assertNull(authenticate(store, status, body, "application/problem+json; charset=utf-8"))
            assertEquals(original, store.credentials())
            assertTrue(store.claimRefresh(original))
        }
    }

    @Test
    fun authenticatorClearsCredentialsOnARefreshRejection() {
        for (status in listOf(401, 403)) {
            val store = TokenStore(original)
            assertNull(authenticate(store, status))
            assertNull(store.credentials().accessToken)
            assertNull(store.credentials().refreshToken)
        }
    }

    @Test
    fun authenticatorRetriesWithTheCommittedAccessToken() {
        val store = TokenStore(original)
        val retry = authenticate(store, 200, """{"accessToken":"rotated-access","refreshToken":"rotated-refresh","expiresIn":900}""")
        assertEquals("Bearer ${replacement.accessToken}", retry?.header("Authorization"))
        assertEquals(original.generation, retry?.tag(AuthRequestSession::class.java)?.generation)
        assertEquals(replacement.refreshToken, store.credentials().refreshToken)
    }

    @Test
    fun concurrentUnauthorizedRequestsSendOneRefreshAndReuseTheRotatedAccessToken() {
        val store = concurrentRefresh(RefreshResult.Rotated(replacement), replacement.accessToken)
        assertEquals(original.generation, store.credentials().generation)
        assertEquals(replacement.refreshToken, store.credentials().refreshToken)
    }

    @Test
    fun concurrentUnauthorizedRequestsShareARejectedBeforeRotationResultWithoutResubmittingTheToken() {
        val store = concurrentRefresh(RefreshResult.RejectedBeforeRotation, null)
        assertEquals(original, store.credentials())
    }

    @Test
    fun concurrentUnauthorizedRequestsClearAnAmbiguousSessionWithoutResubmittingTheToken() {
        val store = concurrentRefresh(RefreshResult.SignInRequired, null)
        assertNull(store.credentials().accessToken)
        assertNull(store.credentials().refreshToken)
    }

    @Test
    fun changingStationBlocksAnExplicitSetupBearerBeforeItCanBeSent() {
        val client = OkHttpClient.Builder().addInterceptor(AuthInterceptor(TokenStore(anotherLogin)))
            .addInterceptor { error("A request carrying an obsolete station's setup bearer reached the transport") }
            .build()
        assertThrows(IOException::class.java) { client.newCall(setupRequest(original.generation)).execute().close() }
    }

    @Test
    fun anExplicitBearerCannotBypassTheGenerationCheckWithoutASessionTag() {
        val client = OkHttpClient.Builder().addInterceptor(AuthInterceptor(TokenStore(original)))
            .addInterceptor { error("An unbound setup bearer reached the transport") }
            .build()
        val request = setupRequest(original.generation).newBuilder().tag(AuthRequestSession::class.java, null).build()
        assertThrows(IOException::class.java) { client.newCall(request).execute().close() }
    }

    @Test
    fun retrofitSetupCarriesTheExplicitBearerAndCurrentGenerationTogether() = runBlocking {
        val store = TokenStore(AuthCredentials(original.generation, null, null))
        val contentType = "application/json".toMediaType()
        val client = OkHttpClient.Builder().addInterceptor(AuthInterceptor(store)).addInterceptor { chain ->
            assertEquals("POST", chain.request().method)
            assertEquals("/v1/auth/mfa/setup", chain.request().url.encodedPath)
            assertEquals("Bearer restricted-fixture", chain.request().header("Authorization"))
            assertEquals(original.generation, chain.request().tag(AuthRequestSession::class.java)?.generation)
            assertNull(chain.request().tag(RefreshableSession::class.java))
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("Synthetic response").body(
                    """{"secret":"fixture-secret","otpauthUri":"otpauth://totp/Fixture?secret=fixture-secret"}"""
                        .toResponseBody(contentType),
                ).build()
        }.build()
        val api = Retrofit.Builder().baseUrl("https://fixture.invalid/v1/").client(client)
            .addConverterFactory(Json.asConverterFactory(contentType)).build().create(Car_Services_Api::class.java)
        val setup = api.startMfaSetup("Bearer restricted-fixture", AuthRequestSession(original.generation))
        assertEquals("fixture-secret", setup.secret)
    }

    @Test
    fun currentSetupCanSendItsRestrictedBearerWithoutStoredCredentialsOrAutomaticRefresh() {
        val store = TokenStore(AuthCredentials(original.generation, null, null))
        val client = OkHttpClient.Builder().addInterceptor(AuthInterceptor(store)).addInterceptor { chain ->
            assertEquals("Bearer restricted-fixture", chain.request().header("Authorization"))
            assertNull(chain.request().tag(RefreshableSession::class.java))
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(401).message("Synthetic response").body("{}".toResponseBody()).build()
        }.build()
        client.newCall(setupRequest(original.generation)).execute().use { response ->
            assertNull(TokenAuthenticator(store) { error("Restricted setup cannot refresh") }.authenticate(null, response))
        }
    }

    @Test
    fun publicEndpointsDoNotSendTheStoredAccessTokenOrRefreshOnRejection() {
        val store = TokenStore(original)
        val client = OkHttpClient.Builder().addInterceptor(AuthInterceptor(store)).addInterceptor { chain ->
            assertNull(chain.request().header("Authorization"))
            assertNull(chain.request().tag(RefreshableSession::class.java))
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(401).message("Synthetic response").body("{}".toResponseBody()).build()
        }.build()
        val request = Request.Builder().url("https://fixture.invalid/v1/health").build()
        client.newCall(request).execute().use { response ->
            assertNull(TokenAuthenticator(store) { error("A public route cannot refresh") }.authenticate(null, response))
        }
    }

    private fun setupRequest(generation: String) = Request.Builder()
        .url("https://fixture.invalid/v1/auth/mfa/setup")
        .header("Authorization", "Bearer restricted-fixture")
        .tag(AuthRequestSession::class.java, AuthRequestSession(generation))
        .build()

    private fun concurrentRefresh(result: RefreshResult, expectedAccess: String?): TokenStore {
        val bothRequestsRead = CountDownLatch(2)
        val store = TokenStore(original) { bothRequestsRead.countDown() }
        val coordinator = RefreshCoordinator(store)
        val executor = Executors.newFixedThreadPool(2)
        val refreshing = CountDownLatch(1)
        val finish = CountDownLatch(1)
        try {
            val first = executor.submit<String?> {
                coordinator.accessForRetry(original.generation, original.accessToken!!) {
                    assertEquals(original.refreshToken, it)
                    refreshing.countDown()
                    assertTrue(finish.await(5, TimeUnit.SECONDS))
                    result
                }
            }
            assertTrue(refreshing.await(5, TimeUnit.SECONDS))
            val second = executor.submit<String?> {
                coordinator.accessForRetry(original.generation, original.accessToken!!) {
                    error("Concurrent requests for the same login must share the first refresh result")
                }
            }
            assertTrue(bothRequestsRead.await(5, TimeUnit.SECONDS))
            finish.countDown()
            assertEquals(expectedAccess, first.get(5, TimeUnit.SECONDS))
            assertEquals(expectedAccess, second.get(5, TimeUnit.SECONDS))
            return store
        } finally {
            finish.countDown()
            executor.shutdownNow()
        }
    }

    private fun duringRefresh(store: TokenStore, change: () -> Unit): String? {
        val executor = Executors.newSingleThreadExecutor()
        val refreshing = CountDownLatch(1)
        val finish = CountDownLatch(1)
        try {
            val pending = executor.submit<String?> {
                RefreshCoordinator(store).accessForRetry(original.generation, original.accessToken!!) {
                    refreshing.countDown()
                    assertTrue(finish.await(5, TimeUnit.SECONDS))
                    RefreshResult.Rotated(replacement)
                }
            }
            assertTrue(refreshing.await(5, TimeUnit.SECONDS))
            change()
            finish.countDown()
            return pending.get(5, TimeUnit.SECONDS)
        } finally {
            finish.countDown()
            executor.shutdownNow()
        }
    }

    private fun authenticate(
        store: TokenStore, refreshStatus: Int?, body: String = "{}", mediaType: String = "application/json",
    ): Request? {
        val contentType = "application/json".toMediaType()
        val client = OkHttpClient.Builder().addInterceptor(OneShotRefreshInterceptor).addInterceptor { chain ->
            if (refreshStatus == null) throw IOException("Synthetic network failure")
            assertEquals("/v1/auth/refresh", chain.request().url.encodedPath)
            assertEquals(true, chain.request().body?.isOneShot())
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(refreshStatus).message("Synthetic response").body(body.toResponseBody(mediaType.toMediaType())).build()
        }.build()
        val api = Retrofit.Builder().baseUrl("https://fixture.invalid/v1/").client(client)
            .addConverterFactory(Json.asConverterFactory(contentType)).build().create(Refresh_Api::class.java)
        val originalRequest = Request.Builder().url("https://fixture.invalid/v1/auth/me")
            .header("Authorization", "Bearer ${original.accessToken}")
            .tag(AuthRequestSession::class.java, AuthRequestSession(original.generation))
            .tag(RefreshableSession::class.java, RefreshableSession(original.generation)).build()
        val unauthorized = Response.Builder().request(originalRequest)
            .protocol(Protocol.HTTP_1_1).code(401).message("Unauthorized").build()
        return TokenAuthenticator(store) { api }.authenticate(null, unauthorized)
    }

    private class TokenStore(initial: AuthCredentials, private val afterRead: () -> Unit = {}) : TokenProvider {
        private data class Snapshot(val credentials: AuthCredentials, val claimed: Boolean = false)

        private val current = AtomicReference(Snapshot(initial))
        override fun credentials() = current.get().credentials.also { afterRead() }
        override fun language() = "en"

        fun changeSession(replacement: AuthCredentials) { current.set(Snapshot(replacement)) }

        override fun claimRefresh(expected: AuthCredentials): Boolean = updateCurrent(expected) {
            if (it.claimed) it else it.copy(claimed = true)
        }

        override fun releaseRefresh(expected: AuthCredentials) {
            updateCurrent(expected) { it.copy(claimed = false) }
        }

        override fun replaceCredentials(expected: AuthCredentials, replacement: TokenPair): Boolean =
            updateCurrent(expected) {
                if (it.claimed) Snapshot(AuthCredentials(expected.generation, replacement.accessToken, replacement.refreshToken)) else it
            }

        override fun expireCredentials(expected: AuthCredentials) {
            updateCurrent(expected) { Snapshot(AuthCredentials("expired", null, null)) }
        }

        private fun updateCurrent(expected: AuthCredentials, update: (Snapshot) -> Snapshot): Boolean {
            val before = current.get()
            if (before.credentials !== expected) return false
            val after = update(before)
            return before != after && current.compareAndSet(before, after)
        }
    }
}
