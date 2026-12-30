//: , pattern
// "", . 
//
// $DSH_HOME/dsh-purge/anchor-overrides. json: 
//   { "24": { "0": { "pattern": "...", "at": "...", "host": "0.2.1-rc.2" } } }
// apply; . 
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

// import core: core import, . 
// "", . 
function dshHome() {
  const env = String(process.env.DSH_HOME || "").trim();
  if (env) return env;
  return path.join(os.homedir(), ".dsh");
}

export const OVERRIDES_FILE = "anchor-overrides.json";
const OVERRIDES_STATE_ERROR = "Anchor overrides are corrupt or unavailable; refusing to overwrite them.";
const RESERVED_ARGUMENT_ERROR = "Anchor override keys may not use __proto__, constructor, or prototype.";
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FSYNC_UNSUPPORTED = new Set(["EINVAL", "ENOTSUP"]);

function file(explicit) {
  const home = explicit || dshHome();
  if (!home) return "";
  return path.join(home, "dsh-purge", OVERRIDES_FILE);
}

function isPlainRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateOverrides(data) {
  if (!isPlainRecord(data)) throw new TypeError("Anchor overrides must be a plain JSON object");
  for (const [patchId, indices] of Object.entries(data)) {
    if (RESERVED_KEYS.has(patchId)) throw new TypeError("Anchor override patch key is reserved");
    if (!isPlainRecord(indices)) throw new TypeError("Anchor override index map must be a plain JSON object");
    for (const [index, entry] of Object.entries(indices)) {
      if (RESERVED_KEYS.has(index)) throw new TypeError("Anchor override index key is reserved");
      if (!isPlainRecord(entry)) throw new TypeError("Anchor override entry must be a plain JSON object");
      if (Object.keys(entry).some((key) => RESERVED_KEYS.has(key))) {
        throw new TypeError("Anchor override entry key is reserved");
      }
      if (typeof entry.pattern !== "string" || !entry.pattern) {
        throw new TypeError("Anchor override pattern must be a non-empty string");
      }
    }
  }
  return data;
}

export function readOverrides(dshHome) {
  const fp = file(dshHome);
  if (!fp) return {};
  try {
    if (!fs.lstatSync(fp).isFile()) return {};
    return validateOverrides(JSON.parse(fs.readFileSync(fp, "utf8")));
  } catch {
    return {};
  }
}

function readOverridesForSave(fp, { createParent = false } = {}) {
  try {
    let stat;
    try {
      stat = fs.lstatSync(fp);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      if (createParent) fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
      return {};
    }
    if (!stat.isFile()) throw new Error("Anchor overrides path is not a regular file");
    return validateOverrides(JSON.parse(fs.readFileSync(fp, "utf8")));
  } catch (error) {
    throw new Error(OVERRIDES_STATE_ERROR, { cause: error });
  }
}

// Stage unpredictable, exclusively owned siblings, sync and close them, then
// replace the leaf. Errors are reported to the caller; cleanup never hides them.
function atomicWriteFileSync(fp, content, encoding = "utf8") {
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = `${fp}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  let staged = false;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    staged = true;
    fs.writeFileSync(fd, content, encoding);
    try {
      fs.fsyncSync(fd);
    } catch (error) {
      if (!error || !FSYNC_UNSUPPORTED.has(error.code)) throw error;
    }
    const closing = fd;
    fd = undefined;
    fs.closeSync(closing);
    fs.renameSync(tmp, fp);
  } catch (error) {
    let cleanupError;
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (closeError) {
        cleanupError = closeError;
      }
    }
    if (staged) {
      try {
        fs.unlinkSync(tmp);
      } catch (unlinkError) {
        if (!unlinkError || unlinkError.code !== "ENOENT") cleanupError ||= unlinkError;
      }
    }
    if (cleanupError && error && typeof error === "object") {
      try {
        Object.defineProperty(error, "cleanupError", {
          value: cleanupError,
          enumerable: false,
          configurable: true,
        });
      } catch {
        // Preserve the original failure even if it cannot carry cleanup detail.
      }
    }
    throw error;
  }
}

function assertWritableKey(key) {
  if (RESERVED_KEYS.has(key)) throw new TypeError(RESERVED_ARGUMENT_ERROR);
}

export function writeOverride(dshHome, patchId, index, pattern, extra = {}) {
  const fp = file(dshHome);
  if (!fp) throw new Error("Unpositioned DSH data directory, unable to write anchor cover");
  const key = String(patchId);
  const slot = String(index);
  assertWritableKey(key);
  assertWritableKey(slot);
  if (typeof pattern !== "string" || !pattern) {
    throw new TypeError("Anchor override pattern must be a non-empty string.");
  }
  const entry = {
    pattern,
    at: new Date().toISOString(),
    ...extra,
  };
  if (Object.keys(entry).some((entryKey) => RESERVED_KEYS.has(entryKey))) {
    throw new TypeError(RESERVED_ARGUMENT_ERROR);
  }
  if (typeof entry.pattern !== "string" || !entry.pattern) {
    throw new TypeError("Anchor override pattern must be a non-empty string.");
  }
  const all = readOverridesForSave(fp, { createParent: true });
  if (!Object.hasOwn(all, key)) all[key] = {};
  all[key][slot] = entry;
  atomicWriteFileSync(fp, JSON.stringify(all, null, 2));
  return all;
}

export function clearOverride(dshHome, patchId, index) {
  const key = String(patchId);
  const fp = file(dshHome);
  const slot = index === undefined ? undefined : String(index);
  assertWritableKey(key);
  if (slot !== undefined) assertWritableKey(slot);
  if (!fp) return {};
  const all = readOverridesForSave(fp);
  if (!Object.hasOwn(all, key)) return all;
  if (slot === undefined) delete all[key];
  else delete all[key][slot];
  if (all[key] && Object.keys(all[key]).length === 0) delete all[key];
  atomicWriteFileSync(fp, JSON.stringify(all, null, 2));
  return all;
}

/** replacements (). */
export function applyOverrides(patch, overrides) {
  const all = overrides;
  const key = String(patch && patch.id);
  if (RESERVED_KEYS.has(key) || !all || typeof all !== "object" || Array.isArray(all) || !Object.hasOwn(all, key)) return patch;
  const mine = all[key];
  if (!mine || typeof mine !== "object" || Array.isArray(mine)) return patch;
  const list = Array.isArray(patch.replacements)
    ? patch.replacements.slice()
    : (patch.patterns ?? []).map((pat) => ({ pattern: pat, replace: patch.replace }));
  let changed = false;
  for (const [index, entry] of Object.entries(mine)) {
    if (RESERVED_KEYS.has(index)) continue;
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= list.length) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !Object.hasOwn(entry, "pattern")
      || typeof entry.pattern !== "string" || !entry.pattern) continue;
    list[i] = { ...list[i], pattern: entry.pattern };
    changed = true;
  }
  if (!changed) return patch;
  return { ...patch, replacements: list, overridden: true };
}
