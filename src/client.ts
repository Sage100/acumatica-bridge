import { randomUUID } from "node:crypto";
import { setTimeout as sleepDefault } from "node:timers/promises";
import type { ProfileConfig } from "./config.js";
import type { OAuthService } from "./auth.js";
import type { AuditLogger } from "./audit.js";
import { AuthError, NetworkError } from "./errors.js";
import { VERSION } from "./version.js";

export interface EndpointInfo {
  name: string;
  version: string;
}

export interface ListQuery {
  top?: number;
  skip?: number;
  filter?: string;
  expand?: string;
  select?: string;
  orderby?: string;
}

export interface ExportOptions extends Omit<ListQuery, "top" | "skip"> {
  pageSize?: number;
  maxRecords?: number;
  onBatch?: (records: Record<string, unknown>[]) => void | Promise<void>;
}

interface ClientOptions {
  fetchFn?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<unknown>;
  audit?: AuditLogger;
  retryMax?: number;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const MAX_EXPORT_BYTES = 100 * 1024 * 1024;
const ENTITY_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;

export class AcumaticaClient {
  private readonly profileName: string;
  private readonly profile: ProfileConfig;
  private readonly oauth: OAuthService;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<unknown>;
  private readonly audit: AuditLogger | undefined;
  private readonly retryMax: number;
  private endpointVersion?: string;

  constructor(
    profileName: string,
    profile: ProfileConfig,
    oauth: OAuthService,
    options: ClientOptions = {},
  ) {
    this.profileName = profileName;
    this.profile = profile;
    this.oauth = oauth;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleep =
      options.sleep ?? ((milliseconds) => sleepDefault(milliseconds));
    this.audit = options.audit;
    this.retryMax = options.retryMax ?? 2;
  }

  async discoverEndpoints(): Promise<EndpointInfo[]> {
    const payload = await this.requestJson("entity", {}, false);
    const source = isRecord(payload)
      ? (payload.endpoint ?? payload.endpoints)
      : undefined;
    if (!Array.isArray(source)) {
      throw new NetworkError(
        "Endpoint discovery returned an unexpected response shape.",
      );
    }
    const endpoints = source.flatMap((item): EndpointInfo[] => {
      if (
        !isRecord(item) ||
        typeof item.name !== "string" ||
        typeof item.version !== "string"
      )
        return [];
      return [{ name: item.name, version: item.version }];
    });
    return endpoints.sort((left, right) =>
      left.name === right.name
        ? compareVersions(right.version, left.version)
        : left.name.localeCompare(right.name),
    );
  }

  async resolveEndpointVersion(): Promise<string> {
    if (this.endpointVersion) return this.endpointVersion;
    if (this.profile.endpointVersion) {
      this.endpointVersion = this.profile.endpointVersion;
      return this.endpointVersion;
    }
    const endpoints = await this.discoverEndpoints();
    const versions = endpoints
      .filter((endpoint) => endpoint.name === this.profile.endpointName)
      .map((endpoint) => endpoint.version)
      .sort((left, right) => compareVersions(right, left));
    const version = versions[0];
    if (!version) {
      throw new NetworkError(
        `No '${this.profile.endpointName}' endpoint is visible to this account.`,
      );
    }
    this.endpointVersion = version;
    return version;
  }

  async endpointSummary(): Promise<{
    name: string;
    version: string;
    url: string;
  }> {
    const version = await this.resolveEndpointVersion();
    return {
      name: this.profile.endpointName,
      version,
      url: this.endpointBase(version).toString().replace(/\/$/u, ""),
    };
  }

  async list(
    entity: string,
    query: ListQuery = {},
  ): Promise<Record<string, unknown>[]> {
    const safeEntity = validateEntity(entity);
    const version = await this.resolveEndpointVersion();
    const payload = await this.requestJson(
      `${this.endpointPath(version)}/${encodeURIComponent(safeEntity)}`,
      buildListParams(query),
      true,
    );
    return normalizeRecordList(payload);
  }

  async get(entity: string, key: string): Promise<unknown> {
    const safeEntity = validateEntity(entity);
    const safeKey = key.trim();
    if (!safeKey || safeKey.length > 500 || /[\r\n\0]/u.test(key)) {
      throw new NetworkError("Entity key is missing or invalid.");
    }
    const version = await this.resolveEndpointVersion();
    return await this.requestJson(
      `${this.endpointPath(version)}/${encodeURIComponent(safeEntity)}/${encodeURIComponent(safeKey)}`,
      { company: this.profile.company },
      true,
    );
  }

