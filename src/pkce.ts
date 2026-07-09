import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { AuthError } from "./errors.js";

export interface PkcePair {
  verifier: string;
  challenge: string;
}

export interface AuthorizeOptions {
  baseUrl: string;
  authorizeUrl?: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  challenge: string;
}

export function createPkcePair(): PkcePair {
  const verifier = base64Url(randomBytes(64));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function createOAuthState(): string {
  return base64Url(randomBytes(32));
}

export function buildRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}/callback`;
}

export function buildAuthorizeUrl(options: AuthorizeOptions): string {
  const base = new URL(options.baseUrl);
  const authorize = new URL(
    options.authorizeUrl ?? "identity/connect/authorize",
    ensureTrailingSlash(options.baseUrl),
  );
  if (authorize.origin !== base.origin) {
    throw new AuthError(
      "OAuth authorize URL must use the configured Acumatica origin.",
    );
  }
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    scope: options.scope,
    state: options.state,
    code_challenge: options.challenge,
    code_challenge_method: "S256",
  }).toString();
  return authorize.toString();
}

export async function waitForAuthorizationCode(options: {
  redirectUri: string;
  expectedState: string;
  timeoutMs: number;
  onReady: () => void;
}): Promise<string> {
  const redirect = new URL(options.redirectUri);
  if (
    redirect.protocol !== "http:" ||
    redirect.hostname !== "127.0.0.1" ||
    redirect.pathname !== "/callback"
  ) {
    throw new AuthError(
      "OAuth redirect URI must be a loopback http://127.0.0.1:<port>/callback URL.",
    );
  }
  const port = Number(redirect.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new AuthError("OAuth redirect URI contains an invalid port.");
  }

  return await new Promise<string>((resolve, reject) => {
    let settled = false;
    // Assigned after the server handlers are wired; callbacks close over this timer.
    // eslint-disable-next-line prefer-const
    let timeout: NodeJS.Timeout | undefined;
    const settle = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      callback();
      server.close();
    };

    const server = http.createServer((request, response) => {
      try {
        const requestUrl = new URL(request.url ?? "/", options.redirectUri);
        if (request.method !== "GET" || requestUrl.pathname !== "/callback") {
          response.writeHead(404, securityHeaders("text/plain; charset=utf-8"));
          response.end("Not found");
          return;
        }
        const state = requestUrl.searchParams.get("state");
        if (!state || !safeEqual(state, options.expectedState)) {
          response.writeHead(400, securityHeaders("text/plain; charset=utf-8"));
          response.end("Invalid authorization response.");
          return;
        }
        const oauthError = requestUrl.searchParams.get("error");
        if (oauthError) {
          response.writeHead(400, securityHeaders("text/plain; charset=utf-8"));
          response.end(
            "Authorization was not completed. Return to the terminal.",
          );
          settle(() =>
            reject(
              new AuthError(
                `OAuth authorization failed: ${sanitizeOAuthError(oauthError)}.`,
              ),
            ),
          );
          return;
        }
        const code = requestUrl.searchParams.get("code");
        if (!code) {
          response.writeHead(400, securityHeaders("text/plain; charset=utf-8"));
          response.end(
            "Invalid authorization response. Return to the terminal.",
          );
          settle(() =>
            reject(new AuthError("OAuth callback state or code was invalid.")),
          );
          return;
        }

        response.writeHead(200, securityHeaders("text/html; charset=utf-8"));
        response.end(
          '<!doctype html><meta charset="utf-8"><title>Acumatica Bridge</title>' +
            "<p>Sign-in complete. You can close this tab and return to the terminal.</p>",
        );
        settle(() => resolve(code));
      } catch (error) {
        settle(() =>
          reject(
            new AuthError("Unable to process OAuth callback.", {
              cause: error,
            }),
          ),
        );
      }
    });

    server.once("error", (error) => {
      settle(() =>
        reject(
          new AuthError(
            `Unable to start OAuth callback server on port ${port}.`,
            { cause: error },
          ),
        ),
      );
    });
    server.listen(port, "127.0.0.1", () => {
      const address = server.address() as AddressInfo | null;
      if (!address || address.port !== port) {
        settle(() =>
          reject(
            new AuthError(
              "OAuth callback server started on an unexpected address.",
            ),
          ),
        );
        return;
      }
      try {
        options.onReady();
      } catch (error) {
        settle(() => reject(error));
      }
    });
    timeout = setTimeout(() => {
      settle(() =>
        reject(new AuthError("Timed out waiting for OAuth authorization.")),
      );
    }, options.timeoutMs);
    timeout.unref();
  });
}

function securityHeaders(contentType: string): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function base64Url(value: Buffer): string {
  return value.toString("base64url");
}

function sanitizeOAuthError(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_.-]/gu, "").slice(0, 80);
  return sanitized || "unknown_error";
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}
