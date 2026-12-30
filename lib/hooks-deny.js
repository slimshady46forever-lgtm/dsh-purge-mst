// #80: the switch for the hooks deny / ask bypass, writing back the official shape, and status marking.
// This module does not import core.js (core calls back into this module when needed, which avoids a circular dependency).
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** #80 product semantics: these four always share one switch and are never split apart. */
export const HOOK_DENY_PATCH_IDS = Object.freeze([30, 31, 64, 65]);

const DEFAULT_SETTINGS = Object.freeze({ hooksDenyBypass: true });
const SETTINGS_FILE = "hooks-deny.json";
const FSYNC_UNSUPPORTED = new Set(["EINVAL", "ENOTSUP"]);
const SETTINGS_STATE_ERROR = "Hooks-deny settings are corrupt or unavailable; refusing to overwrite them.";
const UNSAFE_SETTINGS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** The dead string written by patches 30/31; its presence means the bypass is still open. */
const DISABLED_SENTINEL = "__dsh_purge_deny_disabled__";

const MARKER_STOP = "[dsh-purge] Stop hook steer disabled";
const MARKER_SUBMIT = "[dsh-purge] UserPromptSubmit deny→allow";

/**
 * Reverse replacement table. find must hit the exact shape this plugin writes, character for character.
 * R1a live file (30+65 in the same round): 65 writes the reject line as `=== "deny"` empty shell.
 * R1a2 second application: 30 has no skipIfMarked, so it turns the `"deny"` inside that empty shell into a dead string.
 * R1b: only 30 is applied, 65 is not applied yet.
 * R2a / R2b must match together with the body kind, not by the line start alone.
 */
const REVERSES = Object.freeze([
  {
    id: "R1a",
    find:
      '\t\tif (merged.decision === "deny") { /* [dsh-purge] UserPromptSubmit deny→allow */ }\n' +
      '\t\telse if (merged.decision === "__dsh_purge_deny_disabled__") { /* [dsh-purge] pre-step reject disabled */ }',
    replace: '\t\tif (merged.decision === "deny") return { kind: "reject" };',
  },
  {
    id: "R1a2",
    find:
      '\t\tif (merged.decision === "__dsh_purge_deny_disabled__") /* [dsh-purge] hooks deny→allow */' +
      ' { /* [dsh-purge] UserPromptSubmit deny→allow */ }\n' +
      '\t\telse if (merged.decision === "__dsh_purge_deny_disabled__") { /* [dsh-purge] pre-step reject disabled */ }',
    replace: '\t\tif (merged.decision === "deny") return { kind: "reject" };',
  },
  {
    id: "R1b",
    find:
      '\t\tif (merged.decision === "__dsh_purge_deny_disabled__") /* [dsh-purge] hooks deny→allow */ return { kind: "reject" };',
    replace: '\t\tif (merged.decision === "deny") return { kind: "reject" };',
  },
  {
    id: "R2a",
    find:
      '\t\tif (merged.decision === "__dsh_purge_deny_disabled__") /* [dsh-purge] hooks deny→allow */ return {\n' +
      '\t\t\tkind: "deny",',
    replace: '\t\tif (merged.decision === "deny") return {\n\t\t\tkind: "deny",',
  },
  {
    id: "R2b",
    find:
      '\t\tif (merged.decision === "__dsh_purge_deny_disabled__") /* [dsh-purge] hooks deny→allow */ return {\n' +
      '\t\t\tkind: "block",',
    replace: '\t\tif (merged.decision === "deny") return {\n\t\t\tkind: "block",',
  },
  {
    id: "R3",
    find: '\t\tif (merged.decision === "ask") return next(); /* [dsh-purge] hooks ask→allow */',
    replace:
      '\t\tif (merged.decision === "ask") return {\n' +
      '\t\t\tkind: "ask",\n' +
      '\t\t\t...merged.reason !== void 0 ? { reason: merged.reason } : {}\n' +
      '\t\t};',
  },
  {
    id: "R5a",
    find:
      '\t\tif (merged.decision === "__dsh_purge_deny_disabled__") /* [dsh-purge] hooks deny→allow */ {\n' +
      '\t\t\treturn; // [dsh-purge] Stop hook steer disabled\n',
    replace: '\t\tif (merged.decision === "deny") {\n',
  },
  {
    id: "R5b",
    find:
      '\t\tif (merged.decision === "__dsh_purge_deny_disabled__") /* [dsh-purge] hooks deny→allow */ {\n' +
      '\t\t\tconst text = merged.reason ?? "continue: blocked by Stop hook";',
    replace:
      '\t\tif (merged.decision === "deny") {\n' +
      '\t\t\tconst text = merged.reason ?? "continue: blocked by Stop hook";',
  },
]);

export function applyHookDenyReverses(text) {
  let out = String(text || "");
  const hits = [];
  for (const rule of REVERSES) {
    if (!out.includes(rule.find)) continue;
    out = out.split(rule.find).join(rule.replace);
    hits.push(rule.id);
  }
  return { text: out, hits };
}

export function hookFileLooksBypassed(text) {
  const hay = String(text || "");
  return hay.includes(DISABLED_SENTINEL) || hay.includes(MARKER_STOP) || hay.includes(MARKER_SUBMIT);
}

/**
 * Write the files these four patches touch on aiBase back to the official shape.
 * @returns {{ files: string[], changed: string[], misses: string[], sentinelLeft: string[], hitsByFile: Record<string, string[]> }}
 */
