import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  ConfigStore,
  normalizeProfile,
  resolveAppPaths,
  validateProfileName,
} from "../src/config.js";
import { ConfigError } from "../src/errors.js";
import { temporaryRoot, testPaths } from "./helpers.js";

const validProfile = {
  baseUrl: "https://erp.example.com/AcumaticaERP",
  company: "Demo Company",
  clientId: "desktop-cli",
};

test("resolveAppPaths follows platform application-data conventions", () => {
  assert.equal(
    resolveAppPaths({ platform: "darwin", home: "/Users/demo", env: {} })
      .configFile,
    "/Users/demo/Library/Application Support/Acumatica Bridge/config.json",
  );
  assert.equal(
    resolveAppPaths({ platform: "linux", home: "/home/demo", env: {} })
      .configFile,
    "/home/demo/.config/acumatica-bridge/config.json",
  );
  assert.equal(
    resolveAppPaths({
      platform: "win32",
      home: "C:\\Users\\demo",
      env: { LOCALAPPDATA: "C:\\Local" },
    }).configFile,
    path.join("C:\\Local", "Acumatica Bridge", "config.json"),
  );
});

test("ACU_CONFIG_DIR overrides the default application-data directory", () => {
  const paths = resolveAppPaths({
    env: { ACU_CONFIG_DIR: "/tmp/custom-acu" },
    home: "/unused",
    platform: "linux",
  });
  assert.equal(paths.root, "/tmp/custom-acu");
  assert.equal(
    paths.tokenFile("demo"),
    "/tmp/custom-acu/profiles/demo/token.json",
  );
});

test("profile validation enforces secure same-origin configuration", () => {
  assert.throws(
    () =>
      normalizeProfile({ ...validProfile, baseUrl: "http://erp.example.com" }),
    ConfigError,
  );
  const credentialUrl = new URL("https://erp.example.com");
  credentialUrl.username = "example-user";
  credentialUrl.password = "example-password";
  assert.throws(
    () =>
      normalizeProfile({ ...validProfile, baseUrl: credentialUrl.toString() }),
    ConfigError,
  );
  assert.throws(
    () =>
      normalizeProfile({
        ...validProfile,
        tokenUrl: "https://login.example.net/token",
      }),
    /same origin/u,
  );
  assert.doesNotThrow(() =>
    normalizeProfile({ ...validProfile, baseUrl: "http://127.0.0.1:8080/erp" }),
  );
  assert.doesNotThrow(() =>
    normalizeProfile({ ...validProfile, baseUrl: "http://[::1]:8080/erp" }),
  );
  assert.equal(validateProfileName("demo_1-live"), "demo_1-live");
  assert.throws(() => validateProfileName("../escape"), ConfigError);
});

test("ConfigStore round-trips profiles with private permissions", (t) => {
  const root = temporaryRoot(t);
  const store = new ConfigStore(testPaths(root));
  const document = store.upsert("demo", validProfile, true);
  assert.equal(document.defaultProfile, "demo");
  assert.deepEqual(store.select(), {
    name: "demo",
    profile: {
      ...validProfile,
      endpointName: "Default",
      scope: "api offline_access",
      callbackPort: 8794,
      timeoutMs: 30_000,
    },
  });
  const raw = fs.readFileSync(store.paths.configFile, "utf8");
  assert.doesNotMatch(raw, /password|accessToken|refreshToken/iu);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(store.paths.configFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(root).mode & 0o777, 0o700);
  }
});

test("ConfigStore refuses corrupt documents and symlink replacement", (t) => {
  const root = temporaryRoot(t);
  const store = new ConfigStore(testPaths(root));
  fs.writeFileSync(store.paths.configFile, "not-json");
  assert.throws(() => store.load(), /Unable to read configuration/u);

  if (process.platform !== "win32") {
    fs.rmSync(store.paths.configFile);
    const target = path.join(root, "target.json");
    fs.writeFileSync(target, '{"version":1,"profiles":{}}');
    fs.symlinkSync(target, store.paths.configFile);
    assert.throws(() => store.upsert("demo", validProfile), /symbolic link/u);
  }
});

test("ConfigStore default selection and removal are deterministic", (t) => {
  const root = temporaryRoot(t);
  const store = new ConfigStore(testPaths(root));
  store.upsert("zeta", validProfile);
  store.upsert("alpha", { ...validProfile, company: "Second" });
  store.use("zeta");
  assert.equal(store.select().name, "zeta");
  assert.equal(store.select("alpha").profile.company, "Second");
  const document = store.remove("zeta");
  assert.equal(document.defaultProfile, "alpha");
  store.remove("alpha");
  assert.throws(() => store.select(), /No profile is configured/u);
});

test("prototype property names are treated only as explicit profile keys", (t) => {
  const store = new ConfigStore(testPaths(temporaryRoot(t)));
  assert.throws(() => store.select("toString", {}), /Unknown profile/u);
  assert.throws(() => store.use("constructor"), /Unknown profile/u);
  store.upsert("toString", validProfile);
  assert.equal(store.select("toString", {}).profile.company, "Demo Company");
});

test("corrupt optional types and unknown secret-like fields are rejected", (t) => {
  const root = temporaryRoot(t);
  const store = new ConfigStore(testPaths(root));
  fs.writeFileSync(
    store.paths.configFile,
    JSON.stringify({
      version: 1,
      profiles: {
        demo: { ...validProfile, endpointVersion: 24 },
      },
    }),
  );
  assert.throws(() => store.load(), /endpointVersion.*string/u);
  fs.writeFileSync(
    store.paths.configFile,
    JSON.stringify({
      version: 1,
      profiles: {
        demo: { ...validProfile, password: "not-allowed" },
      },
    }),
  );
  assert.throws(() => store.load(), /unsupported field.*password/u);
});