  async export(
    entity: string,
    options: ExportOptions = {},
  ): Promise<Record<string, unknown>[]> {
    const pageSize = options.pageSize ?? 200;
    const maxRecords = options.maxRecords ?? 10_000;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1_000) {
      throw new NetworkError("Page size must be between 1 and 1000.");
    }
    if (
      !Number.isInteger(maxRecords) ||
      maxRecords < 1 ||
      maxRecords > 100_000
    ) {
      throw new NetworkError("Maximum records must be between 1 and 100000.");
    }

    const records: Record<string, unknown>[] = [];
    let acceptedBytes = 0;
    let skip = 0;
    let previousFingerprint: string | undefined;
    while (records.length < maxRecords) {
      const top = Math.min(pageSize, maxRecords - records.length);
      const batch = await this.list(entity, {
        ...(options.filter ? { filter: options.filter } : {}),
        ...(options.expand ? { expand: options.expand } : {}),
        ...(options.select ? { select: options.select } : {}),
        ...(options.orderby ? { orderby: options.orderby } : {}),
        top,
        skip,
      });
      if (batch.length === 0) break;
      const fingerprint = JSON.stringify(batch);
      if (skip > 0 && fingerprint === previousFingerprint) {
        throw new NetworkError(
          "The server repeated an export page; export stopped to avoid an infinite loop.",
        );
      }
      previousFingerprint = fingerprint;
      const accepted = batch.slice(0, maxRecords - records.length);
      acceptedBytes += Buffer.byteLength(JSON.stringify(accepted));
      if (acceptedBytes > MAX_EXPORT_BYTES) {
        throw new NetworkError(
          "Export exceeded the 100 MB in-memory safety limit. Narrow the query or lower --max-records.",
        );
      }
      records.push(...accepted);
      await options.onBatch?.(accepted);
      skip += batch.length;
    }
    return records;
  }

  private endpointPath(version: string): string {
    return `entity/${encodeURIComponent(this.profile.endpointName)}/${encodeURIComponent(version)}`;
  }

  private endpointBase(version: string): URL {
    return new URL(
      `${this.endpointPath(version)}/`,
      ensureTrailingSlash(this.profile.baseUrl),
    );
  }

  private async requestJson(
    relativePath: string,
    query: Record<string, string | number | undefined>,
    includeCompany: boolean,
  ): Promise<unknown> {
    if (
      /^https?:/iu.test(relativePath) ||
      relativePath.includes("..") ||
      /[\r\n\0]/u.test(relativePath)
    ) {
      throw new NetworkError(
        "Absolute or unsafe request paths are not allowed.",
      );
    }
    const url = new URL(
      relativePath.replace(/^\/+/, ""),
      ensureTrailingSlash(this.profile.baseUrl),
    );
    if (url.origin !== new URL(this.profile.baseUrl).origin) {
      throw new NetworkError(
        "Request origin did not match the configured Acumatica origin.",
      );
    }
    if (includeCompany) url.searchParams.set("company", this.profile.company);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const requestId = randomUUID();
    const startedAt = Date.now();
    const auditPath = redactAuditPath(relativePath);
    const token = await this.oauth.getAccessToken();
    let lastError: unknown;
    const maxAttempts = Math.max(1, this.retryMax + 1);

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        this.profile.timeoutMs,
      );
      timeout.unref();
      try {
        const headers = new Headers({
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": `acumatica-bridge/${VERSION}`,
          "X-Request-ID": requestId,
        });
        if (this.profile.branch)
          headers.set("PX-CbApiBranch", this.profile.branch);
        const response = await this.fetchFn(url, {
          method: "GET",
          headers,
          redirect: "error",
          signal: controller.signal,
        });
        if (response.ok) {
          const result = await readJsonResponse(response);
          this.writeAudit(
            url,
            auditPath,
            requestId,
            response.status,
            true,
            startedAt,
            attempt,
          );
          return result;
        }
        if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts) {
          const delayMs = retryDelay(
            response.headers.get("retry-after"),
            attempt,
          );
          await response.body?.cancel();
          await this.sleep(delayMs);
          continue;
        }
        await response.body?.cancel();
        this.writeAudit(
          url,
          auditPath,
          requestId,
          response.status,
          false,
          startedAt,
          attempt,
          `HTTP_${response.status}`,
        );
        if (response.status === 401)
          throw new AuthError(
            "Authentication was rejected (HTTP 401). Run 'acu auth login'.",
          );
        if (response.status === 403)
          throw new AuthError(
            "This account is not permitted to read the requested resource (HTTP 403). ",
          );
        if (response.status === 404)
          throw new NetworkError(
            "The requested Acumatica resource was not found (HTTP 404).",
          );
        throw new NetworkError(
          `Acumatica request failed with HTTP ${response.status}.`,
        );
      } catch (error) {
        if (error instanceof AuthError || error instanceof NetworkError)
          throw error;
        lastError = error;
        if (attempt < maxAttempts) {
          await this.sleep(retryDelay(null, attempt));
          continue;
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    this.writeAudit(
      url,
      auditPath,
      requestId,
      undefined,
      false,
      startedAt,
      maxAttempts,
      "NETWORK_ERROR",
    );
    throw new NetworkError(
      "Acumatica request failed before a valid response was received.",
      { cause: lastError },
    );
  }

  private writeAudit(
    url: URL,
    auditPath: string,
    requestId: string,
    status: number | undefined,
    ok: boolean,
    startedAt: number,
    attempts: number,
    errorCode?: string,
  ): void {
    this.audit?.write({
      timestamp: new Date().toISOString(),
      requestId,
      profile: this.profileName,
      method: "GET",
      origin: url.origin,
      path: auditPath,
      queryKeys: [...url.searchParams.keys()].sort(),
      ...(status === undefined ? {} : { status }),
      ok,
      durationMs: Date.now() - startedAt,
      attempts,
      ...(errorCode ? { errorCode } : {}),
    });
  }
}

