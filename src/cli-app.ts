import path from "node:path";
import fs from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { Command, CommanderError, InvalidArgumentError } from "commander";
import { AuditLogger } from "./audit.js";
import { OAuthService, profileBinding } from "./auth.js";
import { AcumaticaClient, type ListQuery } from "./client.js";
import { ConfigStore, normalizeProfile, type ProfileInput } from "./config.js";
import { AppError, ConfigError } from "./errors.js";
import {
  defaultExportPath,
  inferExportFormat,
  printResult,
  writeExport,
  type ConsoleFormat,
} from "./output.js";
import { TokenStore } from "./token-store.js";
import { VERSION } from "./version.js";

export interface CliRuntime {
  store: ConfigStore;
  env: NodeJS.ProcessEnv;
  fetchFn: typeof fetch;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  error: NodeJS.WritableStream;
}

interface RootOptions {
  profile?: string;
  json?: boolean;
}

export function createProgram(
  runtimeOverrides: Partial<CliRuntime> = {},
): Command {
  const runtime: CliRuntime = {
    store: runtimeOverrides.store ?? new ConfigStore(),
    env: runtimeOverrides.env ?? process.env,
    fetchFn: runtimeOverrides.fetchFn ?? fetch,
    input: runtimeOverrides.input ?? process.stdin,
    output: runtimeOverrides.output ?? process.stdout,
    error: runtimeOverrides.error ?? process.stderr,
  };
  const program = new Command();
  program
    .name("acu")
    .description("Secure, read-only Acumatica access for people and automation")
    .version(VERSION)
    .option("-p, --profile <name>", "configuration profile")
    .option("--json", "emit machine-readable JSON")
    .showHelpAfterError()
    .configureOutput({
      writeOut: (value) => runtime.output.write(value),
      writeErr: (value) => runtime.error.write(value),
    })
    .exitOverride();

  registerSetup(program, runtime);
  registerProfiles(program, runtime);
  registerAuth(program, runtime);
  registerReadCommands(program, runtime);
  return program;
}

export async function runCli(
  userArgs: string[] = process.argv.slice(2),
  runtime: Partial<CliRuntime> = {},
): Promise<number> {
  const program = createProgram(runtime);
  try {
    await program.parseAsync(userArgs, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode;
    }
    if (error instanceof AppError) {
      const selectedRuntime = {
        error: runtime.error ?? process.stderr,
      };
      selectedRuntime.error.write(`Error: ${error.message}\n`);
      return error.exitCode;
    }
    const message = error instanceof Error ? error.message : String(error);
    (runtime.error ?? process.stderr).write(`Error: ${message}\n`);
    return 1;
  }
}

function registerSetup(program: Command, runtime: CliRuntime): void {
  program
    .command("setup")
    .alias("init")
    .description("create or update a per-user connection profile")
    .option("--name <name>", "profile name", "default")
    .option("--base-url <url>", "Acumatica instance URL")
    .option("--company <company>", "Acumatica company/tenant")
    .option("--client-id <id>", "public OAuth application client ID")
    .option("--endpoint-name <name>", "contract endpoint name")
    .option(
      "--endpoint-version <version>",
      "fixed endpoint version (otherwise auto-detect)",
    )
    .option(
      "--clear-endpoint-version",
      "return to automatic endpoint-version discovery",
    )
    .option("--branch <branch>", "optional PX-CbApiBranch header")
    .option("--clear-branch", "remove the configured branch header")
    .option("--scope <scope>", "OAuth scopes")
    .option(
      "--callback-port <port>",
      "loopback OAuth callback port",
      integerArgument,
    )
    .option("--authorize-url <url>", "same-origin OAuth authorize URL override")
    .option("--token-url <url>", "same-origin OAuth token URL override")
    .option(
      "--clear-oauth-overrides",
      "remove authorize and token URL overrides",
    )
    .option("--timeout-ms <milliseconds>", "HTTP timeout", integerArgument)
    .option("--set-default", "make this the default profile")
    .action(async (options: Record<string, unknown>) => {
      const profileName = String(options.name ?? "default");
      const existing = safeExistingProfile(runtime.store, profileName);
      const baseUrl = await setupValue(
        runtime,
        options.baseUrl,
        "Acumatica base URL",
        existing?.baseUrl,
      );
      const company = await setupValue(
        runtime,
        options.company,
        "Company/tenant",
        existing?.company,
      );
      const clientId = await setupValue(
        runtime,
        options.clientId,
        "OAuth client ID",
        existing?.clientId,
      );
      const profile = normalizeProfile({
        baseUrl,
        company,
        clientId,
        endpointName:
          stringOption(options.endpointName) ?? existing?.endpointName,
        endpointVersion: options.clearEndpointVersion
          ? undefined
          : (stringOption(options.endpointVersion) ??
            existing?.endpointVersion),
        branch: options.clearBranch
          ? undefined
          : (stringOption(options.branch) ?? existing?.branch),
        scope: stringOption(options.scope) ?? existing?.scope,
        callbackPort:
          numberOption(options.callbackPort) ?? existing?.callbackPort,
        authorizeUrl: options.clearOauthOverrides
          ? undefined
          : (stringOption(options.authorizeUrl) ?? existing?.authorizeUrl),
        tokenUrl: options.clearOauthOverrides
          ? undefined
          : (stringOption(options.tokenUrl) ?? existing?.tokenUrl),
        timeoutMs: numberOption(options.timeoutMs) ?? existing?.timeoutMs,
      } as ProfileInput);
      if (existing && profileBinding(existing) !== profileBinding(profile)) {
        new TokenStore(runtime.store.paths, profileName).clear();
      }
      const document = runtime.store.upsert(
        profileName,
        profile,
        Boolean(options.setDefault),
      );
      writeJson(runtime, {
        saved: true,
        profile: profileName,
        defaultProfile: document.defaultProfile,
        configFile: runtime.store.paths.configFile,
        next: `acu --profile ${profileName} auth login`,
      });
    });
}

