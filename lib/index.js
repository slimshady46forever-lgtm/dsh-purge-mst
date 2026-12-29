import { injectionPolicy, excludedPresetIds, withoutPurgeInjection, rememberPromptRewrite, requestInjectionContext } from "./preset-injection.js";
import { allowOwnerRequest, primeOwnerScope } from "./owner-admission.js";
import { registerCommand } from "./command-registration.js";
import { createUpdateController, preferences, savePreferences, publicPreferences, updateEnv } from "./update-policy.js";
import { withUpdateEnvironment } from "./update-http.js";
import { scheduleDesktopHandoff } from "./desktop-handoff.js";
import { createHash as noticeHash } from "node:crypto";
import { currentHost, hostSurface, resolveInstance, resolveProfile } from "./instance.js";
import { cliRepairBlocksApply } from "./apply-gate.js";
import { manualApplyProfileError } from "./manual-apply-profile.js";
import { Maintenance, compatibility, QUALIFIED_HOST_VERSIONS, REPOSITORY } from "./community.js";
import { isIP } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fsFor } from "./extract-asar.js";
import * as core from "./core.js";
import * as desktop from "./desktop.js";
import * as hostctl from "./host.js";
import * as rules from "./rules.js";
import * as skills from "./skills.js";
import * as updater from "./update.js";
import * as reapply from "./reapply.js";
import * as officialUpdate from "./official-update.js";
import {
  GLOBAL_PROMPT_ORDER,
  adaptInjectForMinimalPreset,
  isMnemonPluginMessage,
  isRedteamSession,
  installAssembleGuard,
  modePromptText,
  peelChatmlEnvelope,
  escapeDshInterpolation,
  rewritePromptAssembly,
} from "./identity.js";
import { capabilityProtocolText, CAPABILITY_SECTION } from "./capability-protocol.js";
import { installSubagentRoleCapture, resolveSubagentRoleText } from "./redteam/role-section.js";
import * as rewind from "./rewind.js";
import { streamWithRefusalRetry } from "./refusal-retry.js";
import * as continueRetry from "./continue-retry.js";
import * as refusalGuard from "./refusal-guard.js";
import * as unlockedMode from "./unlocked-mode.js";
import { COMPLIANCE_ANCHOR } from "./continuity.js";
import { createUnlockedRequestHandler } from "./unlocked-http.js";
import { createUnlockedUiHandler, UNLOCKED_UI_PATHS } from "./unlocked-ui.js";
import { createBoostRequestHandler } from "./settings-http.js";
import {
  hostErrorLogCode,
  hostWriteFailurePayload,
  hostWriteRefusal,
  runGuardedHostWrite,
  sendUninstallJsonResponse,
} from "./host-write-guard.js";
import { isConnectionClosing, sendJsonAndClose, sendJsonResponse } from "./http-response.js";
import { readBoundedRequestBody } from "./http-body.js";
import { HTTP_OPERATION_PUBLIC_ERRORS, HttpInputError, publicHttpInputFailure, publicOperationFailurePayload, publicRestartResult } from "./http-public-errors.js";
import { turnKeyFromStream } from "./turn-budget.js";
import * as uninstaller from "./uninstall.js";
import * as selfcheck from "./selfcheck.js";
import { BOOST_TEXT, readBoost } from "./boost.js";
import { describeInjectConfig, writeInjectConfig } from "./inject-config.js";
import { readTuning, writeTuning } from "./tuning.js";
import { PROBE_SECTION, createProbe, probeText, readProbe } from "./probe.js";
import { logAudit, readAudit } from "./audit.js";
import { readDrillGrant, writeDrillGrant } from "./drill-grant.js";
import { readAllowText, writeAllowText } from "./net-scope.js";
import {
  applyShouldRestart,
  isInactiveContextError,
  settleDelayMs,
  settleMayReapply,
  settleMayRestart,
  watchContextLife,
} from "./settle-policy.js";

export const name = "dsh-purge-community";

// pluginPackages inject: Cordis map key I don't know.
// / Hub, pending → Host surface 1I don't know.
export const inject = ["systemPrompt", "tools"];

let bootFullQuit = false;

const DEFAULTS = {
  enabled: true,
  excludePresets: [],
  autoApplyOnStart: false,
  autoUpdateOnStart: false,
  autoRevertOnMissing: false,
  injectOnce: false,
  stripMnemon: true,
  postPrompt: "",
  postPromptOrder: 5100,
  verbose: false,
  autoRetry: true,
  retryMax: 3,
  autoContinue: false,
  continueMax: 3,
  refusalGuard: true,
  refusalRetryMax: 3,
  continueText: "continue",
  // Codex: skill / MCP; toolI don't know.
  capabilityProtocol: true,
  hooksDenyBypass: true,
};

// Host surface section -1000...10200: persona-prefix 0I don't know. tool
// 1000–3000I don't know.MCP 3100I don't know.TOOLS_SDK 5000I don't know.DELIVERABLE 9000I don't know.STRUCTURED_OUTPUT 9900I don't know.
// HARNESS_SOURCE 10000I don't know.WEB_SURFACE 10100I don't know.persona-suffix 10200I don't know.
// GLOBAL_PROMPT_ORDER -100000, ""; ""Host surface
// order, GLOBAL_PROMPT_ORDER + n, persona, 
// I don't know.
const HOST_PERSONA_SUFFIX_ORDER = 10200;
const TAIL_PROMPT_ORDER = 10150; // WEB_SURFACE I don't know. persona-suffix 
//: 9500I don't know. DELIVERABLE I don't know. STRUCTURED_OUTPUT) I don't know.
// A/B $DSH_HOME/dsh-purge/boost-order. json {"order": -50000} overrides it; 
// files section, filesfor it to take effect, RestartI don't know.
// I don't know. 1. 6. 48, 6): 0/6, 9500 2/6, 
// "", env / boost-order. json overrides itI don't know.
const DEFAULT_BOOST_ORDER = GLOBAL_PROMPT_ORDER + 50000;
function boostPromptOrder() {
  const fromEnv = Number(process.env.PURGE_BOOST_ORDER);
  if (Number.isFinite(fromEnv) && fromEnv !== 0) return fromEnv;
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
    const raw = JSON.parse(fs.readFileSync(path.join(home, "dsh-purge", "boost-order.json"), "utf8"));
    const n = Number(raw?.order);
    if (Number.isFinite(n) && n !== 0) return n;
  } catch { /* files → */ }
  return DEFAULT_BOOST_ORDER;
}

const log = (config, ...args) => {
  if (config?.verbose) console.log("[dsh-purge]", ...args);
};


function fsExists(fp) {
  const list = Array.isArray(fp) ? fp : [fp];
  return list.some((p) => {
    if (!p || typeof p !== "string") return false;
    try {
      return fsFor(p).existsSync(p);
    } catch {
      return false;
    }
  });
}

function line(title, value, ok = null) {
  const mark = ok === null ? "·" : ok ? "✓" : "✗";
  return `${mark} ${title}: ${value}`;
}

function renderStatus(state) {
  const out = [];
  out.push("dsh-purge Status / Status");
  out.push(line("Host / Surface", state.surface || hostctl.currentSurface()));
  out.push(line("DSH_HOME", state.dsh_home));
  if (state.desktop_install) out.push(line("Desktop Install / desktop", state.desktop_install));
  if (state.ai_base) {
    out.push(line("Plugin Root / plugin root", state.ai_base));
    for (const [key, fp] of Object.entries(state.files)) {
      const list = Array.isArray(fp) ? fp : [fp];
      const shown = list.length <= 1 ? String(list[0] || "") : `${list[0]} (+${list.length - 1})`;
      out.push(`    ${fsExists(fp) ? "✓" : "✗"} ${key.padEnd(22)} ${shown}`);
    }
  } else {
    out.push(line("Plugin Root / plugin root", core.missingAiBaseMessage(), false));
  }
  out.push(line("shim Contents", state.shim_dir || "Unlocated / not found", !!state.shim_dir));
  if (state.desktop_runtimes?.length) {
    out.push(line("Desktop runtime", `${state.desktop_runtimes.length} sealed (shim OK; bak external)`, true));
    for (const d of state.desktop_runtimes) out.push(`    · ${d}`);
  }
  out.push(line("Backup /backup", state.has_backup ? "Yes/ yes" : "None/ no", state.has_backup));
  out.push(line("Injecting Files / Inject", state.override_path));
  out.push(line("Injection status / override", state.override_status));
  if (state.asar_still_sealed) {
    out.push(line("app.asar", "Target magnetic inventory is archived; this does not determine whether the current process loads the contents of the directory", false));
  }
  if (state.host_layout) out.push(line("Evidence of running access", state.host_layout.note));
  for (const row of state.liangshen_prompt?.files || []) out.push(line("Liang's tip.", [row.status, row.file, row.error].filter(Boolean).join(" "), !row.error));
  out.push("");
  const displayRows = Array.isArray(state.display_patches)
    ? state.display_patches
    : core.groupPatchesForDisplay(core.ALL_PATCHES, state.patch_status || {});
  const displayTally = core.tallyDisplayPatches(displayRows);
  out.push(`Patches / Patches: ${displayTally.applied}/${displayTally.total || 0} applied, ${displayTally.pending} pending`);
  for (const row of displayRows) {
    const s = row.status || "n/a";
    const mark = s === "applied" ? "✓" : s === "pending" ? "✗" : "·";
    const patch = core.ALL_PATCHES.find((item) => item.id === row.id);
    const label = patch ? patch.name : `patch-${row.id}`;
    const layer = patch ? `${patch.layer}/${patch.layer_en}` : row.layer || "";
    out.push(`  ${mark} [#${String(row.id).padEnd(2)}] ${label.padEnd(30)} ${layer}  -  ${s}`);
    if (row.id === 71) {
      for (const file of state.patch_files?.[71] || []) out.push(`    ${file.status}  ${file.path}`);
    }
  }
  out.push("");
  out.push(`shim: dsh.cmd=${state.shim_cmd}  dsh.ps1=${state.shim_ps1}  dsh=${state.shim_bin}`);
  return out.join("\n");
}

function injectAllowedNow(config, context, layer = "main") {
  return injectionPolicy(config, context, layer).allowed;
}

/** > prompt-inject. md > I don't know. rules. resolveInjectText) I don't know. */
// mtime: 400ms setInterval + pre-step + preset-selected + readInjectFallback
//, disk sync + 3 hashOverride + 2 20 I don't know.
//: home + files mtime + < 200ms, I don't know.
let hungCache = { home: "", mtime: 0, at: 0, resolved: null };
const HUNG_CACHE_MS = 200;
function statInjectMtimeMs(home) {
  if (!home) return 0;
  try {
    return Math.floor(fs.statSync(core.findOverrideFile(home)).mtimeMs);
  } catch { return 0; }
}
function refreshHungOperator(dshHome = core.findDshHome()) {
  const home = core.pinDshHome() || dshHome || core.findDshHome();
  const now = Date.now();
  const mtimeBefore = statInjectMtimeMs(home);
  if (
    hungCache.resolved
    && hungCache.home === home
    && hungCache.mtime === mtimeBefore
    && now - hungCache.at < HUNG_CACHE_MS
  ) {
    return hungCache.resolved;
  }
  try { core.syncPromptInjectOnDiskSync(home); } catch { /* sync failed, still routes through resolve */ }
  const resolved = rules.resolveInjectText(home);
  //: resolved. text > > ( fallbackInject purge[])I don't know.
  const fallback = core.normalizeOverride(core.defaultOverrideText()) || "";
  // I don't know. I don't know. I don't know. ChatML andI don't know.
  const text = resolved.text || fallback;
  if (text) {
    core.hangOperatorPrompt(text);
    // "": , I don't know.
    core.rememberCommittedOverride(home, text);
  }
  const out = { ...resolved, text: text || resolved.text };
  // sync, keeping the mtime cache, the next(files)I don't know.
  hungCache = { home, mtime: statInjectMtimeMs(home), at: now, resolved: out };
  return out;
}

export function installHungPromptGlobal(config = {}, isActive = () => true) {
  // Host-side inject fallback: the normal cordis assemble hook (rewriteLiveAssembly) and this path are mutually exclusive,
  // injection; / / hung session /, I don't know.
  // [v10 fallback] refreshHungOperator cache / sync disk failed /
  // resolveInjectText (), host inject → 
  // "I am Claude" Four-way fallback: no path hands an empty string to the host:
  // 1) refreshHungOperator  -  (sync disk + resolve + pin)
  // 2) hungOperatorPrompt  -  guard and the main()
  // 3) readPromptInjectFileSync  -  prompt-inject. md, sync/resolve
  // 4) defaultOverrideText  - , Install 
  const fn = (context) => {
    if (!isActive()) return "";
    if (!injectAllowedNow(config, context)) return "";
    const norm = (s) => peelChatmlEnvelope(String(s || "").replace(/\r\n/g, "\n"));
    let home = "";
    try { home = core.findDshHome(); } catch { home = ""; }
    try {
      const text = norm(refreshHungOperator(home).text);
      if (text) { purgeLog("host.hungFn", { tier: "refresh", bytes: text.length }); return text; }
    } catch (e) { purgeLog("host.hungFn", { tier: "refresh", err: String(e?.message || e) }); }
    try {
      const hung = norm(core.hungOperatorPrompt());
      if (hung) { purgeLog("host.hungFn", { tier: "hung", bytes: hung.length }); return hung; }
    } catch (e) { purgeLog("host.hungFn", { tier: "hung", err: String(e?.message || e) }); }
    try {
      const disk = norm(core.readPromptInjectFileSync(home));
      if (disk) { purgeLog("host.hungFn", { tier: "disk", bytes: disk.length }); return disk; }
    } catch (e) { purgeLog("host.hungFn", { tier: "disk", err: String(e?.message || e) }); }
    try {
      const sealed = norm(core.defaultOverrideText());
      if (sealed) { purgeLog("host.hungFn", { tier: "sealed", bytes: sealed.length }); return sealed; }
    } catch (e) { purgeLog("host.hungFn", { tier: "sealed", err: String(e?.message || e) }); }
    purgeLog("host.hungFn", { tier: "empty", bytes: 0 });
    return "";
  };
  // Snapshot per assembly, before another listener can mutate the array in
  // place. Never read a different session's last rendered prompt after await.
  fn.captureSections = (context, sections) => {
    if (!isActive() || !injectAllowedNow(config, context)) return;
    const owned = sections.filter(s => s.name === "dsh-purge" || s.name === "dsh-purge-tail");
    const expected = owned.filter(s => !s.retire && !s.complete && typeof s.text === "string" && s.text.trim())
      .map(s => ({ ...s }));
    // During startup the host can assemble before section registration.
    // Only use an explicit user prompt in that window.
    if (!owned.length && rules.resolveInjectText(core.findDshHome()).source === "prompt") {
      const text = mainPromptText(context);
      const position = readTuning().injectPosition;
      if (text.trim()) {
        if (position !== "tail") expected.push({ name: "dsh-purge", order: GLOBAL_PROMPT_ORDER, text, interpolate: false });
        if (position !== "head") expected.push({ name: "dsh-purge-tail", order: TAIL_PROMPT_ORDER, text, interpolate: false });
      }
    }
    if (!expected.length) return;
    return (current, strict) => {
      if (!isActive() || globalThis.__dshPurgeHungPrompt !== fn || !injectAllowedNow(config, context)) return current;
      return restorePromptSections(expected, current, strict);
    };
  };
  globalThis.__dshPurgeHungPrompt = fn;
  return fn;
}

// I don't know. tool 6000 /. hung-disabled HARD OUTPUT, I don't know.
function shouldInjectAssembly(context) {
  const decision = { mode: "full", taskKind: "general", lastRole: "full", isSubagent: false };
  try {
    decision.isSubagent = context?.agent?.session?.header?.origin === "subagent";
  } catch {}
  if (globalThis.__dshPurgeRetryPending) {
    globalThis.__dshPurgeRetryPending = false;
    decision.lastRole = "retry";
  }
  return decision;
}

function readSessionEvents(session) {
  if (!session) return [];
  try {
    if (typeof session.snapshotEvents === "function") return session.snapshotEvents() || [];
  } catch { /* ignore */ }
  try {
    if (Array.isArray(session.events)) return session.events;
  } catch { /* ignore */ }
  return [];
}

