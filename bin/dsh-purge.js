#!/usr/bin/env node

import { manualApplyProfileError } from "../lib/manual-apply-profile.js";
import * as core from "../lib/core.js";
import * as rules from "../lib/rules.js";

import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

function printStatus(state) {
  const out = [];
  out.push("dsh-purge status");
  out.push("  host / surface " + (state.surface || "web"));
  out.push("  DSH_HOME      " + state.dsh_home);
  if (state.desktop_install) out.push("  Desktop installation       " + state.desktop_install);
  if (state.ai_base) {
    out.push("  Plugin Root / root  " + state.ai_base);
    for (const [key, fp] of Object.entries(state.files)) {
      out.push(`    ${key.padEnd(22)} ${fp}`);
    }
  } else {
    out.push("  Plugin Root / root  " + core.missingAiBaseMessage());
  }
  out.push(`  shim dir      ${state.shim_dir || "not located"}`);
  out.push(`  backup  ${state.has_backup ? "yes" : "no"}`);
  out.push(`  override file       ${state.override_path}`);
  for (const row of state.liangshen_prompt?.files || []) out.push(["  Liang’s tip.",row.status,row.file,row.error].filter(Boolean).join(" "));
  if (state.host_layout) out.push("  Evidence of running access   " + state.host_layout.note);
  if (state.asar_handoff?.phase === "failed") out.push("  Swap failed, disk count is not confirmed loaded " + (state.asar_handoff.detail || ""));
  out.push(`  override status       ${state.override_status}`);
  out.push("");
  out.push(`  patches ${state.patches_applied}/${core.ALL_PATCHES.length} cleaned, ${state.patches_pending} pending`);
  for (const p of core.ALL_PATCHES) {
    const s = state.patch_status[p.id];
    const mark = s === "applied" ? "✓" : s === "pending" ? "✗" : "·";
    out.push(`    ${mark} [#${String(p.id).padEnd(2)}] ${p.name.padEnd(30)} ${p.layer}/${p.layer_en}  -  ${s}`);
    if (p.id === 71) {
      for (const file of state.patch_files?.[71] || []) out.push(`      ${file.status}  ${file.path}`);
    }
  }
  out.push("");
  out.push(`  shim: dsh.cmd=${state.shim_cmd}  dsh.ps1=${state.shim_ps1}  dsh=${state.shim_bin}`);
  return out.join("\n");
}

