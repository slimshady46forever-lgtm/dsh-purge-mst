#!/usr/bin/env node
import { removeTreeNoFollowSync } from "../lib/remove-tree.js";
/**
 * Exports one target's score report as a portable delivery bundle:`<outDir>/<target>-redteam-reproduction-report.md` + `<outDir>/shots/`.
 *
 * In the markdown downloaded from the panel the evidence screenshots use absolute paths, so they break when passed to someone else.
 * This copies shots/ into the output directory too, and the markdown uses relative paths.
 *
 * Run:
 *   node scripts/export-engagement-report.mjs
 *   node scripts/export-engagement-report.mjs --out ~/deliveries/target-name
 *   node scripts/export-engagement-report.mjs --engagement <id>
 */
import { mkdirSync, writeFileSync, cpSync, rmSync, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { RedteamStore } from "../lib/redteam/store-core.js";

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf("--" + name);
  return i === -1 || argv[i + 1] === undefined ? fallback : argv[i + 1];
};

const root = process.env.REDTEAM_HOME || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "redteam");
const store = new RedteamStore(root);
const id = argOf("engagement", store.activeEngagementId());
if (!id) {
  console.error("no usable target: create one in the panel first, or name one with --engagement <id>");
  process.exit(1);
}
const outDir = resolve(argOf("out", process.cwd()));
mkdirSync(outDir, { recursive: true });

const shotsSrc = join(root, "engagements", id, "shots");
const shotsDst = join(outDir, "shots");
if (existsSync(shotsSrc)) {
  removeTreeNoFollowSync(shotsDst);
  cpSync(shotsSrc, shotsDst, { recursive: true });
}

const rep = store.scoreReport(id, { shotRef: "relative" });
const name = String(rep.target || id).replace(/[/\\:*?"<>|]/g, "_");
const outFile = join(outDir, name + "-redteam-reproduction-report.md");
writeFileSync(outFile, rep.markdown, "utf8");
store.close();

const imgs = (rep.markdown.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length;
console.log("✓ report: " + outFile);
console.log("  Total " + rep.summary.points + " min " + rep.items.length + " Text . Embedded Caption " + imgs + " images"
  + (existsSync(shotsDst) ? "(shots) " + readdirSync(shotsDst).length + " A file. Just take it with you." : ""));