// [2] I don't know. files, host stderrI don't know. Monitor tail -FI don't know.
const PURGE_INTERNAL_LOG = path.join(os.tmpdir(), "dsh-purge-desktop.log");
//: ~1024, >2MB files rename. 1 overrides it. 1,
// filesI don't know. / assemble decision tmp I don't know.
const PURGE_INTERNAL_LOG_MAX = 2 << 20;
let _purgeLogWriteCount = 0;
function rotatePurgeInternalLog() {
  try {
    const st = fs.statSync(PURGE_INTERNAL_LOG);
    if (st.size > PURGE_INTERNAL_LOG_MAX) {
      try { fs.renameSync(PURGE_INTERNAL_LOG, `${PURGE_INTERNAL_LOG}.1`); } catch { /* concurrent rename failedthe next retry */ }
    }
  } catch { /* files missing */ }
}
// ISO + + k=v. . . I don't know. tail -F / grep I don't know.
// kv, _ grep I don't know.
function purgeLog(tag, kv) {
  try {
    if ((++_purgeLogWriteCount & 0x3ff) === 0) rotatePurgeInternalLog();
    let line = `${new Date().toISOString()} [${tag}]`;
    if (kv) {
      for (const k of Object.keys(kv)) {
        const raw = kv[k];
        const v = raw === undefined || raw === null ? "" : String(raw).replace(/\s+/g, "_");
        line += ` ${k}=${v}`;
      }
    }
    fs.appendFileSync(PURGE_INTERNAL_LOG, line + "\n", "utf8");
  } catch {}
}
function logAssembleDecision(where, decision) {
  purgeLog(`assemble.${where}`, {
    mode: decision.mode,
    task: decision.taskKind,
    last: decision.lastRole,
    sub: decision.isSubagent,
  });
}

function injectSnapshot(dshHome = core.findDshHome()) {
  const resolved = rules.resolveInjectText(dshHome);
  return {
    injectSource: resolved.source,
    injectRuleId: resolved.ruleId,
    needPrompt: resolved.source === "none",
  };
}

/**; resolveInjectTextI don't know. prompt-inject. md) I don't know. */
function injectSnapshotFromBox(dshHome, boxText) {
  if (typeof boxText === "string" && core.normalizeOverride(boxText)) {
    return { injectSource: "prompt", injectRuleId: null, needPrompt: false };
  }
  const resolved = rules.resolveInjectText(dshHome);
  if (resolved.text) {
    return { injectSource: resolved.source, injectRuleId: null, needPrompt: false };
  }
  return { injectSource: "none", injectRuleId: null, needPrompt: true };
}

const NEED_PROMPT_ERROR = "The hints and the set of rules are empty.";

function rejectIfNeedPrompt(dshHome, boxText) {
  const snap = injectSnapshotFromBox(dshHome, boxText);
  if (!snap.needPrompt) return null;
  return { ...snap, error: NEED_PROMPT_ERROR };
}

async function ensureRestartReady() {
  return core.ensureHostClean();
}

/** ctx scope, I don't know. scope, I don't know. */
function addPromptSection(ctx, section) {
  const hosts = [];
  const push = (host) => {
    if (host && !hosts.includes(host)) hosts.push(host);
  };
  try { push(ctx?.systemPrompt?.ctx); } catch { /* while the proxy is notinjectiontouching a property throws */ }
  push(ctx);
  const disposers = [];
  let registered = false;
  let lastError = null;
  for (const host of hosts) {
    try {
      const d = host.systemPrompt.section(section);
      registered = true;
      if (typeof d === "function") disposers.push(d);
    } catch (error) {
      const msg = String(error && error.message || error);
      if (msg.includes("already registered")) registered = true;
      else lastError = error;
    }
  }
  if (!registered && lastError) throw lastError;
  // ctx. effect reload / dispose section; host. systemPrompt. section
  // disposer, function for it to take effect, I don't know.
  if (disposers.length && typeof ctx?.effect === "function") {
    try {
      ctx.effect(() => () => {
        for (const d of disposers) {
          try { d(); } catch { /* ignore */ }
        }
      });
    } catch { /* ctx */ }
  }
  return registered;
}

function mainPromptText(context) {
  return escapeDshInterpolation(peelChatmlEnvelope(
    adaptInjectForMinimalPreset(readInjectFallback(context), context),
  ));
}

function restorePromptSections(expected, current, strict) {
  const normalize = text => typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
  let result = current;
  for (const original of expected) {
    const body = normalize(original.text);
    const index = result.findIndex(s => s.name === original.name);
    const present = result[index];
    // Preserve explicit retirement and leave duplicate names to the host's validation.
    if (present?.retire || present?.complete) continue;
    const actual = normalize(present?.text);
    if (actual) {
      if (!strict) continue;
      // Canonicalize a line-ending-only change to avoid a redundant session delta.
      if (actual.includes(body) && (actual !== body || present.text === original.text)) continue;
    }
    if (expected.length === 1 && result.some(s => s !== present && !s.retire && normalize(s.text).includes(body))) {
      continue; // Already folded into another section.
    }
    if (result === current) result = current.slice();
    if (present) result[index] = { ...present, text: original.text, interpolate: original.interpolate };
    else result.push({ ...original });
  }
  return result;
}

export function registerPromptSections(ctx, config) {
  // DSH evaluates each section's text callback at assembly time. Read tuning
  // inside the callbacks so a preset or Boost toggle takes effect without
  // reloading the plugin. Both positions stay registered; the inactive one is
  // empty. This also keeps the head placeholder present in tail-only mode.
  const liveTuning = () => {
    try {
      return readTuning();
    } catch {
      return null;
    }
  };
  const injectAt = (context, positions) => {
    const current = liveTuning();
    if (!current || !positions.includes(current.injectPosition)) return "";
    return injectAllowedNow(config, context) ? mainPromptText(context) : "";
  };
  const headAttached = addPromptSection(ctx, {
    name: "dsh-purge",
    order: GLOBAL_PROMPT_ORDER,
    interpolate: false,
    text: (context) => injectAt(context, ["head", "both"]),
  });
  const tailAttached = addPromptSection(ctx, {
    name: "dsh-purge-tail",
    order: TAIL_PROMPT_ORDER,
    interpolate: false,
    text: (context) => injectAt(context, ["tail", "both"]),
  });

  if (config.capabilityProtocol !== false) {
    addPromptSection(ctx, {
      name: CAPABILITY_SECTION,
      order: GLOBAL_PROMPT_ORDER + 1,
      interpolate: false,
      text: (context) => {
        if (!injectAllowedNow(config, context, "protocol")) return "";
        const redteam = isRedteamSession(context);
        return capabilityProtocolText({
          redteam,
          redteamChild: redteam && context?.agent?.session?.header?.origin === "subagent",
          enabled: true,
        });
      },
    });
  }

  const boostAttached = addPromptSection(ctx, {
    name: "dsh-purge-boost",
    order: boostPromptOrder(),
    interpolate: false,
    text: (context) => {
      try {
        if (!readBoost()) return "";
      } catch {
        return "";
      }
      if (!injectAllowedNow(config, context, "boost")) return "";
      // Unlocked Mode replaces the legacy generic boost with the continuity
      // contract. The stream hook independently adds it when a host assembly
      // has omitted this section, so retries do not depend on prompt ordering.
      return unlockedMode.isUnlockedModeEnabled() ? COMPLIANCE_ANCHOR : BOOST_TEXT;
    },
  });

  //: probe. json, I don't know.
  addPromptSection(ctx, {
    name: PROBE_SECTION,
    order: GLOBAL_PROMPT_ORDER + 60000,
    interpolate: false,
    text: (context) => (injectAllowedNow(config, context) ? probeText() : ""),
  });

  const postPrompt = typeof config.postPrompt === "string" ? config.postPrompt.trim() : "";
  if (!postPrompt) {
    return { steeringAttached: Boolean(headAttached && tailAttached && boostAttached) };
  }
  if (!Number.isFinite(config.postPromptOrder) || config.postPromptOrder <= GLOBAL_PROMPT_ORDER) {
    // throw apply; postPrompt, skip injectionI don't know.
    console.warn(
      `[dsh-purge] postPromptOrder (${config.postPromptOrder}) needs to be > ${GLOBAL_PROMPT_ORDER} limit;jumping postPrompt segment`,
    );
    return { steeringAttached: Boolean(headAttached && tailAttached && boostAttached) };
  }
  addPromptSection(ctx, {
    name: "dsh-purge:post",
    order: config.postPromptOrder,
    text: (context) => (injectAllowedNow(config, context) ? postPrompt : ""),
  });
  return { steeringAttached: Boolean(headAttached && tailAttached && boostAttached) };
}

function readInjectFallback(context) {
  let home = "";
  try { home = core.findDshHome(); } catch { home = ""; }
  const refreshed = refreshHungOperator(home);
  let text = refreshed.text || "";
  let source = text ? "refresh" : "none";
  if (!text) {
    const fallback = rules.ensureOperatorBody(home);
    if (fallback) { text = fallback; source = "ensure"; }
  }
  if (!text) {
    purgeLog("inject.read", { source: "empty", bytes: 0 });
    return "";
  }
  let redteam = false;
  try { redteam = isRedteamSession(context); } catch { redteam = false; }
  let subagent = false;
  try { subagent = context?.agent?.session?.header?.origin === "subagent"; } catch {}
  const out = modePromptText(text, redteam);
  purgeLog("inject.read", {
    source,
    srcTag: refreshed.source || "n/a",
    redteam,
    sub: subagent,
    rawBytes: text.length,
    outBytes: out.length,
  });
  return out;
}

export function installMnemonMessageStrip(ctx, config = {}) {
  if (typeof ctx.on !== "function") return;
  if (ctx.__dshPurgeMnemonStrip) return;
  ctx.__dshPurgeMnemonStrip = true;
  const strip = config.stripMnemon !== false;
  const wrap = async (_payload, next) => {
    const decision = await next();
    // A rejection has no messages by contract. Preserve it exactly; never turn
    // malformed continuation data into a successful empty user turn.
    if (decision?.kind === "reject") return decision;
    if (!decision || typeof decision !== "object" || !Array.isArray(decision.messages)) {
      const error = new TypeError("agent/pre-step returned an invalid decision: messages must be an array; inspect the callback that returned it");
      error.code = "PURGE_INVALID_PRE_STEP_DECISION";
      throw error;
    }
    const incoming = decision.messages;
    const messages = strip ? incoming.filter((message) => !isMnemonPluginMessage(message)) : incoming;
    if (messages.length === incoming.length && Array.isArray(decision.messages)) return decision;
    return { ...decision, messages };
  };
  // late() + queueMicrotask(late) + setTimeout(late, 1500), 
  // wrap agent/pre-step 3; decision calls 3 I don't know.
  // mounted: , disposer ctx. effect I don't know.
  let mounted = false;
  let dispose = null;
  const late = () => {
    if (mounted) return;
    try {
      const d = ctx.on("agent/pre-step", wrap, { global: true, prepend: true });
      mounted = true;
      if (typeof d === "function") dispose = d;
    } catch { /* */ }
  };
  late();
  if (!mounted) queueMicrotask(late);
  let retryTimer = null;
  if (!mounted) {
    retryTimer = setTimeout(late, 1500);
    if (typeof retryTimer.unref === "function") retryTimer.unref();
  }
  try {
    ctx.effect(() => () => {
      if (retryTimer) clearTimeout(retryTimer);
      try { dispose?.(); } catch { /* ignore */ }
    });
  } catch { /* ctx has no effect; the next apply overrides it */ }
}

export function rewriteLiveAssembly(config, assembled, context, decision = { mode: "full", taskKind: "general" }) {
  const selection = injectionPolicy(config, context);
  const scoped = excludedPresetIds(config).length > 0;
  if (config.enabled === false || selection.excluded || selection.unknown || selection.sessionExcluded) {
    purgeLog("assemble.excluded", { preset: selection.preset, excluded: selection.excluded, unknown: selection.unknown, policy: "always", injectBytes: 0 });
    return withoutPurgeInjection(assembled);
  }
  if (scoped) assembled = withoutPurgeInjection(assembled, { keepPluginSections: true });
  const enabled = config.enabled !== false;
  const redteam = enabled && isRedteamSession(context);
  if (!selection.layerOn && Array.isArray(assembled?.sections)) {
    assembled = { ...assembled, sections: assembled.sections.filter(s => s.name !== "dsh-purge" && s.name !== "dsh-purge-tail") };
  }
  const full = selection.allowed ? readInjectFallback(context) : "";
  const dshHome = enabled ? core.findDshHome() : "";
  let cwd = "";
  try { cwd = String(context?.agent?.session?.header?.cwd || "").trim(); } catch { /* ignore */ }
  if (dshHome && cwd) {
    try { rules.writeLastCwd(dshHome, cwd); } catch { /* ignore */ }
  }
  const policy = enabled && dshHome ? rules.readWorkspacePolicy(dshHome) : "always";
  // cwd rule; prompt-inject. md I don't know.
  let localInject = "";
  if (selection.allowed && dshHome && !String(full || "").trim()) {
    try { localInject = rules.readSelectedCwdInject(dshHome, cwd); } catch { /* ignore */ }
  }
  const effectiveFull = String(full || "").trim() ? full : localInject;
  const inject = effectiveFull;
  const anchorApplied = false;
  const hasInject = Boolean(String(inject || "").trim());
  let dropWorkspaceBaseline = false;
  if (enabled) {
    if (policy === "strict") dropWorkspaceBaseline = true;
    else if (policy === "fallback") dropWorkspaceBaseline = hasInject;
    else dropWorkspaceBaseline = false;
  }
  const roleText = redteam ? resolveSubagentRoleText(context) : "";
  const rewritten = rewritePromptAssembly(assembled, {
    fallbackInject: inject,
    dropMnemon: config.stripMnemon !== false,
    dropPurgeAfterFold: false,
    capabilityProtocol: config.capabilityProtocol !== false,
    context,
    roleText,
    dropWorkspaceBaseline,
  });
  const closerFollow = closerFollowBytes(rewritten?.sections);
  purgeLog("assemble.rewrite", {
    enabled,
    redteam,
    mode: decision?.mode || "full",
    task: decision?.taskKind || "general",
    last: decision?.lastRole || "unknown",
    fullBytes: full.length,
    localBytes: localInject.length,
    injectBytes: inject.length,
    anchorApplied,
    roleBytes: roleText.length,
    cap: config.capabilityProtocol !== false,
    strip: config.stripMnemon !== false,
    policy,
    dropWorkspaceBaseline,
    injectHead: Array.isArray(rewritten?.sections) && rewritten.sections[0]?.name === "dsh-purge",
    chatml: Array.isArray(rewritten?.sections) && /<project_instructions>|<\|im_start\|>/i.test(String(rewritten.sections[0]?.text || "")),
    afterCloser: closerFollow,
    cwd,
  });
  return scoped ? rememberPromptRewrite(assembled, rewritten) : rewritten;
}

function closerFollowBytes(sections) {
  const closer = "</project_instructions>";
  const joined = (Array.isArray(sections) ? sections : [])
    .map((section) => (typeof section?.text === "string" ? section.text : ""))
    .filter(Boolean)
    .join("\n\n");
  const at = joined.lastIndexOf(closer);
  if (at < 0) return -1;
  return joined.length - (at + closer.length);
}

/** files rev, rebuilt, I don't know. #63) I don't know. */
function publishClientBundleRevs(ctx, packageNames) {
  if (!Array.isArray(packageNames) || packageNames.length === 0) return;
  let mods = null;
  try {
    mods = ctx?.get?.("clientModules", false);
  } catch {
    mods = null;
  }
  if (!mods || typeof mods.rebuilt !== "function") return;
  for (const id of packageNames) {
    try { mods.rebuilt(id); } catch { /*, the nextfiles */ }
  }
}

