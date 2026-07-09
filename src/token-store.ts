import fs from "node:fs";
import path from "node:path";
import type { AppPaths } from "./config.js";
import { writePrivateJson } from "./config.js";
import { AuthError } from "./errors.js";

export interface OAuthTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

export interface StoredToken {
  version: 1;
  accessToken: string;
  tokenType: string;
  refreshToken?: string;
  scope?: string;
  profileBinding: string;
  savedAtMs: number;
  expiresAtMs: number;
}

export interface TokenStatus {
  exists: boolean;
  valid: boolean;
  hasRefreshToken: boolean;
  scope?: string;
  savedAt?: string;
  expiresAt?: string;
  storage: "private-file" | "environment";
}

export class TokenStore {
  readonly filePath: string;
  private readonly expectedBinding: string | undefined;

  constructor(paths: AppPaths, profileName: string, expectedBinding?: string) {
    this.filePath = paths.tokenFile(profileName);
    this.expectedBinding = expectedBinding;
  }

  read(): StoredToken | null {
    if (!fs.existsSync(this.filePath)) {
      return null;
    }
    if (fs.lstatSync(this.filePath).isSymbolicLink()) {
      throw new AuthError(
        `Refusing to read symbolic-link token cache at ${this.filePath}.`,
      );
    }

    let value: unknown;
    try {
      value = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
    } catch (error) {
      throw new AuthError(
        `Token cache at ${this.filePath} is unreadable. Run 'acu auth login' again.`,
        {
          cause: error,
        },
      );
    }
    if (!isRecord(value) || value.version !== 1) {
      throw new AuthError(
        `Token cache at ${this.filePath} is invalid. Run 'acu auth login' again.`,
      );
    }

    const accessToken = stringValue(value.accessToken);
    const tokenType = stringValue(value.tokenType) || "Bearer";
    const savedAtMs = numberValue(value.savedAtMs);
    const expiresAtMs = numberValue(value.expiresAtMs);
    if (!accessToken || savedAtMs === undefined || expiresAtMs === undefined) {
      throw new AuthError(
        `Token cache at ${this.filePath} is incomplete. Run 'acu auth login' again.`,
      );
    }
    const refreshToken = stringValue(value.refreshToken);
    const scope = stringValue(value.scope);
    const profileBinding = stringValue(value.profileBinding);
    if (
      !profileBinding ||
      (this.expectedBinding && profileBinding !== this.expectedBinding)
    ) {
      throw new AuthError(
        "OAuth token does not belong to the current profile settings. Run 'acu auth login' again.",
      );
    }

    return {
      version: 1,
      accessToken,
      tokenType,
      ...(refreshToken ? { refreshToken } : {}),
      ...(scope ? { scope } : {}),
      profileBinding,
      savedAtMs,
      expiresAtMs,
    };
  }

  write(
    token: OAuthTokenResponse,
    previousRefreshToken?: string,
    nowMs = Date.now(),
    previousScope?: string,
  ): StoredToken {
    if (!token.access_token?.trim()) {
      throw new AuthError("OAuth response did not contain an access token.");
    }
    const expiresIn = Number.isFinite(token.expires_in)
      ? Math.min(31 * 24 * 60 * 60, Math.max(1, Number(token.expires_in)))
      : 3600;
    const refreshToken =
      token.refresh_token?.trim() || previousRefreshToken?.trim();
    const scope = token.scope?.trim() || previousScope?.trim();
    if (!this.expectedBinding) {
      throw new AuthError("Token storage requires a bound profile identity.");
    }
    const stored: StoredToken = {
      version: 1,
      accessToken: token.access_token,
      tokenType: token.token_type?.trim() || "Bearer",
      ...(refreshToken ? { refreshToken } : {}),
      ...(scope ? { scope } : {}),
      profileBinding: this.expectedBinding,
      savedAtMs: nowMs,
      expiresAtMs: nowMs + expiresIn * 1000,
    };
    writePrivateJson(this.filePath, stored);
    return stored;
  }

  clear(): boolean {
    if (!fs.existsSync(this.filePath)) {
      return false;
    }
    if (fs.lstatSync(this.filePath).isSymbolicLink()) {
      throw new AuthError(
        `Refusing to remove symbolic-link token cache at ${this.filePath}.`,
      );
    }
    fs.unlinkSync(this.filePath);
    removeEmptyParents(path.dirname(this.filePath));
    return true;
  }

  status(nowMs = Date.now()): TokenStatus {
    const token = this.read();
    if (!token) {
      return {
        exists: false,
        valid: false,
        hasRefreshToken: false,
        storage: "private-file",
      };
    }
    return {
      exists: true,
      valid: token.expiresAtMs - 60_000 > nowMs,
      hasRefreshToken: Boolean(token.refreshToken),
      ...(token.scope ? { scope: token.scope } : {}),
      savedAt: new Date(token.savedAtMs).toISOString(),
      expiresAt: new Date(token.expiresAtMs).toISOString(),
      storage: "private-file",
    };
  }
}

function removeEmptyParents(directory: string): void {
  try {
    fs.rmdirSync(directory);
  } catch {
    // Keeping an empty profile directory is harmless.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
