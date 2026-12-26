# HerTa

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/ikanlelebakar/HerTa/actions/workflows/ci.yml/badge.svg)](https://github.com/ikanlelebakar/HerTa/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ikanlelebakar/HerTa)](https://github.com/ikanlelebakar/HerTa/releases/latest)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20Linux%20%7C%20macOS%20%7C%20Android-lightgrey)](#platform-support)

HerTa is a local-first, privacy-focused personal budgeting and multi-asset wealth cockpit for desktop and mobile. All financial data stays on your device, with optional end-to-end encrypted sync through storage you control.

## Screenshots

![HerTa desktop dashboard](docs/screenshots/desktop-dashboard.png)

## Key Features

- **Zero-Based Budgeting**: Envelope budgeting with rollover rules, `Ready to Assign`, credit-card payment reservations, and transfers across budget pools.
- **Double-Entry Ledger**: Balanced journal entries in integer minor units, multi-currency support with explicit exchange rates, derived wallet balances, and net worth from the ledger.
- **Multi-Asset Portfolio**: Tracks cash, stocks (IDX and US), mutual funds, gold, and crypto with lot/fractional trades, realized and unrealized P&L, live/cached market prices, and watch-only EVM/Solana wallet tracking.
- **Imports & Categorization**: Deterministic CSV, XLSX, and legacy XLS statement parsing, bank/e-wallet presets, duplicate detection, rule-based categorization, and IBKR Flex Web Service import.
- **Debt & Financial Health**: Snowball and avalanche payoff planning with monthly, daily, and flat compounding, plus four financial health ratios for savings, debt service, liquidity, and emergency fund coverage.
- **Local-First Privacy & E2EE Sync**: SQLite storage on-device, end-to-end encrypted sync payloads, and bring-your-own storage with Syncthing, Supabase, Firebase, or Google Drive.
- **Modular Dashboard & Plugins**: Customizable desktop/mobile workspaces, theme tokens, declarative dashboard widgets, and sandboxed Web Worker plugins with manifest permissions and allowlisted HTTPS access.
- **Desktop & Mobile UX**: Desktop Cockpit and Mobile Action layouts, English and Bahasa Indonesia localization, command palette, and optional feature toggles.

## Installation (End Users)

Download the latest prebuilt binaries from [GitHub Releases](https://github.com/ikanlelebakar/HerTa/releases).

| Platform | Artifact |
|---|---|
| Windows (x64) | `HerTa_<version>_windows-x64-setup.exe` (NSIS installer) |
| Linux (x64) | `HerTa_<version>_linux-amd64.AppImage` or `.deb` |
| macOS (Apple Silicon) | `HerTa_<version>_macos-aarch64.dmg` (unsigned community build) |
| Android (arm64) | `HerTa_<version>_android-arm64.apk` |

Each release includes `SHA256SUMS.txt`. Verify downloaded files before installing:

```bash
# Linux
sha256sum -c SHA256SUMS.txt --ignore-missing

# macOS (compare output with SHA256SUMS.txt)
shasum -a 256 HerTa_<version>_macos-aarch64.dmg
```

```powershell
# Windows PowerShell (compare output with SHA256SUMS.txt)
Get-FileHash .\HerTa_<version>_windows-x64-setup.exe -Algorithm SHA256
```

The macOS build is not notarized with an Apple Developer certificate. Clear the quarantine attribute before first launch:

```bash
xattr -cr /Applications/HerTa.app
```

### Platform Support

| Platform | Status | Notes |
|---|---|---|
| Windows | Supported | Installer via NSIS; WebView2 required (preinstalled on Windows 10/11). |
| Linux | Supported | AppImage and `.deb` packages. |
| macOS | Experimental | Unsigned Apple Silicon DMG; requires macOS to build. |
| Android | Supported | Signed arm64 APK; Android SDK/NDK and JDK 17 required to build. |
| iOS | Requires macOS + Xcode | Source is prepared for iOS builds; build and sign on macOS. |

## Sync & Privacy

HerTa requires no account and has no developer-hosted backend. Financial records are stored in a local SQLite database (`herta.db`) on your device.

Optional multi-device sync uses end-to-end encrypted snapshots and deltas (`*.herta.enc`). Payloads are compressed and authenticated with AES-256-GCM using a random 256-bit data encryption key, wrapped with Argon2id from your vault passphrase plus a one-time recovery key. Device-local secrets (vault cache, sync credentials, OAuth tokens, plugin secrets) never enter sync payloads. Conflicting edits are resolved deterministically where possible and surfaced in a conflict inbox for manual review.

| Provider | Storage | Notes |
|---|---|---|
| Syncthing | Your own shared folder (or any synced folder such as Dropbox, OneDrive, or Nextcloud) | Recommended for new setups; Syncthing is installed externally. On Android, use a shared Documents folder with All Files Access or an App Private Folder. |
| Supabase | Private Storage bucket | Bring your own project URL and API key. Free tier available without a billing card. |
| Firebase | Cloud Storage bucket | Requires a Blaze plan, Email/Password Authentication, and a dedicated sync user. Password is used once to sign in; only a refresh token is stored on-device. |
| Google Drive | Hidden `drive.appdata` folder | Bring your own OAuth Desktop app client; only `drive.appdata` is requested. On Android, prefer Syncthing, Supabase, or Firebase. |

## Architecture & Tech Stack

- **Shell & UI**: Tauri v2 (Rust), React 18, TypeScript (strict), Vite, Tailwind CSS v4, Radix UI primitives, TanStack Query, Zustand, Recharts.
- **Storage & Sync**: SQLite via `rusqlite`, CRDT/HLC delta sync, E2EE vault, pluggable sync backends.
- **Domain Logic**: Pure TypeScript engines for double-entry accounting, budgeting, investments, debt, health metrics, market feeds, and import parsing.

```text
apps/desktop-mobile/      # React + Vite frontend and Tauri v2 Rust/Android shell
packages/core-engine/     # Double-entry ledger, ZBB, investments, debt, health, market feeds
packages/database-sync/   # Repository seam, CRDT delta engine, SQLite and sync transports
packages/importers-feeds/ # CSV/XLSX/XLS parsers, IBKR Flex XML, watch-only EVM/Solana wallets
packages/plugin-sdk/      # Sandboxed Web Worker plugin host, manifest validation, reference plugins
e2e/                      # Playwright desktop and mobile E2E suite
docs/                     # Development, release, and design documentation
```

## Quick Start (Build from Source)

Prerequisites: Node.js 22.18+ (24 LTS recommended), `pnpm` 9 (`corepack enable`), and Rust stable 1.94+.

```bash
pnpm install

# Browser-only dev server (in-memory database)
pnpm dev

# Full Tauri desktop app (local SQLite + OS keyring)
pnpm tauri dev
```

Platform dependencies (Windows/Linux/macOS/Android/iOS), mobile builds, environment setup, and test commands are documented in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Release bundling, Android signing, CI/CD, and tagging steps are in [docs/RELEASING.md](docs/RELEASING.md).

## Roadmap

### Available Now

- Local SQLite persistence, double-entry ledger, Zero-Based Budgeting, and multi-currency net worth.
- Multi-asset portfolio tracking with live/cached market data, statement importers, IBKR Flex, and watch-only wallet tracking.
- Debt payoff planner and financial health check-up.
- E2EE sync with Syncthing, Supabase, Firebase, and Google Drive, plus a conflict inbox.
- Modular dashboard workspaces and sandboxed community plugins.
- Windows, Linux, macOS, and Android builds with automated CI and draft multi-platform releases.

### Planned

- Self-hosted web deployment (Docker / Podman) for browser access to a self-managed instance.
- Optional Bring-Your-Own-Key or local LLM assistant. Not included in current builds.

## Contributing & License

Contributions are welcome. Open an issue or pull request, run the checks described in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), and see [docs/RELEASING.md](docs/RELEASING.md) for release-related changes. Report security vulnerabilities privately as described in [SECURITY.md](docs/SECURITY.md).

Released under the [MIT License](LICENSE).