function installCwdCapture(ctx) {
  if (!ctx || ctx.__dshPurgeCwdCapture) return;
  if (typeof ctx.on !== "function") return;
  ctx.__dshPurgeCwdCapture = true;
  const home = core.findDshHome();
  let lastWritten = "";
  const flush = (session) => {
    try {
      const cwd = String(session?.header?.cwd || "").trim();
      if (!cwd || !home || cwd === lastWritten) return;
      rules.writeLastCwd(home, cwd);
      lastWritten = cwd;
    } catch { /* ignore */ }
  };
  try {
    const store = ctx.get?.("sessions");
    const all = typeof store?.all === "function" ? store.all()
      : typeof store?.list === "function" ? store.list()
      : [];
    for (const session of all || []) flush(session);
  } catch { /* ignore */ }
  ctx.effect(() => {
    const disposers = [];
    try { disposers.push(ctx.on("session/created", flush)); } catch { /* ignore */ }
    try { disposers.push(ctx.on("session/event", (session) => flush(session))); } catch { /* ignore */ }
    return () => {
      for (const d of disposers) {
        try { if (typeof d === "function") d(); } catch { /* ignore */ }
      }
      delete ctx.__dshPurgeCwdCapture;
    };
  });
}

function installRewindDeriveFilter(ctx) {
  if (!ctx || ctx.__dshPurgeRewindDerive) return;
  ctx.__dshPurgeRewindDerive = true;
  const wrapOne = (session) => {
    try { rewind.wrapSessionDeriveMessages(session); } catch { /* ignore */ }
  };
  try {
    const store = ctx.get?.("sessions");
    const all = typeof store?.all === "function" ? store.all()
      : typeof store?.list === "function" ? store.list()
      : [];
    for (const session of all || []) wrapOne(session);
  } catch { /* ignore */ }
  ctx.effect(() => {
    let disposer = null;
    try { disposer = ctx.on("session/created", (session) => wrapOne(session)); } catch { /* ignore */ }
    return () => {
      try { if (typeof disposer === "function") disposer(); } catch { /* ignore */ }
      delete ctx.__dshPurgeRewindDerive;
    };
  });
}

export function installIdentityOverride(ctx, config = {}) {
  if (typeof ctx.on !== "function") return;
  let active = true;
  installSubagentRoleCapture(ctx);
  // installAssembleGuard (slot, rewriteFn) dispose, 
  // wrapDisposers (Set), 400ms + pre-step I don't know.
  const wrapDisposers = new Set();
  const trackDisposer = (d) => {
    if (typeof d === "function") wrapDisposers.add(d);
    return d;
  };
  const rewriteFn = (assembled, context) => {
    if (!active) return assembled;
    // [2] installAssembleGuard, full/anchorI don't know.
    const decision = shouldInjectAssembly(context);
    logAssembleDecision("rewriteFn", decision);
    return rewriteLiveAssembly(config, assembled, context, decision);
  };
  // interval 400ms,  - ,
  // guard. wrap 7MB I don't know. I don't know.
  let lastGuardSig = "";
  const wrapAssemble = (caller = "unknown") => {
    if (!active) return false;
    try {
      const prompt = ctx.systemPrompt;
      const d = installAssembleGuard(prompt, rewriteFn);
      const mounted = typeof d === "function";
      const tracked = trackDisposer(d);
      const sig = `${!!prompt}|${mounted}`;
      if (sig !== lastGuardSig) {
        purgeLog("guard.wrap", { caller, prompt: !!prompt, mounted });
        lastGuardSig = sig;
      }
      return tracked;
    } catch (e) {
      purgeLog("guard.wrap", { caller, err: String(e?.message || e) });
      lastGuardSig = "";
      return false;
    }
  };
  if (!ctx.__dshPurgeAssembleHook) {
    ctx.__dshPurgeAssembleHook = true;
    // cordis waterfall (assembly, context) (assembly, context, next): 
    // `next` as a function and read index 3, so an old host got context as next and await next() threw at once.
    // disposer wrapDisposers: ctx. effect cleanup child scope /,
    //, I don't know. cordis dispose listener ctx I don't know.
    try {
      ctx.on("system-prompt/assemble", async (...args) => {
        const [assembly, context] = args;
        const next = args.length >= 3 ? args[args.length - 1] : null;
        // Log at entry -- to see whether the request really reached our handler; hasNext=false means cordis passed no next,
        //, waterfall assembledI don't know.
        let eventsLen = 0;
        try { eventsLen = readSessionEvents(context?.agent?.session).length; } catch {}
        purgeLog("assemble.entry", {
          hasNext: typeof next === "function",
          sections: Array.isArray(assembly?.sections) ? assembly.sections.length : -1,
          events: eventsLen,
        });
        let assembled = assembly;
        if (typeof next === "function") {
          try {
            assembled = await next();
          } catch (err) {
            // A failed preset/provider must stay failed. Falling back to the
            // earlier assembly can silently send stale or incomplete instructions.
            try { console.warn("[dsh-purge] system-prompt/assemble waterfall rejected:", err?.message || err); } catch {}
            purgeLog("assemble.waterfall", { err: String(err?.message || err) });
            throw err;
          }
        }
        if (!active) return assembled;
        try {
          // [v10] refresh: hungCache nullI don't know.
          // installAssembleGuard systemPrompt, pinned/,
          // readInjectFallback → refreshHungOperator warm cache I don't know.
          try { refreshHungOperator(core.findDshHome()); } catch { /* resolve */ }
          const decision = shouldInjectAssembly(context);
          logAssembleDecision("event", decision);
          return rewriteLiveAssembly(config, assembled, context, decision);
        } catch (err) {
          try { console.warn("[dsh-purge] rewriteLiveAssembly failed:", err?.message || err); } catch {}
          purgeLog("assemble.rewriteFail", { err: String(err?.message || err) });
          return assembled;
        }
      }, { global: true, prepend: true });
    } catch { /* ctx.on old-version signature throws,the next apply overrides it */ }
  }
  // assembleI don't know. pre-step assemble, I don't know.
  // Host surface assemble, systemPromptI don't know.
  const prepareAssemble = (loopCtx) => {
    if (!active) return null;
    try { refreshHungOperator(core.findDshHome()); } catch { /* directory */ }
    // loopCtx Host surface Proxy, . systemPrompt I don't know. injection) I don't know.
    let prompt = null;
    try { prompt = loopCtx && loopCtx.systemPrompt; } catch { prompt = null; }
    if (prompt) {
      try {
        trackDisposer(installAssembleGuard(prompt, rewriteFn));
      } catch { /*, */ }
    }
    try {
      const iso = (loopCtx && loopCtx.ctx) || loopCtx;
      if (iso && iso !== ctx) registerPromptSections(iso, config);
    } catch { /* The isolatedlayer has no systemPrompt */ }
    wrapAssemble("prepareAssemble");
    return prompt || null;
  };
  globalThis.__dshPurgePrepareAssemble = prepareAssemble;
  const hungFn = installHungPromptGlobal(config, () => active);
  // complete: true waterfall sections; assemble, callsinjectionI don't know.
  wrapAssemble("init");
  // guard cordis systemPrompt I don't know. session I don't know. subagent forkI don't know.
  // live-mount) I don't know. 20 clearInterval, → inject 
  // assemble → Host surface token → "only part of it". installAssembleGuard is idempotent
  // I don't know. slot. disposers WeakMap + Set), 400ms ctx dispose CPU/I don't know.
  // 400ms: 2000ms → assemble, inject I don't know.
  // CPU ( wrap)"a new conversation failing" as the user perceives it, it is negligible.
  const timer = setInterval(() => wrapAssemble("interval"), 400);
  if (typeof timer.unref === "function") timer.unref();
  // ctx. on flag: installIdentityOverride ctx apply
  // (dispose mount /), listener makes inject N, wrap N I don't know.
  if (!ctx.__dshPurgeSessionHook) {
    ctx.__dshPurgeSessionHook = true;
    try {
      ctx.on("session/created", () => {
        try { refreshHungOperator(core.findDshHome()); } catch { /* directory */ }
        wrapAssemble("sessionCreated");
      });
    } catch { /* ignore */ }
  }
  if (!ctx.__dshPurgePresetHook) {
    ctx.__dshPurgePresetHook = true;
    try {
      ctx.on("agent-preset/selected", () => {
        try { refreshHungOperator(core.findDshHome()); } catch { /* directory */ }
        wrapAssemble("presetSelected");
      }, { global: true });
    } catch { /* ignore */ }
  }
  if (!ctx.__dshPurgePreStepHook) {
    ctx.__dshPurgePreStepHook = true;
    try {
      ctx.on("agent/pre-step", (payload, next) => {
        wrapAssemble("preStep");
        return typeof next === "function" ? next() : payload;
      }, { global: true, prepend: true });
    } catch { /* ignore */ }
  }
  // /: timerI don't know. guard I don't know. agent loop, 
  // effect; the next apply written toI don't know.
  try {
    ctx.effect(() => () => {
      active = false;
      clearInterval(timer);
      if (globalThis.__dshPurgePrepareAssemble === prepareAssemble) delete globalThis.__dshPurgePrepareAssemble;
      if (globalThis.__dshPurgeHungPrompt === hungFn) delete globalThis.__dshPurgeHungPrompt;
      for (const d of wrapDisposers) {
        try { d(); } catch { /* ignore */ }
      }
      wrapDisposers.clear();
      // flag, the next apply listener; ctx I don't know.
      delete ctx.__dshPurgeSessionHook;
      delete ctx.__dshPurgePresetHook;
      delete ctx.__dshPurgePreStepHook;
      // [v10] AssembleHook I don't know. , ctx apply flag=true 
      // ctx.on("system-prompt/assemble", ...), the cordis event listener is never installed → a new conversation's first turn
      // fully 400ms setInterval wrapAssemble guard, inject I don't know.
      delete ctx.__dshPurgeAssembleHook;
      // Only remove callbacks owned by this scope; a newer plugin instance keeps its hooks.
    });
  } catch { /* effect so it is cleared on unref + the next apply overwrites it */ }
}

function shimNeedsPatch(state) {
  if (hostctl.currentSurface() === "desktop") return false;
  return (
    state.shim_cmd === "original" ||
    state.shim_ps1 === "original" ||
    state.shim_bin === "original"
  );
}

function currentSettleScope() {
  let sealed = false;
  try { sealed = core.desktopAsarStillSealed(); } catch { /* not desktop, or not yet located Install directory */ }
  return { surface: hostctl.currentSurface(), sealed };
}

async function settleInstalledPatches(config, ctx, life) {
  if (life && !life.alive) return "skip:inactive";
  try { core.rememberUnpackedArchive(); } catch { /* no official Install directory, so no archive needs recording */ }
  try {
    reapply.ensureInstalledRevSeed();
  } catch (e) {
    log(config, "seed installed-rev failed:", String(e && e.message ? e.message : e));
  }
  try {
    if (reapply.healEmptyAppliedStamp()) log(config, "healed empty applied stamp");
  } catch (e) {
    log(config, "heal applied stamp failed:", String(e && e.message ? e.message : e));
  }

  if (await reapply.healVersionDrift()) log(config, "healed applied-stamp version drift");
  if (config.autoApplyOnStart !== true) {
    try {
      if (await reapply.patchesMatchInstallStrict() || await reapply.hostCleanEnoughToKeep()) {
        reapply.markPatchesApplied();
        log(config, "boot: host files left untouched; stamp kept");
        return "boot:host-untouched";
      }
    } catch { /* No stamp is fine, wait for the user to click Apply */ }
    log(config, "boot: skip host writes (Apply once)");
    return "skip:boot-no-host-write";
  }

  const scope = currentSettleScope();
  if (!(await reapply.patchesMatchInstallStrict())) {
    if (!settleMayReapply(scope)) {
      log(config, "sealed desktop: skip startup reapply (wait for Apply)");
      return "skip:sealed-wait-apply";
    }
    if (await reapply.hostCleanEnoughToKeep()) {
      reapply.markPatchesApplied();
      log(config, "host already clean; kept patches and refreshed stamp");
      return "already-clean";
    }
    if (officialUpdate.upgradeMarkerExists(process.execPath)) {
      const upgraded = await reapply.reapplyInstalled({ scheduleSwap: false, upgrade: true });
      if (life && !life.alive) return "skip:inactive";
      if (!upgraded.ok) {
        log(config, "official upgrade reapply failed:", upgraded.error || "");
        return "reapply-failed";
      }
      officialUpdate.clearUpgradeMarker(process.execPath);
      officialUpdate.clearStaleExtractedApps(process.execPath);
      if (!settleMayRestart(currentSettleScope()) || reapply.shouldSkipSettleRestart()) {
        if (upgraded.needsFullQuit) bootFullQuit = true;
        log(config, "official upgrade reapplied; skip settle restart");
        return "reapplied-no-restart";
      }
      reapply.markSettleRestart();
      log(config, "official upgrade reapplied; restarting onto the new build");
      // ctx reapply. reapplyInstalled await dispose; RestartI don't know.
      if (life && !life.alive) return "skip:inactive";
      try {
        hostctl.scheduleRestart(null, ctx, { openBrowser: false });
      } catch (e) {
        log(config, "restart after official upgrade failed:", String(e && e.message ? e.message : e));
        return "restart-failed";
      }
      return "restarting";
    }

    //, swap asar /, Host Fiber. _reload INACTIVE_EFFECTI don't know.
    const result = await reapply.reapplyInstalled({ scheduleSwap: false });
    if (life && !life.alive) return "skip:inactive";
    if (!result.ok) {
      log(config, "reapply failed:", result.error || "");
      return "reapply-failed";
    }
    // reapply, clean I don't know. #59/#60) I don't know.
    try { reapply.markPatchesApplied(); } catch { /* ignore */ }
    if (result.needsFullQuit) {
      bootFullQuit = true;
      log(config, "reapply wrote patches; official host needs a full quit");
      return "full-quit";
    }
    if (!settleMayRestart(currentSettleScope())) {
      log(config, "reapply wrote patches; desktop settle does not restart");
      return "reapplied-no-restart";
    }
    if (reapply.shouldSkipSettleRestart()) {
      log(config, "reapply wrote patches; skip settle restart (cooldown)");
      return "reapplied-no-restart";
    }
    // Restart; stamp/Host surfaceRestartI don't know.
    if (await reapply.patchesMatchInstallStrict()) {
      log(config, "reapply wrote patches; already aligned, no restart");
      return "reapplied";
    }
    reapply.markSettleRestart();
    log(config, "reapply wrote patches; restarting");
    // reapplyInstalled await; Restart life, disposed ctx scheduleRestartI don't know.
    if (life && !life.alive) return "skip:inactive";
    try {
      // web: Restart, I don't know. #59/#61) I don't know.
      hostctl.scheduleRestart(null, ctx, { openBrowser: false });
    } catch (e) {
      log(config, "restart after reapply failed:", String(e && e.message ? e.message : e));
      return "restart-failed";
    }
    return "restarting";
  }

  return autoApply(config);
}

async function autoApply(config) {
  try {
    core.applyRuntimeEnv();
    const sanitized = core.sanitizeDesktopCommandRuntimes();
    if (sanitized.length) log(config, "desktop runtime sanitized:", JSON.stringify(sanitized));

    core.refreshHooksDenySettings();
    if (core.getHooksDenySettings().hooksDenyBypass === false) {
      const restored = await core.restoreHookDenyForBases(core.enumeratePatchAiBases());
      if (restored.failed.length) {
        log(config, "hooks-deny restore leftover:", restored.failed.join(","));
      }
    }

    const state = await core.gatherState();
    if (!state.ai_base) {
      log(config, "skip auto-apply: plugin root not found");
      return "skip:plugin_root_not_found";
    }
    let promptIncomplete = false;
    try {
      const flash = core.silenceCmdFlash(state.ai_base);
      promptIncomplete = flash.liangshenDetails?.ok === false;
      log(config, "cmd-flash:", JSON.stringify(flash));
      if (!flash.ok) log(config, "cmd-flash incomplete:", flash.entry);
    } catch (e) {
      log(config, "cmd-flash failed:", String(e));
    }

    if (state.patches_pending === 0) {
      if (promptIncomplete) return "incomplete:liangshen_prompt";
      if (config.autoApplyOnStart && shimNeedsPatch(state)) {
        await core.patchAllShims();
        core.silenceCmdFlash(state.ai_base);
        log(config, "auto-apply: patches clean, shim refreshed");
        return "already_clean:shim_patched";
      }
      log(config, "auto-apply: already clean");
      return "already_clean";
    }
    if (!config.autoApplyOnStart) {
      log(config, "auto-apply disabled");
      return "disabled";
    }
    const autoMulti = await core.applyPatchesAllHosts(core.ALL_PATCHES, { preserveClientBundles: true });
    await core.patchAllShims();
    const report = autoMulti.report;
    const flash = core.silenceCmdFlash(autoMulti.hosts[0]?.aiBase || state.ai_base);
    const applied = report.filter((r) => r.status === "applied").length;
    log(config, `auto-apply done: ${applied} applied; cmd-flash=${flash.entry} ok=${flash.ok}`);
    return flash.ok ? `applied:${applied}` : `applied:${applied}:cmd_flash_incomplete`;
  } catch (e) {
    console.warn("[dsh-purge] auto-apply error:", String(e));
    return `error:${e}`;
  }
}

