# Mind OS Phone Control App — Android (`AccessibilityService`)

> **Status:** `SCAFFOLDED — REQUIRES_HARDWARE_DEVICE` (Android SDK build & physical phone verification pending).  
> **Contract Versions:** `mindOs=2027.1.0` · `nyxGateway=0.14.0` · `phoneControlApp=0.1.0` · `protocolMajor=1`.

## Architecture
- Separate thin execution surface (NOT the full Mind OS interface, NOT an emotional companion).
- No root required. User explicitly enables `PhoneControlAccessibilityService` once.
- Models route strictly through **Nyx** (`nyx-api-keys` / built-in Mind OS gateway).
- Mind OS never injects touches directly — it pairs via short-lived scoped session, views status, and dispatches emergency stop.

## Files
- `AndroidManifest.xml` — permissions (`INTERNET`, `RECORD_AUDIO`), `allowBackup=false`, `usesCleartextTraffic=false`.
- `res/xml/phone_control_accessibility_config.xml` — accessibility service metadata.
- `res/values/strings.xml` — plain-English accessibility permission description.
- `PhoneSafetyController.kt` — fail-closed 3-tier safety controller mirroring `blood-gateway/safety_controller.blood` and `src/lib/mind/phone-control-contract.ts` 1:1.
- `PhoneControlAccessibilityService.kt` — redacted snapshot walker (`isPassword` + password managers masked before leaving device) and independent local emergency stop.
- `NyxPairingClient.kt` — HTTPS-only pairing validator, protocol v1 compatibility check, replay-safe nonce cache, epoch bump invalidation, and natural-language intent queue (zero blind coordinates).
- `PhoneSafetyControllerTest.kt` — JUnit unit tests covering emergency stop, sensitive redaction, consequential confirmation, replay rejection, and stale epochs.
- `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties` — Android Gradle module scaffold (`compileSdk 35`, `minSdk 26`, Kotlin `2.0.21`, JUnit 4) preserving the flat layout.

## Hardware Verification Checklist (Android SDK + Real Phone)
1. Run `gradle testDebugUnitTest assembleDebug` (or open `native/android/PhoneControlService` in Android Studio and run `./gradlew testDebugUnitTest assembleDebug`) to verify all `PhoneSafetyControllerTest` unit tests and compile the debug APK.
2. Install the debug APK via sideload on a physical Android device, grant Accessibility permission once, and verify password managers (`1Password`, `Bitwarden`, `KeePass`) emit `[redacted:sensitive_app]`.
3. Confirm consequential actions (`send`, `delete`, `pay`, `install`) trigger local confirmation.
4. Tap local Emergency Stop and confirm queued intents drop to `0` and previous `sessionEpoch` commands are rejected.
5. Confirm GitHub release updates check contract compatibility (`protocolMajor == 1`) before pairing.

