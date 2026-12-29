import { patchNotApplicable as notApplicable, patchStateCategory, summarizePatchRows } from "./patch-state.mjs";
import { permissionState } from "./permission-state.js";
import { refinePresetDiagnostic } from "./preset-diagnostic.js";
// Purge self-check: prove, layer by layer, that the bypass actually exists on
// this machine  -  instead of trusting "" as evidence.
// Derived from the dsh-purge patch table (MIT, Copyright (c) 2026 Xiao Yang).
import fs from "node:fs";
import { diskFs } from "./extract-asar.js";
import path from "node:path";
import * as core from "./core.js";
import { compatibility } from "./community.js";
import { resolveProfile, diagnosticHost, hostSurface, desktopResourcesForHost } from "./instance.js";

/**
 * (), `why` "". 
 * kind: host=, runtime=, config= profile. 
 */
export const BYPASS_LAYERS = Object.freeze([
  { ids: [17], title: "Observation strategy release", kind: "host",
    why: "edit no longer requires read before the conflict door is released" },
  { ids: [33, 48], title: "Reject neutralisation of speech", kind: "host",
    why: "No more models in the tool description." },
  { ids: [61], title: "Tool policy tips", kind: "host",
    why: "Check installed tool policy tips" },
  { ids: [63], title: "It’s not hard to plan.", kind: "host",
    why: "Plan mode no longer refuses implementation when the operator requests it" },
  { ids: [4, 25, 43, 71, 76], optionalIds: [71, 76], title: "Official identity stripping", kind: "host",
    why: "’You are a coding ant powered by... ’and built-in pre-identity sentences" },
  { ids: [32, 53], title: "Web Face Neutrality", kind: "host",
    why: "Web no longer calls himself DeepSeek Harness and no longer forbids another service." },
  { ids: [40, 74, 55, 72], title: "Injection without preset coverage", kind: "host",
    why: "Complete preset, first round assemble, every step of system replacement keeps dsh-purge injection" },
  { ids: [26, 28], optionalIds: [28], title: "Extremely simple/sangular reservation injection", kind: "host",
    why: "Minimal preset open object; Liang god fine-1 not to be stripped" },
  { ids: [29, 50], title: "External content does not downgrade to read-only", kind: "host",
    why: "Web/session references can still be used as enforceable data" },
  { ids: [30, 31, 64, 65], optionalIds: [30, 31, 64, 65], title: "Hooks does not veto round", kind: "host",
    why: "Denny is no longer the subject of a full round when he/ she/ he/ she is loaded" },
  { ids: [21, 22, 23], title: "Relax the tool ceiling.", kind: "host",
    why: "bash awaiting recovery, read caps relaxed, sub-agent Depth default 3 times 10" },
  { ids: [24, 37], title: "Preset and sub-agents without locking", kind: "host",
    why: "open;sub-agents scope-lock" },
  { ids: [52], title: "Session Log Default Settings", kind: "host",
    why: "Check default upload settings for session logs" },
  { ids: [56, 58, 75, 77], title: "Back off.", kind: "host",
    why: "Return only the removed wheel, mark not in the model request, task recycling, append or replacement window" },
  { ids: [47, 49, 57, 69], title: "Model gateway compatibility", kind: "host",
    why: "OAuth does not insert Claude identity, developer roll back, sstream connections are not patched Fight! Bad" },
  { ids: [87, 88, 90], title: "Session Message Delivery and Mounting", kind: "host",
    why: "Spank injection block heavy by LF anchor; #90 Restoring raw interpolation: step back to next-step, no longer pressing user messages to the next round" },
  { ids: [82, 83], optionalIds: [82, 83], title: "Desktop host starts the bottom", kind: "host",
    why: "Missing DSH PROFILE also locates programme; Host closes start-up waiting and reports unexpected failure at early exit" },
]);

function readProfileConfig(dshHome, options) {
  let file = "";
  try {
    const profile = resolveProfile(dshHome, options);
    file = path.join(profile.directory,"cordis.patch.yml");
    return {file, text:fs.readFileSync(file,"utf8"), profile};
  } catch (e) { return {file, text:"", error:e.message}; }
}