function registerProfiles(program: Command, runtime: CliRuntime): void {
  const profiles = program
    .command("profiles")
    .description("manage local, nonsecret connection profiles");
  profiles
    .command("list")
    .description("list configured profiles")
    .action(() => {
      const document = runtime.store.load();
      const rows = Object.keys(document.profiles)
        .sort()
        .map((name) => ({ name, default: name === document.defaultProfile }));
      writeValue(program, runtime, rows);
    });
  profiles
    .command("show")
    .description("show a profile (no secrets are stored here)")
    .argument("[name]", "profile name")
    .action((name?: string) => {
      const selected = runtime.store.select(
        name ?? rootOptions(program).profile,
        runtime.env,
      );
      writeValue(program, runtime, {
        name: selected.name,
        configFile: runtime.store.paths.configFile,
        ...selected.profile,
      });
    });
  profiles
    .command("use")
    .description("set the default profile")
    .argument("<name>", "profile name")
    .action((name: string) => {
      const document = runtime.store.use(name);
      writeValue(program, runtime, { defaultProfile: document.defaultProfile });
    });
  profiles
    .command("remove")
    .description("remove a profile and its cached OAuth token")
    .argument("<name>", "profile name")
    .requiredOption("--yes", "confirm local profile removal")
    .action((name: string) => {
      new TokenStore(runtime.store.paths, name).clear();
      runtime.store.remove(name);
      writeValue(program, runtime, { removed: name });
    });
}

function registerAuth(program: Command, runtime: CliRuntime): void {
  const auth = program
    .command("auth")
    .description("browser-based OAuth PKCE sign-in");
  auth
    .command("login")
    .description(
      "sign in in the browser and cache the resulting token privately",
    )
    .option("--no-open", "print the URL without opening a browser")
    .option(
      "--timeout-ms <milliseconds>",
      "callback wait timeout",
      integerArgument,
      180_000,
    )
    .action(async (options: { open: boolean; timeoutMs: number }) => {
      const selected = selectedProfile(program, runtime);
      await login(
        runtime,
        selected.name,
        selected.profile,
        options.open,
        options.timeoutMs,
      );
    });
  auth
    .command("status")
    .description("show sign-in status without revealing tokens")
    .action(() => {
      const selected = selectedProfile(program, runtime);
      const oauth = createOAuth(runtime, selected.name, selected.profile);
      writeValue(program, runtime, {
        profile: selected.name,
        ...oauth.status(),
      });
    });
  auth
    .command("logout")
    .description("delete the local OAuth token")
    .action(() => {
      const selected = selectedProfile(program, runtime);
      const oauth = createOAuth(runtime, selected.name, selected.profile);
      const environmentOverride = Boolean(runtime.env.ACU_ACCESS_TOKEN?.trim());
      writeValue(program, runtime, {
        profile: selected.name,
        removed: oauth.logout(),
        environmentOverride,
        ...(environmentOverride
          ? {
              note: "ACU_ACCESS_TOKEN remains active in this process environment.",
            }
          : {}),
      });
    });
}

