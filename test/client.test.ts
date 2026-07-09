import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { AuditLogger } from "../src/audit.js";
import { OAuthService } from "../src/auth.js";
import { AcumaticaClient } from "../src/client.js";
import { normalizeProfile } from "../src/config.js";
import { AuthError, NetworkError } from "../src/errors.js";
import { temporaryRoot, testPaths } from "./helpers.js";

const profile = normalizeProfile({
  baseUrl: "https://erp.example.com/AcumaticaERP",
  company: "Demo Company",
  clientId: "desktop",
  branch: "HQ",
});

test("client discovers the latest endpoint and scopes bearer auth to configured reads", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const seen: Array<{
    url: URL;
    authorization: string | null;
    branch: string | null;
  }> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    seen.push({
      url,
      authorization: headers.get("authorization"),
      branch: headers.get("px-cbapibranch"),
    });
    if (url.pathname.endsWith("/entity")) {
      return jsonResponse({
        endpoint: [
          { name: "Default", version: "23.200.001" },
          { name: "Default", version: "24.200.001" },
        ],
      });
    }
    return jsonResponse([
      { CustomerID: { value: "DEMO001" }, CustomerName: { value: "Example" } },
    ]);
  };
  const oauth = new OAuthService("demo", profile, paths, {
    fetchFn,
    env: { ACU_ACCESS_TOKEN: "test-bearer-token" },
  });
  const client = new AcumaticaClient("demo", profile, oauth, {
    fetchFn,
    sleep: async () => undefined,
  });
  const rows = await client.list("Customer", {
    top: 10,
    filter: "Status eq 'Active'",
  });
  assert.equal(rows.length, 1);
  assert.equal(
    seen[1]?.url.pathname,
    "/AcumaticaERP/entity/Default/24.200.001/Customer",
  );
  assert.equal(seen[1]?.url.searchParams.get("company"), "Demo Company");
  assert.equal(seen[1]?.url.searchParams.get("$top"), "10");
  assert.equal(seen[1]?.authorization, "Bearer test-bearer-token");
  assert.equal(seen[1]?.branch, "HQ");
});

test("bounded export paginates with skip and stops at a short page", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const skips: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/entity")) {
      return jsonResponse({
        endpoint: [{ name: "Default", version: "24.200.001" }],
      });
    }
    const skip = url.searchParams.get("$skip") ?? "0";
    skips.push(skip);
    return jsonResponse(
      skip === "0" ? [{ id: 1 }, { id: 2 }] : skip === "2" ? [{ id: 3 }] : [],
    );
  };
  const oauth = new OAuthService("demo", profile, paths, {
    fetchFn,
    env: { ACU_ACCESS_TOKEN: "token" },
  });
  const client = new AcumaticaClient("demo", profile, oauth, {
    fetchFn,
    sleep: async () => undefined,
  });
  const records = await client.export("Customer", {
    pageSize: 2,
    maxRecords: 10,
  });
  assert.deepEqual(records, [{ id: 1 }, { id: 2 }, { id: 3 }]);
  assert.deepEqual(skips, ["0", "2", "3"]);
});

test("export detects a server that ignores pagination", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/entity")) {
      return jsonResponse({
        endpoint: [{ name: "Default", version: "24.200.001" }],
      });
    }
    return jsonResponse([{ id: 1 }, { id: 2 }]);
  };
  const oauth = new OAuthService("demo", profile, paths, {
    fetchFn,
    env: { ACU_ACCESS_TOKEN: "token" },
  });
  const client = new AcumaticaClient("demo", profile, oauth, {
    fetchFn,
    sleep: async () => undefined,
  });
  await assert.rejects(
    client.export("Customer", { pageSize: 2, maxRecords: 10 }),
    /repeated an export page/u,
  );
});

test("GET retries transient responses without retrying authorization failures", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  let attempts = 0;
  const fetchFn: typeof fetch = async () => {
    attempts += 1;
    return attempts === 1
      ? new Response(null, { status: 503 })
      : jsonResponse({ endpoint: [] });
  };
  const oauth = new OAuthService("demo", profile, paths, {
    fetchFn,
    env: { ACU_ACCESS_TOKEN: "token" },
  });
  const client = new AcumaticaClient("demo", profile, oauth, {
    fetchFn,
    sleep: async () => undefined,
  });
  assert.deepEqual(await client.discoverEndpoints(), []);
  assert.equal(attempts, 2);

  const deniedFetch: typeof fetch = async () =>
    new Response("private server detail", {
      status: 401,
      headers: { "content-type": "text/plain" },
    });
  const deniedOauth = new OAuthService("demo", profile, paths, {
    fetchFn: deniedFetch,
    env: { ACU_ACCESS_TOKEN: "token" },
  });
  const deniedClient = new AcumaticaClient("demo", profile, deniedOauth, {
    fetchFn: deniedFetch,
    sleep: async () => undefined,
  });
  await assert.rejects(
    deniedClient.discoverEndpoints(),
    (error: unknown) =>
      error instanceof AuthError &&
      !/private server detail/u.test(error.message),
  );
});

test("client validates query bounds and entity paths before making a request", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(String(input));
    return jsonResponse(
      url.pathname.endsWith("/entity")
        ? { endpoint: [{ name: "Default", version: "24.200.001" }] }
        : [],
    );
  };
  const oauth = new OAuthService("demo", profile, paths, {
    fetchFn,
    env: { ACU_ACCESS_TOKEN: "token" },
  });
  const client = new AcumaticaClient("demo", profile, oauth, { fetchFn });
  await assert.rejects(client.list("../Customer"), NetworkError);
  await assert.rejects(client.list("Customer", { top: 1001 }), /--top/u);
  await assert.rejects(
    client.get("Customer", "\nunsafe"),
    /key is missing or invalid/u,
  );
});

test("audit metadata redacts record keys and query values", async (t) => {
  const paths = testPaths(temporaryRoot(t));
  const fetchFn: typeof fetch = async () =>
    jsonResponse({ CustomerID: { value: "PRIVATE-ID" } });
  const oauth = new OAuthService(
    "demo",
    { ...profile, endpointVersion: "24.200.001" },
    paths,
    {
      fetchFn,
      env: { ACU_ACCESS_TOKEN: "token" },
    },
  );
  const audit = new AuditLogger(paths);
  const client = new AcumaticaClient(
    "demo",
    { ...profile, endpointVersion: "24.200.001" },
    oauth,
    {
      fetchFn,
      audit,
    },
  );
  await client.get("Customer", "PRIVATE-ID");
  const event = JSON.parse(fs.readFileSync(audit.filePath, "utf8")) as {
    path: string;
    queryKeys: string[];
  };
  assert.equal(event.path, "/entity/Default/24.200.001/Customer/:key");
  assert.doesNotMatch(JSON.stringify(event), /PRIVATE-ID/u);
  assert.deepEqual(event.queryKeys, ["company"]);
});

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}