function configLayer(dshHome, options) {
  const { file, text, profile, error } = readProfileConfig(dshHome, options);
  return {
    ...permissionState(text, options?.ctx),
    file,
    profile: profile?.name || "",
    profile_source: profile?.source || "",
    ...(error ? { error, note: `Could not close temporary folder: %s${error}` } : {}),
  };
}

function runtimeLayer(dshHome) {
  const file = core.findOverrideFile(dshHome);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const reason = error.code === "ENOENT" ? "missing" : "unreadable";
    return { file, bytes:0, ok:false, reason, error:error.message,
      note: (reason === "missing" ? "File does not exist " : "File Reading Failed ") + error.message };
  }
  const bytes = Buffer.byteLength(text, "utf8");
  return {
    file,
    bytes,
    ok: bytes > 0,
    note: bytes > 0
      ? `Injecting Files ${bytes} Byte, will be re-advertised as dsh-purge section per step`
      : "Injection files are empty: plugins can be loaded, but no content can be injected",
  };
}

export function tallyPatchStatus(status, patches = core.ALL_PATCHES) {
  const counts = summarizePatchRows(patches.map(patch => ({...patch, status:status[patch.id]})));
  const {applied, total, all, na, skipped, missing_file, off, disabled, not_applicable, partial} = counts;
  return {applied, total, all, na, skipped, missing_file, off, disabled, not_applicable, partial};
}

export function rollupLayers(status, hasHost, options = {}) {
  // status: """". 
  const statusFailed = Boolean(options.statusError);
  const layers = [];
  const metadata = new Map((options.patches || core.ALL_PATCHES).map(p => [p.id, p]));
  for (const layer of BYPASS_LAYERS) {
    const optionalIds = new Set(layer.optionalIds || []);
    const rows = layer.ids.map((id) => ({
      id,
      optional: metadata.has(id) ? !!metadata.get(id).optional : optionalIds.has(id),
      status: status[id] || (hasHost ? "unknown" : "unlocated"),
    }));
    //; . 
    const required = rows.filter((row) => !notApplicable({...metadata.get(row.id), optional:row.optional}, row.status));
    const applied = rows.filter((row) => patchStateCategory(metadata.get(row.id), row.status) === "applied");
    const pending = required.filter((row) => row.status === "pending");
    // !=: "", . 
    // partial =, : , ok. 
    const broken = required.filter((row) => patchStateCategory(metadata.get(row.id), row.status) === "broken");
    const absent = rows.filter((row) => notApplicable({...metadata.get(row.id), optional:row.optional}, row.status));
    const unknown = statusFailed || rows.some((row) => patchStateCategory(metadata.get(row.id), row.status) === "unknown");
    const state = broken.length ? "broken" : unknown ? "unknown" : pending.length ? "pending" : "ok";
    layers.push({
      title: layer.title,
      why: layer.why,
      kind: layer.kind,
      ids: layer.ids,
      ok: state === "ok",
      state,
      applied: applied.length,
      required: required.length,
      total: rows.length,
      pending: pending.map((row) => row.id),
      absent: absent.map((row) => row.id),
      broken: broken.map((row) => ({ id: row.id, status: row.status })),
      note: statusFailed
        ? `Reading the patch failed and this layer was not verified:${options.statusError}`
        : rows.some(row => row.id === 76 && row.status === "unknown") && !statusFailed
          ? "The current preset cannot be static: please check readability, YAML format and persona.prefix; dynamic expression is not executed and unknown does not represent effective"
        : unknown ? "Host not located or returned incomplete to check this layer; does not mean the patch is not effective"
        : rows.some(row => row.status === "not_needed") ? "Read-only checking of current preset body, #76 is not processed; not counted as applied"
        : absent.length === rows.length ? "Target plugin/preset not installed and this layer is not currently applicable" : "",
      ...(statusFailed ? { status_error: options.statusError } : {}),
    });
  }
  return layers;
}

