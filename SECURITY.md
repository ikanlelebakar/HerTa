# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `1.0.x` | Yes       |
| `< 1.0` | No        |

## Security Architecture & Threat Model

HerTa is a **local-first, zero-server-cost** personal finance application:

- **Local storage**: Financial records live exclusively in a local SQLite database (`herta.db`) on the user's device. No developer-hosted backend stores user data.
- **End-to-End Encrypted (E2EE) Sync**: Sync packets (`delta_*.herta.enc`, `snapshot_*.herta.enc`) are compressed and authenticated with **AES-256-GCM** using a random 256-bit Data Encryption Key (DEK) wrapped via **Argon2id** (`64 MiB`, `3` iterations, `1` lane) and a one-time offline recovery key. Device-local secrets (DEK cache, API keys, OAuth tokens, plugin secrets) never enter the CRDT oplog or encrypted sync payloads.
- **Device Secret Storage**: Uses the native OS keyring on Windows, Linux, macOS, and iOS, and File-Based Encryption (FBE) app-private storage (`0600`) on Android.
- **Plugin Isolation**: Community plugins execute inside an isolated Web Worker with shadowed direct network/storage globals, strict manifest domain allowlists, and Rust-side SSRF/HTTPS enforcement (`plugin_http_fetch`).
- **Out of Scope**: Compromised host operating systems, rooted devices with physical/root access to app-private directories, or third-party cloud provider outages.

## Reporting a Vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities.

Report vulnerabilities privately using **GitHub Security Advisories** (`Security -> Advisories -> Report a vulnerability`) in this repository. Include:

- Affected version and platform (Windows, Linux, macOS, Android, or Web)
- Clear reproduction steps or proof-of-concept
- Potential impact and any suggested remediation

We aim to acknowledge reports within **72 hours** and coordinate a fix and disclosure timeline with the reporter.