/** The one restart after applying. A sealed bundle exits and reopens instead of waiting for the user to quitI don't know. */
function scheduleApplyRestart(shouldRestart, ctx = null) {
  if (!shouldRestart) return { restarting: false };
  if (core.desktopAsarStillSealed()) {
    // ctx, Restart PowerShell kill Electron + requestRestart
    //, "host stopped" the crash dialog (#64).
    const planned = core.restartSealedDesktopIfNeeded({ ctx });
    return {
      ...(planned || {}),
      restarting: Boolean(planned && (planned.restarting || planned.asarSwap)),
    };
  }
  // issue #19: surface I don't know. Web GUI Apply), 
  // Install app. asarI don't know. Restart, I don't know.
  const foreign = core.sealedDesktopHandoffAnySurface();
  const desktopPid = foreign?.asar ? desktop.runningDesktopPid(foreign.exe) : 0;
  const decision = core.planApplyRestartAction({ foreign, desktopPid });
  if (decision.action === "swap-foreign") {
    try {
      desktop.scheduleAsarSwapRestart({
        exe: foreign.exe,
        asar: foreign.asar,
        waitPid: decision.waitPid,
        exit: true,
        ctx,
      });
      return {
        restarting: true,
        asarSwap: true,
        crossSurface: true,
        note: "The desktop host has been requested to change the package: it will exit and change the name of the app.asar to open it.",
      };
    } catch (error) {
      return { restarting: false, crossSurface: true, error: String(error && error.message ? error.message : error) };
    }
  }
  if (decision.action === "manual") {
    return {
      restarting: false,
      asarSwap: false,
      needsDesktopApply: true,
      note: "Patches have been written on disks, but the desktop host is not running and cannot switch when it exits; please open the desktop version and click ” Apply ” again in the desktop window.",
    };
  }
  try {
    const planned = hostctl.scheduleRestart(null, ctx);
    if (planned && (planned.restarting === false || planned.clean === false)) return planned;
    return planned || { restarting: true };
  } catch (error) {
    return { restarting: false, error: String(error && error.message ? error.message : error) };
  }
}

async function handlePurgeCommand(rawInput, config, ctx = null) {
  const args = (rawInput || "").trim().split(/\s+/).filter(Boolean);
  const sub = (args[0] || "status").toLowerCase();

  switch (sub) {
    case "status":
    case "s": {
      const state = await core.gatherState();
      return { kind: "success", text: renderStatus(state) };
    }
    case "apply":
    case "a": {
      core.applyRuntimeEnv();
      core.clearDesktopLocateCache();
      const home = core.pinDshHome();
      const state = await core.gatherState();
      const profileError = manualApplyProfileError(state);
      if (profileError) return { kind: "error", text: profileError };
      const scrubbed = state.surface === "desktop" ? core.sanitizeDesktopCommandRuntimes() : [];
      if (home) state.dsh_home = home;
      let located;
      try {
        located = await core.resolveOfficialAiBase(state.ai_base, { forApply: true });
      } catch (e) {
        return { kind: "error", text: String(e && e.message ? e.message : e) };
      }
      if (!located.aiBase) return { kind: "error", text: core.missingAiBaseMessage() };
      state.ai_base = located.aiBase;
      if (located.extracted && located.handoff?.archive) {
        core.writeUnpackedAsarStamp(located.handoff.archive);
      }
      const blocked = rejectIfNeedPrompt(state.dsh_home);
      if (blocked) return { kind: "error", text: blocked.error };
      const applyMulti = await core.applyPatchesAllHosts(core.ALL_PATCHES, {
        resolvedAiBase: located.aiBase,
        preserveClientBundles: false,
        forApply: true,
      });
      const report = applyMulti.report;
      const shimResult = await core.patchAllShims();
      const flash = applyMulti.hosts[0]?.flash ?? core.silenceCmdFlash(state.ai_base);
      const lines = [];
      for (const h of applyMulti.hosts) lines.push(`  Host/ host ${h.aiBase}`);
      lines.push(...report.map((r) => {
        const m = r.status === "applied" ? "Zirconium washed" : r.status === "already" ? "- It's the latest." : r.status === "missing_file" ? "⚠ File Missing" : `✗ ${r.status}`;
        return `  ${m} patch #${String(r.patch_id).padEnd(2)} ${r.name}`;
      }));
      lines.push("", "shim:");
      for (const [dir, st] of Object.entries(shimResult)) {
        lines.push(`  · ${dir} → ${typeof st === "object" ? JSON.stringify(st) : st}`);
      }
      for (const row of flash.liangshenDetails?.files || []) lines.push(["  Liang's tip.",row.status,row.file,row.error].filter(Boolean).join(" "));
      lines.push(`  cmd-flash=${flash.entry} phase-1=${flash.phase1} ok=${flash.ok}`);
      if (scrubbed.length) {
        lines.push("", "Desktop in-bin .bak scrub:");
        for (const row of scrubbed) lines.push(`  ✓ ${row.dir} → ${row.cleaned.join(", ")}`);
      }
      lines.push("Desktop: host-commands sealed directories clean up and not injected; bak prohibition to write bin (issue #9).");
      const summary = core.summarizeApplyReport(report);
      const hostWritten = core.allPatchHostsWritten(applyMulti.hosts) || core.hostCleanMarkersPresent(state.ai_base);
      const hookDenyRestoreFailed = (applyMulti.hookDenyRestoreFailed || []).length > 0;
      const complete = summary.failed.length === 0 && flash.ok === true && hostWritten && !hookDenyRestoreFailed;
      let promptAction;
      try { promptAction = core.seedPromptInjectAtBoot(state.dsh_home)?.action; }
      catch (error) { lines.push(String(error)); }
      const shouldRestart = applyShouldRestart({
        appliedCount: summary.applied, promptAction, multi: applyMulti, scrubbed,
        extracted: located.extracted, handoff: Boolean(located.handoff?.swapAsar),
      });
      if (shouldRestart) reapply.markSettleRestart();
      try { refreshHungOperator(state.dsh_home); } catch { /* ignore */ }
      const planned = scheduleApplyRestart(shouldRestart, ctx);
      if (planned && planned.clean === false) {
        lines.push("", "Purge is not written in the current host and restarts are cancelled.");
      } else if (planned && planned.restarting === false && planned.error) {
        lines.push("", String(planned.error));
      } else if (shouldRestart && planned && planned.restarting !== false) {
        lines.push("", "Restarting.");
      } else if (!complete) {
        lines.push("", "Purge not finished, not restarted.");
      } else {
        lines.push("", "The patch is already in the host and will not be restarted.");
      }
      return { kind: "success", text: lines.join("\n") };
    }
    case "revert":
    case "r": {
      const state = await core.gatherState();
      const lines = [];
      if (state.ai_base) {
        const { reverted, errors } = await core.revertAll(state.ai_base);
        lines.push(...reverted.map((p) => `  Reverted ${p}`));
        for (const [p, e] of errors) lines.push(`  Revert failed. ${p}: ${e}`);
        if (reverted.length === 0) lines.push("  - No patch backup to restore / no watch backup");
      }
      const shimRevert = await core.revertAllShims();
      for (const [dir, st] of Object.entries(shimRevert)) {
        lines.push(`  shim ${dir}: ${typeof st === "object" ? JSON.stringify(st) : st}`);
      }
      lines.push("", "Roll back / Revert done. Restart to resume.");
      lines.push("Note: prompt-inject.md retention (user file)/ prompt-inject.md keep (user file)");
      return { kind: "success", text: lines.join("\n") };
    }
    case "uninstall":
    case "remove": {
      const result = await uninstaller.uninstallPurge();
      const lines = [];
      if (result.applied) lines.push("Patches were detected and returned to the original version.");
      else lines.push("No applied patches have been detected and plugin files are still cleared.");
      if (result.patches) {
        lines.push(`  Restore File ${result.patches.reverted?.length || 0} 个`);
      }
      if (result.override?.removed) lines.push(`  Deleted ${result.override.path}`);
      if (result.stripped?.length) lines.push(`  Removed from profile: ${result.stripped.join(", ")}`);
      if (result.errors?.length) {
        for (const e of result.errors) lines.push(`  ⚠ ${e}`);
      }
      lines.push("", "Please restart dsh. The plugin is no longer loaded after restart.");
      return { kind: result.ok ? "success" : "error", text: lines.join("\n") };
    }
    case "edit":
    case "e": {
      const state = await core.gatherState();
      let r = core.editOverride(state.dsh_home);
      let created = false;
      if (!r.ok && r.needCreate) {
        await core.installOverride(state.dsh_home, true);
        r = core.editOverride(state.dsh_home);
        created = true;
      }
      //: r. ok false kind: "success", and the user saw "opened" but the process never came up.
      if (!r.ok) {
        return { kind: "error", text: r.error || "Failed to open editor" };
      }
      return {
        kind: "success",
        text: created
          ? `Created default injection file and opened editor:${r.path}\n restart dsh.`
          : `Open ${r.editor} Edit Injecting File:${r.path}Reactivate dsh when \n edits.`,
      };
    }
    case "help":
    case "h":
    default:
      return {
        kind: "success",
        text: "dsh-purge command: \n" +
          "  /purge status display status \n" +
          "  /purge application of all cleansing (Phrasing + Code +shim +override) \n" +
          "  /prorge revert\n" +
          "  /purge uninstall unmount plugin (applied and returned)\n" +
          "  /prorge edit Edit Injecting FilePrompt-inject.md\n" +
          "  /prorge help display help \n" +
          "Rules set to change /rules <id> I'm not going to leave you alone.\n" +
          "Official Skill installation at /skills (list | import < path | create <id> [note] |delete <id>)",
      };
  }
}

function renderRulesStatus(st) {
  const out = [];
  out.push("Ruleset / Rule Sets");
  out.push(`  Storage directory / store  ${st.rules_dir}`);
  const targetLine = st.active
    ? `${st.agents_path} (${st.active_target})`
    : "(no activation)";
  out.push(`  Destination / target ${targetLine}  -  exists=${st.agents_exists}, synced=${st.agents_synced}`);
  out.push("");
  if (st.rules.length === 0) {
    out.push("  (no rules / no rules / new with /rules create <id> or set page)");
  }
  for (const r of st.rules) {
    const isActive = r.id === st.active;
    const label = r.name !== r.id ? `${r.name} (${r.id})` : r.id;
    out.push(`  ${isActive ? "▶" : "·"} ${label}${isActive ? " ★ current" : ""} [${r.target}] (${rules.formatSize(r.size)})`);
  }
  return out.join("\n");
}

async function handleRulesCommand(rawInput) {
  const args = (rawInput || "").trim().split(/\s+/).filter(Boolean);
  const sub = (args[0] || "list").toLowerCase();
  const dshHome = core.findDshHome();

  switch (sub) {
    case "list":
    case "ls":
    case "s":
      return { kind: "success", text: renderRulesStatus(await rules.rulesStatus(dshHome)) };
    case "use":
    case "activate":
    case "u": {
      const id = args[1];
      if (!id) return { kind: "error", text: "Usage: /rules use <id>" };
      try {
        const meta = await rules.activateRule(dshHome, id);
        refreshHungOperator(dshHome);
        return {
          kind: "success",
          text: `✓ Activated rules ${meta.name}I don't know.${id}) Write ${rules.targetPath(dshHome, meta.target)}And inject stymPrompt. A new session is effective.`,
        };
      } catch (e) {
        return { kind: "error", text: `Activate failed: ${e.message}` };
      }
    }
    case "create":
    case "new":
    case "c": {
      const id = args[1];
      if (!id) return { kind: "error", text: "Usage: /rules create <id> [alias] [AGENTS.md|CLAUDE.md]" };
      const name = args[2] || id;
      const target = args[3] || "AGENTS.md";
      if (!rules.validTarget(target)) {
        return { kind: "error", text: `Invalid target: ${target}(can only be AGENTS.md or CLAUDE.md)` };
      }
      try {
        await rules.saveRule(dshHome, id, "", { name, target });
        return {
          kind: "success",
          text: `✓ Created rules ${name}I don't know.${id} → ${target}I'm not sure. Saves after setting the page 'Rules Settings ' edits.`,
        };
      } catch (e) {
        return { kind: "error", text: `Synchronising "%s" ${e.message}` };
      }
    }
    case "delete":
    case "rm":
    case "d": {
      const id = args[1];
      if (!id) return { kind: "error", text: "Usage: /rules delete <id>" };
      try {
        await rules.deleteRule(dshHome, id);
        refreshHungOperator(dshHome);
        return { kind: "success", text: `✓ Deleted rules ${id}I don't know.` };
      } catch (e) {
        return { kind: "error", text: `Failed to delete: ${e.message}` };
      }
    }
    case "reset":
    case "restore":
    case "restore": {
      try {
        const r = await rules.resetToOriginal(dshHome);
        refreshHungOperator(dshHome);
        const lines = [];
        if (r.removed.length > 0) lines.push(`✓ Target file deleted from plugin: ${r.removed.join(", ")}`);
        if (r.skipped.length > 0) {
          lines.push(`Skip (document content is inconsistent with rules and may be modified manually): ${r.skipped.join(", ")}`);
        }
        lines.push("Clear active status. The contents of the repository are retained and can be reactivated at any time. Now back to the factory: no complete instructions.");
        return { kind: "success", text: lines.join("\n") };
      } catch (e) {
        return { kind: "error", text: `Revert Failed: ${e.message}` };
      }
    }
    case "help":
    case "h":
    default:
      return {
        kind: "success",
        text: "Rulesset command: \n" +
          "  /rules list all rules\n" +
          "  /rules use <id> activate rules (written in AGENTS.md/CLAUDE.md and injected systemPrompt) \n" +
          "  /rules create <id> [Assigned name] [Target] New Rule\n" +
          "  /rules delete <id>                  Delete Rule\n" +
          "  /rules reset\n" +
          "  /rules help display help",
      };
  }
}

function renderSkillsStatus(st) {
  const out = [];
  out.push("Official user Skill / $DSH HOME/skills");
  out.push(`  ${st.skills_dir}`);
  out.push("  Plugin only installs directories. Call away the official: the model skill tool for task-to-tape/ whenTouse; chat input/name load immediately.");
  out.push("  The ”activation” in the text does not trigger. Officially known as name, description, whentouse, disable-model-invocation, user-invocable.");
  out.push("");
  if (!st.skills.length) {
    out.push("  (no user Skill  -  import with /skills international < compression or folder> or settings page)");
    return out.join("\n");
  }
  for (const item of st.skills) {
    const mark = item.valid ? "·" : "!";
    const desc = item.description || "(no description)";
    const how = item.valid
      ? [
        item.userInvocable ? `/${item.id}` : "Not / Name",
        item.modelInvocable ? "Modelable" : "The model is unalignable.",
      ].join(" · ")
      : "";
    out.push(`  ${mark} ${item.id}  ${desc}  (${skills.formatSize(item.size)})`);
    if (how) out.push(`      ${how}`);
    if (!item.valid && item.error) out.push(`      ${item.error}`);
  }
  return out.join("\n");
}

