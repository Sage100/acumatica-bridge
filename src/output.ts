import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { OutputError } from "./errors.js";

export type ConsoleFormat = "table" | "json";
export type ExportFormat = "json" | "ndjson" | "csv";

export function printResult(
  value: unknown,
  format: ConsoleFormat,
  write = console.log,
): void {
  if (format === "json") {
    write(JSON.stringify(value, null, 2));
    return;
  }
  if (Array.isArray(value)) {
    write(
      renderTable(
        value.map((item) => (isRecord(item) ? item : { value: item })),
      ),
    );
    return;
  }
  if (isRecord(value)) {
    write(renderRecord(value));
    return;
  }
  write(value === null || value === undefined ? "No data." : String(value));
}

export function renderTable(records: Record<string, unknown>[]): string {
  if (records.length === 0) return "No records.";
  const normalizedRecords = records.map(normalizeRecord);
  const fields = unionFields(normalizedRecords).slice(0, 10);
  if (fields.length === 0) return `${records.length} record(s).`;
  const widths = fields.map((field) => {
    const values = normalizedRecords
      .slice(0, 50)
      .map((record) => displayValue(record[field]));
    return Math.min(
      40,
      Math.max(field.length, ...values.map((value) => value.length)),
    );
  });
  const row = (values: string[]): string =>
    `| ${values.map((value, index) => fit(value, widths[index] ?? 10)).join(" | ")} |`;
  const lines = [row(fields), row(widths.map((width) => "-".repeat(width)))];
  for (const record of normalizedRecords) {
    lines.push(row(fields.map((field) => displayValue(record[field]))));
  }
  if (unionFields(normalizedRecords).length > fields.length) {
    lines.push(
      `\nShowing the first ${fields.length} columns. Use --select or --json for the full record.`,
    );
  }
  return lines.join("\n");
}

export function renderRecord(record: Record<string, unknown>): string {
  const rows = Object.entries(record).map(([key, value]) => ({
    Field: key,
    Value: unwrapValue(value),
  }));
  return renderTable(rows);
}

export function writeExport(
  filePath: string,
  format: ExportFormat,
  records: Record<string, unknown>[],
  force = false,
): { filePath: string; bytes: number; records: number } {
  const resolved = path.resolve(filePath);
  if (fs.existsSync(resolved) && !force) {
    throw new OutputError(
      `Output already exists: ${resolved}. Use --force to replace it.`,
    );
  }
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new OutputError(`Refusing to replace symbolic link at ${resolved}.`);
  }
  const text = serializeExport(format, records);
  writePrivateText(resolved, text, force);
  return {
    filePath: resolved,
    bytes: Buffer.byteLength(text),
    records: records.length,
  };
}

export function serializeExport(
  format: ExportFormat,
  records: Record<string, unknown>[],
): string {
  if (format === "json") return `${JSON.stringify(records, null, 2)}\n`;
  if (format === "ndjson")
    return records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  return serializeCsv(records.map(normalizeRecord));
}

export function inferExportFormat(
  filePath: string | undefined,
  requested: string | undefined,
): ExportFormat {
  const value = requested?.toLowerCase();
  if (value === "json" || value === "ndjson" || value === "csv") return value;
  if (value)
    throw new OutputError("Export format must be json, ndjson, or csv.");
  const extension = filePath ? path.extname(filePath).toLowerCase() : "";
  if (extension === ".json") return "json";
  if (extension === ".csv") return "csv";
  return "ndjson";
}

export function defaultExportPath(
  entity: string,
  format: ExportFormat,
  now = new Date(),
  directory = "exports",
): string {
  const safeEntity = entity.replace(/[^A-Za-z0-9_.-]+/gu, "-");
  const timestamp = now.toISOString().replace(/[:.]/gu, "-");
  return path.join(directory, `${safeEntity}-${timestamp}.${format}`);
}

export function normalizeRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, unwrapValue(value)]),
  );
}

function unwrapValue(value: unknown): unknown {
  if (isRecord(value) && Object.prototype.hasOwnProperty.call(value, "value")) {
    return value.value;
  }
  return value;
}

function serializeCsv(records: Record<string, unknown>[]): string {
  const fields = unionFields(records);
  const lines = [
    fields
      .map((field) => csvCell(neutralizeSpreadsheetFormula(field)))
      .join(","),
  ];
  for (const record of records) {
    lines.push(
      fields.map((field) => csvCell(csvValue(record[field]))).join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

function csvValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return neutralizeSpreadsheetFormula(value);
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return neutralizeSpreadsheetFormula(JSON.stringify(value));
}

export function neutralizeSpreadsheetFormula(value: string): string {
  return /^[\t\r\n ]*[=+\-@]/u.test(value) ? `'${value}` : value;
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\r\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}

function unionFields(records: Record<string, unknown>[]): string[] {
  const fields = new Set<string>();
  for (const record of records) {
    for (const field of Object.keys(record)) fields.add(field);
  }
  return [...fields];
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string")
    return sanitizeTerminal(value).replace(/[\r\n]+/gu, " ");
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return sanitizeTerminal(JSON.stringify(value));
}

function fit(value: string, width: number): string {
  const singleLine = sanitizeTerminal(value).replace(/[\r\n]+/gu, " ");
  const visible =
    singleLine.length > width
      ? `${singleLine.slice(0, Math.max(0, width - 1))}…`
      : singleLine;
  return visible.padEnd(width, " ");
}

function sanitizeTerminal(value: string): string {
  return value.replace(
    // eslint-disable-next-line no-control-regex -- this boundary intentionally removes control bytes.
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu,
    "",
  );
}

function writePrivateText(
  filePath: string,
  text: string,
  force: boolean,
): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(directory).isSymbolicLink()) {
    throw new OutputError(
      `Refusing to write through symbolic-link directory at ${directory}.`,
    );
  }
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temporaryPath, text, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    if (force && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    fs.linkSync(temporaryPath, filePath);
    fs.unlinkSync(temporaryPath);
    if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {
      // Best-effort cleanup.
    }
    if (isNodeError(error) && error.code === "EEXIST") {
      throw new OutputError(
        `Output already exists: ${filePath}. Use --force to replace it.`,
        { cause: error },
      );
    }
    throw new OutputError(`Unable to write export at ${filePath}.`, {
      cause: error,
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNodeError(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error && "code" in value;
}
