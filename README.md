# HerTa

Open-source, local-first, privacy-by-design personal budgeting and multi-asset wealth cockpit built with **Tauri v2**, **Rust**, **React 18**, **TypeScript**, and **SQLite + CRDT/HLC**.

## Core Principles

- **Local-first & privacy by design**: All financial data stays in a local SQLite database (`herta.db`) on your device. No account or login is required.
- **Zero developer-hosted backend**: Multi-device sync is end-to-end encrypted (Argon2id + AES-256-GCM) over your own storage: **Syncthing**, **Supabase Storage**, **Firebase Cloud Storage**, or **Google Drive (`drive.appdata`)**.
- **Single codebase for desktop and mobile**: Desktop Cockpit (`>= 1024px`) and Mobile Action (`< 1024px`) shells share the same domain engine, CRDT sync layer, and Tauri v2 runtime.
- **Extensible**: Dynamic design tokens, modular dashboard workspaces, and a sandboxed `@herta/plugin-sdk` Web Worker runtime.

## Workspace Layout

```text
apps/desktop-mobile/      # React + Vite frontend & Tauri v2 Rust/Android shell
packages/core-engine/     # Double-entry ledger, ZBB, investments, debt, health, market feeds
packages/database-sync/   # Repository seam, HLC/CRDT delta engine, SQLite/multi-provider transports
packages/importers-feeds/ # CSV/XLSX/XLS parsers, IBKR Flex XML, watch-only EVM/Solana wallets
packages/plugin-sdk/      # Sandboxed Web Worker plugin host, manifest validation, reference plugins
e2e/                      # Playwright desktop + Pixel 7 mobile E2E suite
```

---

## Development & Build Guide

### 1. Desktop (Windows & Linux)

#### Prerequisites

- **Node.js** 22.18+ (24 LTS recommended) and **pnpm** 9 (`corepack enable`)
- **Rust** toolchain (`rustup`, stable 1.94+)
- **Windows**: Visual Studio Build Tools (Desktop development with C++ / MSVC) and WebView2 (preinstalled on Windows 10/11)
- **Linux (Debian/Ubuntu)**:
  ```bash
  sudo apt-get update
  sudo apt-get install -y \
    build-essential curl wget file libssl-dev libgtk-3-dev \
    libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev \
    libsecret-1-dev pkg-config
  ```

#### Commands

```bash
pnpm install

# Browser-only dev server (in-memory database, fast UI iteration)
pnpm dev

# Full Tauri desktop app (local SQLite + OS keyring + native plugins)
pnpm tauri dev

# Production desktop installer / bundle
pnpm tauri build
```

---

### 2. Android (Local Build on Windows & Linux - Tested)

#### Prerequisites

- **JDK 17** (Eclipse Temurin 17 recommended).
  > **Important**: Gradle / Android Gradle Plugin requires **JDK 17**. Even if a newer JDK (such as JDK 25) is your system default, set `JAVA_HOME` to JDK 17 for Android builds.
- **Android SDK** (via Android Studio or Android Command-Line Tools) with `platform-tools` (`adb`), `platforms`, and `build-tools`.
- **Android NDK** installed under `$ANDROID_HOME/ndk/<version>` (tested with NDK `30.0.16248370`).
- **Rust Android targets**:
  ```bash
  rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
  ```

#### Environment Setup

**Windows (PowerShell)**:
```powershell
$env:ANDROID_HOME = "C:\develop\android_sdk"
$env:NDK_HOME     = "$env:ANDROID_HOME\ndk\30.0.16248370"
$env:JAVA_HOME    = "C:\Program Files\Eclipse Adoptium\jdk-17.0.21.10002-hotspot"
$env:PATH         = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:PATH"
```

**Linux (Bash / Zsh)**:
```bash
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/30.0.16248370"
export JAVA_HOME="/usr/lib/jvm/temurin-17-jdk-amd64"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
```

#### Android Commands

