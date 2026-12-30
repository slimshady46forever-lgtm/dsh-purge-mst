/**
 * Public failure contract for the plugin's other authenticated HTTP routes.
 * Unhandled route exceptions and top-level restart error summaries use fixed
 * public messages, not raw paths, response bodies, or dependency errors.
 * Route handlers log only an uppercase machine code for unexpected failures.
 */
export const HTTP_OPERATION_PUBLIC_ERRORS = Object.freeze({
  inject_config_read_failed: "Could not read the injection configuration. Check local diagnostics and retry.",
  inject_config_save_failed: "Could not save the injection configuration. Check local diagnostics before retrying.",
  status_read_failed: "Could not read the host status. Check local diagnostics and retry.",
  diagnose_failed: "Could not diagnose the host patches. Check local diagnostics and retry.",
  selfcheck_failed: "The self-check did not finish. Check local diagnostics and retry.",
  probe_update_failed: "Could not update the diagnostic probe. Check local diagnostics and retry.",
  audit_read_failed: "Could not read the audit log. Check local diagnostics and retry.",
  drill_grant_read_failed: "Could not read the drill authorization. Check local diagnostics and retry.",
  drill_grant_update_failed: "Could not update the drill authorization. Check local diagnostics before retrying.",
  hooks_deny_read_failed: "Could not read the hooks-deny setting. Check local diagnostics and retry.",
  hooks_deny_update_failed: "Could not save the hooks-deny setting. Check local diagnostics before retrying.",
  last_user_read_failed: "Could not read the last user message. Check local diagnostics and retry.",
  rewind_options_failed: "Could not read rewind options. Check local diagnostics and retry.",
  rewind_read_failed: "Could not read the pending rewind. Check local diagnostics and retry.",
  rewind_update_failed: "The rewind did not finish. Check the current session and local diagnostics before retrying.",
  update_check_failed: "Could not check for updates. Check network access and local diagnostics, then retry.",
  update_apply_failed: "The update did not finish. Check the installed version and local diagnostics before retrying.",
  override_read_failed: "Could not read the operator prompt override. Check local diagnostics and retry.",
  override_save_failed: "Could not save the operator prompt override. Check local diagnostics before retrying.",
  own_servers_read_failed: "Could not read the allowed-server settings. Check local diagnostics and retry.",
  own_servers_save_failed: "Could not save the allowed-server settings. Check local diagnostics before retrying.",
  maintenance_request_failed: "The maintenance request did not finish. Check local diagnostics before retrying.",
  rules_request_failed: "The rules request did not finish. Check local diagnostics before retrying.",
  skills_request_failed: "The skills request did not finish. Check local diagnostics before retrying.",
  restart_failed: "The restart request did not finish. Check the host and local diagnostics before retrying.",
});

const HTTP_INPUT_ERRORS = Object.freeze({
  invalid_json: Object.freeze({ status: 400, message: "Request body must be valid JSON." }),
  json_object_required: Object.freeze({ status: 400, message: "Request body must be a JSON object." }),
  request_too_large: Object.freeze({ status: 413, message: "Request body is too large." }),
  request_timeout: Object.freeze({ status: 408, message: "Request body timed out before it finished. Nothing was changed." }),
  maintenance_operation_invalid: Object.freeze({ status: 400, message: "The maintenance operation is not supported." }),
});

function tableEntry(table, code, label) {
  if (typeof code !== "string" || !Object.hasOwn(table, code)) throw new TypeError(`unknown ${label} error code`);
  return table[code];
}

/** Build a closed-schema failure payload; callers cannot override the public fields. */
export function publicOperationFailurePayload(code, extra = {}) {
  const error = tableEntry(HTTP_OPERATION_PUBLIC_ERRORS, code, "operation");
  return { ...extra, ok: false, code, error };
}

/** Internal marker for malformed client input. Its text and status come from a fixed table. */
export class HttpInputError extends Error {
  constructor(code) {
    const entry = tableEntry(HTTP_INPUT_ERRORS, code, "HTTP input");
    super(entry.message);
    this.name = "HttpInputError";
    this.code = code;
    this.status = entry.status;
  }
}

/** Returns a safe 4xx response for a known input error, or null for an unexpected failure. */
export function publicHttpInputFailure(error) {
  if (!(error instanceof HttpInputError) || typeof error.code !== "string" || !Object.hasOwn(HTTP_INPUT_ERRORS, error.code)) return null;
  const entry = HTTP_INPUT_ERRORS[error.code];
  return {
    status: entry.status,
    payload: { ok: false, code: error.code, error: entry.message },
    ...(error.closeConnection === true ? { headers: { connection: "close" } } : {}),
  };
}

/**
 * Keep restart protocol flags but replace the planner's error and note text.
 * A handoff record is status data consumed by the existing desktop UI; it is
 * not an exception message and stays attached when the planner returned one.
 */
export function publicRestartResult(planned) {
  const restarting = Boolean(planned && !planned.manualQuit && (planned.restarting || planned.asarSwap));
  const error = planned && planned.error ? HTTP_OPERATION_PUBLIC_ERRORS.restart_failed : undefined;
  const note = planned?.manualQuit
    ? "Please exit the DSH (macOS with ⌘, Windows from the system tray in its entirety); repackage status is available for query. Please open manually upon completion and the plugin does not automatically restart."
    : restarting ? "Restarting." : error;
  return {
    ok: restarting || !error,
    restarting,
    already: Boolean(planned && planned.already),
    manualQuit: Boolean(planned?.manualQuit),
    handoff: planned?.handoff || null,
    needsFullQuit: Boolean(planned && planned.asarSwap),
    error,
    note,
  };
}
