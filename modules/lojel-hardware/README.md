# LOJEL Hardware Expo Module (Android)

Local Expo module for Android custom builds; it is not part of Expo Go and does not include an app settings/UI integration. The module expects Expo Modules SDK 58 and a host configured with its config plugin `./modules/lojel-hardware/plugin/withLojelHardware` (the host app configuration is intentionally not changed here).

## TypeScript surface

Import `LojelHardware`, `buildTsplLabel`, and types from `modules/lojel-hardware/src`. Available native calls are `getPairedBluetoothDevices()`, `listUsbDevices()`, `requestUsbPermission(deviceId)`, `send({transport,payload,...})`, `submitPrintJob({kind,profile,text,...})`, `startLanHost()`, `stopLanHost()`, and `getLanHostStatus()`. Raw `send` accepts Base64 bytes; each request is limited to 4 MiB. Bluetooth requires a paired device and Classic SPP UUID `00001101-0000-1000-8000-00805F9B34FB`; no BLE scan or location access is performed. TCP accepts literal RFC1918 IPv4 addresses only. USB sends to the first Bulk OUT endpoint and releases interface/connection in `finally`.

Errors include stable searchable prefixes such as `BLUETOOTH_PERMISSION_REQUIRED`, `USB_PERMISSION_REQUIRED`, `TCP_PRIVATE_IPV4_ONLY`, `WRITE_TIMEOUT`, and `PAYLOAD_TOO_LARGE`. `sentBytes` is transport data handed off only; there is no printer paper acknowledgement.

`tspl-label` rasterizes with Android Canvas using system sans-serif/Noto fallback and sends `SIZE 100 mm, 150 mm`, `GAP 3 mm,0 mm`, `CLS`, `BITMAP`, raster bytes, and `PRINT 1,1`. `escpos-80mm` uses a 576-dot default monochrome raster (`GS v 0`), then a 350 ms pause, then `GS V 0` cut. Bitmap width can be set from 64 through 832 dots, in multiples of eight. Text is not encoded through a printer Big5 code page. Glyph appearance and command compatibility remain model/firmware dependent.

## LAN host and database shape

The user-started/stopped foreground service binds port 8787, reports RFC1918 interface IPs, and generates a 192-bit random bearer pairing token. It persists the token in private app preferences but does not log it. Only `GET /api/health` is unauthenticated; data and print routes require `Authorization: Bearer <token>`. HTTP/1.x bodies are capped at 1 MiB; headers/lines and socket request time are bounded; chunked transfer is rejected. HTTPS origins alone receive CORS headers. Static files are read from Android assets `lojel-web/`, with path traversal rejection and a plain landing page when an asset is missing.

The Android SQLite bridge opens `context.getDatabasePath("lojeltech.db")`. Each structured row is stored as a complete JSON `payload`: `recipes(id,payload)`, `inventory(name,payload)`, `stock_transactions(id,payload)`, `audit_log(id,payload)`, `print_jobs(id,payload)`, and `staff_accounts(id,payload)`. Metadata matches the app's existing `app_meta(id,payload)` table and stores the primary row at `id='primary'` with `customTypes`, `standardYards`, and optional `printerSettings`. GET maps the AppData fields to `recipes`, `inventory`, `transactions`, `audit`, `printJobs`, `customTypes`, `standardYards`, and `staff`; metadata-only `printerSettings` is retained in SQLite rather than exposed as an extra AppData field. Missing staff table/data returns an empty array. PUT is transactional, replaces `staff_accounts` only when the optional `staff` array is present, and updates the metadata arrays without dropping `printerSettings` or other existing JSON fields. This module-side schema is created if absent; an app database with incompatible pre-existing columns requires a migration/adapter before deployment.

The print route accepts `kind`, `profile`, `text`, optional `lines`/`labelFields`, plus transport target options; it invokes the same `PrinterEngine` path and persists the outcome. A positive result means only that bytes were sent.

## Validation boundary

The module files are standalone and the root app configuration, dependency manifest, generated Android tree, and app source are deliberately untouched. Expo project local-module discovery/config-plugin inclusion must be completed by the host app when integration is authorized. Android SDK is not available in this Cloud Sandbox: no Gradle/Kotlin compile, real manifest merge, Android permission prompt, foreground-service run, USB/SPP/TCP printer, label, or paper-output validation is claimed.
