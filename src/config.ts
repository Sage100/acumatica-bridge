import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ConfigError } from "./errors.js";

export const CONFIG_VERSION = 1;

export interface ProfileConfig {
  baseUrl: string;
  company: string;
  clientId: string;
  endpointName: string;
  endpointVersion?: string;
  branch?: string;
  scope: string;
  callbackPort: number;
  authorizeUrl?: string;
  tokenUrl?: string;
  timeoutMs: number;
}

export interface ConfigDocument {
  version: typeof CONFIG_VERSION;
  defaultProfile?: string;
  profiles: Record<string, ProfileConfig>;
}

export interface AppPaths {
  root: string;
  configFile: string;
  tokenFile(profileName: string): string;
}

export interface ResolvePathOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
}

export interface ProfileInput {
  baseUrl: string;
  company: string;
  clientId: string;
  endpointName?: string;
  endpointVersion?: string;
  branch?: string;
  scope?: string;
  callbackPort?: number;
  authorizeUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
}

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ENDPOINT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export function resolveAppPaths(options: ResolvePathOptions = {}): AppPaths {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let root: string;

  if (env.ACU_CONFIG_DIR?.trim()) {
    root = pathApi.resolve(env.ACU_CONFIG_DIR.trim());
  } else if (platform === "darwin") {
    root = pathApi.join(
      home,
      "Library",
      "Application Support",
      "Acumatica Bridge",
    );
  } else if (platform === "win32") {
    root = pathApi.join(
      env.LOCALAPPDATA?.trim() || pathApi.join(home, "AppData", "Local"),
      "Acumatica Bridge",
    );
  } else {
    root = pathApi.join(
      env.XDG_CONFIG_HOME?.trim() || pathApi.join(home, ".config"),
      "acumatica-bridge",
    );
  }

  return {
    root,
    configFile: pathApi.join(root, "config.json"),
    tokenFile(profileName: string): string {
      return pathApi.join(
        root,
        "profiles",
        validateProfileName(profileName),
        "token.json",
      );
    },
  };
}

export function validateProfileName(name: string): string {
  const value = name.trim();
  if (!PROFILE_NAME_PATTERN.test(value)) {
    throw new ConfigError(
      "Profile names must be 1-64 characters and use only letters, numbers, underscores, or hyphens.",
    );
  }
  return value;
}

export function normalizeProfile(input: ProfileInput): ProfileConfig {
  const baseUrl = normalizeSecureUrl(input.baseUrl, "Base URL");
  const company = requireText(input.company, "Company", 200);
  const clientId = requireText(input.clientId, "OAuth client ID", 200);
  const endpointName = input.endpointName?.trim() || "Default";
  if (!ENDPOINT_NAME_PATTERN.test(endpointName)) {
    throw new ConfigError("Endpoint name contains unsupported characters.");
  }

  const endpointVersion = optionalText(
    input.endpointVersion,
    "Endpoint version",
    100,
  );
  const branch = optionalText(input.branch, "Branch", 200);
  const scope = input.scope?.trim() || "api offline_access";
  if (!scope || /[\r\n\0]/u.test(scope)) {
    throw new ConfigError("OAuth scope is invalid.");
  }

  const callbackPort = input.callbackPort ?? 8794;
  if (
    !Number.isInteger(callbackPort) ||
    callbackPort < 1024 ||
    callbackPort > 65535
  ) {
    throw new ConfigError(
      "OAuth callback port must be an integer between 1024 and 65535.",
    );
  }

  const timeoutMs = input.timeoutMs ?? 30_000;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1_000 ||
    timeoutMs > 300_000
  ) {
    throw new ConfigError(
      "HTTP timeout must be between 1000 and 300000 milliseconds.",
    );
  }

  const authorizeUrl = input.authorizeUrl
    ? normalizeOAuthUrl(input.authorizeUrl, baseUrl, "OAuth authorize URL")
    : undefined;
  const tokenUrl = input.tokenUrl
    ? normalizeOAuthUrl(input.tokenUrl, baseUrl, "OAuth token URL")
    : undefined;

  return {
    baseUrl,
    company,
    clientId,
    endpointName,
    ...(endpointVersion ? { endpointVersion } : {}),
    ...(branch ? { branch } : {}),
    scope,
    callbackPort,
    ...(authorizeUrl ? { authorizeUrl } : {}),
    ...(tokenUrl ? { tokenUrl } : {}),
    timeoutMs,
  };
}

export class ConfigStore {
  readonly paths: AppPaths;

  constructor(paths: AppPaths = resolveAppPaths()) {
    this.paths = paths;
  }