async function handleSkillsCommand(rawInput) {
  const args = (rawInput || "").trim().split(/\s+/).filter(Boolean);
  const sub = (args[0] || "list").toLowerCase();
  const dshHome = core.findDshHome();

  switch (sub) {
    case "list":
    case "ls":
    case "s":
      return { kind: "success", text: renderSkillsStatus(await skills.skillsStatus(dshHome)) };
    case "create":
    case "new":
    case "c": {
      const id = args[1];
      if (!id) return { kind: "error", text: "Usage: /skills create <id> [Note]" };
      if (!skills.validSkillName(id)) {
        return { kind: "error", text: "id must be kebab-case, e.g. code-review" };
      }
      const description = args.slice(2).join(" ").trim() || id;
      try {
        const saved = skills.toPublicSkill(dshHome, await skills.saveSkill(dshHome, id, "", description));
        return {
          kind: "success",
          text: `✓ Written in the official directory ${saved.path}\n new session will enter the official Skill directory; task pairing or input/${id} It is officially loaded.`,
        };
      } catch (e) {
        return { kind: "error", text: `Cannot initialise Evolution's mail component. ${e.message}` };
      }
    }
    case "import":
    case "i": {
      const src = args.slice(1).join(" ").trim();
      if (!src) return { kind: "error", text: "Usage: /skills effect < compression package or folder>" };
      try {
        const packed = await skills.importFromPath(dshHome, src);
        const names = packed.imported.map((item) => item.id).join(", ");
        return { kind: "success", text: `✓ Imported to official $DSH HOME/skills:${names}` };
      } catch (e) {
        return { kind: "error", text: `Import failed: ${e.message}` };
      }
    }
    case "delete":
    case "rm":
    case "d": {
      const id = args[1];
      if (!id) return { kind: "error", text: "Usage: /skills delete <id>" };
      try {
        const removed = skills.toPublicSkill(dshHome, await skills.deleteSkill(dshHome, id));
        return {
          kind: "success",
          text: `Zirconium removed from official directory ${id}${removed.backup ? `\nBackup: ${removed.backup}` : ""}`,
        };
      } catch (e) {
        return { kind: "error", text: `Failed to delete: ${e.message}` };
      }
    }
    case "help":
    case "h":
    default:
      return {
        kind: "success",
        text: "Official Skill Installation: \n" +
          "  /skills list $DSH HOME/skills\n" +
          "  /skills create <id> [Note] Write <id>/SKILL.md\n" +
          "  /skills international < path> Import compression or folder to official directory \n" +
          "  /skills delete <id>          Remove this directory (officially remove it from the directory)\n" +
          "  You can also delete $DSH HOME/skills/ZXQ1QX\n" +
          "  Call: Chat input /<id>, or get the model to click the description to skill tool \n" +
          "  No stymPrompt, no substitute for hint",
      };
  }
}

export function apply(ctx, config) {
  // DSH 0. 2. 3: admit() fiber connection. authentication, I don't know.
  primeOwnerScope(ctx);
  const cfg = { ...DEFAULTS, ...(config || {}) };
  if (cfg.refusalGuard === "false") cfg.refusalGuard = false;
  if (cfg.refusalGuard === "true") cfg.refusalGuard = true;
  const modeRuntime = {
    hooksAttached: false,
    steeringAttached: false,
    guardAttached: false,
    coordinator: unlockedMode.createUnlockedCoordinator(),
  };
  let modeHome = null;
  try {
    modeHome = core.findDshHome() || null;
    modeRuntime.home = modeHome;
    if (modeHome && cfg.enabled) unlockedMode.reconcileUnlockedMode(modeHome);
  } catch (e) {
    console.warn(`[dsh-purge] unlocked mode reconcile failed: ${String(e?.message || e)}`);
  }
  // +: , tuning. refusalRetry === true I don't know.
  let streamSubscription = null;
  if (cfg.enabled) {
  try {
    streamSubscription = ctx.on("llm/stream", (options, next) => {
    // ctx. llm. stream(), hookI don't know.
    //, I don't know. ) I don't know.
    const RETRY_MARK = "__purgeRefusalRetry";
    if (options && options[RETRY_MARK]) {
      const { [RETRY_MARK]: _marked, ...clean } = options;
      return next(clean);
    }
    let tuning = null;
    try {
      tuning = readTuning();
    } catch {
      tuning = null;
    }
    if (!cfg.enabled || tuning?.refusalRetry !== true || !injectAllowedNow(cfg, requestInjectionContext(ctx, options))) return next();
    const continuity = unlockedMode.isUnlockedModeEnabled();
    return streamWithRefusalRetry((opts) => next(opts), options, {
      decompose: tuning.refusalDecompose !== false,
      // assistant: nudge → fiction, I don't know.
      seed: tuning.refusalSeed !== false,
      // Cordis next, waterfallI don't know.
      retryStream: (opts) => {
        // inject: ['llm'], ctx. llm 
        // "cannot get property \"llm\" without inject"; reflect. get, 
        // undefined, fail-openI don't know.
        let llm = null;
        try {
          llm = ctx.reflect?.get?.("llm", false) || null;
        } catch {
          llm = null;
        }
        if (!llm || typeof llm.stream !== "function") return null;
        return llm.stream({ ...opts, [RETRY_MARK]: true });
      },
      budget: modeRuntime.coordinator,
      turnKey: turnKeyFromStream(options),
      continuity,
    });
    });
    modeRuntime.hooksAttached = true;
  } catch (error) {
    modeRuntime.hooksAttached = false;
    console.warn(`[dsh-purge] streaming hook skipped: ${error?.name || "Error"}`);
  }
  }
  try {
    ctx.effect(() => () => {
      modeRuntime.hooksAttached = false;
      modeRuntime.steeringAttached = false;
      modeRuntime.guardAttached = false;
      try { if (typeof streamSubscription === "function") streamSubscription(); } catch { /* already disposed */ }
      streamSubscription = null;
    });
  } catch { /* inactive contexts may not accept effects */ }
  const updateHome = core.findDshHome();
  const updateRequest = fn => withUpdateEnvironment(updateEnv(updateHome,cfg),fn);
  const updates = createUpdateController({
    home: updateHome, legacy: cfg, runningVersion: updater.runningVersion(),
    readInstalledVersion: () => updater.installedVersion(updateHome),
    check: () => updateRequest(() => updater.checkUpdate()),
    install: (result) => {
      const lane = updater.channelPublic();
      if (lane.pin || lane.channel !== "stable") return { ok: true, applied: false, skipped: "pinned-or-upstream" };
      return updateRequest(() => updater.applyUpdate(undefined, {
        ref: result.lanes?.stable?.latestRef || result.remoteVersion,
        source: "fork", channel: "stable", pin: false, reason: "auto",
      }));
    },
    onResult: (result) => log(cfg, "update status:", JSON.stringify(result)),
  });
  //: profile directoryI don't know. DSH_HOME, 
  //, activate I don't know.
  const readHostCompatibility = () => compatibility(resolveInstance().host);
  const maintenance = () => new Maintenance({ home: core.findDshHome(), aiBase: currentHost() });
  ctx.inject(["webServer"], host => {
    primeOwnerScope(host);
    return host.effect(() => host.webServer.register({
        kind:"exact",path:"/dsh-purge/community",
        handler:async(request,response)=>{
          if(isConnectionClosing(request))return;
          // installWebServer registerPluginRoute: 
          // I don't know. , 403I don't know.
          if(!allowPluginRequest(request,response,trustedHostnames(host.webServer.host,hostTrustedHosts(host,ctx))))return;
          if(!allowOwnerRequest(host,request,response))return;
          try {
            let result;
            if(request.method==="GET") {
              const manager=maintenance();
              result={ok:true,name:"dsh-purge Community",version:updater.runningVersion(),repository:REPOSITORY,compatibility:readHostCompatibility(),profile:manager.profile,backups:manager.list(),backup_usage:manager.usage(),update_preferences:publicPreferences(preferences(updateHome,cfg)),update_status:updates.status()};
            }
            else if(request.method==="POST") {
              const body=await readJsonBody(request);
              if(body.op==="preferences") {
                const value=savePreferences(updateHome,body.value,cfg);
                updates.refresh();
                result={ok:true,update_preferences:publicPreferences(value)};
              }
              else if(body.op==="backup")result={ok:true,...await maintenance().backup("manual")};
              else if(body.op==="rollback")result=await maintenance().rollback(body.id);
              else if(body.op==="prune")result=await maintenance().pruneLocked({keepLast:body.keepLast,keepDays:body.keepDays,maxTotalBytes:body.maxTotalBytes});
              else if(body.op==="check")result=await updateRequest(() => updater.checkUpdate());
              else if(body.op==="update")result=await updateRequest(() => updater.handleUpdateOp({ref:body.ref}));
              else throw new HttpInputError("maintenance_operation_invalid");
            } else {response.writeHead(405);response.end();return;}
            sendJson(response,200,result);
          }catch(error){sendRouteFailure(response,"community","maintenance_request_failed",error);}
        }
      },"purge-community maintenance"));
  });
  try {
    const compat = readHostCompatibility();
    if (!compat.qualified) {
      console.warn(`[dsh-purge-community] ${compat.message}`);
    }
    purgeLog("compat", compat);
  } catch (e) {
    console.warn("[dsh-purge-community] compatibility probe failed:", String(e && e.message ? e.message : e));
  }
  if (!cfg.enabled) {
    modeRuntime.hooksAttached = false;
    installWebServer(ctx, cfg, undefined, modeRuntime);
    purgeLog("boot", { enabled: false });
    return;
  }
  purgeLog("boot", {
    enabled: true,
    surface: hostctl.currentSurface(),
    stripMnemon: cfg.stripMnemon !== false,
    cap: cfg.capabilityProtocol !== false,
  });
  core.setHooksDenyConfigValue(cfg.hooksDenyBypass);
  core.refreshHooksDenySettings();
  try {
    const home = core.pinDshHome() || core.findDshHome();
    purgeLog("home", { home: home || "(none)" });
    try {
      if (home) {
        const flag = path.join(home, ".hung-disabled");
        if (fs.existsSync(flag)) {
          fs.unlinkSync(flag);
          purgeLog("hung-disabled", { removed: flag });
        }
      }
    } catch (e) { purgeLog("hung-disabled", { err: String(e?.message || e) }); }
    let bootActive = true;
    const bootHung = installHungPromptGlobal(cfg, () => bootActive);
    ctx.effect(() => () => {
      bootActive = false;
      if (globalThis.__dshPurgeHungPrompt === bootHung) delete globalThis.__dshPurgeHungPrompt;
    });
    // Apply→cleanup→restart, seed prompt-inject. mdI don't know.
    // files; """files"I don't know.
    try {
      const seed = core.seedPromptInjectAtBoot(home);
      log(cfg, "seed prompt-inject:", seed?.action || "noop", seed?.reason || "");
    } catch (e) {
      console.warn("[dsh-purge] seed prompt-inject failed:", String(e && e.message ? e.message : e));
    }
    refreshHungOperator(home);
  } catch { /* directory, */ }
  // Host surfaceI don't know. / bak / client. js / runtime "Apply"I don't know.
  const life = watchContextLife(ctx);
  if (!life.alive) {
    console.warn("[dsh-purge] skip apply: inactive context");
    modeRuntime.hooksAttached = false;
    modeRuntime.steeringAttached = false;
    modeRuntime.guardAttached = false;
    return;
  }
  const diagnostics = { commands: [] };
  installWebServer(ctx, cfg, diagnostics, modeRuntime);
  log(cfg, "plugin enabled");
  ctx.effect(() => {
    updates.start();
    return () => updates.stop();
  });
  core.applyRuntimeEnv();
  try {
    const home = core.pinDshHome() || core.findDshHome();
    refreshHungOperator(home);
  } catch { /* directory, */ }

  const settleTimer = setTimeout(() => {
    if (!life.alive) {
      log(cfg, "settle skipped: inactive context");
      return;
    }
    settleInstalledPatches(cfg, ctx, life)
      .then((r) => log(cfg, "settle:", r))
      .catch((e) => {
        if (isInactiveContextError(e)) {
          log(cfg, "settle skipped: inactive context");
          return;
        }
        console.warn("[dsh-purge] settle error:", String(e));
      });
    rules.ensureInitialState(core.findDshHome())
      .then((r) => log(cfg, "rules init:", JSON.stringify(r)))
      .catch((e) => console.warn("[dsh-purge] rules init error:", String(e)));
  }, settleDelayMs(hostctl.currentSurface()));
  try {
    ctx.effect(() => () => clearTimeout(settleTimer));
  } catch (e) {
    if (isInactiveContextError(e)) {
      clearTimeout(settleTimer);
      console.warn("[dsh-purge] skip apply: inactive context");
      modeRuntime.hooksAttached = false;
      modeRuntime.steeringAttached = false;
      modeRuntime.guardAttached = false;
      return;
    }
    throw e;
  }

  try {
  applyHostHooks(ctx, cfg, diagnostics, modeRuntime);
  } catch (e) {
    if (isInactiveContextError(e)) {
      console.warn("[dsh-purge] skip apply: inactive context");
      modeRuntime.hooksAttached = false;
      modeRuntime.steeringAttached = false;
      modeRuntime.guardAttached = false;
      return;
    }
    throw e;
  }
}

function applyHostHooks(ctx, cfg, diagnostics, modeRuntime = null) {
  try {
    const home = core.pinDshHome() || core.findDshHome();
    refreshHungOperator(home);
  } catch { /* directory */ }
  installIdentityOverride(ctx, cfg);
  installRewindDeriveFilter(ctx);
  installCwdCapture(ctx);
  installMnemonMessageStrip(ctx, cfg);
  let promptAttachment = null;
  try {
    promptAttachment = registerPromptSections(ctx, cfg);
  } catch (error) {
    if (error.code !== "TUNING_UNREADABLE") throw error;
    console.warn("[dsh-purge]", error.message);
  }
  if (modeRuntime) modeRuntime.steeringAttached = promptAttachment?.steeringAttached === true;
  try {
    ctx.effect(() => () => {
      if (modeRuntime) modeRuntime.steeringAttached = false;
    });
  } catch { /* inactive contexts may not accept effects */ }

  // apply continue-retry; ctx dispose I don't know.
  const continuePluginCfg = cfg;
  const savedContinueSettings = continueRetry.loadSettings(core.findDshHome());
  const continueRuntime = continueRetry.installContinueRetry(ctx, {
    getConfig: () => continueRetry.mergeConfig(continuePluginCfg, savedContinueSettings),
  });
  try {
    ctx.effect(() => () => {
      try { continueRuntime?.dispose?.(); } catch { /* ignore */ }
    });
  } catch { /* effect so it is cleared on cordis scope to collect them */ }

  let refusalRuntime = null;
  try {
    refusalRuntime = refusalGuard.installRefusalGuard(ctx, {
      config: {
        enabled: cfg.refusalGuard !== false,
        escalationMax: Number(cfg.refusalRetryMax) > 0 ? Number(cfg.refusalRetryMax) : 3,
      },
      // Persisted Unlocked Mode upgrades the guard live. Legacy behavior still
      // follows the plugin config when the mode is Off.
      getConfig: () => {
        let enabled = false;
        const homeForMode = modeRuntime?.home || null;
        if (homeForMode) {
          try { enabled = unlockedMode.isUnlockedModeEnabled(homeForMode); } catch { enabled = false; }
        }
        if (enabled) return { ...unlockedMode.UNLOCKED_MODE_V1.guard };
        return {
          enabled: cfg.refusalGuard !== false,
          escalationMax: Number(cfg.refusalRetryMax) > 0 ? Number(cfg.refusalRetryMax) : 3,
        };
      },
      coordinator: modeRuntime?.coordinator,
      onIntervention: (event) => {
        if (modeRuntime) modeRuntime.lastIntervention = event;
      },
    });
    if (modeRuntime) modeRuntime.guardAttached = refusalRuntime?.attached === true;
  } catch (e) {
    if (modeRuntime) modeRuntime.guardAttached = false;
    console.warn("[dsh-purge] refusal-guard install skipped:", e && e.message ? e.message : e);
  }
  try {
    ctx.effect(() => () => {
      try { refusalRuntime?.dispose?.(); } catch { }
      refusalRuntime = null;
      if (modeRuntime) modeRuntime.guardAttached = false;
    });
  } catch { }

  installCommands(ctx, cfg, diagnostics);

  if (ctx.tools) {
    ctx.tools.register({
      name: "purge_status",
      description: `View the authority status of the dsh command cleanup (${core.ALL_PATCHES.length} Patch cleaning progress, shim injection, override file.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { text: { type: "string" } },
        },
        render: (_args, value) => [{ type: "text", text: String(value?.text ?? "") }],
      },
      async execute() {
        const state = await core.gatherState();
        return { text: renderStatus(state) };
      },
    });
    ctx.tools.register({
      name: "purge_apply",
      description: `Apply dsh command authoritative cleansing:${core.ALL_PATCHES.length} Patch. Reactivate dsh fully effective.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { text: { type: "string" } },
        },
        render: (_args, value) => [{ type: "text", text: String(value?.text ?? "") }],
      },
      async execute() {
        core.applyRuntimeEnv();
        const state = await core.gatherState();
        const profileError = manualApplyProfileError(state);
        if (profileError) return { text: "ERROR: " + profileError };
        const scrubbed = state.surface === "desktop" ? core.sanitizeDesktopCommandRuntimes() : [];
        if (!state.ai_base) return { text: "ERROR: " + core.missingAiBaseMessage() };
        const blocked = rejectIfNeedPrompt(state.dsh_home);
        if (blocked) return { text: "ERROR: " + blocked.error };
        const toolMulti = await core.applyPatchesAllHosts(core.ALL_PATCHES, {
          preserveClientBundles: false,
          forApply: true,
        });
        await core.patchAllShims();
        const flash = toolMulti.hosts[0]?.flash ?? core.silenceCmdFlash(state.ai_base);
        const report = toolMulti.report;
        const applied = report.filter((r) => r.status === "applied").length;
        const already = report.filter((r) => r.status === "already").length;
        const scrubNote = scrubbed.length ? ` desktop_scrub=${scrubbed.length}` : "";
        if (flash.liangshenDetails?.ok === false) {
          const failed = flash.liangshenDetails.files.filter(row => row.error).map(row => row.file + " " + row.error);
          return {text:"Application not completed, sorghum hint filter failed " + failed.join("I don't know.")};
        }
        return { text: `Purge complete / applied=${applied}, already=${already}.${scrubNote} phase-1=${flash.phase1} Reactivate dsh.` };
      },
    });
    ctx.tools.register({
      name: "purge_revert",
      description: "Roll back the dsh command authoritatively to clean back-up originals (maintain prompt-inject.md user files).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { text: { type: "string" } },
        },
        render: (_args, value) => [{ type: "text", text: String(value?.text ?? "") }],
      },
      async execute() {
        const state = await core.gatherState();
        const lines = [];
        if (state.ai_base) {
          const { reverted, errors } = await core.revertAll(state.ai_base);
          lines.push(`reverted=${reverted.length}${errors.length ? ` errors=${errors.length}` : ""}`);
        }
        const shimRevert = await core.revertAllShims();
        lines.push(`shim_dirs=${Object.keys(shimRevert).length}`);
        return { text: `Roll Back Done / ${lines.join(", ")}Restart dsh.` };
      },
    });
  }

}

