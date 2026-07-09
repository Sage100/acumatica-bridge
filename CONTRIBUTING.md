# Contributing

Contributions are welcome when they preserve the public core's read-only, tenant-neutral security boundary.

## Development

Use Node.js 24.18.0, then run:

```sh
npm ci
npm run check
npm run bundle
```

Tests must use synthetic data and mocked/loopback HTTP. CI and ordinary tests must never contact an Acumatica tenant.

## Pull requests

- Keep changes focused and add regression tests.
- Do not commit credentials, tokens, internal hostnames, customer/vendor data, generated tenant Swagger, exports, reports, or personal absolute paths.
- Update README/help when command behavior changes.
- Explain security and data-handling implications.
- By submitting a contribution, you agree that it is licensed under Apache-2.0.

Write operations, arbitrary external requests, current-directory code loading, public server/tunnel modes, or third-party AI data transfer require a separate design and security review; they are not normal feature additions to the core.
