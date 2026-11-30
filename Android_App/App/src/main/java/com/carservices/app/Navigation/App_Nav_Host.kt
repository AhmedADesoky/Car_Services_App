package com.carservices.app.Navigation

import android.view.Window
import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.carservices.app.AppContainer
import com.carservices.core.security.Session
import com.carservices.feature.auth.AccountSetupScreen
import com.carservices.feature.auth.BindScreen
import com.carservices.feature.auth.BindViewModel
import com.carservices.feature.auth.LoginScreen
import com.carservices.feature.auth.LoginViewModel
import com.carservices.feature.auth.SetupViewModel
import com.carservices.feature.home.HomeScreen
import com.carservices.feature.home.HomeViewModel

object Routes {
    const val BIND = "bind"     // S1
    const val LOGIN = "login"   // 01
    const val SETUP = "account-setup"
    const val HOME = "home"     // 02
}

/** Bind -> Login -> Home. The start screen follows the stored session. */
@Composable
fun AppNavHost(container: AppContainer, session: Session, window: Window, nav: NavHostController = rememberNavController()) {
    val latestSession by rememberUpdatedState(session)
    val start = remember {
        when {
            session.isSignedIn -> Routes.HOME
            session.isBound -> Routes.LOGIN
            else -> Routes.BIND
        }
    }

    // Token expired or revoked elsewhere -> back to Sign in
    val entry by nav.currentBackStackEntryAsState()
    LaunchedEffect(entry?.destination?.route, session.isSignedIn, session.isBound) {
        if (entry?.destination?.route == Routes.HOME && !session.isSignedIn) {
            val storedSession = container.sessions.current()
            if (!storedSession.isSignedIn) nav.goTo(if (storedSession.isBound) Routes.LOGIN else Routes.BIND)
        }
    }

    NavHost(navController = nav, startDestination = start) {
        composable(Routes.BIND) {
            val vm = viewModel { BindViewModel(container.authRepository) }
            BindScreen(vm, onBound = { nav.goTo(Routes.LOGIN) })
        }
        composable(Routes.LOGIN) {
            val vm = viewModel { LoginViewModel(container.authRepository) }
            LoginScreen(
                viewModel = vm,
                stationName = latestSession.stationName ?: "",
                onSignedIn = { nav.goTo(Routes.HOME) },
                onStationChanged = { nav.goTo(Routes.BIND) },
                onNeedsSetup = { nav.goTo(Routes.SETUP) },
            )
        }
        composable(Routes.SETUP) {
            DisposableEffect(window) {
                val secureFlag = WindowManager.LayoutParams.FLAG_SECURE
                val wasSecure = (window.attributes.flags and secureFlag) != 0
                window.addFlags(secureFlag)
                onDispose { if (!wasSecure) window.clearFlags(secureFlag) }
            }
            val vm = viewModel { SetupViewModel(container.authRepository) }
            AccountSetupScreen(
                vm,
                onDone = { nav.goTo(Routes.HOME) },
                onCancel = {
                    nav.goTo(when {
                        latestSession.isSignedIn -> Routes.HOME
                        latestSession.isBound -> Routes.LOGIN
                        else -> Routes.BIND
                    })
                },
            )
        }
        composable(Routes.HOME) {
            val current = latestSession
            if (current.isSignedIn) {
                val vm = viewModel(key = current.generation) {
                    HomeViewModel(container.api, container.sessions, current.generation)
                }
                HomeScreen(vm, onSignedOut = { nav.goTo(Routes.LOGIN) })
            }
        }
    }
}

private fun NavHostController.goTo(route: String) = navigate(route) {
    popUpTo(graph.id) { inclusive = true }
    launchSingleTop = true
}
