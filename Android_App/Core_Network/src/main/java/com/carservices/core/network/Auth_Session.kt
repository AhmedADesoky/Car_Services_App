package com.carservices.core.network

import java.util.concurrent.CompletableFuture

/** A request stays bound to the login and station that initiated it, including during a retry. */
class AuthRequestSession(val generation: String)

internal class RefreshableSession(val generation: String)

class AuthCredentials(val generation: String, val accessToken: String?, val refreshToken: String?)

/** Session reads are snapshots. A refresh result may be applied only if the snapshot is still current. */
interface TokenProvider {
    fun credentials(): AuthCredentials
    fun language(): String
    fun claimRefresh(expected: AuthCredentials): Boolean
    fun releaseRefresh(expected: AuthCredentials)
    fun replaceCredentials(expected: AuthCredentials, replacement: TokenPair): Boolean
    fun expireCredentials(expected: AuthCredentials)
}

internal sealed interface RefreshResult {
    data class Rotated(val pair: TokenPair) : RefreshResult
    data object RejectedBeforeRotation : RefreshResult
    data object SignInRequired : RefreshResult
}

internal class RefreshCoordinator(private val tokens: TokenProvider) {
    private val pending = mutableMapOf<String, CompletableFuture<Boolean>>()

    fun accessForRetry(generation: String, sentAccess: String, refresh: (String) -> RefreshResult): String? {
        val candidate = CompletableFuture<Boolean>()
        val (current, attempt) = synchronized(pending) {
            val current = tokens.credentials()
            if (current.generation != generation) return null
            val access = current.accessToken ?: return null
            if (access != sentAccess) return access // Another request refreshed the same login.
            current to pending.getOrPut(generation) { candidate }
        }

        if (candidate === attempt) {
            try {
                attempt.complete(rotate(current, refresh))
            } catch (error: Throwable) {
                attempt.completeExceptionally(error)
                throw error
            } finally {
                synchronized(pending) { pending.remove(generation) }
            }
        }

        if (!attempt.join()) return null
        return tokens.credentials().takeIf { it.generation == generation }?.accessToken
    }

    private fun rotate(current: AuthCredentials, refresh: (String) -> RefreshResult): Boolean {
        val refreshToken = current.refreshToken
        // A persisted claim also covers process death before the refresh response is handled.
        if (refreshToken == null || !tokens.claimRefresh(current)) {
            tokens.expireCredentials(current)
            return false
        }

        return when (val result = refresh(refreshToken)) {
            is RefreshResult.Rotated -> tokens.replaceCredentials(current, result.pair)
            RefreshResult.RejectedBeforeRotation -> {
                tokens.releaseRefresh(current)
                false
            }
            RefreshResult.SignInRequired -> {
                tokens.expireCredentials(current)
                false
            }
        }
    }
}