  load(): ConfigDocument {
    if (!fs.existsSync(this.paths.configFile)) {
      return {
        version: CONFIG_VERSION,
        profiles: Object.create(null) as Record<string, ProfileConfig>,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(
        fs.readFileSync(this.paths.configFile, "utf8"),
      ) as unknown;
    } catch (error) {
      throw new ConfigError(
        `Unable to read configuration at ${this.paths.configFile}.`,
        { cause: error },
      );
    }

    if (
      !isRecord(parsed) ||
      parsed.version !== CONFIG_VERSION ||
      !isRecord(parsed.profiles)
    ) {
      throw new ConfigError(
        `Configuration at ${this.paths.configFile} is not a supported version ${CONFIG_VERSION} document.`,
      );
    }

    const profiles = Object.create(null) as Record<string, ProfileConfig>;
    for (const [name, value] of Object.entries(parsed.profiles)) {
      const safeName = validateProfileName(name);
      if (!isRecord(value)) {
        throw new ConfigError(`Profile '${safeName}' is not a valid object.`);
      }
      profiles[safeName] = normalizeProfile(
        recordToProfileInput(value, safeName),
      );
    }

    const defaultProfile =
      typeof parsed.defaultProfile === "string"
        ? validateProfileName(parsed.defaultProfile)
        : undefined;
    if (defaultProfile && !hasOwn(profiles, defaultProfile)) {
      throw new ConfigError(
        `Default profile '${defaultProfile}' does not exist.`,
      );
    }

    return {
      version: CONFIG_VERSION,
      ...(defaultProfile ? { defaultProfile } : {}),
      profiles,
    };
  }

  save(document: ConfigDocument): void {
    const profiles = Object.create(null) as Record<string, ProfileConfig>;
    for (const [name, profile] of Object.entries(document.profiles)) {
      const safeName = validateProfileName(name);
      profiles[safeName] = normalizeProfile(profile);
    }
    const defaultProfile = document.defaultProfile
      ? validateProfileName(document.defaultProfile)
      : undefined;
    if (defaultProfile && !hasOwn(profiles, defaultProfile)) {
      throw new ConfigError(
        `Default profile '${defaultProfile}' does not exist.`,
      );
    }

    const normalized: ConfigDocument = {
      version: CONFIG_VERSION,
      ...(defaultProfile ? { defaultProfile } : {}),
      profiles,
    };
    writePrivateJson(this.paths.configFile, normalized);
  }

  upsert(
    name: string,
    profile: ProfileInput,
    setDefault = false,
  ): ConfigDocument {
    const safeName = validateProfileName(name);
    const document = this.load();
    document.profiles[safeName] = normalizeProfile(profile);
    if (
      setDefault ||
      !document.defaultProfile ||
      Object.keys(document.profiles).length === 1
    ) {
      document.defaultProfile = safeName;
    }
    this.save(document);
    return document;
  }

  remove(name: string): ConfigDocument {
    const safeName = validateProfileName(name);
    const document = this.load();
    if (!hasOwn(document.profiles, safeName)) {
      throw new ConfigError(`Unknown profile '${safeName}'.`);
    }
    delete document.profiles[safeName];
    if (document.defaultProfile === safeName) {
      const nextDefault = Object.keys(document.profiles).sort()[0];
      if (nextDefault) {
        document.defaultProfile = nextDefault;
      } else {
        delete document.defaultProfile;
      }
    }
    this.save(document);
    return document;
  }

  use(name: string): ConfigDocument {
    const safeName = validateProfileName(name);
    const document = this.load();
    if (!hasOwn(document.profiles, safeName)) {
      throw new ConfigError(`Unknown profile '${safeName}'.`);
    }
    document.defaultProfile = safeName;
    this.save(document);
    return document;
  }

  select(
    name?: string,
    env: NodeJS.ProcessEnv = process.env,
  ): { name: string; profile: ProfileConfig } {
    const document = this.load();
    const requested =
      name?.trim() || env.ACU_PROFILE?.trim() || document.defaultProfile;
    if (requested) {
      const safeName = validateProfileName(requested);
      if (!hasOwn(document.profiles, safeName)) {
        throw new ConfigError(
          `Unknown profile '${safeName}'. Run 'acu profiles list'.`,
        );
      }
      const profile = document.profiles[safeName];
      if (!profile) throw new ConfigError(`Profile '${safeName}' is invalid.`);
      return { name: safeName, profile };
    }

    const names = Object.keys(document.profiles);
    if (names.length === 1) {
      const onlyName = names[0];
      if (!onlyName) {
        throw new ConfigError("No profile is configured. Run 'acu setup'.");
      }
      const onlyProfile = document.profiles[onlyName];
      if (!onlyProfile) {
        throw new ConfigError("No profile is configured. Run 'acu setup'.");
      }
      return { name: onlyName, profile: onlyProfile };
    }
    if (names.length === 0) {
      throw new ConfigError("No profile is configured. Run 'acu setup'.");
    }
    throw new ConfigError(
      "Multiple profiles exist. Use --profile <name> or 'acu profiles use <name>'.",
    );
  }
}

export function writePrivateJson(filePath: string, value: unknown): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(directory).isSymbolicLink()) {
    throw new ConfigError(
      `Refusing to write through symbolic-link directory at ${directory}.`,
    );
  }
  tryChmod(directory, 0o700);

  if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
    throw new ConfigError(`Refusing to replace symbolic link at ${filePath}.`);
  }

  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    tryChmod(temporaryPath, 0o600);
    fs.renameSync(temporaryPath, filePath);
    tryChmod(filePath, 0o600);
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {
      // Best-effort temporary file cleanup.
    }
    throw new ConfigError(`Unable to write ${filePath}.`, { cause: error });
  }
}

