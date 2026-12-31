# Architecture & Design

## Product architecture

- **Runtime:** Preserve the initialized Expo Router / React Native / TypeScript / NativeWind app and the managed Express API. Webdev Mobile remains the canonical Manus repository; the separate GitHub repository is a user-requested build mirror only.
- **Application identity:** Expo `name` is `羅杰原料管理`, Android application ID is `com.lojeltech.material`, and the URL scheme is derived from that independent identity.
- **UI:** One responsive Expo Router workbench uses `useWindowDimensions`: single-column touch cards on phones and side-by-side work areas on larger screens. System settings own OCR credentials, printer profiles, LAN host/client pairing, and user/permission management.
- **Domain:** `src/domain` owns typed recipes, ingredients, inventory transactions, staff permissions, audits, calculations, and access rules. Pure operations stay independently testable.
- **Persistence:** Android uses the `lojeltech.db` SQLite database through Expo SQLite, including recipes, inventory, stock transactions, audit entries, print jobs, staff accounts, and app settings. The Android LAN service accesses the same app-private SQLite file. Expo Web preview uses browser-local storage; a browser opened from the tablet-hosted LAN origin uses the authenticated LAN REST API as its data source.
- **Spreadsheet:** A dedicated adapter imports and exports the workbook, with recipe, inventory, ledger/audit, and print/job records; browser downloads and native document/share flows remain platform-specific.
- **OCR:** Expo ImagePicker/ImageManipulator compresses photos to at most 1280 px and JPEG quality 0.75. The settings screen stores the Android API key in SecureStore; the Web preview uses a browser-local fallback. The key is sent only in an HTTPS request header to the Express OCR route, not embedded in the bundle or written to server logs. The server chooses Gemini or OpenAI-compatible provider and forwards the key to that provider.
- **Android printer module:** `modules/lojel-hardware` is a local Expo Module autolinked by `expo-module.config.json`. Kotlin owns Android Bluetooth, USB Host, raw TCP socket, bounded I/O, permission checks, and text-to-1-bit raster rendering. The JavaScript wrapper exposes paired SPP devices, USB devices, connection profiles, recipe receipt raster/`GS v 0` + cut and 100×150 mm TSPL `BITMAP` output. Big5 printer code-page configuration is avoided for CJK text by raster printing; printer firmware/model compatibility still requires physical validation.
- **LAN host module:** The same module owns a user-started `connectedDevice` foreground service. It listens only on the LAN interface, serves an embedded Expo Web export and authenticated data/print endpoints, exposes host IP and pairing state, and stops on user action. QR pairing uses a random bearer token; health is the only unauthenticated endpoint. Browser clients use the host SQLite API and route recipe/label print actions back to the tablet.
- **Security:** Bluetooth Classic SPP is distinct from BLE. Paired-device operation uses `BLUETOOTH_CONNECT` on Android 12+ without location permission; no broad Bluetooth discovery is required. The LAN service is not silently enabled at boot and shows an ongoing foreground notification. Printer network connections are bounded and constrained to local addresses; request sizes, timeouts, and token checks are enforced.
- **Build:** The selected helper template is `m0931640881-png/orangepos-remote-helper` (`main`, `.github/workflows/build-apk.yml`). Its relevant contract is all-branch push/workflow-dispatch with a job condition requiring `[build-apk]` on push; Expo Prebuild, JDK 17, Android Release-variant Gradle build, APK verification, and uploaded artifact. This project adapts the trigger/build/signing approach but omits helper-specific cloudflared components. The helper workflow uses its default Android debug keystore, not named GitHub signing Secrets. GitHub Actions runs are the APK verification surface; Webdev's canonical project remains Manus-managed.
- **Validation:** TypeScript, focused tests, Expo Web bundle, generated Android Manifest/autolinking, and GitHub Actions build each prove distinct things. The current cloud sandbox has Java 21 but no Android SDK/adb/Gradle installation; only Actions or a configured Android toolchain can compile Kotlin/Gradle. Physical printer output, pairing dialogs, tablet LAN discovery/background behavior, and OCR camera flow still require exact devices.

## Visual direction

Three possible styles were considered: **Industrial Field Console** (7.1%), **Quiet Ledger** (6.0%), and **Modern Lab Board** (5.2%). Chosen: **Industrial Field Console**.

- **Design Movement:** contemporary industrial wayfinding and precision instrument panels, softened for long shifts.
- **Core Principles:** glanceable quantities; large touch targets; predictable structure; low memory/low motion.
- **Color Philosophy:** white and #F5F7F6 surfaces keep the workbench clean; #1E4D45 marks brand/navigation/primary actions; amber indicates queue/attention and red is reserved for low stock or errors.
- **Layout Paradigm:** narrow brand rail/header, a persistent mode row, then a wide adaptive workbench with a recipe/list pane and calculation/detail pane; single-column stacked cards on phones.
- **Signature Elements:** deep-green brand band; outlined quantity chips; thin section rules with numbered zone labels.
- **Interaction Philosophy:** direct manipulation, no hidden mode switch for form factor, immediate recomputation, clear confirmation before destructive inventory reversal.
- **Animation:** no decorative transitions or looping effects; brief opacity/state changes only where essential.
- **Typography System:** system sans for legibility; bold large figures for hand count/weight, compact uppercase English label with Traditional Chinese title.
- **Brand Essence:** production-floor formula ledger that keeps recipe quantities, stock movement, and audit trail in one place; precise, steady, practical.
- **Brand Voice:** concise and operational. Examples: “配方已就緒，可核對投產用量。” / “列印會同步建立領料紀錄。”
- **Wordmark & Logo:** typographic LOJELTECH wordmark with a twin vertical-bar motif derived from material roll/stock columns; use the existing square app icon slot, avoid generic decorative artwork.
- **Signature Brand Color:** LOJEL deep green #1E4D45.

## Build / delivery

Keep Expo Web Preview available and native Android source self-contained for CI Prebuild. The GitHub mirror `lojeltech-formula-app` is private by default, builds only when the commit message contains `[build-apk]` (or manual dispatch), uses an Android Release variant signed by the helper-compatible debug key, verifies package/signature/bundle, and uploads the APK as an Actions artifact. Never claim an APK exists until the actual Actions run succeeds. User still needs to test on the 15.6-inch target tablet and provide exact printer models, firmware, paper gaps/cut behavior, and transport wiring for physical compatibility.
