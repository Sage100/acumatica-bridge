import fs from "node:fs";
import path from "node:path";
import type { AppPaths } from "./config.js";

export interface AuditEvent {
  timestamp: string;
  requestId: string;
  profile: string;
  method: "GET";
  origin: string;
  path: string;
  queryKeys: string[];
  status?: number;
  ok: boolean;
  durationMs: number;
  attempts: number;
  errorCode?: string;
}

export class AuditLogger {
  readonly filePath: string;

  constructor(paths: AppPaths) {
    this.filePath = path.join(paths.root, "audit.jsonl");
  }

  write(event: AuditEvent): void {
    try {
      const directory = path.dirname(this.filePath);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(directory).isSymbolicLink()) return;
      if (fs.existsSync(this.filePath)) {
        const existing = fs.lstatSync(this.filePath);
        if (existing.isSymbolicLink() || !existing.isFile()) return;
      }
      if (
        fs.existsSync(this.filePath) &&
        fs.statSync(this.filePath).size > 5 * 1024 * 1024
      ) {
        fs.renameSync(this.filePath, `${this.filePath}.1`);
      }
      const noFollow =
        "O_NOFOLLOW" in fs.constants ? fs.constants.O_NOFOLLOW : 0;
      const descriptor = fs.openSync(
        this.filePath,
        fs.constants.O_WRONLY |
          fs.constants.O_APPEND |
          fs.constants.O_CREAT |
          noFollow,
        0o600,
      );
      try {
        if (!fs.fstatSync(descriptor).isFile()) return;
        fs.writeFileSync(descriptor, `${JSON.stringify(event)}\n`, "utf8");
        if (process.platform !== "win32") fs.fchmodSync(descriptor, 0o600);
      } finally {
        fs.closeSync(descriptor);
      }
    } catch {
      // Audit logging is best-effort and never exposes or changes request data.
    }
  }
}
