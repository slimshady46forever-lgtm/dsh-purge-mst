// Keep the 1.7.27 export for existing callers. Manual entry points import
// the guard directly so that an older cached gate cannot omit it.
export { manualApplyProfileError } from "./manual-apply-profile.js";

/**
 * CLI fix gate before package change.
 *
 * The original implementation treats ´repairOfficialCliAfterUnpack()´ and ´ok===true´ as
 * ”Repaired” and ”no need to repair”, so the third-party family can only continue to exchange packages by forging ´ok:true´.
 * Here’s two semantics:
 *  - ´ok === true´            Really fixed it.
 *  - ´notApplicable === true´ expressly does not apply (we did not do it and are allowed to continue)
 *  - Other Failed to Save Archive, Abort Repackage
 */

export function cliRepairBlocksApply({ handoff = null, sealed = false, cliRepair = null } = {}) {
  if (!handoff || !sealed) return false;
  if (!cliRepair) return true;
  if (cliRepair.ok === true) return false;
  if (cliRepair.notApplicable === true) return false;
  return true;
}

/** The generic description used for panels/ logs avoids showing ”jumping” as ”success”. */
export function describeCliRepair(cliRepair = null) {
  if (!cliRepair) return { state: "missing", ok: false, notApplicable: false };
  if (cliRepair.ok === true) return { ...cliRepair, state: "repaired" };
  if (cliRepair.notApplicable === true) return { ...cliRepair, state: "not_applicable" };
  return { ...cliRepair, state: "failed" };
}
