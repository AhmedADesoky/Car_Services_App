# iOS_App

Placeholder for the SwiftUI app (iOS team). Structure follows spec §12.2:
`App/`, `Packages/Design_System`, `Packages/Networking`, `Packages/Persistence`, `Packages/Security`,
`Packages/AI_Kit`, `Packages/Location`, `Packages/Sync`, `Features/...`.
The app calls the same backend as Android (`Api_Contract/Open_Api.yaml`).

For Station sign-in, decode the three response variants in the shared contract.
Save credentials in Keychain only for a full session with both tokens. Keep a
restricted setup access token or an MFA challenge token in memory for the
appropriate next step. Send an authenticator or one-time recovery code to
`POST /v1/auth/mfa/verify`. Finish password or authenticator setup before
persisting the resulting full session. On a refresh replay or a setup-required
response, discard the stored session and return to sign-in.
