# Security Design

## Assets and threats

The CLI handles OAuth tokens and may read business records. Primary risks are token exfiltration, cross-origin credential forwarding, query/data leakage into logs, unbounded downloads, accidental broad queries, unsafe spreadsheet output, local code execution, and unintended writes.

## Controls

### Identity

- OAuth Authorization Code with PKCE S256; no distributed client secret.
- Random verifier, challenge, and state.
- Callback binds only to `127.0.0.1` on the configured port.
- Callbacks with the wrong state are ignored rather than aborting the real login.
- Authorize/token URLs must be HTTPS, share the configured Acumatica origin, and preserve an instance virtual-directory path.
- Cached tokens are bound to the normalized base URL, company, client ID, effective token URL, and scope. Changing those settings forces a new login.

### Transport

- GET-only public client methods.
- No absolute request paths or cross-origin redirects.
- Bearer headers go only to the configured origin.
- Fixed timeouts, bounded retries, maximum response size, maximum export records, and maximum aggregate export bytes.
- Endpoint/entity/key segments are encoded and validated.
- Errors omit response bodies and query values.

### Local data

- Configuration never accepts password, secret, or token fields.
- Config, token, audit, and export files live in per-user application data, not a source checkout.
- Unix directories/files use `0700`/`0600`; writes are temporary-first and leaf symlinks are refused.
- Windows uses `%LOCALAPPDATA%` and inherited per-user ACLs.
- Existing exports are not replaced without `--force`; the writer has a no-clobber commit check.

Token storage is currently a private plaintext file, not Keychain/Credential Manager. Full-disk encryption and individual OS accounts are required for company pilots. Native credential-vault integration is a release-roadmap item.

### Output and audit

- JSON and NDJSON preserve API data exactly.
- CSV unwraps display values, quotes delimiters, and prefixes formula-like values and headers.
- Human output removes terminal control sequences.
- Audit events include origin, redacted path, query-key names, status, attempt count, duration, and a random request ID. They exclude query values, record keys, request/response bodies, and credentials.

## Security invariants for contributions

1. The public HTTP boundary remains same-origin and read-only.
2. Tests and CI use synthetic or loopback data only.
3. No runtime code loads automatically from the current working directory.
4. No logs or support output include tokens, raw response bodies, record keys, or query values.
5. New data persistence declares location, permissions, retention, and size limits.
6. New export formats consider formula/code execution in the consuming application.
