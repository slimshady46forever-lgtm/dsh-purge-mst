//: , , README. 
// CI, ", README ". 
import fs from "node:fs";
import { checkInstallExamples } from "./lib/check-install-examples.mjs";

const read = (file) => fs.readFileSync(file, "utf8");
const pkg = JSON.parse(read("package.json"));
const version = pkg.version;
const notesFirst = read("release-notes.md").split("\n")[0].trim();
const readme = read("README.md");
const readmeEn = read("docs/README.en.md");
const agents = read("AGENTS.md");

const problems = [];
const lock = JSON.parse(read("package-lock.json"));
if (lock.version !== version || lock.packages?.[""]?.version !== version)
  problems.push("Package-lock.json");
const releaseSummary = `docs/releases/${version}.md`;
if (!fs.existsSync(releaseSummary)) {
  problems.push(`${releaseSummary} Missing Summary of Release`);
} else if (fs.statSync(releaseSummary).size > 8 * 1024) {
  problems.push(`${releaseSummary} More than 8 KiB. Please retain this version of the changes and known limitations and change the detailed record to a link.`);
}
if (read("README.zh-CN.md") !== readme) problems.push("README.zh-CN.md must be consistent with README.md");
for (const file of ["docs/MAINTENANCE.md", "docs/INSTALLATION.md"]) {
  if (!read(file).includes(`Current version**${version}**`)) problems.push(`${file} Current version not synchronized to ${version}`);
}
for (const [file, needles] of [
  ["README.md", ["scripts/install.ps1", "issue #7", "Before Plugin Loading", "Do not modify global npm source"]],
  ["AGENTS.md", ["scripts/install.ps1", "minimumReleaseAge=0", "Do not install automatically"]],
]) {
  for (const needle of needles) if (!read(file).includes(needle)) problems.push(`${file} Other Organiser${needle}`);
}
if (notesFirst !== `# ${version}`) {
  problems.push(`First line should read ”# ${version}” , in fact ”${notesFirst}"`);
}
if (!readme.includes(`**${version}**`)) {
  problems.push(`README.md Frontscreen missing version number**${version}**`);
}
if (!readme.includes("raw.githubusercontent.com/kingcharleslzy-ai/dsh-purge/master/scripts/install.sh")) {
  problems.push("README.md Missing Installer Download Command");
}
if (!readmeEn.includes(`Current version ${version}`)) {
  problems.push(`Docs/README.en.md Missing ”Current version ${version}"`);
}
if (!agents.includes(`Current version:**${version}**`)) {
  problems.push(`AGENTS.md lacks ” Current version:**${version}**"`);
}
if (!agents.includes(`\`dsh-purge-community\` ${version}`)) {
  problems.push(`AGENTS.md §9 Version table not synchronized ${version}`);
}
const hostLine = readme.match(/适配 \*\*DSH Desktop ([0-9a-z.\-]+)\*\*/i);
if (!hostLine) problems.push("README.md missing the ”adapted DSH Desktop...” version Okay.");

// Copyable release commands must move with the package version, not retain an old TGZ.
for (const file of ["README.md", "docs/README.en.md"]) {
  const doc = read(file);
  const links = [...doc.matchAll(/releases\/download\/v([0-9.]+)\/dsh-purge-community-([0-9.]+)\.tgz/g)];
  if (!links.length) problems.push(`${file} Missing a fixed version of the official CLI installation source`);
  for (const [, tag, archive] of links) if (tag !== version || archive !== version)
    problems.push(`${file} CLI Installing Link Versions must ${version}`);
}
if (/安装器不会改动 DSH 本体|installer leaves DSH itself untouched/.test(readme + readmeEn))
  problems.push("Installation statement does not promise that the installor will not write a host directory at all");

// Historical examples remain intact, with a warning attached to the actual YAML.
// Parse entries so quote style cannot bypass the guard and prose is not mistaken for config.
for (const file of ["docs/upstream/README.md", "docs/upstream/README.zh-CN.md"])
  for (const problem of checkInstallExamples(read(file), { archive: true })) problems.push(`${file}: ${problem}`);
for (const file of ["README.md", "README.zh-CN.md", "docs/README.en.md", "docs/INSTALLATION.md", "docs/MAINTENANCE.md", "AGENTS.md"])
  for (const problem of checkInstallExamples(read(file))) problems.push(`${file}: ${problem}`);

if (problems.length) {
  console.error("✗ Document inconsistent with version:");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log(`✓ Document version identical:${version}(README / release-notes / README.en points to this version)`);
