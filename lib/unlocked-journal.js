/**
 * Minimal redo-only journal for the two-file Unlocked Mode transition.
 *
 * A durable journal is the commit record. Recovery only rolls forward exact
 * after-images; it never guesses or merges a target changed by someone else.
 * This is crash recovery for cooperating writers, not a general transaction
 * manager. Callers must already hold the profile maintenance lock.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { atomicWriteSync, fsyncDirectorySync } from "./atomic-files.js";

export const UNLOCKED_INTENT_FILENAME = "unlocked-intent.json";
export const UNLOCKED_INTENT_SCHEMA = 1;
export const UNLOCKED_MODE_FILENAME = "unlocked-mode.json";
export const TUNING_FILENAME = "tuning.json";

const ABSENT = "ABSENT";
const HASH = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const OPERATIONS = new Set(["enable", "repair", "disable"]);
const MAX_JOURNAL_BYTES = 2 * 1024 * 1024;
const MAX_TARGET_BYTES = 1024 * 1024;

export class UnlockedModeCorruptError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnlockedModeCorruptError";
    this.code = "UNLOCKED_MODE_UNREADABLE";
  }
}

export function unlockedIntentFile(dshHome) {
  return path.join(dshHome, "dsh-purge", UNLOCKED_INTENT_FILENAME);
}

export function serializeUnlockedState(state) {
  return Buffer.from(`${JSON.stringify(state, null, 2)}\n`, "utf8");
}

export function serializeTuningState(tuning) {
  return Buffer.from(JSON.stringify(tuning, null, 2), "utf8");
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function hashOf(bytes) {
  return bytes === null ? ABSENT : digest(bytes);
}

function rawFile(file, description) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() && !stat.isSymbolicLink()) {
    throw new UnlockedModeCorruptError(`${description} is not a regular file`);
  }
  try {
    return fs.readFileSync(file);
  } catch (error) {
    throw new UnlockedModeCorruptError(`${description} is unreadable: ${error.code || "read error"}`);
  }
}

/** Resolve only the supported legacy tuning symlink, never a caller-supplied path. */
export function resolveTuningTarget(dshHome) {
  const file = path.join(dshHome, "dsh-purge", TUNING_FILENAME);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isSymbolicLink() ? fs.realpathSync(file) : path.resolve(file);
}

function writeExact(file, bytes) {
  atomicWriteSync(file, bytes, undefined, {
    mode: 0o600,
    durable: true,
    durableDirectory: true,
  });
}

function step(options, event) {
  if (typeof options?.onTransitionStep === "function") options.onTransitionStep(event);
}

function clearIntent(home, options) {
  const file = unlockedIntentFile(home);
  fs.unlinkSync(file);
  fsyncDirectorySync(path.dirname(file));
  step(options, "journal-cleared");
}

function encodeAfter(bytes) {
  return {
    after: digest(bytes),
    afterBytes: bytes.toString("base64"),
  };
}

/**
 * Commit one already-locked transition. No target is changed until the new
 * journal and its directory entry are durable. State is published before
 * tuning so an interrupted Disable stops using the preset before restoring it.
 */
