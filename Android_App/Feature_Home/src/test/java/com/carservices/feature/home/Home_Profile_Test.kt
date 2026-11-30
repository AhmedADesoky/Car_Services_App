package com.carservices.feature.home

import com.carservices.core.network.ApiResult
import com.carservices.core.network.HealthResponse
import com.carservices.core.network.MeResponse
import com.carservices.core.network.Problem
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeProfileTest {
    private val profile = MeResponse("profile-id", "worker", "Worker", stationName = "Fixture Station")
    private val health = ApiResult.Success(HealthResponse("ok", "up"))

    @Test
    fun allowsOnlyOneRefreshUntilTheProfileResultArrives() {
        val state = MutableStateFlow(HomeUiState(profileError = HomeProfileError.Offline))

        assertTrue(state.beginProfileRefresh())
        assertTrue(state.value.loading)
        assertNull(state.value.profileError)
        assertFalse(state.beginProfileRefresh())

        state.update { it.withProfileResult(health, ApiResult.Success(profile)) }
        assertFalse(state.value.loading)
        assertEquals(profile, state.value.me)
        assertTrue(state.beginProfileRefresh())
    }

    @Test
    fun reportsSafeProfileErrorsEvenWhenTheHealthEndpointIsUp() {
        val state = HomeUiState(loading = true, me = profile)
        val network = state.withProfileResult(health, ApiResult.NetworkError)
        val failure = state.withProfileResult(health, ApiResult.Failure(Problem(code = "TOKEN_EXPIRED")))

        assertTrue(failure.serverOk)
        assertTrue(failure.databaseOk)
        assertEquals(HomeProfileError.Offline, network.profileError)
        assertEquals(HomeProfileError.Unavailable, failure.profileError)
        assertNull(failure.me)
        assertFalse(failure.loading)
    }

    @Test
    fun doesNotRefreshOrRevealProfileDuringLogout() {
        val signingOut = HomeUiState(signingOut = true)

        assertFalse(MutableStateFlow(signingOut).beginProfileRefresh())
        assertSame(signingOut, signingOut.withProfileResult(health, ApiResult.Success(profile)))
    }
}