```bash
# Live dev on a USB-connected device (enable USB Debugging on device)
pnpm tauri android dev

# Debug APK for 64-bit ARM devices (arm64-v8a)
pnpm tauri android build --debug --apk --target aarch64

# Sideload debug APK to a connected Android device
adb install -r apps/desktop-mobile/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk

# Release APK / AAB (signed via keystore.properties or HERTA_KEYSTORE_* env vars)
pnpm --filter @herta/app tauri android build --apk --target aarch64
pnpm --filter @herta/app tauri android build --aab --target aarch64
```

> **Release signing**: See [Release Builds & Android Signing](#release-builds--android-signing) below for `keytool` setup, `keystore.properties`, and CI secrets.

#### Android Sync Notes

- **Supabase & Firebase**: Work natively out of the box over pure-Rust HTTPS (`reqwest` + `rustls-tls`, zero OpenSSL dependency).
- **Syncthing (Local Folder)**: Use **Shared Documents Folder** (`/storage/emulated/0/Documents/HerTa-Sync`) with Android 11+ **All Files Access** (grant directly from Settings -> Sync & Backup) to pair with Syncthing-Fork, or choose **App Private Folder** if you prefer no external storage permission.
- **Google Drive**: Supported, but browser loopback OAuth can be interrupted if Android suspends HerTa during sign-in. For the most reliable mobile sync, prefer **Syncthing**, **Supabase**, or **Firebase**.
- **Secrets on Android**: Stored in FBE-protected app-private storage (`0600`) behind the `SecretStore` trait (`FileSecretStore`).

---

### 3. macOS & iOS (Xcode Required - Community / Future Build Ready)

The Rust and frontend codebase is **macOS- and iOS-compatible** (`#[cfg(mobile)]` / `#[cfg(desktop)]` guards, `keyring` with `apple-native` on macOS and iOS, and `viewport-fit=cover` + `env(safe-area-inset-*)` safe-area CSS). Building and signing Apple targets requires a **macOS machine with Xcode**.

#### macOS Desktop

1. Install Xcode Command Line Tools (`xcode-select --install`), Node.js 22.18+ (24 LTS recommended), `pnpm`, and Rust.
2. Run:
   ```bash
   pnpm install
   pnpm tauri dev
   pnpm tauri build
   ```

#### iOS

1. Install **Xcode** (with iOS Simulator runtime) and **CocoaPods** (`brew install cocoapods`).
2. Add Rust iOS targets:
   ```bash
   rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
   ```
3. Initialize and build the iOS project:
   ```bash
   pnpm install
   pnpm tauri ios init

   # Run on iOS Simulator or connected iPhone
   pnpm tauri ios dev

   # Production archive / IPA (configure your Apple Developer Team ID in Xcode or tauri.conf.json)
   pnpm tauri ios build
   ```

---

## Release Builds & Android Signing

HerTa `v1.0.0` uses app identifier `app.herta.app`, strict WebView CSP, size-optimized Rust release builds (`lto = true`, `opt-level = "s"`, `strip = true`, `panic = "abort"`), and ProGuard/R8 rules preserving `@JavascriptInterface` and Tauri/WRY bridge classes.

### Local Release Commands

```bash
# Windows NSIS installer (.exe)
pnpm --filter @herta/app tauri build --bundles nsis

# Linux AppImage & Debian package (.AppImage, .deb)
pnpm --filter @herta/app tauri build --bundles appimage,deb

# macOS disk image (.dmg, unsigned community build without Apple Developer cert)
pnpm --filter @herta/app tauri build --bundles dmg

# Android signed arm64 release APK (requires JDK 17 + NDK + keystore)
pnpm --filter @herta/app tauri android build --apk --target aarch64
```

### Android Keystore & Local Signing (`keystore.properties`)

1. Generate a release keystore outside the repo (never commit `.jks` or `keystore.properties` — both are gitignored):
   ```bash
   keytool -genkeypair -v -keystore ../.herta-signing/herta-release.jks \
     -alias HerTa -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Create `apps/desktop-mobile/src-tauri/gen/android/app/keystore.properties`:
   ```properties
   storeFile=../.herta-signing/herta-release.jks
   storePassword=YOUR_STORE_PASSWORD
   keyAlias=HerTa
   keyPassword=YOUR_KEY_PASSWORD
   ```
3. Verify the signed APK signature:
   ```bash
   apksigner verify --print-certs \
     apps/desktop-mobile/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
   ```

### GitHub Actions CI & Automated Multi-Platform Releases

- **CI (`.github/workflows/ci.yml`)**: Runs `pnpm typecheck`, `pnpm test`, `cargo test`, and `cargo check --target aarch64-linux-android` on every push to `main` and pull request.
- **Release (`.github/workflows/release.yml`)**: Triggered by pushing a version tag (`v*.*.*`) or manually via `workflow_dispatch`. Builds Windows NSIS, Linux AppImage + `.deb` (`ubuntu-22.04`), macOS `.dmg`, and signed Android `arm64` APK, generates `SHA256SUMS.txt`, and creates a **Draft GitHub Release**.

Configure these **4 Repository Secrets** (`Settings -> Secrets and variables -> Actions`) before tagging a release:

| Secret | Value |
|---|---|
| `HERTA_KEYSTORE_BASE64` | Base64-encoded `.jks` keystore file |
| `HERTA_KEYSTORE_PASSWORD` | Keystore password (`storePassword`) |
| `HERTA_KEY_ALIAS` | Key alias (`keyAlias`, e.g. `HerTa`) |
| `HERTA_KEY_PASSWORD` | Key password (`keyPassword`) |

Encode your keystore to a single-line Base64 string:
```powershell
# Windows (PowerShell)
[Convert]::ToBase64String([IO.File]::ReadAllBytes("..\.herta-signing\herta-release.jks")) | Set-Clipboard
```
```bash
# Linux / macOS (Bash)
base64 -w 0 ../.herta-signing/herta-release.jks   # macOS: base64 -i ../.herta-signing/herta-release.jks | tr -d '\n'
```

Cutting a release:
```bash
git tag v1.0.0
git push origin v1.0.0
```
Then review the generated **Draft GitHub Release** (all binaries + `SHA256SUMS.txt`) and click **Publish release**.

---

## Verification & Tests

```bash
# TypeScript typecheck across all workspaces + E2E config
pnpm typecheck

# All unit & component tests (Node + Vitest across all packages and app)
pnpm test

# Playwright E2E (desktop 1440x900 + Pixel 7 mobile)
pnpm test:e2e

# Rust backend & sync/vault unit tests
cargo test --manifest-path apps/desktop-mobile/src-tauri/Cargo.toml

# Android Rust cross-compile check
cargo check --manifest-path apps/desktop-mobile/src-tauri/Cargo.toml --target aarch64-linux-android
```

---

## Project Roadmap & Status

- [x] **Phase 1**: Monochrome Desktop Cockpit & Mobile Action UI/UX (`en` / `id` i18n, Recharts, Radix/shadcn primitives)
- [x] **Phase 2**: Pure-TS financial calculation engine (double-entry ledger, ZBB, investments, debt, health), live market feeds, CSV/XLSX/XLS/IBKR Flex/on-chain importers
- [x] **Phase 3 (3A-3D)**: Local SQLite (`rusqlite`) persistence, HLC/CRDT delta sync & conflict inbox, E2EE vault, multi-provider sync (Syncthing, Supabase, Firebase, Google Drive)
- [x] **Phase 4 (4A-4C)**: Sandboxed `@herta/plugin-sdk` Web Worker runtime, Rust HTTP/secret bridge, Plugins Manager, CRDT workspace layouts & Modular Dashboard Builder
- [x] **Phase 5 (5A-5C)**: Android Mobile Porting (cross-compile readiness, `FileSecretStore`, edge-to-edge safe-area mobile shell, native Android Back & All Files Access bridge, mobile sync UX) and iOS/macOS readiness
- [x] **Phase 6 (6A-6B)**: Release Build, Hardening & CI/CD (`v1.0.0`, `app.herta.app`, monochrome icons, strict CSP, LTO/stripped release profile, Android keystore signing & ProGuard rules, GitHub Actions CI + multi-platform release pipeline)
- [ ] **Next (Phase 7)**: Self-Hosted Web Deployment (Docker / Podman / `pnpm run dev`)
- [ ] **Optional (Deferred)**: Bring-Your-Own-Key / Local LLM AI Assistant

---

## License

Released under the [MIT License](LICENSE).

