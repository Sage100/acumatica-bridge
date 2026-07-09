import assert from "node:assert/strict";
import test from "node:test";
import { browserCommand, OAuthService } from "../src/auth.js";
import { normalizeProfile } from "../src/config.js";
import { AuthError } from "../src/errors.js";
import { temporaryRoot, testPaths } from "./helpers.js";

const profile = normalizeProfile({
  baseUrl: "https://erp.example.com/AcumaticaERP",
  company: "Demo",
  clientId: "desktop",
});

test("ACU_ACCESS_TOKEN supplies an ephemeral automation override", async (t) => {
  const oauth = new OAuthService("demo", profile, testPaths(temporaryRoot(t)), {
    env: { ACU_ACCESS_TOKEN: "environment-token" },
  });
  assert.equal(await oauth.getAccessToken(), "environment-token");
  assert.equal(oauth.status().environmentOverride, true);
  assert.equal(oauth.status().storage, "environment");
});

test("expired OAuth token refreshes and persists rotated credentials", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  let requestBody = "";
  const oauth = new OAuthService("demo", profile, paths, {
    env: {},
    fetchFn: async (input, init) => {
      assert.equal(
        new URL(String(input)).toString(),
        "https://erp.example.com/AcumaticaERP/identity/connect/token",
      );
      requestBody = String(init?.body);
      return new Response(
        JSON.stringify({
          access_token: "refreshed-access",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "api offline_access",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  oauth.tokenStore.write(
    {
      access_token: "expired-access",
      refresh_token: "stable-refresh",
      expires_in: 1,
    },
    undefined,
    1_000,
  );
  assert.equal(await oauth.getAccessToken(100_000), "refreshed-access");
  assert.match(requestBody, /grant_type=refresh_token/u);
  assert.match(requestBody, /refresh_token=stable-refresh/u);
  assert.equal(oauth.tokenStore.read()?.refreshToken, "stable-refresh");
});

test("token errors do not echo identity-provider response bodies", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const oauth = new OAuthService("demo", profile, paths, {
    env: {},
    fetchFn: async () =>
      new Response("sensitive identity provider diagnostics", {
        status: 401,
        headers: { "content-type": "text/plain" },
      }),
  });
  oauth.tokenStore.write(
    {
      access_token: "expired-access",
      refresh_token: "refresh-value",
      expires_in: 1,
    },
    undefined,
    1_000,
  );
  await assert.rejects(
    oauth.getAccessToken(100_000),
    (error: unknown) =>
      error instanceof AuthError &&
      /HTTP 401/u.test(error.message) &&
      !/sensitive identity provider/u.test(error.message),
  );
});

test("cached tokens are cryptographically bound to the profile destination", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const first = new OAuthService("demo", profile, paths, { env: {} });
  first.tokenStore.write(
    { access_token: "first-profile-token", expires_in: 3600 },
    undefined,
    Date.now(),
  );
  const movedProfile = normalizeProfile({
    ...profile,
    baseUrl: "https://other.example.com/AcumaticaERP",
  });
  const moved = new OAuthService("demo", movedProfile, paths, { env: {} });
  await assert.rejects(
    moved.getAccessToken(),
    /does not belong to the current profile settings/u,
  );
});

test("Windows browser launch avoids cmd.exe parsing of OAuth ampersands", () => {
  const url = "https://erp.example.com/authorize?client_id=demo&scope=api";
  const command = browserCommand(url, "win32");
  assert.equal(command.executable, "rundll32.exe");
  assert.deepEqual(command.args, ["url.dll,FileProtocolHandler", url]);
});