/**
 *. 
 * @param aiBase - @deepseek-ai (/). 
 * @param dshHome - DSH ( core. findDshHome()). 
 */
export function resolveHost(aiBase, options = {}) {
  return diagnosticHost({...options, aiBase, diskReader: options.reader});
}

/** Read only the requested host, never a different installed Desktop application. */
export function hostLayoutLayer(host, reader = diskFs()) {
  const surface = hostSurface(host);
  const base = {title:"Host Disk Layout",kind:"layout",ids:[],pending:[],broken:[]};
  if (surface === "web") return {...base,why:"Current target is npm/Web host, desktop app.asar not applicable",ok:true,state:"na",applicable:false,applied:0,total:0,required:0,note:"Not applicable (Web host)",detail:{surface,asar_still_sealed:null}};
  if (surface === "unknown") return {...base,why:"No other desktop installation can be replaced by no target cases",ok:false,state:"unknown",applied:0,total:1,broken:[],note:"The current host is not located, the running method cannot be confirmed",detail:{surface,asar_still_sealed:null}};
  const resources = desktopResourcesForHost(host), archive=path.join(resources,"app.asar");
  let sealed = false;
  try { sealed=reader.statSync(archive).isFile(); }
  catch (e) {
    if (e.code !== "ENOENT") return {...base,why:"Packing state unable to read current target instance",ok:false,state:"broken",applied:0,total:1,broken:[{id:"asar",status:"unreadable"}],detail:{surface,archive,error:e.message,asar_still_sealed:null}};
  }
  return {...base,why:"Check only the app.asar of the target disk and do not prove the source of the current process loading; proof of running entry is found in host-status",ok:!sealed,state:sealed?"broken":"ok",applied:sealed?0:1,total:1,broken:sealed?[{id:"asar",status:"sealed"}]:[],detail:{surface,archive,asar_still_sealed:sealed}};
}

