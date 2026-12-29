import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./core.js";
import { atomicWriteSync } from "./atomic-files.js";
import { withReapplyLock } from "./reapply-lock.js";

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
// These small alignment stamps drive restart/reapply decisions. Publish complete
// replacements (and sync them where the platform supports directory fsync) rather
// than exposing an empty or truncated record to the next startup.
const STAMP_WRITE_OPTIONS = Object.freeze({ mode: 0o600, durable: true, durableDirectory: true });

function pluginVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "package.json"), "utf8"));
    return String(pkg.version || "");
  } catch {
    return "";
  }
}

function installedRevPath() {
  return path.join(core.findDshHome(), "dsh-purge", "installed-rev");
}

function installedRev() {
  try {
    return fs.readFileSync(installedRevPath(), "utf8").trim();
  } catch {
    return "";
  }
}

function appliedStampPath() {
  return path.join(core.findDshHome(), "dsh-purge", "applied.json");
}

function settleGuardPath() {
  return path.join(core.findDshHome(), "dsh-purge", "settle-restart.guard");
}

export function readAppliedStamp() {
  try {
    const raw = JSON.parse(fs.readFileSync(appliedStampPath(), "utf8"));
    return {
      version: String(raw.version || ""),
      sha: String(raw.sha || ""),
    };
  } catch {
    return null;
  }
}

function sameRev(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  // git sha; apply: <version>. 
  const isSha = /^[0-9a-f]{7,40}$/i.test(a) && /^[0-9a-f]{7,40}$/i.test(b);
  if (!isSha) return false;
  return a.startsWith(b) || b.startsWith(a);
}

function isApplyPlaceholder(sha) {
  const text = String(sha || "");
  return text.startsWith("apply:") || text === "applied";
}

function applyPlaceholderVersion(sha) {
  const m = String(sha || "").trim().match(/^apply:(.+)$/);
  return m ? m[1] : "";
}

function refreshStaleApplyPlaceholder(sha) {
  const ver = pluginVersion();
  const oldVer = applyPlaceholderVersion(sha);
  if (oldVer && ver && oldVer !== ver) return `apply:${ver}`;
  return String(sha || "").trim();
}

/** A manual apply may never have written installed-rev; an empty sha makes settle judge it unaligned forever and restart endlessly.  */
export function resolveApplySha(explicit) {
  const wanted = String(explicit == null ? "" : explicit).trim();
  if (wanted) return refreshStaleApplyPlaceholder(wanted) || wanted;
  const rev = installedRev();
  if (rev) return refreshStaleApplyPlaceholder(rev) || rev;
  const ver = pluginVersion();
  return ver ? `apply:${ver}` : "applied";
}

function writeInstalledRev(sha) {
  const value = String(sha || "").trim();
  if (!value) return;
  const fp = installedRevPath();
  atomicWriteSync(fp, `${value}\n`, "utf8", STAMP_WRITE_OPTIONS);
}

function writeAppliedStamp(sha) {
  const fp = appliedStampPath();
  atomicWriteSync(fp, `${JSON.stringify({
    version: pluginVersion(),
    sha: String(sha || "").trim(),
    at: new Date().toISOString(),
  }, null, 2)}\n`, "utf8", STAMP_WRITE_OPTIONS);
}

/** When the current plugin version matches the version of the patches already written, startup does not need to restore and re-apply.  */
export function stampMatches(stamp, version, rev) {
  if (!stamp || !stamp.version || stamp.version !== version) return false;
  // sha being empty means the stamp is incomplete (an empty string was written by mistake once) and must not count as aligned (#56) . 
  if (!stamp.sha) return false;
  const current = String(rev || "").trim();
  if (!current) return true;
  // When a manual-apply placeholder stamp coexists with a later git rev only trust version, to avoid another pointless restart. 
  if (isApplyPlaceholder(stamp.sha) || isApplyPlaceholder(current)) return true;
  if (!sameRev(current, stamp.sha)) return false;
  return true;
}

