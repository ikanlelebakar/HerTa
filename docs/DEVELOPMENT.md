# Development Guide

This guide covers prerequisites, platform setup, local development, testing, and platform-specific implementation notes for contributors. For release bundles, signing, CI, and tagging, see [RELEASING.md](RELEASING.md).

## Prerequisites

- **Node.js** 22.18+ (24 LTS recommended)
- **pnpm** 9 (`corepack enable`)
- **Rust** stable 1.94+ via `rustup`
- Platform-specific toolchains listed below

## OS Dependencies

### Windows

- Visual Studio Build Tools with **Desktop development with C++** (MSVC)
- WebView2 runtime (preinstalled on Windows 10/11)

### Linux (Debian/Ubuntu)

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential curl wget file libssl-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev \
  libsecret-1-dev pkg-config patchelf
```

### macOS

- Xcode Command Line Tools: `xcode-select --install`
- For iOS builds, install Xcode with an iOS Simulator runtime and CocoaPods: `brew install cocoapods`

## Android Environment

Requires **JDK 17**. Ensure `JAVA_HOME` points to JDK 17, even if another JDK is your system default.

Install an Android SDK (via Android Studio or Android Command-Line Tools) with:

- `platform-tools` (`adb`)
- `platforms`
- `build-tools`
- An Android NDK under `$ANDROID_HOME/ndk/<NDK_VERSION>`

Add the Rust Android targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
```

### Environment Setup

**Windows (PowerShell)**:

```powershell
$env:ANDROID_HOME = "<PATH_TO_ANDROID_SDK>"
$env:NDK_HOME     = "$env:ANDROID_HOME\ndk\<NDK_VERSION>"
$env:JAVA_HOME    = "<PATH_TO_JDK_17>"
$env:PATH         = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:PATH"
```

**Linux / macOS (Bash/Zsh)**:

```bash
export ANDROID_HOME="<PATH_TO_ANDROID_SDK>"
export NDK_HOME="$ANDROID_HOME/ndk/<NDK_VERSION>"
export JAVA_HOME="<PATH_TO_JDK_17>"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
```

## Common Commands

```bash
pnpm install

# Browser-only UI development (in-memory repository)
pnpm dev

# Full Tauri desktop app (local SQLite + OS keyring)
pnpm tauri dev

# Production frontend build
pnpm build
```

## Android Commands

```bash
# Live dev on a USB-connected device (enable USB Debugging on the device)
pnpm tauri android dev

# Debug APK for 64-bit ARM devices (arm64-v8a)
pnpm tauri android build --debug --apk --target aarch64

# Sideload a debug APK to a connected device
adb install -r apps/desktop-mobile/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

Release APK/AAB builds and signing are covered in [RELEASING.md](RELEASING.md).

## macOS & iOS Commands

Building and signing Apple targets requires macOS with Xcode.

```bash
# Desktop
pnpm install
pnpm tauri dev
pnpm tauri build

# iOS
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
pnpm tauri ios init
pnpm tauri ios dev
pnpm tauri ios build
```

Configure your Apple Developer Team ID in Xcode or `tauri.conf.json` for production iOS archives.

## Android Implementation Notes

- **Supabase & Firebase**: Use pure-Rust HTTPS (`reqwest` + `rustls-tls`), with no OpenSSL dependency.
- **Syncthing / Local Folder**: Use **Shared Documents Folder** (`/storage/emulated/0/Documents/HerTa-Sync`) with Android 11+ **All Files Access** (grant from Settings → Sync & Backup) to pair with an external Syncthing client. Alternatively, choose **App Private Folder** to avoid external storage permission.
- **Google Drive**: Browser loopback OAuth can be interrupted if Android suspends HerTa during sign-in. Prefer Syncthing, Supabase, or Firebase for mobile sync.
- **Secrets**: Secrets use `FileSecretStore` in FBE-protected app-private storage (`0600`) on Android. Other platforms use the native OS keyring via the `keyring` crate; if the desktop keyring is unavailable, a SQLite `local_config` fallback is used and surfaced in the UI. All secret stores implement `SecretStore`; secrets never enter CRDT tables or `crdt_oplog`.
- **Back & File Bridge**: `MainActivity.kt` exposes `window.__HERTA_ANDROID__` (`hasAllFilesAccess`, `requestAllFilesAccess`, `minimizeApp`, `setSystemBarsTheme`, `saveTextFile`) and handles hardware Back navigation. ProGuard keep rules preserve `@JavascriptInterface` methods and Tauri/WRY Android bridge classes.
- **Safe Areas**: Mobile layout uses `viewport-fit=cover` and `env(safe-area-inset-*)` exposed as `--safe-area-top/bottom/left/right` in `index.css`, applied to shell padding, bottom dock offset, and scroll padding. The desktop shell uses a minimum window size of `1024x680`, and the app switches to the mobile shell below `1024px`.

## Testing & Checks

```bash
# TypeScript typecheck across all workspaces and E2E config
pnpm typecheck

# Unit and component tests (Node test runner + Vitest across all packages and app)
pnpm test

# Playwright E2E (desktop 1440x900 + Pixel 7 mobile projects)
pnpm test:e2e

# Single E2E spec
pnpm test:e2e -- e2e/smoke.spec.ts

# Rust backend, sync, vault, Drive/multi-provider, and plugin tests
cargo test --manifest-path apps/desktop-mobile/src-tauri/Cargo.toml

# Android Rust cross-compile check
cargo check --manifest-path apps/desktop-mobile/src-tauri/Cargo.toml --target aarch64-linux-android
```

E2E tests run against the Vite dev server at `http://localhost:1420`. Browser-mode tests do not assume Tauri APIs exist; external font and network requests must be stubbed in specs so runs stay deterministic and offline-safe.

## Repository Layout

```text
apps/desktop-mobile/      # React + Vite frontend and Tauri v2 Rust/Android shell
packages/core-engine/     # Domain types, financial formulas, market feeds, seed data
packages/database-sync/   # Repository seam, CRDT/HLC delta engine, SQLite adapter, sync types
packages/importers-feeds/ # CSV/XLSX/XLS parsers, dedupe, rules, IBKR Flex, on-chain providers
packages/plugin-sdk/      # Sandboxed Web Worker plugin host, manifest validation, reference plugins
e2e/                      # Playwright specs for desktop and mobile
tests/                    # Root Node/Vitest suites
```

## Data & Sync Invariants

Contributors should preserve these invariants:

- Monetary values are integers in minor units; every foreign-currency entry carries an explicit FX rate.
- Every transaction balances to zero across its journal entries (`sum(base_signed_amount) = 0`).
- Derived values such as `Ready to Assign`, envelope availability, rollover, and net worth are computed from the ledger, not stored.
- Master data with history is archived/tombstoned rather than hard-deleted.
- Device-local tables (market cache, sync metadata, local config, CRDT oplog, conflicts) never append to the sync oplog.
- Sync payloads and conflict handling live behind the `@herta/database-sync` seam; Tauri invoke and SQLite transport stay in `apps/desktop-mobile/src/lib`.
- All user-facing strings must be added to both `en` and `id` dictionaries in `src/lib/i18n.ts`.

## Security Notes

See [SECURITY.md](SECURITY.md) for the security policy and threat model. Report vulnerabilities privately through GitHub Security Advisories instead of public issues.