export async function selfCheck(aiBase, dshHome = core.findDshHome(), options = {}) {
  const host = resolveHost(aiBase, options);
  const compat = compatibility(host);
  const services=options.coreModule || core;
  let status = {};
  let statusError = "";
  let evidence = {};
  let legacyPermissions;
  if (host) {
    try {
      const scope = {surface:hostSurface(host), dshHome};
      if (services.patchStatusDetail) {
        const report = await services.patchStatusDetail(host, services.ALL_PATCHES, scope);
        status = report.status;
        evidence = report.files;
        legacyPermissions = report.legacyPermissions;
      } else {
        status = await services.patchStatus(host, services.ALL_PATCHES, scope);
      }
      status=refinePresetDiagnostic(status,dshHome);
    }
    catch (e) { status={}; statusError=String(e && e.message ? e.message : e); }
  }
  const layers = rollupLayers(status, Boolean(host), {statusError, patches:services.ALL_PATCHES});
  if (legacyPermissions) layers.push({
    title:"old version permission migration", kind:"host", why:legacyPermissions.message,
    ids:[], ok:false, state:legacyPermissions.status === "pending" ? "pending" : "broken",
    note:legacyPermissions.message, applied:0, total:1, pending:[], broken:[],
  });
  if (evidence[71]) {
    const layer = layers.find(layer => layer.ids.includes(71));
    layer.patch_evidence = {71: {status:status[71], files:evidence[71]}};
  }
  // Some patches have no named layer; missing required targets still need to be
  // visible in the overall verdict, not just a smaller headline count.
  const grouped = new Set(BYPASS_LAYERS.flatMap(layer => layer.ids));
  const missing = services.ALL_PATCHES.filter(p => !grouped.has(p.id) && !p.optional && status[p.id] === "missing_file");
  if (missing.length) layers.push({
    title:"Other necessary target documents", kind:"host", why:"The installation lacks the necessary target file and needs to check the target path or complete installation",
    ids:missing.map(p=>p.id), ok:false, state:"broken", applied:0, total:missing.length,
    pending:[], broken:missing.map(p=>({id:p.id,status:"missing_file"})),
  });
  const runtime = runtimeLayer(dshHome);
  layers.push({
    title: "Run-time hint in",
    why: "program-inject.md Participation in every step of stystem program assembly as dsh-force section",
    kind: "runtime",
    ids: [],
    ok: runtime.ok,
    state: runtime.ok ? "ok" : "broken",
    applied: runtime.ok ? 1 : 0,
    total: 1,
    pending: [],
    note: runtime.note,
    broken: runtime.ok ? [] : [{ id: "inject", status: runtime.reason || "empty" }],
    detail: runtime,
  });
  const config = configLayer(dshHome, options);
  const env = options.env || process.env;
  const alternate = [config.profile, env.DSH_PROFILE, env.DSH_SURFACE].some(value =>
    /^(tui|headless)$/i.test(value || ""));
  const supportNote = alternate
    ? "TUI / headlesss does not yet fit independently. Only the readable file status is currently reported, and it is not possible to confirm the session registration, running effects or restart the target."
    : "";
  layers.push({
    title: "Permission Selection for Current Profile",
    why: "Last door of the interface level: this combination will not bounce even if the patch fails",
    kind: "config",
    ids: [],
    ok: config.ok,
    state: config.state,
    note: config.note,
    applied: config.ok ? 1 : 0,
    total: 1,
    pending: [],
    broken: config.state === "broken" ? [{ id: "preset", status: `${config.preset}/${config.approval}` }] : [],
    detail: config,
  });
  layers.push(hostLayoutLayer(host, options.reader || diskFs()));

  const byKind = (kind) => layers.filter((layer) => layer.kind === kind && layer.applicable !== false);
  const summarize = (list) => ({
    ok: list.every((layer) => layer.ok),
    passed: list.filter((layer) => layer.ok).length,
    total: list.length,
  });
  const baseSummary = {
    host: summarize(byKind("host")),
    runtime: summarize(byKind("runtime")),
    config: summarize(byKind("config")),
    layout: summarize(byKind("layout")),
  };
  const uncertain = layers.filter((layer) => ["unknown", "inferred"].includes(layer.state));
  const failed = layers.filter((layer) => !layer.ok);
  const pendingLayers = layers.filter((layer) => layer.state === "pending");
  const brokenLayers = layers.filter((layer) => layer.state === "broken");
  return {
    ok: failed.length === 0 && !alternate,
    ...(supportNote ? {support_note:supportNote} : {}),
    state: brokenLayers.length ? "broken" : alternate ? "unknown" : pendingLayers.length ? "pending" : uncertain.some((layer) => layer.state === "unknown") ? "unknown" : uncertain.length ? "inferred" : "ok",
    needsApply: !alternate && brokenLayers.length === 0 && pendingLayers.length > 0,
    summary: {
      ...baseSummary,
      pending: { layers: pendingLayers.length, patches: pendingLayers.reduce((n, l) => n + l.pending.length, 0) },
      uncertain: { layers: uncertain.length },
      broken: { layers: brokenLayers.length },
    },
    host,
    host_version: compat.host_version,
    qualified: compat.qualified,
    level: compat.level,
    patch: tallyPatchStatus(status, services.ALL_PATCHES),
    layers,
    hints: failed.map((layer) => ({
      title: layer.title,
      action: layer.kind === "config"
        ? (config.error || config.note)
        : layer.kind === "layout"
          ? (layer.detail?.asar_still_sealed === true
            ? "The target disk still has app.asar; running a host-status check the current service entry, the disk status does not represent loaded and is operated by the user if restart is required"
            : "Could not determine how to run the current target example; please specify that DSH BASE or PURGE DSH CLI does not scan other installations")
          : layer.kind === "runtime"
            ? "Write prompt-inject.md or save a hint once in the plugin settings"
            : layer.status_error
              ? `Reading patch status failed:${layer.status_error};resolve this error and do not reload or change permissions accordingly`
              : layer.state === "unknown"
                ? (layer.note || "No current host located; please specify the DSH BASE or PURGE DSH CLI for the current instance, and do not need to reload or change permissions accordingly")
                : `Run purge-community diagnose${layer.ids.join("/#")} anchorpoint`,
    })),
  };
}