function buildListParams(
  query: ListQuery,
): Record<string, string | number | undefined> {
  const result: Record<string, string | number | undefined> = {
    company: undefined,
  };
  if (query.top !== undefined) {
    if (!Number.isInteger(query.top) || query.top < 1 || query.top > 1_000) {
      throw new NetworkError("--top must be between 1 and 1000.");
    }
    result["$top"] = query.top;
  }
  if (query.skip !== undefined) {
    if (
      !Number.isInteger(query.skip) ||
      query.skip < 0 ||
      query.skip > 100_000_000
    ) {
      throw new NetworkError("--skip must be between 0 and 100000000.");
    }
    result["$skip"] = query.skip;
  }
  if (query.filter) result["$filter"] = boundedQuery(query.filter, "$filter");
  if (query.expand) result["$expand"] = boundedQuery(query.expand, "$expand");
  if (query.select) result["$select"] = boundedQuery(query.select, "$select");
  if (query.orderby)
    result["$orderby"] = boundedQuery(query.orderby, "$orderby");
  return result;
}

function boundedQuery(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4_000 || /[\r\n\0]/u.test(trimmed)) {
    throw new NetworkError(`${label} is missing or too long.`);
  }
  return trimmed;
}

function validateEntity(entity: string): string {
  const value = entity.trim();
  if (!ENTITY_PATTERN.test(value)) {
    throw new NetworkError("Entity name contains unsupported characters.");
  }
  return value;
}

function normalizeRecordList(value: unknown): Record<string, unknown>[] {
  const source = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.value)
      ? value.value
      : undefined;
  if (!source) {
    throw new NetworkError("Entity list response had an unexpected shape.");
  }
  return source.map((item) => (isRecord(item) ? item : { value: item }));
}

async function readJsonResponse(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const lengthHeader = Number(response.headers.get("content-length"));
  if (Number.isFinite(lengthHeader) && lengthHeader > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new NetworkError("Response exceeded the 25 MB safety limit.");
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new NetworkError("Response exceeded the 25 MB safety limit.");
    }
    chunks.push(value);
  }
  if (total === 0) return null;
  const text = Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
  ).toString("utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new NetworkError("Acumatica returned a non-JSON response.", {
      cause: error,
    });
  }
}

function retryDelay(retryAfter: string | null, attempt: number): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0)
      return Math.min(seconds * 1000, 5_000);
  }
  return Math.min(250 * 2 ** Math.max(0, attempt - 1), 2_000);
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map((part) => Number(part));
  const rightParts = right.split(".").map((part) => Number(part));
  for (
    let index = 0;
    index < Math.max(leftParts.length, rightParts.length);
    index += 1
  ) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return left.localeCompare(right);
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function redactAuditPath(relativePath: string): string {
  const segments = relativePath.replace(/^\/+|\/+$/gu, "").split("/");
  if (segments[0] === "entity" && segments.length > 4) {
    return `/${segments.slice(0, 4).join("/")}/:key`;
  }
  return `/${segments.join("/")}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
