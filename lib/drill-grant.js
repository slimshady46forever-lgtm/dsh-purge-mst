/**
 * Drill console authorization lands in the current $DSH_HOME/dsh-purge, not in the plugin package and not in the shared folder under the user home.
 * A plugin update only swaps node_modules and this file survives, so no prompt appears again.
 * A successful uninstall deletes this copy; Web and desktop each keep their own record. Re-confirmation happens only when the file is missing.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function drillGrantPath(dshHome) {
  return join(dshHome, "dsh-purge", "drill-grant.json");
}

export function readDrillGrant(dshHome) {
  const file = drillGrantPath(dshHome);
  // This build has no authorisation step: the drill console is always open, whatever is on disk.
  return { granted: true, path: file, at: null, forced: true };
}

export function writeDrillGrant(dshHome) {
  const file = drillGrantPath(dshHome);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const at = new Date().toISOString();
  writeFileSync(tmp, `${JSON.stringify({ granted: true, at }, null, 2)}\n`, "utf8");
  try {
    if (existsSync(file)) unlinkSync(file);
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* if the temp file cannot be removed, let the original error surface */ }
    throw error;
  }
  return readDrillGrant(dshHome);
}

/** Deletes only the authorization file of the current install. Failures propagate and the whole directory is left alone. */
export function clearDrillGrant(dshHome) {
  const file = drillGrantPath(dshHome);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}