/**
 * stamp The stamp matches, but the host was pushed back to sealed / by an official update and the cleanup marker is gone, so it still counts as unaligned (#57) . 
 * Not finding the plugin root (web early web startup, pure CLI) does not mean the patches are lost, otherwise it would re-apply+and restart forever (#59) . 
 */
export function hostStillHasAppliedPatches() {
  try {
    if (core.desktopAsarStillSealed()) return false;
  } catch {
    /* Not the desktop surface */
  }
  try {
    const aiBase = core.findAiBase();
    if (!aiBase) return true;
    return core.hostCleanMarkersPresent(aiBase);
  } catch {
    return true;
  }
}

/** sha Only when the host is neither sealed nor clearly missing markers is an in-place stamp heal allowed. */
export function canHealEmptyStamp({ sealed = false, hasAiBase = false, markersPresent = false } = {}) {
  if (sealed) return false;
  if (hasAiBase && !markersPresent) return false;
  return true;
}

export function patchesMatchInstall() {
  if (!stampMatches(readAppliedStamp(), pluginVersion(), installedRev())) return false;
  return hostStillHasAppliedPatches();
}

/**
 * Checking every patch for real::patchStatus showing "pending" is the only proof that there is real work to do. 
 * hostCleanMarkersPresent Only checking whether any cleanup marker exists,cannot notice DSH after a DSH self-upgrade,
 * agent-loop this kind of file being replaced wholesaleI don’t know.#74/#87 marker markers all gone: that drift. 
 */
export async function hostPatchesStillPending() {
  try {
    const aiBase = core.findAiBase();
    if (!aiBase) return false;
    const status = await core.patchStatus(aiBase);
    return Object.values(status).some((row) => row === "pending");
  } catch {
    return false;
  }
}

/** fast path Even when it passes, do another per-patch pending real check,so that DSH upgrade marker drift never blocks re-applying forever.  */
export async function patchesMatchInstallStrict() {
  if (!patchesMatchInstall()) return false;
  if (await hostPatchesStillPending()) return false;
  return true;
}

/**
 * The cleanup is still on the host, only the version stamp is old. Startup must not, because of that, revertAll, 
 * otherwise after the user clicks Apply and restarts, the page goes back to asking for a fresh cleanup”. 
 */
export async function hostCleanEnoughToKeep() {
  let aiBase = "";
  try {
    aiBase = core.findAiBase() || "";
  } catch {
    return false;
  }
  if (!aiBase || !core.hostCleanMarkersPresent(aiBase)) return false;
  const status = await core.patchStatus(aiBase);
  // "pending": "unmatched" (strictFiles), 
  // "", "". 
  return !Object.values(status).some((row) => row === "pending" || row === "unmatched");
}

