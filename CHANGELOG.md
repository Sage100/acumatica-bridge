# Changelog

All notable changes are recorded here. This project follows Semantic Versioning.

## [0.1.1] - 2026-07-09

### Fixed

- Preserve LF line endings on every checkout so the full release gate is portable to Windows.
- Validate application-data paths with the conventions of the selected target platform.

## [0.1.0] - 2026-07-09

### Added

- Clean-history, read-only `acu` CLI.
- Per-user profiles with strict schema validation and no stored passwords or client secrets.
- OAuth Authorization Code + PKCE login, refresh, status, and logout.
- Endpoint discovery, endpoint resolution, entity list/get, and bounded exports.
- Lossless JSON/NDJSON, spreadsheet-safe CSV, and human-readable tables.
- Same-origin transport controls, response limits, retry bounds, metadata-only audits, and profile-bound tokens.
- Cross-platform Node SEA build, checksum-verifying installers, CI, tests, secret scanning, and release automation.
