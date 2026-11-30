package com.carservices.core.network

import kotlinx.serialization.SerializationException
import okhttp3.Authenticator
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okhttp3.Route
import okio.BufferedSink
import java.io.IOException
import java.util.UUID

/** Adds Authorization: Bearer <access token>. */
class AuthInterceptor(private val tokens: TokenProvider) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val required = request.tag(AuthRequestSession::class.java)
        val suppliedBearer = request.header("Authorization")
        if (required == null) {
            if (suppliedBearer != null) throw IOException("The authorization is missing a session")
            return chain.proceed(request)
        }
        val session = tokens.credentials()
        if (required.generation != session.generation) {
            throw IOException("The authorizing session changed before the request could be sent")
        }
        if (suppliedBearer != null) return chain.proceed(request)
        val access = session.accessToken ?: throw IOException("The authorizing session has no access token")
        return chain.proceed(request.newBuilder()
            .tag(RefreshableSession::class.java, RefreshableSession(session.generation))
            .header("Authorization", "Bearer $access")
            .build())
    }
}

/** Accept-Language + X-App-Version on every call (spec section 10). */
class LocaleInterceptor(private val tokens: TokenProvider, private val appVersion: String) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response = chain.proceed(
        chain.request().newBuilder()
            .header("Accept-Language", tokens.language())
            .header("X-App-Version", appVersion)
            .build(),
    )
}

/**
 * Idempotency-Key on every POST, so a retry after a bad network never creates a duplicate
 * order / payment / message (spec section 4.2). A caller can set its own key to retry safely.
 */
class IdempotencyInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (request.method != "POST" || request.header("Idempotency-Key") != null) return chain.proceed(request)
        return chain.proceed(request.newBuilder().header("Idempotency-Key", UUID.randomUUID().toString()).build())
    }
}

/** Prevents HTTP follow-ups such as 503 Retry-After: 0 from resending a used rotation token. */
internal object OneShotRefreshInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val body = requireNotNull(request.body)
        val oneShot = object : RequestBody() {
            override fun contentType() = body.contentType()
            override fun contentLength() = body.contentLength()
            override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
            override fun isOneShot() = true
        }
        return chain.proceed(request.newBuilder().method(request.method, oneShot).build())
    }
}

/** On 401, refreshes a request that used the current stored access token. */
class TokenAuthenticator(private val tokens: TokenProvider, private val refreshApi: () -> Refresh_Api) : Authenticator {
    private val coordinator = RefreshCoordinator(tokens)

    override fun authenticate(route: Route?, response: Response): Request? {
        if (responseCount(response) >= 2) return null

        val session = response.request.tag(RefreshableSession::class.java) ?: return null
        val sentToken = response.request.header("Authorization")?.removePrefix("Bearer ") ?: return null
        val access = coordinator.accessForRetry(session.generation, sentToken, ::refresh) ?: return null
        return response.request.newBuilder().header("Authorization", "Bearer $access").build()
    }

    private fun refresh(token: String): RefreshResult {
        val result = try {
            refreshApi().refresh(RefreshRequest(token)).execute()
        } catch (_: IOException) {
            return RefreshResult.SignInRequired
        } catch (_: SerializationException) {
            return RefreshResult.SignInRequired
        }

        if (!result.isSuccessful) {
            // These Station problems occur in the rate-limit guard or before a database transaction starts.
            val expectedCode = when (result.code()) {
                429 -> "TOO_MANY_REQUESTS"
                503 -> "DATABASE_UNAVAILABLE"
                else -> null
            }
            val problem = result.errorBody()?.use { body ->
                val mediaType = body.contentType()
                if (expectedCode != null && mediaType?.type == "application" && mediaType.subtype == "problem+json") {
                    body.readProblem()
                } else null
            }
            return if (problem != null && problem.code == expectedCode && problem.status == result.code() &&
                problem.type == "https://errors.carservices.app/$expectedCode") {
                RefreshResult.RejectedBeforeRotation
            } else {
                RefreshResult.SignInRequired
            }
        }
        val pair = result.body()
        return if (pair != null && pair.accessToken.isNotBlank() && pair.refreshToken.isNotBlank() &&
            pair.refreshToken != token && pair.expiresIn > 0) {
            RefreshResult.Rotated(pair)
        } else {
            RefreshResult.SignInRequired
        }
    }

    private fun responseCount(response: Response): Int {
        var count = 1
        var prior = response.priorResponse
        while (prior != null) { count++; prior = prior.priorResponse }
        return count
    }
}