export function commitUnlockedTransition(home, {
  operation,
  baseGeneration,
  targetGeneration,
  targetState,
  targetTuning = null,
  onTransitionStep,
}) {
  if (!OPERATIONS.has(operation)) throw new TypeError("Unsupported Unlocked Mode transition");
  const dir = path.join(home, "dsh-purge");
  const stateFile = path.join(dir, UNLOCKED_MODE_FILENAME);
  const stateBefore = rawFile(stateFile, "Unlocked Mode state");
  const stateAfter = serializeUnlockedState(targetState);
  let tuning = null;
  if (targetTuning !== null) {
    const target = resolveTuningTarget(home);
    const before = rawFile(target, "Tuning settings");
    const after = serializeTuningState(targetTuning);
    tuning = { target, before: hashOf(before), ...encodeAfter(after) };
  }
  const intent = {
    schema: UNLOCKED_INTENT_SCHEMA,
    id: randomUUID(),
    operation,
    baseGeneration,
    targetGeneration,
    createdAt: new Date().toISOString(),
    state: { before: hashOf(stateBefore), ...encodeAfter(stateAfter) },
    tuning,
  };
  const options = { onTransitionStep };
  atomicWriteSync(unlockedIntentFile(home), `${JSON.stringify(intent, null, 2)}\n`, "utf8", {
    mode: 0o600,
    durable: true,
    durableDirectory: true,
  });
  step(options, "journal-written");
  writeExact(stateFile, stateAfter);
  step(options, "state-written");
  if (tuning !== null) {
    writeExact(tuning.target, Buffer.from(tuning.afterBytes, "base64"));
    step(options, "tuning-written");
  }
  clearIntent(home, options);
  return intent;
}

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function invalid(message) {
  return new UnlockedModeCorruptError(`Interrupted Unlocked Mode intent is invalid: ${message}`);
}

function conflict(message) {
  const error = new UnlockedModeCorruptError(`Interrupted Unlocked Mode transition conflicts with current files: ${message}`);
  error.reason = "recovery_conflict";
  return error;
}

function decodeAfter(entry, label) {
  if (typeof entry.afterBytes !== "string" || entry.afterBytes.length > MAX_TARGET_BYTES * 2 ||
      !BASE64.test(entry.afterBytes)) {
    throw invalid(`${label} after-image is not bounded base64`);
  }
  const bytes = Buffer.from(entry.afterBytes, "base64");
  if (bytes.length === 0 || bytes.length > MAX_TARGET_BYTES || digest(bytes) !== entry.after) {
    throw invalid(`${label} after-image checksum does not match`);
  }
  return bytes;
}

function validateIntent(intent) {
  if (!plainObject(intent) ||
      !exactKeys(intent, ["schema", "id", "operation", "baseGeneration", "targetGeneration", "createdAt", "state", "tuning"]) ||
      intent.schema !== UNLOCKED_INTENT_SCHEMA || typeof intent.id !== "string" || !UUID.test(intent.id) ||
      !OPERATIONS.has(intent.operation) || typeof intent.createdAt !== "string" ||
      !Number.isFinite(Date.parse(intent.createdAt)) ||
      !Number.isSafeInteger(intent.baseGeneration) || intent.baseGeneration < 0 ||
      !Number.isSafeInteger(intent.targetGeneration) || intent.targetGeneration !== intent.baseGeneration + 1) {
    throw invalid("unsupported envelope");
  }
  const state = intent.state;
  if (!plainObject(state) || !exactKeys(state, ["before", "after", "afterBytes"]) ||
      (state.before !== ABSENT && !HASH.test(state.before)) || !HASH.test(state.after)) {
    throw invalid("state record");
  }
  const stateBytes = decodeAfter(state, "state");
  let targetState;
  try {
    targetState = JSON.parse(stateBytes.toString("utf8"));
  } catch {
    throw invalid("state after-image is not JSON");
  }
  if (!plainObject(targetState) || targetState.schema !== 1 || typeof targetState.enabled !== "boolean" ||
      targetState.generation !== intent.targetGeneration ||
      (intent.operation === "disable") === targetState.enabled ||
      (targetState.enabled &&
        (!plainObject(targetState.snapshot) || !plainObject(targetState.snapshot.tuning)))) {
    throw invalid("state after-image is not a valid transition target");
  }
  let tuningBytes = null;
  if (intent.tuning !== null) {
    const tuning = intent.tuning;
    if (!plainObject(tuning) || !exactKeys(tuning, ["target", "before", "after", "afterBytes"]) ||
        typeof tuning.target !== "string" || !path.isAbsolute(tuning.target) || tuning.target.includes("\0") ||
        (tuning.before !== ABSENT && !HASH.test(tuning.before)) || !HASH.test(tuning.after)) {
      throw invalid("tuning record");
    }
    tuningBytes = decodeAfter(tuning, "tuning");
    let value;
    try {
      value = JSON.parse(tuningBytes.toString("utf8"));
    } catch {
      throw invalid("tuning after-image is not JSON");
    }
    if (!plainObject(value)) throw invalid("tuning after-image is not an object");
  }
  return { intent, stateBytes, tuningBytes };
}

