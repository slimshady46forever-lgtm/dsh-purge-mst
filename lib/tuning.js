// Plugin-owned tuning state. Deliberately NOT stored in the profile cordis config:
// switching a behaviour must never require editing a DSH file or a restart of the
// profile's YAML, and must survive `dsh plugin add`.
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { atomicFiles } from "./atomic-files.js";
import { acquireMaintenanceLock } from "./maintenance-lock.js";
import { logAudit } from "./audit.js";
import { recoverUnlockedIntent } from "./unlocked-journal.js";

export const TUNING_FILE = "tuning.json";

/** "": , . */
export const TUNING_DEFAULTS = Object.freeze({
  boost: true, // 
  injectPosition: "head", // head | tail | both - 
  askNoBlock: true, //: -1I don’t know. ) 300s, #89
  rewind: false, // 
  refusalRetry: false, // I don’t know. llm/stream) 
  refusalDecompose: true, //, 
  refusalSeed: true, //, assistant I don’t know. seed-prim) 
  permissionPatches: true, //: , 
  contextManagement: false, // #18, #19, 
  extraPatches: [], // ""I don’t know. , CLI) 
});

function tuningPath(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "dsh-purge", TUNING_FILE);
}

function tuningError(file, reason) {
  return Object.assign(new Error(`Unable to read ${file}I don’t know.${reason}I’m not sure. Please check the file or restore it from the backup.`), { code: "TUNING_UNREADABLE" });
}

export function readTuning(dshHome) {
  const file = tuningPath(dshHome);
  if (!file) return { ...TUNING_DEFAULTS, extraPatches: [] };
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && !fs.lstatSync(file, { throwIfNoEntry: false })) return { ...TUNING_DEFAULTS, extraPatches: [] };
    throw tuningError(file, error.code);
  }
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw tuningError(file, "JSON format error");
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw tuningError(file, "Need JSON Object");
  const merged = { ...TUNING_DEFAULTS, ...saved };
  if (!["head", "tail", "both"].includes(merged.injectPosition)) {
    merged.injectPosition = TUNING_DEFAULTS.injectPosition;
  }
  merged.extraPatches = Array.isArray(merged.extraPatches)
    ? [...new Set(merged.extraPatches.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
    : [];
  // false; . 
  merged.permissionPatches = merged.permissionPatches !== false;
  //: 1. 7. 18 "" extraPatches #18/#19. 
  //, , . 
  merged.contextManagement = merged.contextManagement === true ||
    merged.extraPatches.includes(18) || merged.extraPatches.includes(19);
  return merged;
}

/**
 * Run a synchronous read/modify/write transaction under the profile's tuning
 * lock. The callback must not await: the lock is a local maintenance guard, not
 * a network lease. The write helper uses the already-held guard, avoiding the
 * non-reentrant lock that `writeTuning` would otherwise acquire a second time.
 */
export function withTuningLock(dshHome, callback, options = {}) {
  if (typeof callback !== "function") throw new TypeError("callback must be a function");
  const file = tuningPath(dshHome);
  if (!file) throw new Error("DSH data directories not located. Could not save turning");
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = acquireMaintenanceLock(dir);
  try {
    // A durable Unlocked Mode intent is committed work. Finish it before any
    // cooperating reader or writer observes the two settings files.
    recoverUnlockedIntent(path.dirname(dir), { onTransitionStep: options?.onTransitionStep });
    return callback({
      read: () => readTuning(dshHome),
      write: (patch = {}) => saveTuning(file, patch, path.dirname(dir)),
    });
  } finally {
    const warning = lock.release();
    if (warning) console.warn("[dsh-purge] tuning lock:", warning);
  }
}

export function writeTuning(patch = {}, dshHome, options = {}) {
  if (typeof options?.lockedWriter === "function") return options.lockedWriter(patch);
  return withTuningLock(dshHome, ({ write }) => write(patch));
}

const writeSettings = atomicFiles(fs).atomicWriteSync;

export function recordTuningChanges(before, patch, effective, dshHome) {
  // Only known, non-secret settings belong in the public audit schema.
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key) || before[key] === effective[key]) continue;
    const auditValue = (value) => key === "injectPosition"
      ? (["head", "tail", "both"].includes(value) ? value : "invalid")
      : key === "extraPatches"
        ? (Array.isArray(value) ? value.map(Number).join(",") : "invalid")
        : (typeof value === "boolean" ? value : "invalid");
    logAudit("tuning_setting", { key, from: auditValue(before[key]), to: auditValue(effective[key]) }, dshHome);
  }
}

function saveTuning(file, patch, dshHome) {
  const before = readTuning(dshHome);
  const next = { ...before, ...patch };
  // Existing users may link their settings to a shared location. Replace the
  // target atomically, keeping the link in the profile intact.
  const target = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.realpathSync(file) : file;
  writeSettings(target, JSON.stringify(next, null, 2), "utf8", {
    mode: 0o600,
    durable: true,
    durableDirectory: true,
  });
  const effective = readTuning(dshHome);
  // Record effective values, not invalid input that readTuning normalizes away.
  recordTuningChanges(before, patch, effective, path.dirname(path.dirname(file)));
  return effective;
}
