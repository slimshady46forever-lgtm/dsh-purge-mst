import { REAPPLY_BUSY_TEXT, REAPPLY_LOCK_FAILED_TEXT, withReapplyLock } from "./reapply-lock.js";
import { sendJsonResponse } from "./http-response.js";

/**
 * Public messages for unexpected failures of the host-writing HTTP routes.
 * Raw filesystem, locator, and subprocess errors belong in local diagnostics,
 * never in a response body. Keep the response contract intentionally small.
 */
export const HOST_WRITE_PUBLIC_ERRORS = Object.freeze({
  host_locate_failed: "Could not prepare the host installation. Check that DSH is installed correctly, then retry.",
  host_not_found: "Could not locate a DSH installation that can be updated. Check the selected installation or configured DSH_BASE, then retry.",
  prompt_update_failed: "Could not save the prompt update. Check the DSH profile storage and retry.",
  cli_repair_failed: "Desktop CLI runtime repair did not finish. Check the Apply result and local diagnostics before restarting.",
  apply_failed: "The host apply did not finish. Some files may already have changed; check Apply status before retrying.",
  revert_failed: "The host revert did not finish. Some files may already have changed; check Apply status before retrying.",
  uninstall_failed: "The host uninstall did not finish. Check the installation state before retrying.",
});

export function hostWriteFailurePayload(code, extra = {}) {
  if (!Object.hasOwn(HOST_WRITE_PUBLIC_ERRORS, code)) throw new TypeError("unknown host-write error code");
  return { ...extra, ok: false, code, error: HOST_WRITE_PUBLIC_ERRORS[code] };
}

/** Only a short uppercase machine code may reach logs; messages and causes never do. */
export function hostErrorLogCode(error) {
  const code = error && typeof error === "object" ? error.code : "";
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : "INTERNAL_ERROR";
}

/**
 * Distinguish "the task ran and settled" from "the guard refused entry".
 * withReapplyLock itself returns the fixed refusal object without invoking the
 * callback, so a boolean captured here is more reliable than inspecting shape.
 */
export async function runGuardedHostWrite(options, task) {
  if (typeof task !== "function") throw new TypeError("task must be a function");
  let started = false;
  const result = await withReapplyLock(options || {}, async () => {
    started = true;
    return task();
  });
  return started ? { started: true, result } : { started: false, rejection: result };
}

/** Fixed HTTP refusal: conflict when held, temporary unavailability on acquisition failure. */
export function hostWriteRefusal(rejection) {
  if (rejection?.busy === true) {
    return {
      status: 409,
      headers: {},
      payload: { ok: false, code: "host_busy", error: REAPPLY_BUSY_TEXT },
    };
  }
  return {
    status: 503,
    headers: { "retry-after": "1" },
    payload: { ok: false, code: "reapply_lock_failed", error: REAPPLY_LOCK_FAILED_TEXT },
  };
}

const UNINSTALL_ISSUE_TEXT = "An uninstall step reported a problem. Check local diagnostics before retrying.";

/**
 * Project an uninstall report onto fields that are safe for an HTTP response.
 * The internal report (including detailed cleanup errors and paths) is kept for
 * local diagnostics and the restart cleanup scheduler, never serialized here.
 */
export function publicUninstallResult(result, context = {}) {
  const report = result && typeof result === "object" ? result : {};
  const ok = report.ok === true;
  const rawErrors = Array.isArray(report.errors) ? report.errors : [];
  const summary = {
    ...(ok ? { ok: true } : hostWriteFailurePayload("uninstall_failed")),
    applied: report.applied === true,
    reverted: report.reverted === true,
    needRestart: ok && report.needRestart === true,
    error_count: rawErrors.length,
    errors: rawErrors.map(() => UNINSTALL_ISSUE_TEXT),
    surface: typeof context.surface === "string" ? context.surface : "",
    fullApp: context.fullApp === true,
  };
  if (ok && typeof context.note === "string") summary.note = context.note;
  return summary;
}

/**
 * Commit the uninstall result once, then start cleanup/restart independently.
 * Scheduling can throw before it spawns anything; that failure is local
 * diagnostics, not a reason to attempt a second HTTP status after the result
 * has already been delivered. Scheduling still runs if the client vanished.
 */
export function sendUninstallJsonResponse({ response, result, surface, note, schedule, onFailure }) {
  const sent = sendJsonResponse(response, result?.ok === true ? 200 : 500, publicUninstallResult(result, {
    surface,
    fullApp: surface === "desktop",
    note,
  }));
  if (result?.ok === true) {
    const reportFailure = (error) => {
      // Diagnostics must not escape after the result has been committed.
      try {
        const reporting = onFailure?.("uninstall/restart", error);
        if (reporting && typeof reporting.then === "function") {
          Promise.resolve(reporting).catch(() => {});
        }
      } catch {
        // A broken diagnostic callback must not schedule a second response.
      }
    };
    try {
      const pending = schedule();
      if (pending && typeof pending.then === "function") {
        Promise.resolve(pending).catch(reportFailure);
      }
    } catch (error) {
      reportFailure(error);
    }
  }
  return sent;
}
