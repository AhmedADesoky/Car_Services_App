package com.carservices.app

import android.content.Context
import com.carservices.core.network.AuthCredentials
import com.carservices.core.network.Car_Services_Api
import com.carservices.core.network.NetworkFactory
import com.carservices.core.network.TokenProvider
import com.carservices.core.network.TokenPair
import com.carservices.core.security.SessionStore
import com.carservices.feature.auth.AuthRepository
import kotlinx.coroutines.runBlocking

/**
 * Manual dependency container (one per app). Replace with Hilt modules once KSP fully supports
 * AGP 9's built-in Kotlin - the constructors are already DI-friendly.
 */
class AppContainer(context: Context) {
    val sessions = SessionStore(context.applicationContext)

    private val tokenProvider = object : TokenProvider {
        override fun credentials() = sessions.currentBlocking().let {
            AuthCredentials(it.generation, it.accessToken, it.refreshToken)
        }
        override fun language() = sessions.currentBlocking().language
        override fun claimRefresh(expected: AuthCredentials) = runBlocking {
            sessions.claimRefresh(expected.generation, expected.accessToken to expected.refreshToken)
        }
        override fun releaseRefresh(expected: AuthCredentials) {
            runBlocking { sessions.releaseRefresh(expected.generation, expected.accessToken to expected.refreshToken) }
        }
        override fun replaceCredentials(expected: AuthCredentials, replacement: TokenPair) = runBlocking {
            sessions.rotateTokens(expected.generation, expected.accessToken to expected.refreshToken,
                replacement.accessToken, replacement.refreshToken)
        }
        override fun expireCredentials(expected: AuthCredentials) {
            runBlocking { sessions.signOut(expected.generation, expected.accessToken to expected.refreshToken) }
        }
    }

    val api: Car_Services_Api = NetworkFactory.create(
        baseUrl = BuildConfig.BASE_URL,
        tokens = tokenProvider,
        appVersion = BuildConfig.VERSION_NAME,
        debug = BuildConfig.DEBUG,
    )

    val authRepository = AuthRepository(api, sessions, BuildConfig.VERSION_NAME)
}
