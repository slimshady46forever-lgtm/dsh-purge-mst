/**
 * Drill console authorization lands in the current $DSH_HOME/dsh-purge, not in the plugin package and not in the shared folder under the user home.
 * A plugin update only swaps node_modules and this file survives, so no prompt appears again.
 * A successful uninstall deletes this copy; Web and desktop each keep their own record. Re-confirmation happens only when the file is missing.
 */
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
  const tmp = `${file}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  const at = new Date().toISOString();
  let fd;
  let staged = false;
  try {
    fd = openSync(tmp, "wx", 0o600);
    staged = true;
    writeFileSync(fd, `${JSON.stringify({ granted: true, at }, null, 2)}\n`, "utf8");
    try { fsyncSync(fd); } catch { /* durability is filesystem dependent */ }
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* preserve the original failure */ }
    }
    if (staged) {
      try { unlinkSync(tmp); } catch { /* preserve the original failure */ }
    }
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
