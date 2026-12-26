# Releasing Guide

This guide covers local release bundles, Android signing, GitHub Actions CI/CD, repository secrets, and cutting a release. For local development setup, see [DEVELOPMENT.md](DEVELOPMENT.md).

## Release Configuration

- App identifier: `app.herta.app`
- Strict WebView Content Security Policy
- Rust release profile: `lto = true`, `codegen-units = 1`, `opt-level = "s"`, `strip = true`, `panic = "abort"`
- Android ProGuard/R8 rules preserve `@JavascriptInterface` methods and Tauri/WRY bridge classes
- Monochrome icon sets for desktop and mobile

## Local Release Commands

```bash
# Windows NSIS installer (.exe)
pnpm --filter @herta/app tauri build --bundles nsis

# Linux AppImage and Debian package
pnpm --filter @herta/app tauri build --bundles appimage,deb

# macOS disk image (unsigned, without an Apple Developer certificate)
pnpm --filter @herta/app tauri build --bundles dmg

# Android signed arm64 release APK (requires JDK 17 + NDK + keystore)
pnpm --filter @herta/app tauri android build --apk --target aarch64
```

## Android Keystore & Local Signing

1. Generate a release keystore outside the repository. Never commit `.jks` or `keystore.properties` files; both are gitignored.

   ```bash
   keytool -genkeypair -v -keystore <PATH_TO_KEYSTORE> \
     -alias HerTa -keyalg RSA -keysize 2048 -validity 10000
   ```

2. Create `apps/desktop-mobile/src-tauri/gen/android/app/keystore.properties`:

   ```properties
   storeFile=<PATH_TO_KEYSTORE>
   storePassword=<STORE_PASSWORD>
   keyAlias=HerTa
   keyPassword=<KEY_PASSWORD>
   ```

   The Android Gradle build also accepts environment variables as a fallback: `HERTA_KEYSTORE_PATH`, `HERTA_KEYSTORE_PASSWORD`, `HERTA_KEY_ALIAS`, and `HERTA_KEY_PASSWORD`.

3. Verify the signed APK signature:

   ```bash
   apksigner verify --print-certs \
     apps/desktop-mobile/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
   ```

If no signing configuration is present, the Android release build logs a warning and produces an unsigned APK.

## GitHub Actions CI

Workflow: `.github/workflows/ci.yml`

- Triggers: push to `main`, pull requests, and `workflow_dispatch`.
- **Web & Core Checks** (`ubuntu-latest`): installs dependencies with `pnpm install --frozen-lockfile`, runs `pnpm typecheck`, then `pnpm test` on Node.js 24.
- **Rust Desktop & Android Cross-Compile** (`ubuntu-latest`): installs Tauri v2 Linux system dependencies, runs `cargo test`, and verifies `cargo check --target aarch64-linux-android`.

## GitHub Actions Release Workflow

Workflow: `.github/workflows/release.yml`

- Triggers: pushing a tag matching `v*.*.*`, or manual `workflow_dispatch` (optional `version` label).
- Builds four platform artifact sets:

| Job | Runner | Output |
|---|---|---|
| Windows (NSIS) | `windows-latest` | `HerTa_<version>_windows-x64-setup.exe` |
| Linux (AppImage + deb) | `ubuntu-22.04` | `HerTa_<version>_linux-amd64.AppImage`, `HerTa_<version>_linux-amd64.deb` |
| macOS (unsigned DMG) | `macos-latest` | `HerTa_<version>_macos-aarch64.dmg` |
| Android (signed arm64 APK) | `ubuntu-latest` | `HerTa_<version>_android-arm64.apk` |

The Android job pins JDK 17, Android NDK `27.2.12479018`, and build-tools `36.0.0`, decodes the keystore from repository secrets, verifies the APK with `apksigner`, and removes the temporary keystore afterward. On tagged builds, missing Android signing secrets fail the job. On manual `workflow_dispatch` runs without secrets, the Android job performs an unsigned dry-run build instead.

The final `publish-release` job downloads all artifacts, generates `SHA256SUMS.txt`, and on version tags creates a **Draft GitHub Release** containing the binaries and checksums. The draft release body includes download names, checksum verification commands, and the macOS Gatekeeper note:

```bash
xattr -cr /Applications/HerTa.app
```

## Repository Secrets

Configure these four repository secrets under **Settings → Secrets and variables → Actions** before tagging a release:

| Secret | Value |
|---|---|
| `HERTA_KEYSTORE_BASE64` | Base64-encoded `.jks` keystore file |
| `HERTA_KEYSTORE_PASSWORD` | Keystore password (`storePassword`) |
| `HERTA_KEY_ALIAS` | Key alias (`keyAlias`, e.g. `HerTa`) |
| `HERTA_KEY_PASSWORD` | Key password (`keyPassword`) |

Encode the keystore as a single-line Base64 string:

```powershell
# Windows (PowerShell)
[Convert]::ToBase64String([IO.File]::ReadAllBytes("<PATH_TO_KEYSTORE>")) | Set-Clipboard
```

```bash
# Linux
base64 -w 0 <PATH_TO_KEYSTORE>

# macOS
base64 -i <PATH_TO_KEYSTORE> | tr -d '\n'
```

## Cutting a Release

1. Ensure `main` is green in CI.
2. Create and push a version tag:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

3. Wait for the Release workflow to finish.
4. Review the generated **Draft GitHub Release**: confirm all platform artifacts and `SHA256SUMS.txt` are attached.
5. Click **Publish release**.

For a dry run without creating a tagged release, run the Release workflow manually with `workflow_dispatch` and an optional version label.
