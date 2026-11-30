package com.carservices.core.network

import kotlinx.serialization.json.Json
import kotlinx.serialization.SerializationException
import okhttp3.ResponseBody
import retrofit2.HttpException
import java.io.IOException

sealed interface ApiResult<out T> {
    data class Success<T>(val value: T) : ApiResult<T>
    /** The server answered with an error, e.g. code = "INVALID_CREDENTIALS". */
    data class Failure(val problem: Problem) : ApiResult<Nothing>
    /** No connection to the server at all. */
    data object NetworkError : ApiResult<Nothing>
}

private val problemJson = Json { ignoreUnknownKeys = true }

internal fun ResponseBody.readProblem(): Problem? = try {
    problemJson.decodeFromString<Problem>(string())
} catch (_: IOException) {
    null
} catch (_: SerializationException) {
    null
}

/** Wraps a suspend API call and turns exceptions into ApiResult. */
suspend fun <T> apiCall(block: suspend () -> T): ApiResult<T> = try {
    ApiResult.Success(block())
} catch (error: HttpException) {
    val problem = error.response()?.errorBody()?.use { it.readProblem() }
        ?.takeIf { it.status == error.code() && it.code.isNotBlank() && it.code != "UNKNOWN" }
    ApiResult.Failure(problem ?: Problem(code = "HTTP_${error.code()}", status = error.code()))
} catch (_: IOException) {
    ApiResult.NetworkError
} catch (_: SerializationException) {
    ApiResult.Failure(Problem(code = "UNEXPECTED_RESPONSE"))
}