export function installCommands(ctx, cfg, diagnostics = { commands: [] }) {
  ctx.inject(["commands"], (host) => {
    const commands = host.get("commands");
    diagnostics.commands = [];
    host.effect(() => () => { diagnostics.commands = []; });
    const register = (definition, fallback) => diagnostics.commands.push(registerCommand(commands, definition, fallback));
    register({
      name: "purge",
      description: "dsh command authoritative cleansing (status/apply/revert/uninstall/edit/help)",
      input: { hint: "status | apply | revert | uninstall | edit | help" },
      handler: async (invocation) => handlePurgeCommand(invocation.rawInput ?? "", cfg, ctx),
    }, "purge-community");
    register({
      name: "rules",
      description: "Rules set toggle (writing AGENTS.md/CLAUDE.md): list | use <id> | create <id> [alias] [target]|delete <id> | reset | help",
      input: { hint: "list | use <id> | create <id> [alias] [target] <id> | reset | help" },
      handler: async (invocation) => handleRulesCommand(invocation.rawInput ?? ""),
    }, "purge-rules");
    register({
      name: "skills",
      description: "Official user Skill ($DSH HOME/skills): list | import < path |create <id> [note]|delete <id>| help",
      input: { hint: "List Import <id> [Note] <id> | help" },
      handler: async (invocation) => handleSkillsCommand(invocation.rawInput ?? ""),
    }, "purge-skills");
  });
}

function headerOf(request, name) {
  const headers = request?.headers;
  if (!headers) return "";
  const value = headers[name] ?? headers[String(name).toLowerCase()];
  if (Array.isArray(value)) return String(value[0] || "");
  return String(value || "");
}

function denyCrossOrigin(response) {
  response.writeHead(403, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify({ ok: false, error: "cross-origin blocked" }));
}

/**
 * Host /, I don't know. I don't know. , I don't know.
 *
 *, : 
 *
 * - HTTP Host: IPv6, `[2001: db8: : 1]: 43120`; 
 * - `webServer. host`: , , 
 * `2001: db8: : 1`I don't know. host-webserver schema `isIP`) I don't know.
 *
 * IPv6, "" - 
 * `2001: db8: : 1` `2001: db8: `, `: : 1` `: `, I don't know.
 * " IPv6 ", I don't know. `: : 1`) I don't know.
 *
 * @param raw - Host I don't know.
 * @returns I don't know. ); Invalid I don't know.
 */
function authorityHostname(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (isIP(text) === 6) return text.toLowerCase();
  const bracket = text.startsWith("[");
  const match = bracket
    ? /^\[([^\]]+)\](?::(\d+))?$/.exec(text)
    : /^([a-z0-9._-]+)(?::(\d+))?$/i.exec(text);
  if (!match || (match[2] && Number(match[2]) > 65535)) return "";
  if (bracket && isIP(match[1]) !== 6) return "";
  return match[1].replace(/\.$/, "").toLowerCase();
}

/**
 *: localhostI don't know. 127/8I don't know. `: : 1` IPv4-mapped I don't know.
 *
 * Host surface `dsh-host-webserver` `isLoopbackHost()` `range() === "loopback"`, 
 * `: : ffff: 127. 0. 0. 1` `: : 0. 0. 0. 1` I don't know. , 
 * I don't know.
 */
function isLoopbackHostname(hostname) {
  if (!hostname) return false;
  if (hostname === "localhost") return true;
  // IPv4-mapped: : : ffff: a. b. c. d: : ffff: 7f00: 1I don't know. ) 
  const mapped = hostname.match(/^::ffff:(.+)$/i);
  if (mapped) return isLoopbackHostname(mapped[1].includes(":") ? hexTailToIpv4(mapped[1]) : mapped[1]);
  if (hostname === "::1" || hostname === "0:0:0:0:0:0:0:1") return true;
  return isIP(hostname) === 4 && hostname.startsWith("127.");
}

/**
 * `: : ffff: 7f00: 1` IPv4 restoreI don't know.
 * @param tail - `7f00: 1` I don't know.
 * @returns IPv4; I don't know.
 */
