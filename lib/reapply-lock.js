import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireMaintenanceLock } from "./maintenance-lock.js";

export const REAPPLY_BUSY_TEXT =
  "Another host maintenance operation through this plugin is already in progress. No changes were made by this request; wait for it to finish and retry.";
export const REAPPLY_LOCK_FAILED_TEXT =
  "Could not acquire the host maintenance lock. No changes were made; inspect maintenance state before retrying.";

/**
 * Reapply touches a shared installation and may await rollback, patch writes,
 * and stamp updates. Keep its lock outside any one DSH profile: two profiles
 * belonging to the same OS account must not run this work concurrently.
 */
export function reapplyLockBase(options = {}) {
  if (options.reapplyLockBase !== undefined) {
    if (typeof options.reapplyLockBase !== "string" || !options.reapplyLockBase.trim()) {
      throw new TypeError("reapplyLockBase must be a non-empty path when provided");
    }
    return path.resolve(options.reapplyLockBase);
  }
  return path.join(os.homedir(), ".dsh", "dsh-purge-reapply-lock");
}

function safeLockWarning(warning) {
  return Object.freeze({
    stage: warning?.stage === "lock-release" ? "lock-release" : "release",
    code: typeof warning?.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(warning.code)
      ? warning.code
      : "LOCK_RELEASE_FAILED",
  });
}

/**
 * Hold a dedicated maintenance guard around asynchronous reapply work.
 * Acquisition happens before entering the task. Release happens exactly once,
 * after the task settles, and never replaces the task's result or exception.
 */
export async function withReapplyLock(options, task) {
  if (typeof task !== "function") throw new TypeError("task must be a function");
  let lock;
  try {
    const base = reapplyLockBase(options || {});
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const acquire = options?.acquireReapplyLock || acquireMaintenanceLock;
    lock = acquire(base);
    if (!lock || typeof lock.release !== "function") throw new TypeError("reapply guard unavailable");
  } catch (error) {
    const busy = error?.code === "MAINTENANCE_BUSY";
    return {
      ok: false,
      busy,
      code: busy ? "reapply_busy" : "reapply_lock_failed",
      error: busy ? REAPPLY_BUSY_TEXT : REAPPLY_LOCK_FAILED_TEXT,
    };
  }

  let result;
  let failure;
  let failed = false;
  try {
    result = await task();
  } catch (error) {
    failed = true;
    failure = error;
  }

  let warning = null;
  try {
    const releaseWarning = lock.release();
    if (releaseWarning) warning = safeLockWarning(releaseWarning);
  } catch (error) {
    warning = safeLockWarning(error);
  }

  if (warning) {
    // A release warning is metadata, not proof that the host operation failed.
    // Log only the sanitized codes; never include lock paths, PIDs, or causes.
    try {
      (options?.onReapplyLockWarning || console.warn)(`[dsh-purge] reapply lock release uncertain: ${warning.stage}/${warning.code}`);
    } catch { /* diagnostics must not mask the task outcome */ }
    if (failed) {
      if (failure !== null && failure !== undefined && typeof failure === "object" && Object.isExtensible(failure)) {
        try {
          failure.lockWarning = warning;
        } catch { /* a frozen or unusual error must still propagate unchanged */ }
      }
    } else {
      result = result && typeof result === "object" && !Array.isArray(result)
        ? { ...result, lockWarning: warning }
        : {
            ok: false,
            code: "reapply_lock_warning",
            error: "Host work settled, but the reapply lock could not be released safely. Later runs may remain blocked.",
            lockWarning: warning,
          };
    }
  }
  if (failed) throw failure;
  return result;
}