/**
 * Inspect and finish a durable intent. Every target is classified before the
 * first write. Only an exact before-image is completed; anything else blocks.
 */
export function recoverUnlockedIntent(home, options = {}) {
  const journalFile = unlockedIntentFile(home);
  const journalStat = fs.lstatSync(journalFile, { throwIfNoEntry: false });
  if (!journalStat) return { status: "none", changed: false };
  if (!journalStat.isFile() || journalStat.isSymbolicLink() || journalStat.nlink !== 1 ||
      journalStat.size <= 0 || journalStat.size > MAX_JOURNAL_BYTES) {
    throw new UnlockedModeCorruptError("Interrupted Unlocked Mode intent is not a private regular file");
  }
  let raw;
  try {
    raw = fs.readFileSync(journalFile);
  } catch {
    throw new UnlockedModeCorruptError("Interrupted Unlocked Mode intent is unreadable");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new UnlockedModeCorruptError("Interrupted Unlocked Mode intent is not valid JSON");
  }
  const { intent, stateBytes, tuningBytes } = validateIntent(parsed);
  const dir = path.join(home, "dsh-purge");
  const stateFile = path.join(dir, UNLOCKED_MODE_FILENAME);

  let stateCurrent;
  let state = intent.state;
  try { stateCurrent = hashOf(rawFile(stateFile, "Unlocked Mode state")); }
  catch { throw conflict("state is unreadable"); }
  if (stateCurrent !== state.before && stateCurrent !== state.after) {
    throw conflict("state was changed outside the committed transition");
  }
  if (stateCurrent === state.before) {
    if (stateCurrent === ABSENT) {
      if (intent.baseGeneration !== 0) throw conflict("missing state cannot have a nonzero base generation");
    } else {
      let currentState;
      try { currentState = JSON.parse(fs.readFileSync(stateFile, "utf8")); }
      catch { throw conflict("state is not readable JSON"); }
      const generation = currentState?.generation === undefined ? 0 : currentState.generation;
      if (!plainObject(currentState) || generation !== intent.baseGeneration) {
        throw conflict("state generation does not match the journal base");
      }
    }
  }

  let tuningNeedsWrite = false;
  let tuning = intent.tuning;
  if (tuning !== null) {
    let actualTarget;
    try { actualTarget = resolveTuningTarget(home); }
    catch { throw conflict("tuning target cannot be resolved"); }
    if (path.resolve(actualTarget) !== path.resolve(tuning.target)) {
      throw conflict("tuning target no longer matches the committed path");
    }
    let current;
    try { current = hashOf(rawFile(actualTarget, "Tuning settings")); }
    catch { throw conflict("tuning is unreadable"); }
    if (current !== tuning.before && current !== tuning.after) {
      throw conflict("tuning was changed outside the committed transition");
    }
    tuningNeedsWrite = current === tuning.before && tuning.before !== tuning.after;
  }
  const stateNeedsWrite = stateCurrent === state.before && state.before !== state.after;
  if (stateNeedsWrite) {
    writeExact(stateFile, stateBytes);
    step(options, "recovery-state-written");
  }
  if (tuningNeedsWrite) {
    writeExact(tuning.target, tuningBytes);
    step(options, "recovery-tuning-written");
  }
  clearIntent(home, options);
  return { status: "recovered", changed: true, operation: intent.operation, id: intent.id };
}
