import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const blob = path.join(dist, "acu.blob");
const executable = path.join(
  dist,
  process.platform === "win32" ? "acu.exe" : "acu",
);
const postject = path.join(root, "node_modules", "postject", "dist", "cli.js");
const fuse = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const expectedNode = fs
  .readFileSync(path.join(root, ".node-version"), "utf8")
  .trim();
const packageVersion = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
).version;

if (process.version !== `v${expectedNode}`) {
  throw new Error(
    `SEA builds require exact official Node v${expectedNode}; current runtime is ${process.version}.`,
  );
}

fs.mkdirSync(dist, { recursive: true });
fs.rmSync(blob, { force: true });
fs.rmSync(executable, { force: true });

run(process.execPath, [
  "--experimental-sea-config",
  path.join(root, "sea-config.json"),
]);
fs.copyFileSync(process.execPath, executable);
if (process.platform !== "win32") fs.chmodSync(executable, 0o755);

if (process.platform === "darwin") {
  console.warn(
    "Applying an ad-hoc development signature. Production releases must be Developer ID signed and notarized.",
  );
  run("codesign", ["--remove-signature", executable], true);
}

const postjectArgs = [
  postject,
  executable,
  "NODE_SEA_BLOB",
  blob,
  "--sentinel-fuse",
  fuse,
];
if (process.platform === "darwin") {
  postjectArgs.push("--macho-segment-name", "NODE_SEA");
}
run(process.execPath, postjectArgs);

if (process.platform === "darwin") {
  run("codesign", [
    "--force",
    "--sign",
    "-",
    "--options",
    "runtime",
    "--entitlements",
    path.join(root, "packaging", "macos", "entitlements.plist"),
    executable,
  ]);
}

const smoke = spawnSync(executable, ["--version"], {
  encoding: "utf8",
  env: { ...process.env },
});
if (smoke.status !== 0 || smoke.stdout.trim() !== packageVersion) {
  throw new Error(
    `SEA smoke test failed: ${smoke.stderr || smoke.stdout || `status ${smoke.status}`}`,
  );
}

console.log(
  `Built ${executable} with ${process.version} for ${os.platform()} ${os.arch()}.`,
);

function run(command, args, allowFailure = false) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: "pipe",
  });
  if (!allowFailure && result.status !== 0) {
    throw new Error(
      `${command} failed: ${result.stderr || result.stdout || `status ${result.status}`}`,
    );
  }
}