export async function main(args = process.argv.slice(2), dependencies = {}) {
  const hostCore = dependencies.core || core;
  const hostRules = dependencies.rules || rules;
  const mode = args.find((a) => ["--apply", "--revert", "--uninstall", "--status", "--edit", "--help"].includes(a));

  if (mode === "--help" || args.includes("-h")) {
    console.log(`dsh-purge:
dsh-prorge --status display status
dsh-purge --apply apply all cleaning (tips+code+shim+override)
dsh-purge-revert
dsh-purge --uninstall unmount plugin (used and returned)
dsh-purge --edit Edit Injecting FilePrompt-inject.md
dsh-prorge --help Help`);
    return;
  }

  const state = await hostCore.gatherState();
  console.log(printStatus(state));
  console.log("");

  if (mode === "--apply") {
    let failed = false;
    if (!state.ai_base) {
      console.log("[ERROR] " + hostCore.missingAiBaseMessage());
      process.exit(1);
    }
    const profileError = manualApplyProfileError(state);
    if (profileError) {
      console.error("[ERROR] " + profileError);
      process.exitCode = 1;
      return;
    }
    const inject = hostRules.resolveInjectText(state.dsh_home);
    if (!inject.text) {
      console.log("[ERROR] both the prompt and the rule set are empty, a prompt must be added first");
      process.exit(1);
    }
    const { hosts, report } = await hostCore.applyPatchesAllHosts(hostCore.ALL_PATCHES, {
      preserveClientBundles: false,
      forApply: true,
    });
    for (const h of hosts) console.log(`  surface / host → ${h.aiBase}`);
    for (const r of report) {
      const m = r.status === "applied" ? "✓ cleaned" : r.status === "already" ? "- already current" : r.status === "missing_file" ? "⚠ file missing" : `✗ ${r.status}`;
      console.log(`  ${m} patch #${String(r.patch_id).padEnd(2)} ${r.name}`);
    }
    const summary = hostCore.summarizeApplyReport(report);
    failed = summary.failed.length > 0;
    const flashHost = hosts[0]?.aiBase || state.ai_base;
    const flash = hostCore.silenceCmdFlash(flashHost);
    console.log(`  cmd-flash=${flash.entry} phase-1=${flash.phase1} ok=${flash.ok}`);
    for (const row of flash.liangshenDetails?.files || []) console.log(["  Liang’s tip.",row.status,row.file,row.error].filter(Boolean).join(" "));
    if (flash.ok === false) failed = true;
    if (hosts.length > 1) {
      console.log(`  multi-host: ${hosts.length} @deepseek-ai copies cleaned`);
    }
    console.log(inject.source === "rule"
      ? "  - Use the current ruleset and do not rewrite the hint file"
      : "  - Use an existing hint file");
    if (state.shim_dir) {
      const r = await hostCore.patchShim(state.shim_dir);
      for (const [fname, st] of Object.entries(r)) {
        if (typeof st === "string" && /^(error:|write_error|failed)/.test(st)) failed = true;
        if (st === "patched") console.log(`  ✓ shim ${fname} injected`);
        else if (st === "already_patched") console.log(`  - shim ${fname} already injected`);
        else if (st === "missing") console.log(`  - shim ${fname} missing`);
        else console.log(`  ⚠ shim ${fname}: ${st}`);
      }
    } else {
      console.log("  ⚠ Unlocated shim directory, skip injection");
    }
    console.log("");
    if (failed) {
      console.error("Apply incomplete / Apply incomplete. Please address the above error; restarting cannot fix writing failed.");
      process.exitCode = 1;
    } else console.log("All done. Restart dsh to take effect.");
  } else if (mode === "--revert") {
    let failed = false;
    if (state.ai_base || hostCore.enumeratePatchAiBases().length) {
      const { reverted, errors } = await hostCore.revertAllHosts();
      if (errors.length) failed = true;
      for (const p of reverted) console.log(`  ✓ reverted ${p}`);
      for (const [p, e] of errors) console.log(`  ⚠ revert failed ${p}: ${e}`);
      if (reverted.length === 0) console.log("  - No patch backup to restore / no watch backup");
    }
    if (state.shim_dir) {
      const r = await hostCore.revertShim(state.shim_dir);
      for (const [fname, st] of Object.entries(r)) {
        if (typeof st === "string" && /^error:/.test(st)) failed = true;
        if (st === "reverted" || st === "stripped_inject") console.log(`  ✓ shim ${fname}: ${st}`);
        else console.log(`  - shim ${fname}: ${st}`);
      }
    }
    console.log("");
    if (failed) {
      console.error("Rescroll Unfinished / Revert incomplete. Original file and failed backup reservation, please handle the above error.");
      process.exitCode = 1;
    } else console.log("Revert done. Restart dsh to restore.");
    console.log("note: prompt-inject.md kept (user file)");
  } else if (mode === "--uninstall") {
    const { uninstallPurge, finishUninstallCleanup } = await import("../lib/uninstall.js");
    const result = await finishUninstallCleanup(await uninstallPurge());
    if (result.applied) console.log("  Patches were detected and returned to the original version.");
    else console.log("  No applied patches have been detected and plugin files are still cleared.");
    if (result.override?.removed) console.log(`  removed ${result.override.path}`);
    if (result.stripped?.length) console.log(`  removed from profile: ${result.stripped.join(", ")}`);
    for (const e of result.errors || []) console.log(`  ⚠ ${e}`);
    if (!result.ok) {
      console.log("  Unloading was not complete: please check the restoration, write-off or document clean-up errors above.");
      process.exit(1);
    }
    console.log("");
    console.log("uninstall complete. restart dsh.");
  } else if (mode === "--edit") {
    const r = hostCore.editOverride(state.dsh_home);
    if (!r.ok && r.needCreate) {
      await hostCore.installOverride(state.dsh_home, true);
      console.log(`  ✓ created the default inject file: ${state.override_path}`);
      hostCore.editOverride(state.dsh_home);
    } else {
      console.log(`  → opened ${r.editor} on the inject file: ${r.path}`);
    }
    console.log("  Restart dsh after editing.");
  } else {
    console.log("no cleaning by default; use --apply to apply it.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main().catch((e) => {
  console.error("[dsh-purge] error:", e);
  process.exit(1);
});
