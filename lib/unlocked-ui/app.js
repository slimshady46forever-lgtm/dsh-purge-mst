export const UNLOCKED_API_PATH = "/dsh-purge/unlocked";
export const DEFAULT_REQUEST_TIMEOUT_MS = 8000;

const REVISION_PATTERN = /^rev1:[0-9a-f]{64}$/;
const CONFIRMED_STATUSES = new Set(["off", "active", "partial", "restart_required"]);
const ATTACHMENT_LABELS = Object.freeze({
  hooks: "runtime hooks",
  steering: "steering",
  guard: "refusal guard",
  budget: "correction budget",
});

export const STATUS_VIEWS = Object.freeze({
  off: Object.freeze({
    label: "Off",
    detail: "Inherited plugin settings still apply.",
    tone: "neutral",
    checked: false,
  }),
  active: Object.freeze({
    label: "On",
    detail: "The preset is active in this process.",
    tone: "success",
    checked: true,
  }),
  partial: Object.freeze({
    label: "On, with changes",
    detail: "Some managed settings differ from the preset.",
    tone: "warning",
    checked: true,
  }),
  restart_required: Object.freeze({
    label: "Restart needed",
    detail: "The preset is saved but not fully active. Restart DSH cleanly.",
    tone: "warning",
    checked: true,
  }),
});

const UNAVAILABLE_VIEW = Object.freeze({
  label: "Status unavailable",
  detail: "We can’t confirm whether the preset is on or off. Check again before changing it.",
  tone: "error",
  checked: null,
  statusKey: "unavailable",
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isUnlockedRevision(value) {
  return typeof value === "string" && REVISION_PATTERN.test(value);
}

function partialDetail(names) {
  return names.length
    ? `Some managed settings differ from the preset: ${names.join(", ")}.`
    : "Some managed settings differ from the preset.";
}

function restartDetail(attached) {
  const missing = Object.keys(ATTACHMENT_LABELS)
    .filter((name) => attached[name] !== true)
    .map((name) => ATTACHMENT_LABELS[name]);
  const base = "The preset is saved but not fully active. Restart DSH cleanly.";
  return missing.length ? `${base} Missing attachments: ${missing.join(", ")}.` : base;
}

/**
 * Convert one API observation to the small, display-safe projection used by
 * the panel. Snapshot contents, tuning values and arbitrary server text never
 * enter this model.
 */
export function normalizeStatus(payload) {
  try {
    if (!isPlainObject(payload) || payload.ok !== true) return null;
    if (typeof payload.enabled !== "boolean") return null;
    if (!CONFIRMED_STATUSES.has(payload.status)) return null;
    if (!isUnlockedRevision(payload.revision)) return null;
    if (typeof payload.profile !== "string" || payload.profile.length === 0 || payload.profile.length > 128) return null;
    if (typeof payload.tuningActive !== "boolean") return null;
    if (!Array.isArray(payload.mismatchedTuning) || payload.mismatchedTuning.length > 64) return null;
    if (!payload.mismatchedTuning.every((name) => typeof name === "string" && name.length > 0 && name.length <= 128)) return null;
    if (!isPlainObject(payload.attached)) return null;
    if (!Object.keys(ATTACHMENT_LABELS).every((name) => typeof payload.attached[name] === "boolean")) return null;

    if (payload.status === "off" && payload.enabled !== false) return null;
    if (payload.status !== "off" && payload.enabled !== true) return null;
    if (payload.status === "active" && payload.tuningActive !== true) return null;
    if (payload.status === "restart_required" && payload.tuningActive !== true) return null;
    if (payload.status === "partial" && (payload.tuningActive !== false || payload.mismatchedTuning.length === 0)) return null;

    const attached = Object.freeze(Object.fromEntries(Object.keys(ATTACHMENT_LABELS).map((name) => [name, payload.attached[name]])));
    const allAttached = Object.values(attached).every(Boolean);
    if (payload.status === "active" && !allAttached) return null;
    if (payload.status === "restart_required" && allAttached) return null;

    return Object.freeze({
      status: payload.status,
      enabled: payload.enabled,
      revision: payload.revision,
      profile: payload.profile,
      mismatchedTuning: Object.freeze(payload.status === "partial" ? [...payload.mismatchedTuning] : []),
      attached,
    });
  } catch {
    return null;
  }
}

/**
 * Derive text, shape/tone and switch state from a controller phase. Confirming
 * and saving retain the last server-confirmed switch position; no phase flips
 * it optimistically.
 */
export function deriveView({ phase = "loading", status = null } = {}) {
  if (phase === "unavailable") return { ...UNAVAILABLE_VIEW };
  if (phase === "loading") {
    return {
      label: "Checking status…",
      detail: "Reading the current preset from this DSH profile.",
      tone: "progress",
      checked: null,
      statusKey: "loading",
    };
  }
  if (!status) {
    if (phase === "verifying") {
      return {
        label: "Confirming status…",
        detail: "Waiting for a fresh read from DSH. Nothing will be retried automatically.",
        tone: "progress",
        checked: null,
        statusKey: "loading",
      };
    }
    return { ...UNAVAILABLE_VIEW };
  }

  const base = STATUS_VIEWS[status.status];
  if (!base) return { ...UNAVAILABLE_VIEW };
  let detail = base.detail;
  if (status.status === "partial") detail = partialDetail(status.mismatchedTuning);
  if (status.status === "restart_required") detail = restartDetail(status.attached);
  return {
    label: base.label,
    detail,
    tone: base.tone,
    checked: status.enabled,
    statusKey: status.status,
    mismatchedTuning: status.status === "partial" ? [...status.mismatchedTuning] : [],
  };
}

function defaultRequest(url, options) {
  if (typeof globalThis.fetch !== "function") throw new Error("Fetch is not available");
  return globalThis.fetch(url, options);
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(headers, lower)) return headers[lower];
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === lower);
  return key === undefined ? null : headers[key];
}