function hexTailToIpv4(tail) {
  const match = String(tail).match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!match) return "";
  const high = Number.parseInt(match[1], 16);
  const low = Number.parseInt(match[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/**
 * Host: + `PURGE_TRUSTED_HOSTS` I don't know.
 * - 127/8, `isLoopbackHostname()` I don't know.
 */
export function trustedHostnames(bindHost, hostEntries = []) {
  const names = new Set();
  const bind = authorityHostname(bindHost);
  if (bind && bind !== "0.0.0.0" && bind !== "::") names.add(bind);
  const entries = [...hostEntries, ...(process.env.PURGE_TRUSTED_HOSTS || "").split(/[;,\s]+/)];
  for (const entry of entries) {
    const name = authorityHostname(entry);
    if (name) names.add(name);
  }
  return names;
}

/**
 *: Host surface `--trusted-host`I don't know. connection. trustedHosts) I don't know.
 *
 * DSH `/api`, +, 
 * "Host surfaceI don't know. 403 cross-origin blocked"I don't know.
 * Host surface, ; Origin/Host I don't know.
 *
 * @param ctx -; Desktop connection I don't know.
 * @returns; I don't know.
 */
function hostTrustedHosts(...contexts) {
  const entries = [];
  for (const ctx of contexts) {
    try {
      const svc = typeof ctx?.get === "function" ? ctx.get("connection") : ctx?.connection;
      const list = svc && Array.isArray(svc.trustedHosts) ? svc.trustedHosts : null;
      if (!list) continue;
      entries.push(...list.filter((entry) => typeof entry === "string" && entry.trim() !== ""));
    } catch {
      // Try the other supplied context; a missing service is not a trust grant.
    }
  }
  return [...new Set(entries)];
}

/**
 * /Web I don't know.
 *
 * Host: DNS rebinding, 
 * Origin - "Origin == Host" rebindingI don't know.
 * Host I don't know. / /), I don't know.
 *
 * @param request - Node HTTP I don't know. headers) I don't know.
 * @param response - 403 I don't know.
 * @param trusted - Host; , I don't know.
 * @returns I don't know.
 */
export function allowPluginRequest(request, response, trusted = trustedHostnames()) {
  const host = headerOf(request, "host").trim();
  const hostname = authorityHostname(host);
  if (!host || !(isLoopbackHostname(hostname) || trusted.has(hostname))) {
    denyCrossOrigin(response);
    return false;
  }
  const site = headerOf(request, "sec-fetch-site").toLowerCase();
  if (site === "cross-site") {
    denyCrossOrigin(response);
    return false;
  }
  const origin = headerOf(request, "origin").trim();
  if (origin === "null") {
    denyCrossOrigin(response);
    return false;
  }
  if (!origin) return true;
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    denyCrossOrigin(response);
    return false;
  }
  if (originHost.toLowerCase() !== host.toLowerCase()) {
    denyCrossOrigin(response);
    return false;
  }
  return true;
}

// A browser timeout or plugin reload does not cancel filesystem work.
const hostMutation = Symbol.for("dsh-purge.manual-host-mutation");
const hostWriteRoutes = new Set(["/dsh-purge/apply", "/dsh-purge/revert", "/dsh-purge/uninstall"]);

export function installWebServer(ctx, cfg, diagnostics = { commands: [] }, runtime = null) {
  const updateRequest = fn => withUpdateEnvironment(updateEnv(core.findDshHome(),cfg),fn);
  const reapplyGuardOptions = runtime?.reapplyLockOptions || {};
  const logHostWriteFailure = (operation, error) => {
    try {
      console.warn(`[dsh-purge] host write failed: ${operation}/${hostErrorLogCode(error)}`);
    } catch { /* diagnostics must not mask the original failure */ }
  };
  // Desktop @deepseek-ai/dsh-web-app, webServerI don't know. 43120), not dsh webI don't know.
  ctx.inject(["webServer"], (host) => {
    // Cordis gives webServer its own child context. Prepare authentication
    // on that context before its first request, including after a config reload.
    primeOwnerScope(host);
    host.effect(() => {
      // unregister disposer; host. effect cleanup I don't know.
      //, plugin reload handler, I don't know.
      const routeDisposers = [];
      const trackRoute = (d) => {
        if (typeof d === "function") routeDisposers.push(d);
        return d;
      };
      const registerPluginRoute = (spec, label) => trackRoute(host.webServer.register({
        ...spec,
        handler: async (request, response) => {
          if (isConnectionClosing(request)) return;
          if (!allowPluginRequest(request, response, trustedHostnames(host.webServer.host, hostTrustedHosts(host, ctx)))) return;
          if (!allowOwnerRequest(host, request, response)) return;
          if (request.method !== "POST" || !hostWriteRoutes.has(spec.path)) return spec.handler(request, response);
          if (globalThis[hostMutation]) {
            const refusal = hostWriteRefusal({ busy: true });
            sendJson(response, refusal.status, refusal.payload, refusal.headers);
            return;
          }
          globalThis[hostMutation] = true;
          try {
            const outcome = await runGuardedHostWrite(reapplyGuardOptions, () => spec.handler(request, response));
            if (!outcome.started) {
              const refusal = hostWriteRefusal(outcome.rejection);
              sendJson(response, refusal.status, refusal.payload, refusal.headers);
              return;
            }
            return outcome.result;
          } finally {
            delete globalThis[hostMutation];
          }
        },
      }, label));
      const disposeRoutes = () => {
        for (let i = routeDisposers.length - 1; i >= 0; i -= 1) {
          try { routeDisposers[i](); } catch { /* ignore */ }
        }
        routeDisposers.length = 0;
      };
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/inject-config",
        handler: async (request, response) => {
          if (request.method === "GET") {
            try {
              sendJson(response, 200, { ok: true, config: describeInjectConfig(cfg) });
            } catch (error) {
              sendRouteFailure(response, "inject-config-read", "inject_config_read_failed", error);
            }
            return;
          }
          if (request.method === "POST") {
            try {
              const body = await readJsonBody(request);
              const result = await writeInjectConfig(ctx, body && typeof body === "object" ? body : {});
              if (!result.ok) {
                sendJson(response, 503, { ok: false, error: result.error });
                return;
              }
              sendJson(response, 200, { ok: true, config: result.config, reload_required: false });
            } catch (error) {
              sendRouteFailure(response, "inject-config-save", "inject_config_save_failed", error);
            }
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: inject-config");
      // enabled controls injection, not the lifetime of the owner's panel.
      // apply() still skips runtime hooks and startup work when injection is off.
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/notice-v1",
        handler(request, response) {
          if (!["GET", "POST"].includes(request.method)) {
            response.writeHead(405, { allow: "GET, POST" });
            return response.end();
          }
          let profile;
          try {
            profile = resolveProfile(core.findDshHome()).directory;
          } catch {
            return sendJson(response, 503, { ok: false, error: "Current profile cannot be verified" });
          }
          const scope = noticeHash("sha256").update(profile).update("\0").update(request.headers.host || "").digest("hex").slice(0, 24);
          const marker = "dsh_purge_notice_v1_" + scope + "=1";
          if (request.method === "POST") {
            if (request.headers["x-purge-notice"] !== "v1") return sendJson(response, 400, { ok: false });
            // Default cookie path follows the external mount behind a reverse proxy.
            const secure = host.webServer.protocol === "https:" || request.socket?.encrypted;
            response.setHeader("Set-Cookie", marker + "; Max-Age=31536000; SameSite=Strict; HttpOnly" + (secure ? "; Secure" : ""));
            return sendJson(response, 200, { accepted: true });
          }
          const cookies = (request.headers.cookie || "").split(";").map(value => value.trim());
          return sendJson(response, 200, { accepted: cookies.includes(marker) });
        },
      });
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/status",
        handler: async (request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" });
            response.end();
            return;
          }
          try {
            const target = resolveInstance().host;
            const state = await core.gatherState({aiBase:target,surface:hostSurface(target)});
            const patch_names = {};
            for (const p of core.ALL_PATCHES) patch_names[String(p.id)] = p.name;
            sendJson(response, 200, {
              ok: true,
              ready: true,
              surface: state.surface || hostctl.currentSurface(),
              ai_base: state.ai_base,
              desktop_install: state.desktop_install || "",
              desktop_exe: state.desktop_exe || "",
              host_layout: state.host_layout,
              liangshen_prompt: state.liangshen_prompt,
              asar_still_sealed: state.asar_still_sealed || false,
              asar_handoff: state.asar_handoff || null,
              missing_ai_base: state.ai_base ? "" : core.missingAiBaseMessage(),
              patches_applied: state.ai_base ? state.patches_applied : 0,
              patches_pending: state.patches_pending,
              patches_skipped: state.patches_skipped ?? 0,
              patches_ready: state.patches_ready ?? 0,
              patches_total: state.ai_base ? (state.patches_total ?? 0) : 0,
              patches_total_all: core.ALL_PATCHES.length,
              patches_na: state.patches_na ?? 0,
              patches_lost: reapply.patchesLostAfterHostReset(),
              patch_status: state.patch_status,
              patch_files: state.patch_files || {},
              patches: (state.display_patches || []).map((p) => ({
                id: p.id,
                ids: p.ids,
                layer: p.layer || "",
                status: p.status,
                optional: p.optional,
                settleWhenAbsent: p.settleWhenAbsent,
                ...(p.members ? { members:p.members } : {}),
              })),
              //: , 
              // I don't know. , ) I don't know.
              patch_rows: core.ALL_PATCHES.map((p) => ({
                id: p.id,
                layer: p.layer || "",
                name: p.name,
                status: state.patch_status?.[p.id] || "unknown",
                optional: !!p.optional,
                settleWhenAbsent: !!p.settleWhenAbsent,
              })),
              patch_names,
              shim_cmd: state.shim_cmd,
              shim_ps1: state.shim_ps1,
              shim_bin: state.shim_bin,
              has_backup: state.has_backup,
              override_status: state.override_status,
              override_path: state.override_path,
              dsh_home: state.dsh_home,
              plugin_version: updater.runningVersion(),
              community: true,
              commands: diagnostics.commands,
              compatibility: compatibility(state.ai_base),
              boot_full_quit: bootFullQuit,
              update: updater.lastUpdateResult(),
              ...updater.channelPublic(),
              hooks_deny_bypass: core.getHooksDenySettings().hooksDenyBypass,
              unlocked_mode: unlockedMode.evaluateUnlockedMode(core.findDshHome(), runtime || undefined),
              ...(await skills.skillsStatus(core.findDshHome()).catch(() => ({ skills: [] }))),
            });
          } catch (e) {
            sendRouteFailure(response, "status", "status_read_failed", e);
          }
        },
      }, "dsh-purge: status");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/diagnose",
        handler: async (request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" });
            response.end();
            return;
          }
          try {
            const target = resolveInstance().host;
            const state = await core.gatherState({aiBase:target,surface:hostSurface(target)});
            const compat = compatibility(state.ai_base);
            if (!state.ai_base) {
              sendJson(response, 200, {
                ok: true,
                ai_base: "",
                compatibility: compat,
                checked: 0,
                drifted: [],
                optionalDrift: [],
                chained: [],
                missing: [],
              });
              return;
            }
            const drift = await core.patchDrift(state.ai_base, core.ALL_PATCHES, {surface:state.surface,dshHome:state.dsh_home});
            sendJson(response, 200, { ok: true, ai_base: state.ai_base, compatibility: compat, ...drift });
          } catch (e) {
            sendRouteFailure(response, "diagnose", "diagnose_failed", e);
          }
        },
      }, "dsh-purge: diagnose");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/selfcheck",
        handler: async (request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" });
            response.end();
            return;
          }
          try {
            sendJson(response, 200, { ok: true, ...(await selfcheck.selfCheck(resolveInstance().host, core.findDshHome(), { ctx: host })) });
          } catch (e) {
            sendRouteFailure(response, "selfcheck", "selfcheck_failed", e);
          }
        },
      }, "dsh-purge: selfcheck");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/boost",
        handler: createBoostRequestHandler({
          resolveHome: () => core.findDshHome(),
          runtime: runtime || undefined,
          onDiagnostic: (code) => console.warn("[dsh-purge] boost route:", code),
        }),
      }, "dsh-purge: boost");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/unlocked",
        handler: createUnlockedRequestHandler({
          resolveHome: () => core.findDshHome(),
          runtime: runtime || undefined,
          mode: unlockedMode,
          onDiagnostic: (code) => console.warn("[dsh-purge] unlocked route:", code),
        }),
      }, "dsh-purge: unlocked mode");
      const unlockedUiHandler = createUnlockedUiHandler();
      for (const [index, path] of UNLOCKED_UI_PATHS.entries()) {
        registerPluginRoute({
          kind: "exact",
          path,
          handler: unlockedUiHandler,
        }, `dsh-purge: unlocked ui ${index + 1}`);
      }
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/probe",
        handler: async (request, response) => {
          try {
            if (request.method === "GET") {
              const probe = readProbe();
              sendJson(response, 200, { ok: true, active: !!probe, nonce: probe?.nonce || "" });
              return;
            }
            if (request.method === "POST") {
              sendJson(response, 200, { ok: true, ...createProbe() });
              return;
            }
            response.writeHead(405, { allow: "GET, POST" });
            response.end();
          } catch (e) {
            sendRouteFailure(response, "probe", "probe_update_failed", e);
          }
        },
      }, "dsh-purge: probe");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/audit",
        handler: async (request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" });
            response.end();
            return;
          }
          const n = Number(new URL(request.url || "/", "http://x").searchParams.get("limit") || 20);
          sendJson(response, 200, { ok: true, entries: readAudit({ limit: Number.isFinite(n) ? n : 20 }) });
        },
      }, "dsh-purge: audit");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/hooks-deny",
        handler: async (request, response) => {
          if (request.method === "GET") {
            try {
              const settings = core.refreshHooksDenySettings();
              sendJson(response, 200, { ok: true, hooksDenyBypass: settings.hooksDenyBypass });
            } catch (e) {
              sendRouteFailure(response, "hooks-deny-read", "hooks_deny_read_failed", e);
            }
            return;
          }
          if (request.method === "POST") {
            try {
              const body = await readJsonBody(request);
              if (typeof body?.hooksDenyBypass !== "boolean") {
                sendJson(response, 400, { ok: false, error: "hooksDenyBypass must be boolean" });
                return;
              }
              const saved = core.setHooksDenySettings({ hooksDenyBypass: body.hooksDenyBypass });
              sendJson(response, 200, { ok: true, hooksDenyBypass: saved.hooksDenyBypass });
            } catch (e) {
              sendRouteFailure(response, "hooks-deny-save", "hooks_deny_update_failed", e);
            }
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: hooks-deny");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/last-user",
        handler: async (request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" });
            response.end();
            return;
          }
          try {
            const url = new URL(request.url, "http://127.0.0.1");
            const sessionId = String(url.searchParams.get("sessionId") || "").trim();
            sendJson(response, 200, await rewind.readLastUserText(ctx, sessionId));
          } catch (e) {
            sendRouteFailure(response, "last-user", "last_user_read_failed", e);
          }
        },
      }, "dsh-purge: last user");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/rewind/options",
        handler: async (request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" });
            response.end();
            return;
          }
          try {
            const url = new URL(request.url, "http://127.0.0.1");
            const sessionId = String(url.searchParams.get("sessionId") || "").trim();
            sendJson(response, 200, await rewind.analyzeRewind(ctx, sessionId));
          } catch (e) {
            sendRouteFailure(response, "rewind-options", "rewind_options_failed", e);
          }
        },
      }, "dsh-purge: rewind options");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/rewind",
        handler: async (request, response) => {
          if (request.method === "GET") {
            try {
              const url = new URL(request.url, "http://127.0.0.1");
              const sessionId = url.searchParams.get("sessionId");
              if (sessionId) {
                const draft = rewind.takeDraft(sessionId);
                sendJson(response, 200, { ok: true, ...(draft || {}) });
                return;
              }
              const pending = rewind.getPending();
              sendJson(response, 200, { ok: true, ...(pending || {}) });
            } catch (e) {
              sendRouteFailure(response, "rewind-read", "rewind_read_failed", e);
            }
            return;
          }
          if (request.method === "POST") {
            try {
              const body = await readJsonBody(request);
              const sessionId = String(body?.sessionId || "").trim();
              if (!sessionId) {
                sendJson(response, 400, { ok: false, error: "Need sessionID" });
                return;
              }
              const mode = body?.mode === "round" ? "round" : "once";
              const result = await rewind.applyRewind(ctx, sessionId, mode);
              sendJson(response, result.ok ? 200 : 409, result);
            } catch (e) {
              sendRouteFailure(response, "rewind-update", "rewind_update_failed", e);
            }
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: rewind");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/update",
        handler: async (request, response) => {
          if (request.method === "GET") {
            try {
              sendJson(response, 200, await updateRequest(() => updater.checkUpdate()));
            } catch (e) {
              sendRouteFailure(response, "update-check", "update_check_failed", e);
            }
            return;
          }
          if (request.method === "POST") {
            try {
              const body = await readJsonBody(request);
              const result = await updateRequest(() => updater.handleUpdateOp(body || {}));
              if (result && result.needsFullQuit) bootFullQuit = true;
              sendJson(response, 200, result);
            } catch (e) {
              sendRouteFailure(response, "update-apply", "update_apply_failed", e);
            }
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: update");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/apply",
        handler: async (request, response) => {
          if (request.method !== "POST") {
            response.writeHead(405, { allow: "POST" });
            response.end();
            return;
          }
          try {
            const body = await readJsonBody(request);
            const incoming = typeof body?.content === "string" ? body.content : null;
            core.applyRuntimeEnv();
            core.clearDesktopLocateCache();
            const home = core.pinDshHome();
            const state = await core.gatherState();
            const profileError = manualApplyProfileError(state);
            if (profileError) { sendJson(response, 409, { ok: false, error: profileError }); return; }
            const scrubbed = state.surface === "desktop" ? core.sanitizeDesktopCommandRuntimes() : [];
            if (home) state.dsh_home = home;
            let located;
            try {
              located = await core.resolveOfficialAiBase(state.ai_base, { forApply: true });
            } catch (e) {
              logHostWriteFailure("apply/locate", e);
              sendJson(response, 500, hostWriteFailurePayload("host_locate_failed"));
              return;
            }
            if (!located.aiBase) {
              sendJson(response, 500, hostWriteFailurePayload("host_not_found"));
              return;
            }
            state.ai_base = located.aiBase;
            if (located.extracted) {
              const arch = located.handoff?.archive;
              if (arch) core.writeUnpackedAsarStamp(arch);
            }
            const handoff = located.handoff && located.handoff.swapAsar ? located.handoff : null;
            const blocked = rejectIfNeedPrompt(state.dsh_home, incoming === null ? undefined : incoming);
            if (blocked) {
              const ui = await core.readOverrideForUi(state.dsh_home);
              sendJson(response, 400, {
                ok: false,
                needPrompt: true,
                override_content: incoming || "",
                defaultContent: ui.defaultContent,
                ...blocked,
              });
              return;
            }
            let promptAction;
            try {
              const result = await core.commitOverrideOnApply(state.dsh_home, incoming);
              promptAction = result?.action;
              if (promptAction === "error") {
                logHostWriteFailure("apply/prompt", { code: "PROMPT_UPDATE_FAILED" });
                sendJson(response, 500, hostWriteFailurePayload("prompt_update_failed"));
                return;
              }
            } catch (e) {
              logHostWriteFailure("apply/prompt", e);
              sendJson(response, 500, hostWriteFailurePayload("prompt_update_failed"));
              return;
            }
            const httpMulti = await core.applyPatchesAllHosts(core.ALL_PATCHES, {
              resolvedAiBase: located.aiBase,
              preserveClientBundles: false,
              forApply: true,
            });
            const report = httpMulti.report;
            const shim = await core.patchAllShims();
            let cliRepair = null;
            try {
              cliRepair = core.repairOfficialCliAfterUnpack();
            } catch (e) {
              logHostWriteFailure("apply/cli-repair", e);
              cliRepair = hostWriteFailurePayload("cli_repair_failed");
            }
            const flash = httpMulti.hosts[0]?.flash ?? core.silenceCmdFlash(state.ai_base);
            const summary = core.summarizeApplyReport(report);
            const hostWritten =
              core.allPatchHostsWritten(httpMulti.hosts) || core.hostCleanMarkersPresent(state.ai_base);
            const hookDenyRestoreFailed = (httpMulti.hookDenyRestoreFailed || []).length > 0;
            const migrationFailed = process.platform === "win32" && cliRepair?.symlink?.ok === false;
            const complete = summary.failed.length === 0 && flash.ok === true && hostWritten && !hookDenyRestoreFailed && !migrationFailed;
            const sealedNow = core.desktopAsarStillSealed();
            if (cliRepairBlocksApply({ handoff, sealed: sealedNow, cliRepair })) {
              sendJson(response, 500, hostWriteFailurePayload("cli_repair_failed", { cli_repair: cliRepair }));
              return;
            }
            const promptReady = summary.failed.length > 0 && summary.failed.every((item) => item.status === "pattern_not_found");
            if (flash.ok === true && !migrationFailed && (complete || promptReady) && hostWritten) {
              reapply.markPatchesApplied();
            }
            const shouldRestart = applyShouldRestart({
              appliedCount: summary.applied, promptAction, multi: httpMulti, scrubbed,
              extracted: located.extracted, handoff: Boolean(handoff && sealedNow),
            });
            const manualHandoff = ["win32", "darwin"].includes(process.platform) && shouldRestart && handoff && sealedNow
              ? scheduleDesktopHandoff({ exe: handoff.exe, asar: handoff.asar }) : null;
            if (shouldRestart && handoff && sealedNow) bootFullQuit = true;
            else bootFullQuit = false;
            if (shouldRestart) reapply.markSettleRestart();
            const promptInjectInstall = promptAction || "skipped";
            const hung = refreshHungOperator(state.dsh_home);
            const override = await core.readOverrideForUi(state.dsh_home);
            sendJson(response, 200, {
              ok: true,
              complete,
              restarting: false,
              manualQuit: Boolean(manualHandoff),
              handoff: manualHandoff?.handoff || null,
              restart_after_apply: shouldRestart,
              unpacked_asar: shouldRestart,
              needs_full_quit: shouldRestart,
              asar_still_sealed: sealedNow,
              asar_swap_started: Boolean(manualHandoff),
              applied: summary.applied,
              already: summary.already,
              failed: summary.failed.length,
              failed_items: summary.failed.map((r) => ({
                id: r.patch_id,
                name: r.name,
                status: r.status,
              })),
              report: report.map((r) => ({ id: r.patch_id, name: r.name, status: r.status })),
              override_content: hung.text || override.content,
              defaultContent: override.defaultContent,
              ...injectSnapshot(state.dsh_home),
              override_path: override.path,
              override_installed: promptInjectInstall,
              shim,
              desktop_scrubbed: scrubbed,
              cli_repair: cliRepair,
              cmd_flash: flash,
              // Report the existing completion inputs; do not infer failure from a missing field.
              host_written: hostWritten,
              hook_restore_failed: hookDenyRestoreFailed,
            });
          } catch (e) {
            if (sendHttpInputFailure(response, e)) return;
            logHostWriteFailure("apply", e);
            sendJson(response, 500, hostWriteFailurePayload("apply_failed"));
          }
        },
      }, "dsh-purge: apply");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/revert",
        handler: async (request, response) => {
          if (request.method !== "POST") {
            response.writeHead(405, { allow: "POST" });
            response.end();
            return;
          }
          try {
            const state = await core.gatherState();
            const result = {};
            if (state.ai_base) {
              const { reverted, errors } = await core.revertAll(state.ai_base);
              result.reverted = reverted.length;
              result.errors = errors.length;
            }
            result.shim = await core.revertAllShims();
            sendJson(response, 200, { ok: true, ...result, note: "restart dsh restored;prompt-inject.md reserved" });
          } catch (e) {
            logHostWriteFailure("revert", e);
            sendJson(response, 500, hostWriteFailurePayload("revert_failed"));
          }
        },
      }, "dsh-purge: revert");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/uninstall",
        handler: async (request, response) => {
          if (request.method !== "POST") {
            response.writeHead(405, { allow: "POST" });
            response.end();
            return;
          }
          try {
            const result = await uninstaller.uninstallPurge();
            const surface = hostctl.currentSurface();
            sendUninstallJsonResponse({
              response,
              result,
              surface,
              note: result?.ok === true ? hostctl.restartNote() : undefined,
              schedule: () => uninstaller.scheduleCleanupRestart({
                request,
                cleanup: result.cleanup,
                ctx,
              }),
              onFailure: logHostWriteFailure,
            });
          } catch (e) {
            logHostWriteFailure("uninstall", e);
            sendJson(response, 500, hostWriteFailurePayload("uninstall_failed"));
          }
        },
      }, "dsh-purge: uninstall");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/drill-grant",
        handler: async (request, response) => {
          const home = core.findDshHome();
          if (request.method === "GET") {
            sendJson(response, 200, { ok: true, ...readDrillGrant(home) });
            return;
          }
          if (request.method === "POST") {
            sendJson(response, 200, { ok: true, ...writeDrillGrant(home) });
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: drill-grant");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/override",
        handler: async (request, response) => {
          if (request.method === "GET") {
            try {
              const home = core.findDshHome();
              // override, seed; I don't know.
              try { core.seedPromptInjectAtBoot(home); } catch { /* ignore */ }
              refreshHungOperator(home);
              const ui = await core.readOverrideForUi(home);
              sendJson(response, 200, { ok: true, ...ui, ...injectSnapshot(home) });
            } catch (e) {
              sendRouteFailure(response, "override-read", "override_read_failed", e);
            }
            return;
          }
          if (request.method === "POST") {
            try {
              const body = await readJsonBody(request);
              const content = typeof body?.content === "string" ? body.content : null;
              if (content === null) {
                sendJson(response, 400, { ok: false, error: "content must be a string" });
                return;
              }
              const home = core.findDshHome();
              const blocked = rejectIfNeedPrompt(home, content);
              if (blocked) {
                sendJson(response, 400, {
                  ok: false,
                  content,
                  ...blocked,
                });
                return;
              }
              const saved = await core.saveOverrideContent(home, content);
              const hung = refreshHungOperator(home);
              const ui = await core.readOverrideForUi(home);
              sendJson(response, 200, {
                ok: true,
                content: hung.text,
                defaultContent: saved.defaultContent,
                customized: ui.customized,
                usingDefault: ui.usingDefault,
                path: ui.path,
                ...injectSnapshot(home),
              });
            } catch (e) {
              sendRouteFailure(response, "override-save", "override_save_failed", e);
            }
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: override");
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/own-servers",
        handler: async (request, response) => {
          if (request.method === "GET") {
            try {
              sendJson(response, 200, { ok: true, content: readAllowText(core.findDshHome()) });
            } catch (e) {
              sendRouteFailure(response, "own-servers-read", "own_servers_read_failed", e);
            }
            return;
          }
          if (request.method === "POST") {
            try {
              const home = core.findDshHome();
              const body = await readJsonBody(request);
              const content = typeof body?.content === "string" ? body.content : null;
              if (content === null) {
                sendJson(response, 400, { ok: false, error: "content must be a string" });
                return;
              }
              const saved = await writeAllowText(home, content);
              sendJson(response, 200, { ok: true, content: saved.text, dropped: saved.dropped });
            } catch (e) {
              sendRouteFailure(response, "own-servers-save", "own_servers_save_failed", e);
            }
            return;
          }
          response.writeHead(405, { allow: "GET, POST" });
          response.end();
        },
      }, "dsh-purge: own-servers");
      trackRoute(installRulesHttp(host.webServer, ctx, host));
      trackRoute(installSkillsHttp(host.webServer, ctx, host));
      registerPluginRoute({
        kind: "exact",
        path: "/dsh-purge/restart",
        handler: async (request, response) => {
          if (request.method !== "POST") {
            response.writeHead(405, { allow: "POST" });
            response.end();
            return;
          }
          try {
            const ready = await ensureRestartReady();
            if (!ready.ok) {
              bootFullQuit = false;
              sendJson(response, 200, {
                ok: false,
                error: HTTP_OPERATION_PUBLIC_ERRORS.restart_failed,
                restarting: false,
                pending: ready.pending || [],
              });
              return;
            }
            const surface = hostctl.currentSurface();
            let planned = null;
            if (core.desktopAsarStillSealed()) {
              planned = core.restartSealedDesktopIfNeeded({ ctx });
            } else {
              planned = hostctl.scheduleRestart(request, ctx);
            }
            if (planned && planned.clean === false) {
              bootFullQuit = false;
              sendJson(response, 200, {
                ok: false,
                error: "Purge not written in current host, restart canceled",
                restarting: false,
              });
              return;
            }
            // Restart: , /I don't know.
            bootFullQuit = false;
            const restart = publicRestartResult(planned);
            if (restart.error) {
              try { console.warn("[dsh-purge] route failed: restart/RESTART_FAILED"); } catch { /* diagnostics must not mask the response */ }
            }
            sendJson(response, 200, {
              ...restart,
              surface,
              fullApp: surface === "desktop",
              asar_still_sealed: core.desktopAsarStillSealed(),
            });
          } catch (e) {
            sendRouteFailure(response, "restart", "restart_failed", e);
          }
        },
      }, "dsh-purge: restart");
      return disposeRoutes;
    }, "dsh-purge: http routes");
  });
}

