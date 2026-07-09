import fs from "node:fs";

const requestedTag = process.argv[2];
const packageJson = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const expectedTag = `v${packageJson.version}`;

if (requestedTag !== expectedTag) {
  throw new Error(
    `Release tag ${requestedTag ?? "<missing>"} does not match package version ${expectedTag}.`,
  );
}
if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(requestedTag)) {
  throw new Error(
    `Release tag ${requestedTag} is not valid semantic version syntax.`,
  );
}

console.log(`Verified release ${requestedTag}.`);