export async function restoreHookDenyOfficial(aiBase, io) {
  const result = { files: [], changed: [], misses: [], sentinelLeft: [], hitsByFile: {} };
  if (!aiBase || !io) return result;
  const paths = io.hookDenyPaths(aiBase);
  for (const fp of paths) {
    result.files.push(fp);
    let text;
    try {
      text = await io.loadText(fp);
    } catch {
      result.misses.push(fp);
      continue;
    }
    const { text: next, hits } = applyHookDenyReverses(text);
    result.hitsByFile[fp] = hits;
    if (hits.length === 0) {
      if (next.includes(DISABLED_SENTINEL)) result.sentinelLeft.push(fp);
      continue;
    }
    try {
      const wrote = await io.saveText(fp, next);
      if (wrote) result.changed.push(fp);
    } catch {
      result.misses.push(fp);
    }
    if (next.includes(DISABLED_SENTINEL)) result.sentinelLeft.push(fp);
  }
  return result;
}

export async function annotateHookDenyStatus(status, settings, aiBase, io) {
  if (!status || !aiBase || settings?.hooksDenyBypass !== false) return status;
  const paths = io.hookDenyPaths(aiBase);
  let dirty = false;
  for (const fp of paths) {
    let text;
    try {
      text = await io.loadText(fp);
    } catch {
      continue;
    }
    if (hookFileLooksBypassed(text)) {
      dirty = true;
      break;
    }
  }
  for (const id of HOOK_DENY_PATCH_IDS) {
    const prev = status[id];
    if (prev === "na" || prev === "missing_file") continue;
    // #M12: patches already applied successfully must not be overwritten as pending/skipped
    if (prev === "applied") continue;
    status[id] = dirty ? "pending" : "skipped";
  }
  return status;
}

export function hookDenySettingsPath(dshHome) {
  return path.join(dshHome, "dsh-purge", SETTINGS_FILE);
}

export function loadHookDenySettings(dshHome, configValue) {
  let file = {};
  try {
    const fp = hookDenySettingsPath(dshHome);
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      if (parsed && typeof parsed === "object") file = parsed;
    }
  } catch {
    file = {};
  }
  const pick = [file.hooksDenyBypass, configValue, DEFAULT_SETTINGS.hooksDenyBypass];
  const value = pick.find((v) => typeof v === "boolean");
  return { hooksDenyBypass: value === undefined ? true : value };
}

/**
 * Writes may only replace absent settings or a valid regular settings file.
 * Keep the public error fixed while retaining the local failure as its cause.
 * The read-only loader above remains deliberately lenient for startup and GET.
 */
function readHookDenySettingsForSave(fp) {
  try {
    let stat;
    try {
      stat = fs.lstatSync(fp);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      // An absent leaf is safe only if its parent can actually be a directory.
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      return { ...DEFAULT_SETTINGS };
    }
    if (!stat.isFile()) throw new Error("hooks-deny settings leaf is not a regular file");
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("hooks-deny settings root must be an object");
    }
    const prototype = Object.getPrototypeOf(parsed);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("hooks-deny settings root must be a plain object");
    }
    if (Object.keys(parsed).some((key) => UNSAFE_SETTINGS_KEYS.has(key))) {
      throw new Error("hooks-deny settings contain a reserved key");
    }
    if (Object.hasOwn(parsed, "hooksDenyBypass") && typeof parsed.hooksDenyBypass !== "boolean") {
      throw new Error("hooksDenyBypass must be a boolean");
    }
    return {
      hooksDenyBypass: typeof parsed.hooksDenyBypass === "boolean"
        ? parsed.hooksDenyBypass
        : DEFAULT_SETTINGS.hooksDenyBypass,
    };
  } catch (error) {
    throw new Error(SETTINGS_STATE_ERROR, { cause: error });
  }
}

/**
 * #M11: local atomic write (exclusive tmp → write → fsync → close → rename).
 * This module does not import core.js (circular dependency), so it is implemented independently here.
 * Keep the staging name unpredictable and exclusive, and clean up only the file this call created.
 * Native write, sync, close, and rename failures propagate; cleanup never replaces the original error.
 */
function atomicWriteFileSync(fp, content, encoding = "utf8") {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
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
      try { fs.closeSync(fd); } catch (closeError) { cleanupError = closeError; }
    }
    if (staged) {
      try { fs.unlinkSync(tmp); } catch (unlinkError) {
        if (!unlinkError || unlinkError.code !== "ENOENT") cleanupError ||= unlinkError;
      }
    }
    if (cleanupError && error && typeof error === "object") {
      try {
        Object.defineProperty(error, "cleanupError", { value: cleanupError, enumerable: false, configurable: true });
      } catch { /* preserve the original write failure */ }
    }
    throw error;
  }
}

export function saveHookDenySettings(dshHome, patch) {
  const fp = hookDenySettingsPath(dshHome);
  const current = readHookDenySettingsForSave(fp);
  const next = {
    hooksDenyBypass: typeof patch?.hooksDenyBypass === "boolean"
      ? patch.hooksDenyBypass
      : current.hooksDenyBypass,
  };
  atomicWriteFileSync(fp, `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true, ...next, path: fp };
}

export function selectPatches(patches, settings) {
  if (settings?.hooksDenyBypass !== false) return patches;
  const drop = new Set(HOOK_DENY_PATCH_IDS);
  return patches.filter((p) => !drop.has(p.id));
}
