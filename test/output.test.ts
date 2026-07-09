import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  neutralizeSpreadsheetFormula,
  renderTable,
  serializeExport,
  writeExport,
} from "../src/output.js";
import { temporaryRoot } from "./helpers.js";

test("CSV export neutralizes spreadsheet formulas and escapes delimiters", () => {
  const csv = serializeExport("csv", [
    {
      Name: { value: '=WEBSERVICE("https://example.invalid")' },
      Note: "hello, world",
    },
    { Name: "+1", Note: "line\nbreak" },
  ]);
  assert.match(csv, /'=WEBSERVICE/u);
  assert.match(csv, /'\+1/u);
  assert.match(csv, /"hello, world"/u);
  assert.match(csv, /"line\nbreak"/u);
  assert.equal(neutralizeSpreadsheetFormula(" ordinary"), " ordinary");
  assert.equal(neutralizeSpreadsheetFormula("  @cmd"), "'  @cmd");
});

test("exports are private and refuse accidental overwrite", (t) => {
  const root = temporaryRoot(t);
  const output = path.join(root, "nested", "records.ndjson");
  const result = writeExport(output, "ndjson", [{ id: 1 }]);
  assert.equal(result.records, 1);
  assert.equal(fs.readFileSync(output, "utf8"), '{"id":1}\n');
  if (process.platform !== "win32")
    assert.equal(fs.statSync(output).mode & 0o777, 0o600);
  assert.throws(
    () => writeExport(output, "ndjson", [{ id: 2 }]),
    /already exists/u,
  );
  writeExport(output, "ndjson", [{ id: 2 }], true);
  assert.equal(fs.readFileSync(output, "utf8"), '{"id":2}\n');
});

test("human table output unwraps Acumatica value objects", () => {
  const table = renderTable([
    { CustomerID: { value: "DEMO001" }, Active: { value: true } },
  ]);
  assert.match(table, /DEMO001/u);
  assert.match(table, /true/u);
  assert.doesNotMatch(table, /\{"value"/u);
});

test("human output strips terminal control sequences and normalizes wrappers once", () => {
  const table = renderTable([
    { Name: { value: { value: "nested" } }, Note: "safe\u001b[31mred" },
  ]);
  assert.match(table, /\{"value":"nested"\}/u);
  // eslint-disable-next-line no-control-regex -- verifies that ESC is removed from terminal output.
  assert.doesNotMatch(table, /\u001b/u);
});
