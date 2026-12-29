/**
 * DSH NEXT host family (third-party desktop shell ´dsh-desktop-next´).
 *
 * Design constraints (corresponding to review comments):
 *  1. only admits evidence: ´name´ + ´main´ of root ´package.json´ must exist and never see exe filename;
 *  2. is completely separated from the official ´@deepseek-ai/dsh-desktop-host´ family.
 *     The qualification of ´QUALIFIED_HOST_VERSIONS´ does not change the failure semantic of the official path;
 *  3. layout differences are concentrated here: ´@deepseek-ai´ of NEXT is at applied root ´node_modules/´.
 *     No official ´dsh/node_modules/´ prefix.
 */
import path from "node:path";

export const NEXT_FAMILY = Object.freeze({
  id: "dsh-desktop-next",
  product: "DSH NEXT",
  // Independent family: Patch anchors have not been returned by article and do not participate in official qualified decisions
  qualified: false,
});

/** Whether the package.json belongs to the NEXT family (third party desktop shell). */
export function isNextPackage(meta) {
  return Boolean(meta) && meta.name === NEXT_FAMILY.id;
}

/** Converts root package.json to an identity object; consistent with the official return shape. */
export function nextIdentity(meta) {
  if (!isNextPackage(meta)) return null;
  return {
    kind: "next",
    family: NEXT_FAMILY.id,
    product: NEXT_FAMILY.product,
    package: meta.name,
    version: typeof meta.version === "string" ? meta.version : "",
  };
}

/** @deepseek-ai of NEXT can only be in these two locations (the unpacking directory has priority over the archive sidewalk). */
export function nextAiBaseCandidates(resources) {
  if (!resources) return [];
  return [
    path.join(resources, "app", "node_modules", "@deepseek-ai"),
    path.join(resources, "app.asar.unpacked", "node_modules", "@deepseek-ai"),
  ];
}

/** NIEXT’s official CLI repair position (used to determine whether the repair is really not applicable). */
export function nextCliShim(resources) {
  return resources ? path.join(resources, "runtime", "cli", "bin", "dsh") : "";
}

/**
 * CLI Restoration Conclusion. NEXT, there’s no official one. ´runtime/cli/bin/dsh´ Shim:
 *  - does not shim → is clear notApplicable, ´ok´ maintains false (we did not fix it or verify it);
 *  - actually has a shim → that indicates that this is an unknown variant, which is handled by failure and is stopped by the caller.
 * Never return ´ok: true´ to express Skip.
 */
export function nextCliRepairVerdict({ shimExists = false } = {}) {
  if (shimExists) {
    return {
      ok: false,
      notApplicable: false,
      status: "unsupported_family",
      reason: "next_family_cli_shim_present_but_unsupported",
    };
  }
  return {
    ok: false,
    notApplicable: true,
    status: "not_applicable",
    reason: "next_family_has_no_runtime_cli",
  };
}
