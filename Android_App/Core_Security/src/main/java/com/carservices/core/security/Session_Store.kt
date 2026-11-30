package com.carservices.core.security

import android.content.Context
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.runBlocking
import java.util.UUID

private val Context.sessionDataStore by preferencesDataStore(name = "car_services_session")

/** What the app knows about this device: its station binding, the signed-in user, the language. */
data class Session(
    val stationCode: String? = null,
    val stationName: String? = null,
    val deviceId: String? = null,
    val accessToken: String? = null,
    val refreshToken: String? = null,
    val language: String = "en",
    val displayName: String? = null,
    val generation: String = "legacy",
) {
    val isBound: Boolean get() = stationCode != null && deviceId != null
    val isSignedIn: Boolean get() = isBound && accessToken != null
}

/**
 * Device binding + tokens. A device belongs to ONE station (spec section 3.1);
 * unbinding wipes everything and destroys the Keystore key.
 */
class SessionStore(private val context: Context, private val cipher: KeystoreCipher = KeystoreCipher()) {

    val session: Flow<Session> = context.sessionDataStore.data.map { it.toSession() }

    suspend fun current(): Session = session.first()

    /** Synchronous read for OkHttp interceptors (they run on a background thread). */
    fun currentBlocking(): Session = runBlocking { current() }

    suspend fun saveBinding(expectedGeneration: String, stationCode: String, stationName: String, deviceId: String): Boolean {
        val generation = UUID.randomUUID().toString()
        val stored = context.sessionDataStore.edit {
            if (it.authGeneration() != expectedGeneration) return@edit
            it[STATION_CODE] = stationCode
            it[STATION_NAME] = stationName
            it[DEVICE_ID] = deviceId
            it.remove(ACCESS)
            it.remove(REFRESH)
            it.remove(REFRESH_CLAIMED)
            it.remove(DISPLAY_NAME)
            it[AUTH_GENERATION] = generation
        }
        return stored.authGeneration() == generation
    }

    /** Starts a full login only while its original station and login attempt are current. */
    suspend fun saveTokens(expectedGeneration: String, accessToken: String, refreshToken: String, displayName: String?): Boolean {
        val generation = UUID.randomUUID().toString()
        val stored = context.sessionDataStore.edit {
            if (it.authGeneration() != expectedGeneration) return@edit
            it[ACCESS] = cipher.encrypt(accessToken)
            it[REFRESH] = cipher.encrypt(refreshToken)
            it.remove(REFRESH_CLAIMED)
            if (displayName != null) it[DISPLAY_NAME] = displayName
            it[AUTH_GENERATION] = generation
        }
        return stored.authGeneration() == generation
    }

    /** Persist the attempt before sending a single-use refresh credential. */
    suspend fun claimRefresh(expectedGeneration: String, expectedTokens: Pair<String?, String?>): Boolean {
        var claimed = false
        context.sessionDataStore.edit {
            if (!it.matchesAuth(expectedGeneration, expectedTokens) || it[REFRESH_CLAIMED] == true) return@edit
            it[REFRESH_CLAIMED] = true
            claimed = true
        }
        return claimed
    }

    suspend fun releaseRefresh(expectedGeneration: String, expectedTokens: Pair<String?, String?>) {
        context.sessionDataStore.edit {
            if (it.matchesAuth(expectedGeneration, expectedTokens)) it.remove(REFRESH_CLAIMED)
        }
    }

    suspend fun rotateTokens(
        expectedGeneration: String, expectedTokens: Pair<String?, String?>, accessToken: String, refreshToken: String,
    ): Boolean {
        var replaced = false
        context.sessionDataStore.edit {
            if (!it.matchesAuth(expectedGeneration, expectedTokens) || it[REFRESH_CLAIMED] != true) return@edit
            it[ACCESS] = cipher.encrypt(accessToken)
            it[REFRESH] = cipher.encrypt(refreshToken)
            it.remove(REFRESH_CLAIMED)
            replaced = true
        }
        return replaced
    }

    suspend fun setLanguage(code: String) {
        context.sessionDataStore.edit { it[LANGUAGE] = code }
    }

    /** Logout: tokens go, the station binding stays. */
    suspend fun signOut(expectedGeneration: String? = null, expectedTokens: Pair<String?, String?>? = null): Session? {
        val generation = UUID.randomUUID().toString()
        val stored = context.sessionDataStore.edit {
            if (expectedGeneration != null && it.authGeneration() != expectedGeneration) return@edit
            if (expectedTokens != null && it.authTokens() != expectedTokens) return@edit
            it.remove(ACCESS)
            it.remove(REFRESH)
            it.remove(REFRESH_CLAIMED)
            it.remove(DISPLAY_NAME)
            it[AUTH_GENERATION] = generation
        }
        return stored.takeIf { it.authGeneration() == generation }?.toSession()
    }

    /** "Change station": wipe this tenant's data from the phone completely. */
    suspend fun unbind() {
        context.sessionDataStore.edit { prefs ->
            val language = prefs[LANGUAGE]
            prefs.clear()
            if (language != null) prefs[LANGUAGE] = language
            prefs[AUTH_GENERATION] = UUID.randomUUID().toString()
            cipher.destroyKey()
        }
    }

    private fun Preferences.authGeneration() = this[AUTH_GENERATION] ?: "legacy"

    private fun Preferences.authTokens() = this[ACCESS]?.let(cipher::decrypt) to this[REFRESH]?.let(cipher::decrypt)

    private fun Preferences.matchesAuth(generation: String, tokens: Pair<String?, String?>) =
        authGeneration() == generation && authTokens() == tokens

    private fun Preferences.toSession() = Session(
        stationCode = this[STATION_CODE],
        stationName = this[STATION_NAME],
        deviceId = this[DEVICE_ID],
        accessToken = this[ACCESS]?.let(cipher::decrypt),
        refreshToken = this[REFRESH]?.let(cipher::decrypt),
        language = this[LANGUAGE] ?: "en",
        displayName = this[DISPLAY_NAME],
        generation = authGeneration(),
    )

    private companion object {
        val STATION_CODE = stringPreferencesKey("station_code")
        val STATION_NAME = stringPreferencesKey("station_name")
        val DEVICE_ID = stringPreferencesKey("device_id")
        val ACCESS = stringPreferencesKey("access_token_enc")
        val REFRESH = stringPreferencesKey("refresh_token_enc")
        val REFRESH_CLAIMED = booleanPreferencesKey("refresh_claimed")
        val LANGUAGE = stringPreferencesKey("language")
        val DISPLAY_NAME = stringPreferencesKey("display_name")
        val AUTH_GENERATION = stringPreferencesKey("auth_generation")
    }
}
