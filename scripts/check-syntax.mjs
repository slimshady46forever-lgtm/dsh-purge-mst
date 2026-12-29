#!/usr/bin/env node
/**
 * Parse every maintained JavaScript module without loading or executing it.
 * This catches syntax and packaging mistakes; it is not a runtime test.
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = ["bin", "lib", "scripts", "test"];
const rootFiles = ["client.js"];
const extensions = new Set([".js", ".mjs", ".cjs"]);
const skipDirs = new Set([".git", "node_modules", "dist", "coverage", ".scratch", "tmp"]);

function collect(relative) {
  const absolute = path.join(root, relative);
  const stat = statSync(absolute);
  if (stat.isDirectory()) {
    return readdirSync(absolute, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((entry) => {
        if (entry.isSymbolicLink() || (entry.isDirectory() && skipDirs.has(entry.name))) return [];
        return collect(path.join(relative, entry.name));
      });
  }
  if (stat.isFile() && extensions.has(path.extname(relative).toLowerCase())) return [relative];
  return [];
}

const files = [...rootFiles, ...roots.flatMap(collect)].sort((a, b) => a.localeCompare(b));
const failures = [];

for (const relative of files) {
  const result = spawnSync(process.execPath, ["--check", relative], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || `exit ${result.status}`;
    failures.push(`${relative}: ${detail}`);
  }
}

if (failures.length) {
  console.error(`Syntax check failed for ${failures.length} of ${files.length} module(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Syntax check passed: ${files.length} JavaScript modules parsed; none executed.`);