export function retryAfterMs(raw, nowMs = Date.now(), serverDate = null) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (/^\d+$/.test(text)) {
    const whole = text.replace(/^0+(?=\d)/, "");
    const seconds = whole.length > 2 ? 60 : Number(whole);
    return Math.min(60, Math.max(1, seconds)) * 1000;
  }
  // HTTP-date has three recipient formats. Parse only those forms rather than
  // letting Date.parse's implementation-specific fallbacks accept strings such
  // as "+9999" or "12/31/2099" as dates. asctime omits the zone and carries GMT
  // by definition; make that explicit so it is not read in the local timezone.
  const day = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
  const longDay = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";
  const month = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
  const time = "\\d{2}:\\d{2}:\\d{2}";
  const imf = new RegExp(`^${day}, \\d{2} ${month} \\d{4} ${time} GMT$`);
  const rfc850 = new RegExp(`^${longDay}, \\d{2}-${month}-\\d{2} ${time} GMT$`);
  const asctime = new RegExp(`^${day} ${month} [ \\d]\\d ${time} \\d{4}$`);
  const normalized = imf.test(text) || rfc850.test(text) ? text : asctime.test(text) ? `${text} GMT` : null;
  const target = normalized === null ? NaN : Date.parse(normalized);
  if (!Number.isFinite(target)) return 1000;
  // Prefer the response's Date header so a skewed local clock does not extend
  // or shorten an HTTP-date delay. Fall back to the injected wall clock.
  const serverText = typeof serverDate === "string" ? serverDate.trim() : "";
  const serverTime = imf.test(serverText) || rfc850.test(serverText)
    ? Date.parse(serverText)
    : asctime.test(serverText) ? Date.parse(`${serverText} GMT`) : NaN;
  const reference = Number.isFinite(serverTime) ? serverTime : (Number.isFinite(nowMs) ? nowMs : Date.now());
  const delay = Math.ceil((target - reference) / 1000);
  if (!Number.isFinite(delay)) return 1000;
  return Math.min(60, Math.max(1, delay)) * 1000;
}

/**
 * Create the browser controller. Network scheduling is injectable so race,
 * timeout, cooldown and failed-follow-up behaviour can be tested without a DOM
 * or a real socket.
 */
