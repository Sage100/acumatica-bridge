# Administrator Setup

Each Acumatica environment is configured differently. An administrator should test these steps in a sandbox before enabling coworkers.

## OAuth application

Register a public/native client for Authorization Code flow with PKCE S256.

- Do not create or distribute a client secret.
- Allow the `api` scope and `offline_access` if refresh tokens are permitted by company policy.
- Register the exact loopback redirect URI `http://127.0.0.1:8794/callback`.
- If a different callback port is required, register that exact URI and supply `--callback-port` during `acu setup`.
- Grant only the Acumatica roles and companies the coworker needs.

## Provisioning values

Provide coworkers through an internal, access-controlled channel:

- Acumatica instance base URL, including any virtual-directory path.
- Company/tenant name.
- Public OAuth client ID.
- Contract endpoint name (normally `Default`).
- Optional fixed endpoint version and branch header.

Do not put company values in this public repository or a public issue.

## Acceptance test

On a clean workstation:

```sh
acu setup --name company --base-url URL --company COMPANY --client-id CLIENT_ID --set-default
acu auth login
acu doctor --json
acu list Customer --top 1 --select CustomerID --json
```

Confirm the user sees only authorized data. Then test one bounded synthetic/non-sensitive CSV export and delete it according to company retention policy.

## Enterprise network notes

Release binaries enable Node's system CA support. Networks using an additional private CA can set `NODE_EXTRA_CA_CERTS` to an IT-managed PEM bundle. Proxy environments can use Node's supported proxy environment settings. Do not disable TLS validation.
