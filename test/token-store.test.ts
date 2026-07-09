import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { TokenStore } from "../src/token-store.js";
import { temporaryRoot, testPaths } from "./helpers.js";

test("TokenStore writes, reports, refreshes, and removes a protected cache", (t) => {
  const root = temporaryRoot(t);
  const store = new TokenStore(testPaths(root), "demo", "profile-binding");
  const saved = store.write(
    {
      access_token: "synthetic-access-value",
      refresh_token: "synthetic-refresh-value",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "api offline_access",
    },
    undefined,
    1_000,
  );
  assert.equal(saved.expiresAtMs, 3_601_000);
  assert.equal(store.read()?.refreshToken, "synthetic-refresh-value");
  assert.deepEqual(store.status(2_000), {
    exists: true,
    valid: true,
    hasRefreshToken: true,
    scope: "api offline_access",
    savedAt: new Date(1_000).toISOString(),
    expiresAt: new Date(3_601_000).toISOString(),
    storage: "private-file",
  });
  if (process.platform !== "win32")
    assert.equal(fs.statSync(store.filePath).mode & 0o777, 0o600);
  assert.equal(store.clear(), true);
  assert.equal(store.clear(), false);
});

test("TokenStore preserves an old refresh token when refresh response rotates only access token", (t) => {
  const store = new TokenStore(
    testPaths(temporaryRoot(t)),
    "demo",
    "profile-binding",
  );
  store.write(
    { access_token: "new-access", expires_in: 60 },
    "old-refresh",
    5_000,
  );
  assert.equal(store.read()?.refreshToken, "old-refresh");
});
