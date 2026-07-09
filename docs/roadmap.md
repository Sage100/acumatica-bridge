# Roadmap

## v0.1: read-only pilot

- Profiles and setup wizard.
- Browser OAuth PKCE.
- Doctor, endpoint discovery, list/get, and bounded export.
- Standalone macOS/Windows/Linux binaries, checksum installers, CI, and release provenance.

## Before broad company rollout

- macOS Developer ID signing/notarization and Windows Authenticode signing.
- macOS Keychain, Windows Credential Manager/DPAPI, and Linux Secret Service token storage with a documented fallback.
- Managed deployment packages and a tested uninstall/update policy.
- Private company provisioning package that contains no user credentials.
- Optional sanitized support bundle with explicit preview/consent.

## Later candidates

- Read-only Swagger describe/index tooling.
- Binary-safe attachment downloads with same-origin enforcement and size caps.
- API report downloads with same-origin redirect validation.
- Optional local search/dashboard after encryption, retention, authentication, and loopback/CSRF review.
- Capability-limited, explicitly installed extensions from trusted locations.

Write commands, browser credential automation, cross-origin chains, unauthenticated servers/tunnels, and automatic current-directory extensions are not planned for the public core without a new threat model and approval design.
