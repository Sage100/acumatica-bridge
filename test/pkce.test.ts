import assert from "node:assert/strict";
import http from "node:http";
import test, { type TestContext } from "node:test";
import {
  buildAuthorizeUrl,
  buildRedirectUri,
  createPkcePair,
  waitForAuthorizationCode,
} from "../src/pkce.js";

test("PKCE values and authorize URL include the required S256 parameters", () => {
  const pkce = createPkcePair();
  assert.ok(pkce.verifier.length >= 43);
  assert.match(pkce.challenge, /^[A-Za-z0-9_-]+$/u);
  const url = new URL(
    buildAuthorizeUrl({
      baseUrl: "https://erp.example.com/AcumaticaERP",
      clientId: "desktop",
      redirectUri: buildRedirectUri(8794),
      scope: "api offline_access",
      state: "synthetic-state",
      challenge: pkce.challenge,
    }),
  );
  assert.equal(url.origin, "https://erp.example.com");
  assert.equal(url.pathname, "/AcumaticaERP/identity/connect/authorize");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("response_type"), "code");
});

test("authorize override cannot move OAuth to another origin", () => {
  assert.throws(
    () =>
      buildAuthorizeUrl({
        baseUrl: "https://erp.example.com",
        authorizeUrl: "https://attacker.example.net/authorize",
        clientId: "desktop",
        redirectUri: buildRedirectUri(8794),
        scope: "api",
        state: "state",
        challenge: "challenge",
      }),
    /configured Acumatica origin/u,
  );
});

test("loopback callback accepts the expected state and never echoes the code", async (t) => {
  const port = await freePort(t);
  const redirectUri = buildRedirectUri(port);
  let callbackBody = "";
  const code = await waitForAuthorizationCode({
    redirectUri,
    expectedState: "expected-state",
    timeoutMs: 5_000,
    onReady: () => {
      void fetch(`${redirectUri}?code=synthetic-code&state=expected-state`)
        .then(async (response) => {
          callbackBody = await response.text();
        })
        .catch(() => undefined);
    },
  });
  assert.equal(code, "synthetic-code");
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(callbackBody, /synthetic-code/u);
});

test("loopback callback ignores a mismatched-state probe and accepts the real callback", async (t) => {
  const port = await freePort(t);
  const redirectUri = buildRedirectUri(port);
  const code = await waitForAuthorizationCode({
    redirectUri,
    expectedState: "expected",
    timeoutMs: 5_000,
    onReady: () => {
      void fetch(`${redirectUri}?code=wrong-code&state=wrong`)
        .then(() => fetch(`${redirectUri}?code=real-code&state=expected`))
        .catch(() => undefined);
    },
  });
  assert.equal(code, "real-code");
});

async function freePort(t: TestContext): Promise<number> {
  const server = http.createServer();
  t.after(() => server.close());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No test port available");
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