/** applied stamp present but the host is sealed again asar / and the cleanup markers are gone: the panel shows patches lost (#57). Not finding the root does not count as lost. */
export function patchesLostAfterHostReset() {
  const stamp = readAppliedStamp();
  if (!stamp?.version || !stamp?.sha) return false;
  try {
    if (core.desktopAsarStillSealed()) return true;
  } catch {
    /* Not the desktop surface */
  }
  try {
    const aiBase = core.findAiBase();
    if (aiBase && !core.hostCleanMarkersPresent(aiBase)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

/** A manual Apply must also stamp on success, otherwise after a restart settle it will think the patches are unaligned and ask for another restart.  */
export function markPatchesApplied(sha) {
  const resolved = resolveApplySha(sha);
  const current = installedRev();
  // When the update channel already wrote a git rev , keep it; otherwise use the resolve result (including the apply:version placeholder). 
  const finalSha = current && !isApplyPlaceholder(current) ? current : resolved;
  writeInstalledRev(finalSha);
  writeAppliedStamp(finalSha);
  return finalSha;
}

/**
 * Version-drift healing needs positive evidence that every enabled patch is
 * still applied. A surviving cleanup marker alone is insufficient when a host
 * update replaced only some patched files, so reuse the strict clean-host
 * check (markers present and no pending/unmatched patch status).
 */
export async function hostReadyForVersionDriftHeal() {
  try {
    if (core.desktopAsarStillSealed()) return false;
  } catch {
    /* Not the desktop surface. */
  }
  return await hostCleanEnoughToKeep();
}

/**
 * #59/#60: an empty sha or a missing installed-rev makes settle always end in reapply+restart.
 * When the version already matches and the host is confirmed applied, first
 * write a non-empty stamp / or seed rev, which breaks the self-restart loop;
 * if patches are really missing, later logic re-applies them.
 */
export async function healVersionDrift(probe = hostReadyForVersionDriftHeal) {
  const stamp = readAppliedStamp();
  const version = pluginVersion();
  if (!stamp || !stamp.version || stamp.version === version) return false;
  let clean = false;
  try { clean = Boolean(await probe()); } catch { return false; }
  if (!clean) return false;
  // Prefer a real revision from either record over a stale apply:version
  // placeholder. If neither has one, resolveApplySha refreshes the placeholder
  // (or creates the current-version stamp) instead of publishing an empty SHA.
  const current = installedRev();
  const previous = String(stamp.sha || "").trim();
  const preferred = [current, previous].find((rev) => rev && !isApplyPlaceholder(rev))
    || current || previous;
  writeAppliedStamp(resolveApplySha(preferred));
  return true;
}

export function healEmptyAppliedStamp() {
  const stamp = readAppliedStamp();
  const version = pluginVersion();
  if (!stamp || stamp.version !== version) return false;
  if (stamp.sha) {
    if (!installedRev()) writeInstalledRev(stamp.sha);
    return false;
  }
  let sealed = false;
  try { sealed = core.desktopAsarStillSealed(); } catch { /* ignore */ }
  let hasAiBase = false;
  let markersPresent = false;
  try {
    const aiBase = core.findAiBase();
    hasAiBase = Boolean(aiBase);
    markersPresent = Boolean(aiBase && core.hostCleanMarkersPresent(aiBase));
  } catch {
    /* The root is not located yet */
  }
  // Sealed, or clearly not carrying the cleanup markers: do not heal the stamp and pretend it is aligned, otherwise #57 no longer heals itself. 
  if (!canHealEmptyStamp({ sealed, hasAiBase, markersPresent })) return false;
  markPatchesApplied();
  return true;
}

/** Right after install, when there is no installed-rev yet, write the placeholder first (tarball / common with tarball / manual applies).  */
export function ensureInstalledRevSeed() {
  const current = installedRev();
  if (current) {
    // installed-rev apply: <>: 
    // applied. json markPatchesApplied, rev makes
    // (upgrade"", rev= / stamp=). 
    return current;
  }
  const stamp = readAppliedStamp();
  if (stamp?.sha) {
    writeInstalledRev(stamp.sha);
    return stamp.sha;
  }
  const sha = resolveApplySha();
  writeInstalledRev(sha);
  return sha;
}

/** settle Cool down right after a restart, so that re-apply→restart→re-apply never becomes an infinite loop.  */
export function shouldSkipSettleRestart(windowMs = 180000) {
  try {
    const raw = JSON.parse(fs.readFileSync(settleGuardPath(), "utf8"));
    if (String(raw.version || "") !== pluginVersion()) return false;
    const at = Date.parse(String(raw.at || "")) || 0;
    return at > 0 && Date.now() - at < windowMs;
  } catch {
    return false;
  }
}

export function markSettleRestart() {
  const fp = settleGuardPath();
  atomicWriteSync(fp, `${JSON.stringify({
    version: pluginVersion(),
    at: new Date().toISOString(),
  }, null, 2)}\n`, "utf8", STAMP_WRITE_OPTIONS);
}

/**
 * First restore the host files from backup, then rewrite them with this plugin copy’s patches. 
 * An older version carries its own patch list, a newer one carries its own; whichever version you roll back to, apply that version’s patches. 
 */
export function reapplyInstalled(options = {}) {
  return withReapplyLock(options, () => reapplyInstalledUnderLock(options));
}

async function reapplyInstalledUnderLock(options = {}) {
  core.applyRuntimeEnv();
  let aiBase = null;
  let handoff = null;
  let freshExtract = null;
  try {
    const state = await core.gatherState();
    aiBase = state.ai_base;
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
  const sealed = core.sealedAsarHandoff();
  if (!aiBase || sealed) {
    try {
      const opened = await core.openSealedDesktopHost({
        upgrade: options.upgrade === true,
        forApply: true,
      });
      if (opened.aiBase) aiBase = opened.aiBase;
      if (opened.swapAsar) handoff = opened;
      if (opened.extracted) freshExtract = opened;
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  } else {
    core.rememberUnpackedArchive();
  }
  if (!aiBase) return { ok: false, error: core.missingAiBaseMessage() };
  // A fresh unpack is the official original. A directory already in use is still restored first and then re-patched for this version. 
  const preserveClientBundles = options.preserveClientBundles !== false;
  let revertedCount = 0;
  if (!freshExtract) {
    // Refresh and revert must share the same checked set of installation files.
    try {
      const result = await core.revertAll(aiBase, { preserveClientBundles, refreshForUpgrade: true });
      if (result.errors.length) {
        return { ok: false, error: "Host rollback failed: " + result.errors.join("\n") };
      }
      revertedCount = result.reverted.length;
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
    await core.revertAllShims();
  }
  const multi = await core.applyPatchesAllHosts(core.ALL_PATCHES, { preserveClientBundles, forApply: true });
  await core.patchAllShims();
  const flash = multi.hosts[0]?.flash ?? core.silenceCmdFlash(aiBase);
  const summary = core.summarizeApplyReport(multi.report);
  const promptErrors = flash.liangshenDetails?.files.filter(row => row.error)
    .map(row => row.file + " " + row.error) || [];
  const incomplete = promptErrors.length ? "Leung’s hint filter not finished " + promptErrors.join("I don’t know.") : "Cleaning’s not done.";
  const clean =
    !promptErrors.length && summary.failed.length === 0 &&
    (core.allPatchHostsWritten(multi.hosts) || core.hostCleanMarkersPresent(aiBase));
  if (clean && flash.ok !== true) {
    console.warn("[dsh-purge] cmd flash patch did not apply cleanly; clean flow continues, UI shows cmdFlashOk=false");
  }
  if (!clean && freshExtract) {
    const restored = core.restoreSealedExtract(freshExtract.appDir, freshExtract.prev);
    return {
      ok: false,
      error: restored ? incomplete + "Other Organiser" : incomplete,
      restored,
      version: pluginVersion(),
      reverted: 0,
      applied: summary.applied || 0,
      failed: summary.failed.length,
      renamed: false,
      needsFullQuit: false,
      cmdFlashOk: flash.ok === true,
    };
  }
  if (clean) {
    markPatchesApplied(installedRev() || undefined);
    if (freshExtract?.archive) core.writeUnpackedAsarStamp(freshExtract.archive);
    try {
      const seed = core.seedPromptInjectAtBoot(core.findDshHome());
      if (seed && seed.action === "error") {
        console.warn("[dsh-purge] seed prompt-inject failed:", seed.reason);
      }
    } catch (e) {
      console.warn("[dsh-purge] seed prompt-inject exception:", String(e && e.message ? e.message : e));
    }
  }
  let renamed = false;
  if (clean && handoff?.asar && options.scheduleSwap !== false) {
    const swapped = core.scheduleSealedDesktopRestart(handoff);
    renamed = Boolean(swapped?.renamed);
  }
  const pending = Boolean(handoff?.asar && !renamed && options.scheduleSwap !== false);
  // Only if app.asarwas really moved aside is the current process still on the old package and needs one more open. 
  // When the official side is already running in resources/app , do not show the restart-required prompt just because of ELECTRON_RUN_AS_NODE is present,
  // otherwise every time the panel opens it asks for yet another restart. 
  return {
    ok: clean,
    error: clean ? "" : incomplete,
    version: pluginVersion(),
    reverted: revertedCount,
    applied: summary.applied || 0,
    failed: summary.failed.length,
    renamed,
    needsFullQuit: renamed || pending,
    cmdFlashOk: flash.ok === true,
  };
}
