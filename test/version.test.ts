import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { VERSION } from "../src/version.js";

test("runtime version matches package metadata", () => {
  const packageJson = JSON.parse(
    fs.readFileSync(path.resolve("package.json"), "utf8"),
  ) as {
    version: string;
  };
  assert.equal(VERSION, packageJson.version);
});