function registerReadCommands(program: Command, runtime: CliRuntime): void {
  program
    .command("doctor")
    .description(
      "validate local configuration, authentication, and endpoint access",
    )
    .action(async () => {
      const selected = selectedProfile(program, runtime);
      const oauth = createOAuth(runtime, selected.name, selected.profile);
      const client = createClient(
        runtime,
        selected.name,
        selected.profile,
        oauth,
      );
      const endpoints = await client.discoverEndpoints();
      const endpoint = await client.endpointSummary();
      writeValue(program, runtime, {
        ok: true,
        profile: selected.name,
        configFile: runtime.store.paths.configFile,
        auth: oauth.status(),
        endpoint,
        visibleEndpoints: endpoints.length,
        auditFile: new AuditLogger(runtime.store.paths).filePath,
      });
    });

  const endpoints = program
    .command("endpoints")
    .description("read available contract endpoints");
  endpoints
    .command("list", { isDefault: true })
    .description("list available contract endpoints")
    .action(async () => {
      const { client } = selectedClient(program, runtime);
      writeValue(program, runtime, await client.discoverEndpoints());
    });

  const endpoint = program
    .command("endpoint")
    .description("resolve the configured endpoint");
  endpoint
    .command("resolve", { isDefault: true })
    .description("resolve the configured endpoint name and version")
    .action(async () => {
      const { client } = selectedClient(program, runtime);
      writeValue(program, runtime, await client.endpointSummary());
    });

  program
    .command("list")
    .description("list records from a contract endpoint (read-only)")
    .argument("<entity>", "entity name")
    .option("--top <number>", "maximum records, 1-1000", integerArgument, 100)
    .option("--skip <number>", "records to skip", integerArgument)
    .option("--filter <expression>", "OData filter")
    .option("--expand <expression>", "OData expansion")
    .option("--select <expression>", "comma-separated fields")
    .option("--orderby <expression>", "OData order")
    .action(async (entity: string, options: Record<string, unknown>) => {
      const { client } = selectedClient(program, runtime);
      const query = listQuery(options);
      writeValue(program, runtime, await client.list(entity, query));
    });

  program
    .command("get")
    .description("get one record by key (read-only)")
    .argument("<entity>", "entity name")
    .argument("<key>", "record key")
    .action(async (entity: string, key: string) => {
      const { client } = selectedClient(program, runtime);
      writeValue(program, runtime, await client.get(entity, key));
    });

  program
    .command("export")
    .description("export a bounded read-only entity query")
    .argument("<entity>", "entity name")
    .option(
      "--page-size <number>",
      "records per request, 1-1000",
      integerArgument,
      200,
    )
    .option(
      "--max-records <number>",
      "total record cap, 1-100000",
      integerArgument,
      10_000,
    )
    .option("--filter <expression>", "OData filter")
    .option("--expand <expression>", "OData expansion")
    .option("--select <expression>", "comma-separated fields")
    .option("--orderby <expression>", "OData order")
    .option("--format <format>", "json, ndjson, or csv")
    .option("--out <file>", "output path")
    .option("--force", "replace an existing output file")
    .action(async (entity: string, options: Record<string, unknown>) => {
      const { client } = selectedClient(program, runtime);
      const out = stringOption(options.out);
      const format = inferExportFormat(out, stringOption(options.format));
      const outputPath =
        out ??
        defaultExportPath(
          entity,
          format,
          new Date(),
          path.join(runtime.store.paths.root, "exports"),
        );
      if (fs.existsSync(path.resolve(outputPath)) && !options.force) {
        throw new ConfigError(
          `Output already exists: ${path.resolve(outputPath)}. Use --force to replace it.`,
        );
      }
      const pageSize = numberOption(options.pageSize) ?? 200;
      const maxRecords = numberOption(options.maxRecords) ?? 10_000;
      const filter = queryOption(options, "filter");
      const expand = queryOption(options, "expand");
      const select = queryOption(options, "select");
      const orderby = queryOption(options, "orderby");
      const records = await client.export(entity, {
        pageSize,
        maxRecords,
        ...(filter ? { filter } : {}),
        ...(expand ? { expand } : {}),
        ...(select ? { select } : {}),
        ...(orderby ? { orderby } : {}),
      });
      writeValue(
        program,
        runtime,
        writeExport(outputPath, format, records, Boolean(options.force)),
      );
    });
}