function normalizeSecureUrl(input: string, label: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch (error) {
    throw new ConfigError(`${label} must be an absolute URL.`, {
      cause: error,
    });
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError(
      `${label} must not contain credentials, query parameters, or fragments.`,
    );
  }
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(
    url.hostname,
  );
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
    throw new ConfigError(
      `${label} must use HTTPS (HTTP is allowed only for loopback development).`,
    );
  }
  return url.toString().replace(/\/$/u, "");
}

function normalizeOAuthUrl(
  input: string,
  baseUrl: string,
  label: string,
): string {
  const value = normalizeSecureUrl(input, label);
  if (new URL(value).origin !== new URL(baseUrl).origin) {
    throw new ConfigError(
      `${label} must use the same origin as the Acumatica base URL.`,
    );
  }
  return value;
}

function requireText(input: string, label: string, maxLength: number): string {
  const value = input.trim();
  if (!value || value.length > maxLength || /[\r\n\0]/u.test(value)) {
    throw new ConfigError(`${label} is missing or invalid.`);
  }
  return value;
}

function optionalText(
  input: string | undefined,
  label: string,
  maxLength: number,
): string | undefined {
  if (input === undefined || input.trim() === "") {
    return undefined;
  }
  return requireText(input, label, maxLength);
}

function recordToProfileInput(
  value: Record<string, unknown>,
  name: string,
): ProfileInput {
  const allowed = new Set([
    "baseUrl",
    "company",
    "clientId",
    "endpointName",
    "endpointVersion",
    "branch",
    "scope",
    "callbackPort",
    "authorizeUrl",
    "tokenUrl",
    "timeoutMs",
  ]);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new ConfigError(
      `Profile '${name}' contains unsupported field(s): ${unknown.sort().join(", ")}.`,
    );
  }
  const required = (key: keyof ProfileInput): string => {
    const item = value[key];
    if (typeof item !== "string") {
      throw new ConfigError(`Profile '${name}' is missing '${key}'.`);
    }
    return item;
  };
  const optionalString = (key: keyof ProfileInput): string | undefined => {
    const item = value[key];
    if (item === undefined) return undefined;
    if (typeof item !== "string")
      throw new ConfigError(
        `Profile '${name}' field '${key}' must be a string.`,
      );
    return item;
  };
  const optionalNumber = (key: keyof ProfileInput): number | undefined => {
    const item = value[key];
    if (item === undefined) return undefined;
    if (typeof item !== "number")
      throw new ConfigError(
        `Profile '${name}' field '${key}' must be a number.`,
      );
    return item;
  };

  const endpointName = optionalString("endpointName");
  const endpointVersion = optionalString("endpointVersion");
  const branch = optionalString("branch");
  const scope = optionalString("scope");
  const callbackPort = optionalNumber("callbackPort");
  const authorizeUrl = optionalString("authorizeUrl");
  const tokenUrl = optionalString("tokenUrl");
  const timeoutMs = optionalNumber("timeoutMs");
  return {
    baseUrl: required("baseUrl"),
    company: required("company"),
    clientId: required("clientId"),
    ...(endpointName ? { endpointName } : {}),
    ...(endpointVersion ? { endpointVersion } : {}),
    ...(branch ? { branch } : {}),
    ...(scope ? { scope } : {}),
    ...(callbackPort === undefined ? {} : { callbackPort }),
    ...(authorizeUrl ? { authorizeUrl } : {}),
    ...(tokenUrl ? { tokenUrl } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function tryChmod(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch (error) {
    if (process.platform !== "win32") {
      throw error;
    }
  }
}
