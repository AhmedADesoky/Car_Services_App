package com.carservices.core.network

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.util.concurrent.TimeUnit

@Serializable
data class StationBranding(val stationName: String, val logoUrl: String? = null, val logoUpdatedAt: String? = null)

@Serializable
data class StationLogo(val logoUrl: String? = null, val updatedAt: String? = null)

/**
 * The bound station's logo, kept on the phone so the sign-in screen shows it at once (even offline).
 * The server hands out short-lived links only; this cache re-downloads when the logo's timestamp changes.
 */
class StationLogoCache(dir: File, private val api: Car_Services_Api) {
    private val folder = File(dir, "station_branding").apply { mkdirs() }
    private val image = File(folder, "logo.img")
    private val stamp = File(folder, "logo.stamp")
    private val client = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    private val _version = MutableStateFlow(if (image.exists()) image.lastModified() else 0L)
    /** Changes whenever the stored logo changes (0 = no logo). */
    val version: StateFlow<Long> = _version.asStateFlow()

    fun bytes(): ByteArray? = image.takeIf { it.exists() }?.readBytes()

    /** Before sign-in: the public branding lookup by station code. Failures keep the old copy. */
    suspend fun syncPublic(stationCode: String) = withContext(Dispatchers.IO) {
        runCatching { api.stationBranding(stationCode).let { apply(it.logoUrl, it.logoUpdatedAt) } }
    }

    /** Signed in: the station's own logo endpoint. */
    suspend fun syncSignedIn() = withContext(Dispatchers.IO) {
        runCatching { api.stationLogo().let { apply(it.logoUrl, it.updatedAt) } }
    }

    /** Owner upload (512 px PNG). The phone keeps the bytes it sent, so no extra download is needed. */
    suspend fun upload(png: ByteArray): ApiResult<StationLogo> {
        val result = apiCall { api.uploadStationLogo(png.toRequestBody("image/png".toMediaType())) }
        if (result is ApiResult.Success) withContext(Dispatchers.IO) { store(png, result.value.updatedAt) }
        return result
    }

    suspend fun remove(): ApiResult<StationLogo> {
        val result = apiCall { api.removeStationLogo() }
        if (result is ApiResult.Success) clear()
        return result
    }

    /** Another station is bound (or the phone is unbound): forget this one's logo. */
    fun clear() {
        image.delete(); stamp.delete()
        _version.value = 0L
    }

    private fun apply(url: String?, updatedAt: String?) {
        if (url == null) { if (image.exists()) clear(); return }
        if (image.exists() && stamp.exists() && stamp.readText() == updatedAt) return
        val bytes = client.newCall(Request.Builder().url(url).build()).execute().use { if (it.isSuccessful) it.body?.bytes() else null } ?: return
        if (bytes.size in 1..(1024 * 1024)) store(bytes, updatedAt)
    }

    private fun store(bytes: ByteArray, updatedAt: String?) {
        val tmp = File(folder, "logo.tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(image)) { image.delete(); tmp.renameTo(image) }
        stamp.writeText(updatedAt ?: System.currentTimeMillis().toString())
        _version.value = System.currentTimeMillis()
    }
}
