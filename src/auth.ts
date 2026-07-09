import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { AppPaths, ProfileConfig } from "./config.js";
import { AuthError, NetworkError } from "./errors.js";
import {
  buildAuthorizeUrl,
  buildRedirectUri,
  createOAuthState,
  createPkcePair,
  waitForAuthorizationCode,
} from "./pkce.js";
import {
  TokenStore,
  type OAuthTokenResponse,
  type StoredToken,
  type TokenStatus,
} from "./token-store.js";

type FetchLike = typeof fetch;

export interface LoginOptions {
  openBrowser?: boolean;
  timeoutMs?: number;
  onAuthorize?: (authorizeUrl: string, opened: boolean) => void;
}

export class OAuthService {
  readonly tokenStore: TokenStore;
  private readonly profile: ProfileConfig;
  private readonly fetchFn: FetchLike;
  private readonly env: NodeJS.ProcessEnv;
  private refreshInFlight: Promise<string> | undefined;

  constructor(
    profileName: string,
    profile: ProfileConfig,
    paths: AppPaths,
    options: { fetchFn?: FetchLike; env?: NodeJS.ProcessEnv } = {},
  ) {
    this.profile = profile;
    this.tokenStore = new TokenStore(
      paths,
      profileName,
      profileBinding(profile),
    );
    this.fetchFn = options.fetchFn ?? fetch;
    this.env = options.env ?? process.env;
  }

  async login(options: LoginOptions = {}): Promise<StoredToken> {
    const pkce = createPkcePair();
    const state = createOAuthState();
    const redirectUri = buildRedirectUri(this.profile.callbackPort);
    const authorizeUrl = buildAuthorizeUrl({
      baseUrl: this.profile.baseUrl,
      ...(this.profile.authorizeUrl
        ? { authorizeUrl: this.profile.authorizeUrl }
        : {}),
      clientId: this.profile.clientId,
      redirectUri,
      scope: this.profile.scope,
      state,
      challenge: pkce.challenge,
    });
    const openBrowser = options.openBrowser !== false;
    const timeoutMs = options.timeoutMs ?? 180_000;
    if (
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 10_000 ||
      timeoutMs > 900_000
    ) {
      throw new AuthError(
        "Login timeout must be between 10000 and 900000 milliseconds.",
      );
    }

    const code = await waitForAuthorizationCode({
      redirectUri,
      expectedState: state,
      timeoutMs,
      onReady: () => {
        const opened = openBrowser ? launchBrowser(authorizeUrl) : false;
        options.onAuthorize?.(authorizeUrl, opened);
      },
    });
    const token = await this.exchangeToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: pkce.verifier,
    });
    return this.tokenStore.write(token);
  }

  status(nowMs = Date.now()): TokenStatus & { environmentOverride: boolean } {
    const override = Boolean(this.env.ACU_ACCESS_TOKEN?.trim());
    if (override) {
      return {
        exists: true,
        valid: true,
        hasRefreshToken: false,
        storage: "environment",
        environmentOverride: true,
      };
    }
    return { ...this.tokenStore.status(nowMs), environmentOverride: false };
  }

  logout(): boolean {
    return this.tokenStore.clear();
  }

  async getAccessToken(nowMs = Date.now()): Promise<string> {
    const override = this.env.ACU_ACCESS_TOKEN?.trim();
    if (override) {
      return override;
    }
    const stored = this.tokenStore.read();
    if (!stored) {
      throw new AuthError("No OAuth login is available. Run 'acu auth login'.");
    }
    if (stored.expiresAtMs - 60_000 > nowMs) {
      return stored.accessToken;
    }
    if (!stored.refreshToken) {
      throw new AuthError(
        "OAuth session expired without a refresh token. Run 'acu auth login' again.",
      );
    }
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.refresh(stored, nowMs).finally(() => {
        this.refreshInFlight = undefined;
      });
    }
    return await this.refreshInFlight;
  }

  private async refresh(stored: StoredToken, nowMs: number): Promise<string> {
    const refreshed = await this.exchangeToken({
      grant_type: "refresh_token",
      refresh_token: stored.refreshToken ?? "",
    });
    return this.tokenStore.write(
      refreshed,
      stored.refreshToken,
      nowMs,
      stored.scope,
    ).accessToken;
  }

  private async exchangeToken(
    values: Record<string, string>,
  ): Promise<OAuthTokenResponse> {
    const base = new URL(this.profile.baseUrl);
    const tokenUrl = new URL(
      this.profile.tokenUrl ?? "identity/connect/token",
      this.profile.baseUrl.endsWith("/")
        ? this.profile.baseUrl
        : `${this.profile.baseUrl}/`,
    );
    if (tokenUrl.origin !== base.origin) {
      throw new AuthError(
        "OAuth token URL must use the configured Acumatica origin.",
      );
    }
    const body = new URLSearchParams({
      ...values,
      client_id: this.profile.clientId,
    });
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.profile.timeoutMs,
    );
    timeout.unref();

    let response: Response;
    try {
      response = await this.fetchFn(tokenUrl, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new NetworkError(
        "OAuth token request failed before a response was received.",
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) {
      await discardResponse(response);
      throw new AuthError(
        `OAuth token request failed with HTTP ${response.status}.`,
      );
    }

    let parsed: unknown;
    try {
      parsed = await readLimitedJson(response, 1024 * 1024);
    } catch (error) {
      throw new AuthError("OAuth token response was not valid JSON.", {
        cause: error,
      });
    }
    if (
      !isRecord(parsed) ||
      typeof parsed.access_token !== "string" ||
      !parsed.access_token.trim()
    ) {
      throw new AuthError(
        "OAuth token response did not contain an access token.",
      );
    }
    return {
      access_token: parsed.access_token,
      ...(typeof parsed.token_type === "string"
        ? { token_type: parsed.token_type }
        : {}),
      ...(typeof parsed.expires_in === "number"
        ? { expires_in: parsed.expires_in }
        : {}),
      ...(typeof parsed.refresh_token === "string"
        ? { refresh_token: parsed.refresh_token }
        : {}),
      ...(typeof parsed.scope === "string" ? { scope: parsed.scope } : {}),
    };
  }
}

export function launchBrowser(url: string): boolean {
  const command = browserCommand(url, process.platform);
  try {
    const child = spawn(command.executable, command.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export function browserCommand(
  url: string,
  platform: NodeJS.Platform,
): { executable: string; args: string[] } {
  if (platform === "darwin") return { executable: "open", args: [url] };
  if (platform === "win32") {
    return {
      executable: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", url],
    };
  }
  return { executable: "xdg-open", args: [url] };
}

export function profileBinding(profile: ProfileConfig): string {
  const tokenUrl = new URL(
    profile.tokenUrl ?? "identity/connect/token",
    profile.baseUrl.endsWith("/") ? profile.baseUrl : `${profile.baseUrl}/`,
  ).toString();
  const stableIdentity = JSON.stringify({
    baseUrl: profile.baseUrl,
    company: profile.company,
    clientId: profile.clientId,
    tokenUrl,
    scope: profile.scope,
  });
  return createHash("sha256").update(stableIdentity).digest("hex");
}

async function discardResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort cleanup without echoing an identity-provider response body.
  }
}

async function readLimitedJson(
  response: Response,
  maximumBytes: number,
): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maximumBytes) {
    await discardResponse(response);
    throw new AuthError("OAuth token response exceeded the size limit.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new AuthError("OAuth token response was empty.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel();
      throw new AuthError("OAuth token response exceeded the size limit.");
    }
    chunks.push(value);
  }
  return JSON.parse(
    Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8"),
  ) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
