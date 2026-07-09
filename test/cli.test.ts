import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { runCli } from "../src/cli-app.js";
import { ConfigStore } from "../src/config.js";
import { CaptureStream, temporaryRoot, testPaths } from "./helpers.js";

test("noninteractive setup creates a per-user profile with no secret fields", async (t) => {
  const store = new ConfigStore(testPaths(temporaryRoot(t)));
  const output = new CaptureStream();
  const error = new CaptureStream();
  const exitCode = await runCli(
    [
      "setup",
      "--name",
      "demo",
      "--base-url",
      "https://erp.example.com/AcumaticaERP",
      "--company",
      "Demo",
      "--client-id",
      "desktop",
    ],
    { store, output, error, input: Readable.from([]), env: {} },
  );
  assert.equal(exitCode, 0, error.text());
  assert.equal(store.select().name, "demo");
  assert.doesNotMatch(JSON.stringify(store.load()), /password|token|secret/iu);
  assert.match(output.text(), /auth login/u);
});

test("profiles list supports JSON output", async (t) => {
  const store = new ConfigStore(testPaths(temporaryRoot(t)));
  store.upsert("demo", {
    baseUrl: "https://erp.example.com/AcumaticaERP",
    company: "Demo",
    clientId: "desktop",
  });
  const output = new CaptureStream();
  const exitCode = await runCli(["--json", "profiles", "list"], {
    store,
    output,
    error: new CaptureStream(),
    input: Readable.from([]),
    env: {},
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(JSON.parse(output.text()), [
    { name: "demo", default: true },
  ]);
});

test("CLI list performs only configured same-origin GETs", async (t) => {
  const store = new ConfigStore(testPaths(temporaryRoot(t)));
  store.upsert("demo", {
    baseUrl: "https://erp.example.com/AcumaticaERP",
    company: "Demo",
    clientId: "desktop",
    endpointVersion: "24.200.001",
  });
  const seen: Array<{ method: string | undefined; url: URL }> = [];
  const output = new CaptureStream();
  const exitCode = await runCli(["--json", "list", "Customer", "--top", "1"], {
    store,
    output,
    error: new CaptureStream(),
    input: Readable.from([]),
    env: { ACU_ACCESS_TOKEN: "test-token" },
    fetchFn: async (input, init) => {
      seen.push({ method: init?.method, url: new URL(String(input)) });
      return new Response(
        JSON.stringify([{ CustomerID: { value: "DEMO001" } }]),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    },
  });
  assert.equal(exitCode, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.url.origin, "https://erp.example.com");
  assert.deepEqual(JSON.parse(output.text()), [
    { CustomerID: { value: "DEMO001" } },
  ]);
});

test("invalid setup exits with config code and writes no profile", async (t) => {
  const store = new ConfigStore(testPaths(temporaryRoot(t)));
  const error = new CaptureStream();
  const exitCode = await runCli(
    [
      "setup",
      "--base-url",
      "http://erp.example.com",
      "--company",
      "Demo",
      "--client-id",
      "desktop",
    ],
    {
      store,
      output: new CaptureStream(),
      error,
      input: Readable.from([]),
      env: {},
    },
  );
  assert.equal(exitCode, 2);
  assert.match(error.text(), /must use HTTPS/u);
  assert.equal(Object.keys(store.load().profiles).length, 0);
});

test("blank query options fail instead of widening the read", async (t) => {
  const store = new ConfigStore(testPaths(temporaryRoot(t)));
  store.upsert("demo", {
    baseUrl: "https://erp.example.com/AcumaticaERP",
    company: "Demo",
    clientId: "desktop",
    endpointVersion: "24.200.001",
  });
  let requests = 0;
  const error = new CaptureStream();
  const exitCode = await runCli(["list", "Customer", "--filter", "   "], {
    store,
    output: new CaptureStream(),
    error,
    input: Readable.from([]),
    env: { ACU_ACCESS_TOKEN: "token" },
    fetchFn: async () => {
      requests += 1;
      return new Response("[]", { status: 200 });
    },
  });
  assert.equal(exitCode, 2);
  assert.equal(requests, 0);
  assert.match(error.text(), /filter must not be blank/u);
});

test("existing export output fails before any Acumatica request", async (t) => {
  const root = temporaryRoot(t);
  const store = new ConfigStore(testPaths(root));
  store.upsert("demo", {
    baseUrl: "https://erp.example.com/AcumaticaERP",
    company: "Demo",
    clientId: "desktop",
    endpointVersion: "24.200.001",
  });
  const outputPath = `${root}/already.ndjson`;
  await import("node:fs").then((module) =>
    module.writeFileSync(outputPath, "existing"),
  );
  let requests = 0;
  const exitCode = await runCli(["export", "Customer", "--out", outputPath], {
    store,
    output: new CaptureStream(),
    error: new CaptureStream(),
    input: Readable.from([]),
    env: { ACU_ACCESS_TOKEN: "token" },
    fetchFn: async () => {
      requests += 1;
      return new Response("[]", { status: 200 });
    },
  });
  assert.equal(exitCode, 2);
  assert.equal(requests, 0);
});
