#!/usr/bin/env node
/**
 * Offline release validation for the private-preview source repository.
 * It reads files and runs the syntax checker only; it never installs into DSH.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const notes = [];
const check = (condition, message) => { if (!condition) errors.push(message); };

const packagePath = path.join(root, "package.json");
let pkg;
try {
  pkg = JSON.parse(readFileSync(packagePath, "utf8"));
} catch (error) {
  console.error(`Cannot read package.json: ${error.message}`);
  process.exit(1);
}

// Identity, publication, and maintained scripts.
check(pkg.name === "dsh-purge-community", "Runtime package name must remain dsh-purge-community.");
check(pkg.version === "1.7.33-dsh021-en.5", "Fork version changed; update the version policy and release notes together.");
check(pkg.private === true, "package.json must stay private until the public-release checklist is complete.");
check(pkg.license === "MIT", "The fork must retain the MIT license.");
check(pkg.engines?.node === ">=18", "Declared Node.js baseline should remain >=18.");
check(pkg.repository?.url?.includes("slimshady46forever-lgtm/dsh-purge-mst"), "Repository URL must point to this fork.");
check(pkg.dsh?.install?.git === "https://github.com/slimshady46forever-lgtm/dsh-purge-mst.git", "DSH install metadata must point to this fork.");
for (const name of ["validate", "check:syntax", "test", "check", "pack:local"]) {
  check(typeof pkg.scripts?.[name] === "string" && pkg.scripts[name].length > 0, `Missing maintained script: ${name}`);
  if (pkg.scripts?.[name]?.startsWith("node ")) {
    const targets = pkg.scripts[name].split(/\s+/).filter((part) => /\.(?:m?js|cjs)$/i.test(part));
    for (const target of targets) {
      check(existsSync(path.join(root, target)), `Script "${name}" points to missing file ${target}.`);
    }
  }
}
check(!Object.values(pkg.scripts || {}).some((value) => /\bnpm\s+publish\b/.test(value)), "No package script may publish automatically.");
notes.push(`Package ${pkg.name}@${pkg.version}`);

// Every declared export must exist and stay inside the package root.
const exportTargets = [];
function visitExports(value, key) {
  if (typeof value === "string") exportTargets.push([key, value]);
  else if (value && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value)) visitExports(child, `${key} → ${childKey}`);
  } else errors.push(`Invalid export target for ${key}.`);
}
for (const [key, value] of Object.entries(pkg.exports || {})) visitExports(value, key);
check(exportTargets.length > 0, "The package must declare its runtime exports.");
for (const [key, target] of exportTargets) {
  if (target === "./package.json") continue;
  const normalized = path.normalize(target);
  check(!normalized.startsWith("..") && !path.isAbsolute(normalized), `Export ${key} escapes the package root.`);
  check(existsSync(path.join(root, normalized)), `Export ${key} points to missing target ${target}.`);
}
const mainTarget = typeof pkg.main === "string" ? pkg.main : "";
check(mainTarget && existsSync(path.join(root, mainTarget)), "Declared main entry is missing.");
notes.push(`${exportTargets.length} export targets resolved`);

// Curated documentation and package allowlist.
const required = [
  "README.md", "LICENSE", "NOTICE.md", "CONTRIBUTORS.md", "CONTRIBUTING.md", "CODE_OF_CONDUCT.md",
  "SECURITY.md", "SUPPORT.md", "CHANGELOG.md", "ROADMAP.md", ".github/workflows/ci.yml",
  ".github/PULL_REQUEST_TEMPLATE.md", "docs/ARCHITECTURE.md", "docs/FORK_NOTES.md", "docs/DEVELOPMENT.md",
  "docs/SECURITY_MODEL.md", "docs/TESTING.md", "docs/RELEASE.md", "assets/brand-banner.svg",
  "docs/reference/upstream-package.json", "docs/reference/upstream-packaged-README.en.md"
];
for (const file of required) check(existsSync(path.join(root, file)), `Required repository file missing: ${file}`);
for (const included of ["lib", "bin", "scripts", "client.js", "cordis.patch.yml", "README.md", "LICENSE", "NOTICE.md"]) {
  check(Array.isArray(pkg.files) && pkg.files.includes(included), `package.json files allowlist is missing ${included}.`);
}
check(!existsSync(path.join(root, "AGENTS.md")), "Root AGENTS.md should be archived under docs/reference, not active at root.");
check(!existsSync(path.join(root, "README.zh-CN.md")), "Packaged Chinese README should be archived under docs/reference, not active at root.");
check(existsSync(path.join(root, "docs/reference/upstream-packaged-AGENTS.md")), "Archived upstream instructions are missing.");

// Check local links in maintainer-authored Markdown only. Packaged upstream
// guides kept under docs/ (and the archived docs/reference material) are evidence,
// not maintained fork documentation; their historical relative links may be stale.
const curated = [
  "README.md", "SECURITY.md", "SUPPORT.md", "CONTRIBUTING.md", "CODE_OF_CONDUCT.md",
  "CHANGELOG.md", "ROADMAP.md", "docs/ARCHITECTURE.md", "docs/FORK_NOTES.md",
  "docs/DEVELOPMENT.md", "docs/TESTING.md", "docs/RELEASE.md", "docs/SECURITY_MODEL.md",
  "docs/UNLOCKED_MODE.md", "docs/OPERATOR_RUNBOOK.md", "docs/UI_DESIGN.md", "docs/LIVE_HOST_ACCEPTANCE.md", "docs/UNLOCKED_MODE_UI.md",
];
for (const relative of curated) check(existsSync(path.join(root, relative)), `Curated Markdown missing: ${relative}`);
let linkCount = 0;
for (const relative of curated) {
  const source = readFileSync(path.join(root, relative), "utf8");
  const withoutFences = source.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const links = [...withoutFences.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)].map((match) => match[1]);
  for (const raw of links) {
    if (!raw || raw.startsWith("#") || /^(https?:|mailto:|data:)/i.test(raw)) continue;
    const cleaned = decodeURIComponent(raw.split("#")[0].split("?")[0]);
    if (!cleaned) continue;
    linkCount += 1;
    const target = path.resolve(path.dirname(path.join(root, relative)), cleaned);
    const inside = target === root || target.startsWith(root + path.sep);
    if (!inside || !existsSync(target)) errors.push(`${relative}: broken or outward local link ${raw}`);
  }
}
notes.push(`${curated.length} curated Markdown files, ${linkCount} local links checked`);

// Run the parser sweep as part of validate so documented commands match behavior.
const syntax = spawnSync(process.execPath, [path.join(root, "scripts/check-syntax.mjs")], {
  // The syntax sweep starts one parser process per module. Leave headroom for
  // cold or contended desktop hosts; the CI job's own timeout still bounds it.
  cwd: root, encoding: "utf8", timeout: 600_000, windowsHide: true,
});
if (syntax.status !== 0) errors.push(`Syntax check failed: ${(syntax.stderr || syntax.stdout || syntax.error?.message || "unknown error").trim()}`);
else notes.push("JavaScript syntax sweep passed");

if (errors.length) {
  console.error(`Validation failed with ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log("DSH Purge MST source validation passed.");
for (const note of notes) console.log(`- ${note}`);
console.log("- No host installation was modified.");
