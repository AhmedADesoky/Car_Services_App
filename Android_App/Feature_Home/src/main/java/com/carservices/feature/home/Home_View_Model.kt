package com.carservices.feature.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.carservices.core.network.ApiResult
import com.carservices.core.network.AuthRequestSession
import com.carservices.core.network.Car_Services_Api
import com.carservices.core.network.HealthResponse
import com.carservices.core.network.MeResponse
import com.carservices.core.network.apiCall
import com.carservices.core.security.SessionStore
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class HomeProfileError { Offline, Unavailable }

data class HomeUiState(
    val loading: Boolean = false,
    val me: MeResponse? = null,
    val serverOk: Boolean = false,
    val databaseOk: Boolean = false,
    val signingOut: Boolean = false,
    val profileError: HomeProfileError? = null,
)

internal fun MutableStateFlow<HomeUiState>.beginProfileRefresh(): Boolean {
    val state = value
    return !state.loading && !state.signingOut && compareAndSet(state, state.copy(loading = true, profileError = null))
}

internal fun HomeUiState.withProfileResult(health: ApiResult<HealthResponse>, profile: ApiResult<MeResponse>): HomeUiState {
    if (signingOut) return this
    return copy(
        loading = false,
        serverOk = health is ApiResult.Success,
        databaseOk = (health as? ApiResult.Success)?.value?.db == "up",
        me = (profile as? ApiResult.Success)?.value,
        profileError = when (profile) {
            is ApiResult.Success -> null
            is ApiResult.Failure -> HomeProfileError.Unavailable
            ApiResult.NetworkError -> HomeProfileError.Offline
        },
    )
}

/** 02 - Worker home shell. Proves the full chain: app -> backend -> Supabase. */
class HomeViewModel(
    private val api: Car_Services_Api,
    private val sessions: SessionStore,
    private val expectedGeneration: String,
) : ViewModel() {
    private val _state = MutableStateFlow(HomeUiState())
    val state: StateFlow<HomeUiState> = _state.asStateFlow()

    init { refresh() }

    fun refresh() {
        if (!_state.beginProfileRefresh()) return
        viewModelScope.launch {
            val health = apiCall { api.health() }
            val me = apiCall { api.me(AuthRequestSession(expectedGeneration)) }
            if (sessions.current().generation != expectedGeneration) return@launch
            _state.update { it.withProfileResult(health, me) }
        }
    }

    fun signOut(onDone: () -> Unit) = viewModelScope.launch {
        if (_state.value.signingOut) return@launch
        _state.update { it.copy(signingOut = true, me = null) }
        val generation = sessions.current().generation
        if (generation != expectedGeneration) return@launch
        val signedOut: Boolean
        try {
            apiCall { api.logout(AuthRequestSession(generation)) }
        } finally {
            signedOut = withContext(NonCancellable) { sessions.signOut(generation) != null }
        }
        if (signedOut) onDone() else _state.update { it.copy(signingOut = false) }
    }
}