export function createUnlockedController({
  request = defaultRequest,
  now = Date.now,
  setTimeout: scheduleTimeout = globalThis.setTimeout.bind(globalThis),
  clearTimeout: cancelTimeout = globalThis.clearTimeout.bind(globalThis),
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const timeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
    ? requestTimeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;
  let state = {
    phase: "loading",
    status: null,
    intent: null,
    notice: null,
    verifiedAt: null,
    announcement: "Checking Unlocked Mode status.",
  };
  let sequence = 0;
  let busy = false;
  let refreshing = false;
  let disposed = false;
  let cooldownUntil = 0;
  let cooldownTimer = null;
  const activeRequests = new Map();
  const listeners = new Set();

  function snapshot() {
    const currentTime = now();
    const view = deriveView(state);
    return Object.freeze({
      ...state,
      view,
      busy,
      refreshing,
      cooldown: currentTime < cooldownUntil,
      canToggle: state.phase === "ready" && !busy && !refreshing && currentTime >= cooldownUntil,
      canRefresh: !busy && !refreshing,
    });
  }

  function notify() {
    if (disposed) return;
    for (const listener of [...listeners]) {
      try {
        listener(snapshot());
      } catch {
        // Presentation errors must not break request cleanup or stale checks.
      }
    }
  }

  function update(patch) {
    state = { ...state, ...patch };
    notify();
  }

  function timer(callback, milliseconds) {
    const handle = scheduleTimeout(callback, milliseconds);
    if (handle && typeof handle === "object" && typeof handle.unref === "function") handle.unref();
    return handle;
  }

  function clearTimer() {
    if (cooldownTimer !== null) {
      cancelTimeout(cooldownTimer);
      cooldownTimer = null;
    }
  }

  function clearCooldown() {
    clearTimer();
    cooldownUntil = 0;
  }

  function armCooldown(milliseconds) {
    clearTimer();
    cooldownUntil = now() + milliseconds;
    cooldownTimer = timer(() => {
      cooldownTimer = null;
      if (disposed) return;
      cooldownUntil = 0;
      if (!busy && !refreshing) {
        notify();
        if (state.phase === "ready") void refresh({ preserveNotice: true });
      } else {
        notify();
      }
    }, milliseconds);
  }

  async function requestJson(method, body) {
    const abort = new AbortController();
    let timedOut = false;
    let timeoutHandle = null;
    const timeout = new Promise((_, reject) => {
      timeoutHandle = timer(() => {
        timedOut = true;
        abort.abort();
        reject(new Error("Request timed out"));
      }, timeoutMs);
    });
    activeRequests.set(abort, () => {
      if (timeoutHandle !== null) {
        cancelTimeout(timeoutHandle);
        timeoutHandle = null;
      }
    });
    const headers = { "accept": "application/json" };
    const options = {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers,
      signal: abort.signal,
    };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    const work = (async () => {
      const response = await request(UNLOCKED_API_PATH, options);
      let data = null;
      let unreadable = false;
      try {
        data = await response.json();
      } catch {
        unreadable = true;
      }
      return {
        kind: "http",
        status: Number(response?.status),
        data,
        unreadable,
        retryAfterMs: retryAfterMs(
          headerValue(response?.headers, "retry-after"),
          now(),
          headerValue(response?.headers, "date"),
        ),
      };
    })();
    try {
      return await Promise.race([work, timeout]);
    } catch {
      return { kind: "transport", timedOut };
    } finally {
      if (timeoutHandle !== null) {
        cancelTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      activeRequests.delete(abort);
    }
  }

  async function refresh({ preserveNotice = false } = {}) {
    if (disposed || busy || refreshing) return false;
    refreshing = true;
    const ticket = ++sequence;
    update({ phase: "loading", status: null, intent: null, notice: preserveNotice ? state.notice : null, verifiedAt: null, announcement: "Checking Unlocked Mode status." });
    const result = await requestJson("GET");
    if (disposed || ticket !== sequence || busy) {
      if (ticket === sequence) refreshing = false;
      return false;
    }
    refreshing = false;
    const observed = result.kind === "http" && result.status === 200 ? normalizeStatus(result.data) : null;
    if (observed) {
      const next = { phase: "ready", status: observed, verifiedAt: now(), notice: preserveNotice ? state.notice : null };
      next.announcement = `Status confirmed: ${deriveView(next).label}.`;
      update(next);
      return true;
    }
    update({
      phase: "unavailable",
      status: null,
      notice: { tone: "error", text: "Status unavailable. We couldn’t read the current state. Check again before changing anything." },
      announcement: "Status unavailable. The current state is unknown.",
    });
    return false;
  }

  function canToggleNow() {
    const current = snapshot();
    return !disposed && current.canToggle && current.status !== null;
  }

  function requestToggle() {
    if (!canToggleNow()) return false;
    clearCooldown();
    const intent = Object.freeze({
      enabled: !state.status.enabled,
      expectedRevision: state.status.revision,
    });
    busy = true;
    sequence += 1;
    update({
      phase: "confirming",
      intent,
      notice: null,
      announcement: `Confirm turning Unlocked Mode ${intent.enabled ? "on" : "off"}.`,
    });
    return true;
  }

  function cancelIntent() {
    if (disposed || !busy || state.phase !== "confirming") return false;
    busy = false;
    update({ phase: "ready", intent: null, announcement: "Change cancelled. No request was sent." });
    return true;
  }

  function mutationNotice(finalStatus, intent, reportedChanged) {
    if (finalStatus.enabled !== intent.enabled) {
      return { tone: "info", text: `Another change was confirmed first. The current status is “${deriveView({ phase: "ready", status: finalStatus }).label}”. Review it before choosing again.` };
    }
    if (reportedChanged !== true) {
      return { tone: "info", text: `DSH confirmed that no change was needed. The current status is “${deriveView({ phase: "ready", status: finalStatus }).label}”.` };
    }
    if (intent.enabled && finalStatus.status === "active") {
      return { tone: "success", text: "DSH applied the change and confirmed the preset is active in this process." };
    }
    if (!intent.enabled && finalStatus.status === "off") {
      return { tone: "success", text: "DSH applied the change and confirmed Unlocked Mode is off." };
    }
    return { tone: "info", text: `DSH applied the change. The confirmed status is “${deriveView({ phase: "ready", status: finalStatus }).label}”. Review the details above.` };
  }

  async function confirmToggle() {
    if (disposed || !busy || state.phase !== "confirming" || !state.intent || !state.status) return false;
    const intent = state.intent;
    update({ phase: "saving", intent: null, notice: null, verifiedAt: null, announcement: "Saving. Waiting for DSH to confirm." });

    const result = await requestJson("POST", { enabled: intent.enabled, expectedRevision: intent.expectedRevision });
    if (disposed) return false;

    let notice = null;
    let acceptedStatus = null;
    let reportedChanged = null;
    let successCandidate = false;

    if (result.kind === "transport") {
      notice = {
        tone: "error",
        text: result.timedOut
          ? "The request timed out, so its outcome is unknown. No retry was sent. Checking the current status now."
          : "The connection failed before DSH replied, so the outcome is unknown. No retry was sent. Checking the current status now.",
      };
    } else if (result.status === 200) {
      const confirmed = normalizeStatus(result.data);
      if (confirmed) {
        acceptedStatus = confirmed;
        reportedChanged = typeof result.data.changed === "boolean" ? result.data.changed : null;
        successCandidate = reportedChanged !== null;
      } else {
        notice = { tone: "error", text: "DSH replied, but its confirmation could not be read. The outcome is unknown. No retry was sent. Checking the current status now." };
      }
    } else if (result.status === 409) {
      notice = { tone: "info", text: "The settings changed before this request was applied. No retry was sent. The fresh status below is current; review it before choosing again." };
    } else if (result.status === 503) {
      armCooldown(result.retryAfterMs);
      notice = { tone: "info", text: "DSH is busy and did not apply this change. No retry was sent. Controls are paused briefly while the current status is checked." };
    } else if (result.status === 401 || result.status === 403) {
      notice = { tone: "error", text: "You don’t have permission to change Unlocked Mode. No retry was sent. Checking the current status again." };
    } else {
      notice = { tone: "error", text: "DSH did not confirm the change. No retry was sent. Checking the current status now." };
    }

    const ticket = ++sequence;
    update({ phase: "verifying", status: acceptedStatus, intent: null, notice, announcement: "Confirming the current status with a fresh read." });
    const followUp = await requestJson("GET");
    if (disposed || ticket !== sequence || !busy) return false;

    const fresh = followUp.kind === "http" && followUp.status === 200 ? normalizeStatus(followUp.data) : null;
    busy = false;
    if (fresh) {
      const finalNotice = notice || (successCandidate ? mutationNotice(fresh, intent, reportedChanged) : { tone: "info", text: "DSH replied and the current status below was read again. Review it before choosing another action." });
      const next = { phase: "ready", status: fresh, intent: null, notice: finalNotice, verifiedAt: now() };
      // An alert already announces errors. Do not follow it with a second polite message.
      next.announcement = finalNotice?.tone === "error" ? "" : `Status confirmed: ${deriveView(next).label}.`;
      update(next);
      return true;
    }

    const combined = notice
      ? `${notice.text} The follow-up status check also failed, so the current state remains unknown.`
      : "DSH replied, but the follow-up status check failed. The current state is unknown. Check again before making another change.";
    update({
      phase: "unavailable",
      status: null,
      intent: null,
      verifiedAt: null,
      notice: { tone: "error", text: combined },
      announcement: "Status unavailable. The current state is unknown.",
    });
    return false;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    sequence += 1;
    busy = false;
    refreshing = false;
    clearTimer();
    cooldownUntil = 0;
    for (const [abort, cancelRequestTimeout] of activeRequests) {
      cancelRequestTimeout();
      try { abort.abort(); } catch { /* already settled */ }
    }
    activeRequests.clear();
    listeners.clear();
  }

  return Object.freeze({
    getState: snapshot,
    subscribe(listener) {
      if (disposed || typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    requestToggle,
    cancelIntent,
    confirmToggle,
    dispose,
  });
}

const COPY = Object.freeze({
  loadingSummary: "The control is available after DSH confirms the current state.",
  unavailableSummary: "Status must be available before this control can be used. Check status to try again.",
  pendingSummary: "Waiting for DSH to confirm. The switch keeps its last confirmed position and cannot be changed while this request is pending.",
  cooldownSummary: "DSH was busy. Controls are paused briefly while the current status is checked; there is no automatic write retry.",
  offSummary: "Unlocked Mode is off. Turn it on to save a rollback copy and apply the preset.",
  onSummary: "Unlocked Mode is on. Turn it off to restore the saved rollback copy.",
});

/**
 * Bind the static page to a controller. Only createElement/textContent and
 * fixed class names are used for server-originated values.
 */
export function startUnlockedPanel({
  document: doc = globalThis.document,
  window: win = globalThis.window,
  controller = createUnlockedController(),
} = {}) {
  if (!doc || typeof doc.getElementById !== "function") throw new TypeError("A document is required");
  const byId = (id) => {
    const element = doc.getElementById(id);
    if (!element) throw new Error(`Missing panel element: ${id}`);
    return element;
  };
  const statusPanel = byId("status-panel");
  const statusLabel = byId("status-label");
  const statusDetail = byId("status-detail");
  const modeSwitch = byId("mode-switch");
  const modeSummary = byId("mode-summary");
  const progress = byId("progress");
  const drift = byId("drift");
  const driftList = byId("drift-list");
  const alert = byId("alert");
  const notice = byId("notice");
  const live = byId("live");
  const refreshButton = byId("refresh-button");
  const refreshedAt = byId("refreshed-at");
  const profileRow = byId("profile-row");
  const profileValue = byId("profile-value");
  const dialog = byId("confirm-dialog");
  const confirmTitle = byId("confirm-title");
  const confirmDescription = byId("confirm-description");
  const confirmWarning = byId("confirm-warning");
  const confirmCancel = byId("confirm-cancel");
  const confirmAccept = byId("confirm-accept");
  let lastAnnouncement = "";

  function render(current) {
    const { view } = current;
    statusPanel.dataset.status = view.statusKey;
    statusPanel.setAttribute("aria-busy", String(current.phase === "loading" || current.phase === "saving" || current.phase === "verifying"));
    statusLabel.textContent = view.label;
    statusDetail.textContent = view.detail;

    if (typeof view.checked === "boolean") {
      modeSwitch.setAttribute("role", "switch");
      modeSwitch.setAttribute("aria-checked", String(view.checked));
    } else {
      modeSwitch.removeAttribute("role");
      modeSwitch.removeAttribute("aria-checked");
    }
    modeSwitch.setAttribute("aria-disabled", String(!current.canToggle));

    if (current.phase === "loading") modeSummary.textContent = COPY.loadingSummary;
    else if (current.phase === "unavailable") modeSummary.textContent = COPY.unavailableSummary;
    else if (current.phase === "confirming" || current.phase === "saving" || current.phase === "verifying") modeSummary.textContent = COPY.pendingSummary;
    else if (current.cooldown) modeSummary.textContent = COPY.cooldownSummary;
    else modeSummary.textContent = current.status?.enabled ? COPY.onSummary : COPY.offSummary;

    if (current.phase === "saving") {
      progress.textContent = "Saving… waiting for DSH to confirm. No retry will be sent automatically.";
      progress.hidden = false;
    } else if (current.phase === "verifying") {
      progress.textContent = "Confirming the current status with a fresh read…";
      progress.hidden = false;
    } else {
      progress.textContent = "";
      progress.hidden = true;
    }

    const showDrift = current.status?.status === "partial" && view.mismatchedTuning.length > 0;
    drift.hidden = !showDrift;
    if (showDrift) {
      driftList.replaceChildren(...view.mismatchedTuning.map((name) => {
        const item = doc.createElement("li");
        item.textContent = name;
        return item;
      }));
    } else {
      driftList.replaceChildren();
    }

    const feedback = current.notice;
    if (!feedback) {
      alert.hidden = true;
      alert.textContent = "";
      notice.hidden = true;
      notice.textContent = "";
      notice.className = "feedback feedback-info";
    } else if (feedback.tone === "error") {
      alert.textContent = feedback.text;
      alert.hidden = false;
      notice.hidden = true;
      notice.textContent = "";
      notice.className = "feedback feedback-info";
    } else {
      alert.hidden = true;
      alert.textContent = "";
      notice.className = `feedback ${feedback.tone === "success" ? "feedback-success" : "feedback-info"}`;
      notice.textContent = feedback.text;
      notice.hidden = false;
    }

    refreshButton.setAttribute("aria-disabled", String(!current.canRefresh));
    if (current.status && typeof current.verifiedAt === "number") {
      let time = "";
      try {
        time = new Date(current.verifiedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      } catch { /* time is optional presentation */ }
      refreshedAt.textContent = time ? `Last confirmed at ${time}.` : "Status confirmed by a fresh read.";
    } else {
      refreshedAt.textContent = "";
    }
    if (current.status?.profile) {
      profileValue.textContent = current.status.profile;
      profileRow.hidden = false;
    } else {
      profileValue.textContent = "";
      profileRow.hidden = true;
    }

    if (current.phase === "confirming" && current.intent) {
      const turningOn = current.intent.enabled;
      confirmTitle.textContent = turningOn ? "Turn on Unlocked Mode?" : "Turn off and restore settings?";
      confirmDescription.textContent = turningOn
        ? "DSH will save a rollback copy of the managed settings and apply the Unlocked Mode preset to this profile."
        : "DSH will restore the managed settings saved when this preset was activated and turn Unlocked Mode off.";
      confirmWarning.textContent = turningOn
        ? "Turning the mode off later restores this rollback copy. Other settings are not saved or restored."
        : current.status?.status === "partial"
          ? `Changes to ${current.status.mismatchedTuning.join(", ")} will be replaced by the saved rollback values. Inherited settings outside the snapshot are not changed.`
          : "Settings outside the saved copy and inherited plugin options are not changed. Work already performed in this session is not undone.";
      confirmCancel.textContent = "Cancel";
      confirmAccept.textContent = turningOn ? "Turn on" : "Turn off and restore";
      confirmAccept.dataset.target = turningOn ? "on" : "off";
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") dialog.showModal();
        else dialog.setAttribute("open", "");
        confirmCancel.focus();
      }
    } else if (dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
      modeSwitch.focus();
    }

    if (current.announcement && current.announcement !== lastAnnouncement) {
      lastAnnouncement = current.announcement;
      live.textContent = current.announcement;
    }
  }

  const unsubscribe = controller.subscribe(render);
  const onSwitch = () => { controller.requestToggle(); };
  const onRefresh = () => { if (controller.getState().canRefresh) void controller.refresh(); };
  const onCancel = () => { controller.cancelIntent(); };
  const onConfirm = () => { void controller.confirmToggle(); };
  const onDialogCancel = (event) => {
    event.preventDefault();
    controller.cancelIntent();
  };
  const onVisibility = () => { if (doc.visibilityState === "visible") void controller.refresh({ preserveNotice: true }); };
  const onFocus = () => { if (doc.visibilityState === "visible") void controller.refresh({ preserveNotice: true }); };
  modeSwitch.addEventListener("click", onSwitch);
  refreshButton.addEventListener("click", onRefresh);
  confirmCancel.addEventListener("click", onCancel);
  confirmAccept.addEventListener("click", onConfirm);
  dialog.addEventListener("cancel", onDialogCancel);
  doc.addEventListener("visibilitychange", onVisibility);
  win.addEventListener("focus", onFocus);
  render(controller.getState());
  void controller.refresh();

  return function stopUnlockedPanel() {
    unsubscribe();
    modeSwitch.removeEventListener("click", onSwitch);
    refreshButton.removeEventListener("click", onRefresh);
    confirmCancel.removeEventListener("click", onCancel);
    confirmAccept.removeEventListener("click", onConfirm);
    dialog.removeEventListener("cancel", onDialogCancel);
    doc.removeEventListener("visibilitychange", onVisibility);
    win.removeEventListener("focus", onFocus);
    controller.dispose();
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined" && document.getElementById("unlocked-panel")) {
  startUnlockedPanel();
}