async function login(
  runtime: CliRuntime,
  name: string,
  profile: ReturnType<ConfigStore["select"]>["profile"],
  openBrowser: boolean,
  timeoutMs: number,
): Promise<void> {
  const oauth = createOAuth(runtime, name, profile);
  const stored = await oauth.login({
    openBrowser,
    timeoutMs,
    onAuthorize: (authorizeUrl, opened) => {
      runtime.error.write(
        opened
          ? "Browser opened for Acumatica sign-in.\n"
          : `Open this URL to sign in:\n${authorizeUrl}\n`,
      );
    },
  });
  writeJson(runtime, {
    profile: name,
    signedIn: true,
    hasRefreshToken: Boolean(stored.refreshToken),
    scope: stored.scope ?? profile.scope,
    expiresAt: new Date(stored.expiresAtMs).toISOString(),
  });
}

function selectedClient(
  program: Command,
  runtime: CliRuntime,
): { client: AcumaticaClient } {
  const selected = selectedProfile(program, runtime);
  const oauth = createOAuth(runtime, selected.name, selected.profile);
  return {
    client: createClient(runtime, selected.name, selected.profile, oauth),
  };
}

function selectedProfile(
  program: Command,
  runtime: CliRuntime,
): ReturnType<ConfigStore["select"]> {
  return runtime.store.select(rootOptions(program).profile, runtime.env);
}

function createOAuth(
  runtime: CliRuntime,
  name: string,
  profile: ReturnType<ConfigStore["select"]>["profile"],
): OAuthService {
  return new OAuthService(name, profile, runtime.store.paths, {
    fetchFn: runtime.fetchFn,
    env: runtime.env,
  });
}

function createClient(
  runtime: CliRuntime,
  name: string,
  profile: ReturnType<ConfigStore["select"]>["profile"],
  oauth: OAuthService,
): AcumaticaClient {
  return new AcumaticaClient(name, profile, oauth, {
    fetchFn: runtime.fetchFn,
    audit: new AuditLogger(runtime.store.paths),
  });
}

function rootOptions(program: Command): RootOptions {
  return program.opts<RootOptions>();
}

function listQuery(options: Record<string, unknown>): ListQuery {
  const filter = queryOption(options, "filter");
  const expand = queryOption(options, "expand");
  const select = queryOption(options, "select");
  const orderby = queryOption(options, "orderby");
  const top = numberOption(options.top);
  const skip = numberOption(options.skip);
  return {
    ...(top === undefined ? {} : { top }),
    ...(skip === undefined ? {} : { skip }),
    ...(filter ? { filter } : {}),
    ...(expand ? { expand } : {}),
    ...(select ? { select } : {}),
    ...(orderby ? { orderby } : {}),
  };
}

function writeValue(
  program: Command,
  runtime: CliRuntime,
  value: unknown,
): void {
  const format: ConsoleFormat = rootOptions(program).json ? "json" : "table";
  printResult(value, format, (text) => runtime.output.write(`${text}\n`));
}

function writeJson(runtime: CliRuntime, value: unknown): void {
  runtime.output.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function setupValue(
  runtime: CliRuntime,
  provided: unknown,
  label: string,
  current?: string,
): Promise<string> {
  const explicit = stringOption(provided);
  if (explicit) return explicit;
  if (
    !(runtime.input as NodeJS.ReadStream).isTTY ||
    !(runtime.output as NodeJS.WriteStream).isTTY
  ) {
    throw new ConfigError(
      `${label} is required when setup is non-interactive.`,
    );
  }
  const prompt = current ? `${label} [${current}]: ` : `${label}: `;
  const readline = createInterface({
    input: runtime.input,
    output: runtime.output,
  });
  try {
    const answer = (await readline.question(prompt)).trim();
    return answer || current || "";
  } finally {
    readline.close();
  }
}

function safeExistingProfile(
  store: ConfigStore,
  name: string,
): ReturnType<ConfigStore["select"]>["profile"] | undefined {
  try {
    return store.select(name, {}).profile;
  } catch {
    return undefined;
  }
}

function integerArgument(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed))
    throw new InvalidArgumentError("must be an integer");
  return parsed;
}

function stringOption(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberOption(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function queryOption(
  options: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = options[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new ConfigError(`--${key} must not be blank.`);
  }
  return value.trim();
}