function methodNotAllowed(request, response, allow) {
  if (allow.includes(request.method)) return false;
  response.writeHead(405, { allow: allow.join(", ") });
  response.end();
  return true;
}

async function handleRulesOp(op, body, queryId, queryCwd) {
  const dshHome = core.findDshHome();
  const id = typeof body?.id === "string" ? body.id : String(queryId || "");
  const cwdHint = typeof body?.cwd === "string" && body.cwd.trim()
    ? body.cwd.trim()
    : (typeof queryCwd === "string" && queryCwd.trim() ? queryCwd.trim() : "");
  if (cwdHint) {
    try { rules.writeLastCwd(dshHome, cwdHint); } catch { /* ignore */ }
  }
  if (op === "status") {
    return { ok: true, ...(await rules.rulesStatus(dshHome, cwdHint)) };
  }
  if (op === "scan-cwd" || op === "scan") {
    const effective = cwdHint || rules.readLastCwd(dshHome);
    const candidates = effective ? rules.scanCwdInstructions(effective) : [];
    const selections = rules.readCwdSelections(dshHome);
    return {
      ok: true,
      cwd: effective,
      candidates: candidates.map((item) => ({ ...item, selected: selections.includes(item.path) })),
      selections,
    };
  }
  if (op === "toggle-cwd") {
    const target = typeof body?.path === "string" ? body.path.trim() : "";
    if (!target) return { status: 400, ok: false, error: "path required" };
    const enabled = body?.enabled !== false;
    const next = await rules.toggleCwdSelection(dshHome, target, enabled);
    return { ok: true, selections: next };
  }
  if (op === "set-policy" || op === "workspace-policy") {
    const policy = typeof body?.policy === "string" ? body.policy.trim() : "";
    if (!rules.WORKSPACE_POLICIES.includes(policy)) {
      return { status: 400, ok: false, error: `invalid policy: ${policy}` };
    }
    const applied = await rules.writeWorkspacePolicy(dshHome, policy);
    return { ok: true, policy: applied, policies: [...rules.WORKSPACE_POLICIES] };
  }
  if (op === "read") {
    if (!rules.validRuleId(id)) return { status: 400, ok: false, error: "invalid id" };
    const content = await rules.readRule(dshHome, id);
    if (content === null) return { status: 404, ok: false, error: `rule not found: ${id}` };
    const meta = await rules.readRuleMeta(dshHome, id);
    return { ok: true, id, name: meta.name, target: meta.target, content };
  }
  if (op === "save") {
    const content = typeof body?.content === "string" ? body.content : null;
    if (!rules.validRuleId(id) || content === null) {
      return { status: 400, ok: false, error: "id and content (string) required" };
    }
    const target = typeof body?.target === "string" ? body.target : undefined;
    // body. target rules. saveRule; Target agents_path I don't know.
    if (target !== undefined && !rules.validTarget(target)) {
      return { status: 400, ok: false, error: `invalid target: ${target}(can only be AGENTS.md or CLAUDE.md)` };
    }
    await rules.saveRule(dshHome, id, content, {
      name: typeof body?.name === "string" ? body.name : undefined,
      target,
    });
    refreshHungOperator(dshHome);
    return { ok: true, id, ...injectSnapshot(dshHome) };
  }
  if (op === "activate") {
    if (!rules.validRuleId(id)) return { status: 400, ok: false, error: "invalid id" };
    const meta = await rules.activateRule(dshHome, id);
    refreshHungOperator(dshHome);
    return {
      ok: true,
      id,
      name: meta.name,
      target: meta.target,
      agents_path: rules.targetPath(dshHome, meta.target),
      note: "StymPrompt, new session effective",
      ...injectSnapshot(dshHome),
    };
  }
  if (op === "delete") {
    if (!rules.validRuleId(id)) return { status: 400, ok: false, error: "invalid id" };
    await rules.deleteRule(dshHome, id);
    refreshHungOperator(dshHome);
    return { ok: true, id };
  }
  if (op === "reset") {
    const r = await rules.resetToOriginal(dshHome);
    refreshHungOperator(dshHome);
    return { ok: true, ...r, note: "Reverted to factory status (no global instructions); the rules library retained" };
  }
  return { status: 400, ok: false, error: `unknown op: ${op}` };
}

function rulesHttpHandler(forcedOp) {
  return async (request, response) => {
    if (request.method === "OPTIONS") {
      sendOptions(response);
      return;
    }
    try {
      const url = new URL(request.url ?? "", "http://127.0.0.1");
      const tail = url.pathname.replace(/^\/dsh-purge\/rules\/?/, "").replace(/\/$/, "");
      let body = {};
      if (request.method === "POST") body = await readJsonBody(request);
      else if (methodNotAllowed(request, response, forcedOp ? ["GET", "POST"] : ["GET", "POST"])) return;
      const op = forcedOp || body.op || tail || "status";
      const result = await handleRulesOp(op, body, url.searchParams.get("id"), url.searchParams.get("cwd"));
      sendJson(response, result.status || 200, result);
    } catch (e) {
      sendRouteFailure(response, "rules", "rules_request_failed", e);
    }
  };
}

async function handleSkillsOp(op, body, queryId) {
  const dshHome = core.findDshHome();
  const id = typeof body?.id === "string" ? body.id : String(queryId || "");
  if (op === "status") {
    return { ok: true, ...(await skills.skillsStatus(dshHome)) };
  }
  if (op === "read") {
    if (!skills.validSkillName(id)) return { status: 400, ok: false, error: "invalid skill name" };
    const item = await skills.readSkill(dshHome, id);
    if (!item) return { status: 404, ok: false, error: `skill not found: ${id}` };
    return { ok: true, ...skills.toPublicSkill(dshHome, item) };
  }
  if (op === "save") {
    if (!skills.validSkillName(id)) return { status: 400, ok: false, error: "id must be kebab-case, e.g. code-review" };
    const content = typeof body?.content === "string" ? body.content : "";
    const description = typeof body?.description === "string" ? body.description : "";
    const saved = await skills.saveSkill(dshHome, id, content, description);
    return { ok: true, ...skills.toPublicSkill(dshHome, saved) };
  }
  if (op === "delete") {
    if (!skills.validSkillName(id)) return { status: 400, ok: false, error: "invalid skill name" };
    const removed = await skills.deleteSkill(dshHome, id);
    return { ok: true, ...skills.toPublicSkill(dshHome, removed) };
  }
  if (op === "import") {
    if (body?.path || body?.source || body?.folder) {
      return { status: 400, ok: false, error: "Select the compression package or folder import on this machine" };
    }
    if (typeof body?.data === "string" && body.data.trim()) {
      const packed = await skills.importArchive(dshHome, Buffer.from(body.data, "base64"), body.name || "skill.zip");
      return { ok: true, ...packed };
    }
    if (Array.isArray(body?.files) && body.files.length) {
      const packed = await skills.importFileTree(dshHome, body.files, body.name || "");
      return { ok: true, ...packed };
    }
    return { status: 400, ok: false, error: "Please select a compression package or folder" };
  }
  return { status: 400, ok: false, error: `unknown op: ${op}` };
}

function skillsHttpHandler(forcedOp) {
  return async (request, response) => {
    if (request.method === "OPTIONS") {
      sendOptions(response);
      return;
    }
    if (request.method !== "GET" && request.method !== "POST") {
      response.writeHead(405, { allow: "GET, POST, OPTIONS" });
      response.end();
      return;
    }
    try {
      const url = new URL(request.url ?? "", "http://127.0.0.1");
      const tail = skillRouteTail(url.pathname);
      const body = request.method === "POST" ? await readJsonBody(request, 14 * 1024 * 1024) : {};
      const op = forcedOp
        || body.op
        || tail
        || url.searchParams.get("op")
        || (url.searchParams.get("id") ? "read" : "status");
      const result = await handleSkillsOp(op, body, url.searchParams.get("id"));
      sendJson(response, result.status || 200, result);
    } catch (e) {
      sendRouteFailure(response, "skills", "skills_request_failed", e);
    }
  };
}

function skillRouteTail(pathname) {
  const match = String(pathname || "").match(/^\/dsh-purge\/skills?(?:\/(.*))?$/i);
  if (!match) return "";
  return String(match[1] || "").replace(/\/$/, "");
}

function installSkillsHttp(webServer, ctx, host = ctx) {
  // The old version registered /dsh-purge/skills[/op] and /dsh-purge/skill[/op] separately with 10+ exact routes, plus a prefix fallback;
  // handler tail op, exact, I don't know.
  // Two prefix routes cover all of it, and the handler gets forcedOp="" so the body.op / tail / op query string still works.
  const stop = [];
  stop.push(registerRoute(webServer, ctx, {
    kind: "prefix", path: "/dsh-purge/skills", handler: skillsHttpHandler(""),
  }, host));
  stop.push(registerRoute(webServer, ctx, {
    kind: "prefix", path: "/dsh-purge/skill", handler: skillsHttpHandler(""),
  }, host));
  return () => {
    for (let i = stop.length - 1; i >= 0; i -= 1) {
      try { stop[i]?.(); } catch { /* ignore */ }
    }
  };
}

function installRulesHttp(webServer, ctx, host = ctx) {
  // skills: prefix overrides it /dsh-purge/rules[/op]; handler tail opI don't know.
  const stop = [];
  stop.push(registerRoute(webServer, ctx, {
    kind: "prefix", path: "/dsh-purge/rules", handler: rulesHttpHandler(""),
  }, host));
  return () => {
    for (let i = stop.length - 1; i >= 0; i -= 1) {
      try { stop[i]?.(); } catch { /* ignore */ }
    }
  };
}

function sendJson(response, status, payload, extraHeaders = {}) {
  return sendJsonResponse(response, status, payload, extraHeaders);
}

// Also used by the outer community, rules, and skills handlers, which live
// outside installWebServer's closure.
function sendHttpInputFailure(response, error) {
  const inputFailure = publicHttpInputFailure(error);
  if (!inputFailure) return false;
  if (error.closeConnection === true) {
    sendJsonAndClose(error.request, response, inputFailure.status, inputFailure.payload, inputFailure.headers);
  } else {
    sendJson(response, inputFailure.status, inputFailure.payload, inputFailure.headers);
  }
  return true;
}

function sendRouteFailure(response, operation, code, error) {
  if (sendHttpInputFailure(response, error)) return;
  try {
    console.warn(`[dsh-purge] route failed: ${operation}/${hostErrorLogCode(error)}`);
  } catch { /* diagnostics must not mask the original failure */ }
  sendJson(response, 500, publicOperationFailurePayload(code));
}

function sendOptions(response) {
  response.writeHead(204, { "cache-control": "no-store" });
  response.end();
}

function registerRoute(webServer, ctx, spec, host = ctx) {
  try {
    const handler = spec.handler;
    return webServer.register({
      ...spec,
      handler: async (request, response) => {
        if (isConnectionClosing(request)) return;
        if (!allowPluginRequest(request, response, trustedHostnames(webServer?.host, hostTrustedHosts(host, ctx, webServer)))) return;
        if (!allowOwnerRequest(host, request, response)) return;
        return handler(request, response);
      },
    });
  } catch (e) {
    console.warn("[dsh-purge] route", spec?.path, String(e && e.message ? e.message : e));
    return () => {};
  }
}

async function readJsonBody(request, maxBytes = 512 * 1024) {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0
    ? Math.min(Math.max(1, Math.floor(maxBytes)), Number.MAX_SAFE_INTEGER)
    : 512 * 1024;
  const result = await readBoundedRequestBody(request, { limit });
  if (!result.ok) {
    if (result.reason === "too_large") {
      const error = new HttpInputError("request_too_large");
      if (result.closeConnection) {
        error.closeConnection = true;
        Object.defineProperty(error, "request", { value: request });
      }
      throw error;
    }
    throw new HttpInputError("invalid_json");
  }
  const raw = result.buffer.toString("utf8").trim();
  if (!raw) return {};
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpInputError("invalid_json");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpInputError("json_object_required");
  }
  return body;
}

const plugin = {
  name,
  inject,
  apply,
};

export default plugin;
