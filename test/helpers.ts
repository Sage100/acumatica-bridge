import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import type { TestContext } from "node:test";
import type { AppPaths } from "../src/config.js";

export function temporaryRoot(test: TestContext, prefix = "acu-test-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

export function testPaths(root: string): AppPaths {
  return {
    root,
    configFile: path.join(root, "config.json"),
    tokenFile(profileName: string): string {
      return path.join(root, "profiles", profileName, "token.json");
    },
  };
}

export class CaptureStream extends Writable {
  private readonly chunks: Buffer[] = [];
  readonly isTTY = false;

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    callback();
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}
