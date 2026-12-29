#!/usr/bin/env node
/** Build an unsigned local inspection tarball. Never publishes or installs it. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "dist");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
if (pkg.private !== true) {
  console.error("Local packing expects the private-preview guard in package.json.");
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// Run npm's JavaScript CLI with the current Node binary. Spawning npm.cmd
// directly with shell:false fails on current Windows Node releases.
const bundledNpm = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const npmCli = process.env.npm_execpath?.endsWith(".js") ? process.env.npm_execpath : bundledNpm;
if (!existsSync(npmCli)) {
  console.error("Cannot locate the npm JavaScript CLI. Run through npm or install npm with Node.js.");
  process.exit(1);
}
const result = spawnSync(process.execPath, [npmCli, "pack", "--ignore-scripts", "--pack-destination", out], {
  cwd: root, stdio: "inherit", shell: false, windowsHide: true,
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);
const tarballs = readdirSync(out).filter((name) => name.endsWith(".tgz"));
for (const name of tarballs) {
  const data = readFileSync(path.join(out, name));
  console.log(`Local preview artifact: ${name}`);
  console.log(`SHA-256: ${createHash("sha256").update(data).digest("hex")}`);
}
console.log("Unsigned local artifact only. Nothing was published or installed.");
