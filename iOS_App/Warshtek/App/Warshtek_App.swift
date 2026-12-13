import SwiftUI

@main
struct Warshtek_App: App {
    @State private var state = App_State.make()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Root_View()
                .environment(state)
                .environment(\.layoutDirection, state.language.layoutDirection)
                .environment(\.locale, state.language.locale)
                .tint(Car_Colors.teal)
                .preferredColorScheme(.light)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { state.offline.flushSoon() }
        }
    }
}

/// Bind -> Sign in (+ set-up) -> station, following the session.
struct Root_View: View {
    @Environment(App_State.self) private var app

    var body: some View {
        Group {
            if !app.session.isBound {
                Bind_Screen()
                    .transition(.opacity)
            } else if !app.session.isSignedIn {
                Sign_In_Flow()
                    .transition(.opacity)
            } else {
                Station_Shell()
                    .transition(.opacity)
            }
        }
        .animation(Car_Shape.screenMotion, value: app.session.isBound)
        .animation(Car_Shape.screenMotion, value: app.session.isSignedIn)
        // Text comes from `l()` / `tr()`, which read the observable Language_State: switching the
        // language redraws every screen without losing what was typed.
    }
}
