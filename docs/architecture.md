# Architecture

Acumatica Bridge v0.1 is a single-purpose, read-only CLI with one transport boundary.

```text
acu CLI
  ├─ config/profile store (nonsecret metadata)
  ├─ OAuth PKCE service + profile-bound token store
  ├─ Acumatica GET-only client
  │    ├─ endpoint discovery and version resolution
  │    ├─ list/get
  │    └─ bounded pagination/export
  └─ output layer
       ├─ human table
       ├─ lossless JSON/NDJSON
       └─ spreadsheet-safe CSV
```

## Boundaries

- `src/config.ts` owns per-user paths, strict profile validation, and atomic nonsecret configuration.
- `src/pkce.ts`, `src/auth.ts`, and `src/token-store.ts` own browser authorization, token exchange/refresh, and local token lifecycle.
- `src/client.ts` is the only Acumatica HTTP boundary. It has no public method for a mutating verb or arbitrary URL.
- `src/audit.ts` records bounded request metadata without query values, record keys, tokens, or response bodies.
- `src/output.ts` is the only export writer and applies no-clobber/private-file rules.
- `src/cli-app.ts` maps commands to those capabilities. It does not dynamically load code from the current directory.

## Deliberate omissions

The public core does not include writes, chain execution, arbitrary request commands, UI browser automation, report polling, extensions, MCP/HTTP servers, public tunnels, dashboards, local ERP caches, tenant Swagger, generated API docs, company mappings, or AI summarization.

Those surfaces can be useful, but each materially broadens credential, egress, code-execution, data-retention, or write risk. They require separate packages and focused security review.

## Distribution

TypeScript compiles to an npm CLI. Release workflows additionally bundle it with esbuild and inject the CommonJS bundle into the exact Node.js 24.18.0 executable using Node SEA and postject. Each platform builds natively, smoke-tests the executable, and publishes a SHA-256 checksum.
