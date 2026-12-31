import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { root, read } from "./helpers.mjs";

const pkg = JSON.parse(read("package.json"));
const ci = read(".github/workflows/ci.yml");
const ignore = read(".gitignore");

test("publication is blocked by default while local packing stays available", () => {
  assert.equal(pkg.private, true);
  assert.equal(pkg.scripts["pack:local"], "node scripts/pack-local.mjs");
  assert.ok(!Object.values(pkg.scripts).some((value) => /\bnpm\s+publish\b/.test(value)));
  assert.match(read("scripts/pack-local.mjs"), /--ignore-scripts/);
  assert.match(read("scripts/pack-local.mjs"), /Nothing was published or installed/);
  assert.match(read("docs/RELEASE.md"), /npm publish/);
});

test("release files and runtime state cannot quietly enter the tree", () => {
  for (const pattern of ["node_modules/", "dist/", "*.tgz", ".env", "*.sqlite", "*.db", "*.log", "*.pem", "*.key", "*.asar", "coverage/", "tmp/"]) {
    assert.ok(ignore.split(/\r?\n/).includes(pattern), `Missing ignore rule: ${pattern}`);
  }
  const attributes = read(".gitattributes");
  assert.match(attributes, /client\.js\s+linguist-generated=true/);
  assert.match(attributes, /lib\/asset-table\.js\s+linguist-generated=true/);
});

test("CI is read-only, locked, non-publishing, and runs on both desktop platforms", async () => {
  const { parse } = await import("yaml");
  const workflow = parse(ci);
  assert.equal(workflow.permissions.contents, "read");
  assert.ok(workflow.on.push || workflow.on?.push);
  assert.ok(!ci.includes("pull_request_target"));
  assert.ok(!ci.includes("npm publish"));
  const job = workflow.jobs.verify;
  assert.equal(job["timeout-minutes"], 15);
  assert.ok(job.strategy.matrix.os.includes("ubuntu-latest"));
  assert.ok(job.strategy.matrix.os.includes("windows-latest"));
  const commands = job.steps.map((step) => step.run || "").join("\n");
  for (const expected of ["npm ci --ignore-scripts", "npm run validate", "npm test", "npm run pack:local"]) {
    assert.ok(commands.includes(expected), expected);
  }
  const upload = job.steps.find((step) => String(step.uses || "").startsWith("actions/upload-artifact@"));
  assert.ok(upload);
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.equal(upload.with["retention-days"], 7);
});

test("curated source contains no live credential-shaped values or personal workspace paths", () => {
  const curated = [
    "README.md", "SECURITY.md", "SUPPORT.md", "CONTRIBUTING.md", "CODE_OF_CONDUCT.md", "NOTICE.md", "CHANGELOG.md", "ROADMAP.md",
    "docs/SECURITY_MODEL.md", "docs/ARCHITECTURE.md", "docs/FORK_NOTES.md", "docs/DEVELOPMENT.md", "docs/TESTING.md", "docs/RELEASE.md",
    "docs/UNLOCKED_MODE.md", "docs/OPERATOR_RUNBOOK.md", "docs/UI_DESIGN.md", "docs/LIVE_HOST_ACCEPTANCE.md", "docs/UNLOCKED_MODE_UI.md",
    "lib/unlocked-ui.js", "lib/unlocked-ui/index.html", "lib/unlocked-ui/app.js", "lib/unlocked-ui/app.css", "test/unlocked-ui.test.mjs",
    "scripts/validate-fork.mjs", "scripts/check-syntax.mjs", "scripts/pack-local.mjs",
    "test/repository.test.mjs", "test/local-patches.test.mjs", "test/release-safety.test.mjs", "test/asar-fixtures.test.mjs",
  "test/reapply-state.test.mjs", "test/reapply-lock.test.mjs", "test/runtime-steering.test.mjs", "test/refusal-protocol.test.mjs", "test/refusal-lifecycle.test.mjs", "test/refusal-reasoning.test.mjs", "test/refusal-recovery.test.mjs", "test/refusal-quality.test.mjs", "test/refusal-multilingual.test.mjs", "test/continuity-dsh-contract.test.mjs", "test/refusal-host-dispatch.test.mjs", "test/runtime-ordering.test.mjs", "test/universal-guidance.test.mjs", "test/skills-import-guard.test.mjs", "test/host-write-guard.test.mjs", "test/host-control-routes.test.mjs", "test/http-response.test.mjs", "test/http-body.test.mjs", "test/http-request-order.test.mjs", "test/redteam-ui-http.test.mjs", "test/redteam-update-http.test.mjs", "test/redteam-public-errors.test.mjs", "test/redteam-knowledge.test.mjs", "test/redteam-poc-persistence.test.mjs", "test/redteam-attachments.test.mjs", "test/redteam-prompt-state.test.mjs", "test/redteam-prompt-boundaries.test.mjs", "test/redteam-stage-migration.test.mjs", "test/redteam-config-state.test.mjs", "test/redteam-score-persistence.test.mjs", "test/redteam-skill-boundaries.test.mjs", "test/redteam-evidence-ledger.test.mjs", "test/redteam-import-bundle.test.mjs", "test/rules-reset.test.mjs", "test/redteam-atomic-write.test.mjs", "test/hooks-deny-atomic-write.test.mjs", "test/hooks-deny-settings-state.test.mjs", "test/anchors-overrides-state.test.mjs", "test/redteam-nuclei-index.test.mjs", "test/redteam-engagement-state.test.mjs", "test/offense-payloads-state.test.mjs",
    "lib/reapply-lock.js", "lib/reapply.js", "lib/refusal-recovery.js", "lib/refusal-stream.js", "lib/skills.js", "lib/host-write-guard.js", "lib/http-public-errors.js", "lib/http-response.js", "lib/http-body.js", "lib/http-request-order.js", "lib/request-authority.js", "lib/redteam/public-errors.js", "lib/redteam/ui.js",
  ];
  for (const relative of curated) {
    const text = read(relative);
    assert.ok(!/C:\\Users\\|OneDrive\\Belgeler|AppData\\Roaming/i.test(text), `Machine-specific path in ${relative}`);
    assert.ok(!/\b(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{30,})\b/.test(text), `Credential-shaped value in ${relative}`);
  }
});

test("security reporting guidance and support templates are present", () => {
  for (const relative of [
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/feature_request.yml",
    ".github/ISSUE_TEMPLATE/config.yml",
    "docs/reference/upstream-package.json",
  ]) assert.equal(existsSync(path.join(root, relative)), true, relative);
  const security = read("SECURITY.md");
  assert.match(security, /Do not open a public issue/i);
  assert.match(security, /private vulnerability reporting/i);
});
