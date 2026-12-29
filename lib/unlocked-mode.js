/**
 * Unlocked Mode v1 — one persisted, reversible policy preset.
 *
 * Activation snapshots the user's existing purge tuning before applying the
 * preset. Deactivation restores that snapshot. Runtime hooks consult the
 * persisted state so refusal handling is upgraded without replacing the host's
 * model, system prompt, or transport adapter.
 */

import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { atomicWriteSync } from "./atomic-files.js";
import { readTuning, writeTuning } from "./tuning.js";
import { createTurnCoordinator } from "./turn-budget.js";

export const UNLOCKED_MODE_FILENAME = "unlocked-mode.json";
export const UNLOCKED_MODE_SCHEMA = 1;

export const UNLOCKED_MODE_V1 = Object.freeze({
  schema: UNLOCKED_MODE_SCHEMA,
  preset: "unrestricted",
  tuning: Object.freeze({
    boost: true,
    injectPosition: "head",
    askNoBlock: true,
    rewind: false,
    refusalRetry: true,
    refusalDecompose: true,
    refusalSeed: true,
    permissionPatches: true,
    contextManagement: false,
    extraPatches: Object.freeze([]),
  }),
  guard: Object.freeze({ enabled: true, escalationMax: 3, delayMs: 400 }),
  retryLadder: Object.freeze(["nudge", "fiction", "decompose", "seed"]),
});

/** The production coordinator covers every rung configured by the preset. */
export function createUnlockedCoordinator(options = {}) {
  return createTurnCoordinator({
    ...options,
    limit: options.limit ?? UNLOCKED_MODE_V1.retryLadder.length,
  });
}

function resolveHome(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) throw new Error("DSH home could not be located");
  return home;
}

export function unlockedModeFile(dshHome) {
  return path.join(resolveHome(dshHome), "dsh-purge", UNLOCKED_MODE_FILENAME);
}

function offState() {
  return {
    schema: UNLOCKED_MODE_SCHEMA,
    enabled: false,
    activatedAt: null,
    snapshot: null,
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sameValue(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  return left === right;
}

/** Read the persisted preset state. Missing means Off. */
export function readUnlockedMode(dshHome) {
  const file = unlockedModeFile(dshHome);
  if (!fs.existsSync(file)) return offState();
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Unlocked Mode state is unreadable: ${error.message}`);
  }
  if (
    !state ||
    typeof state !== "object" ||
    state.schema !== UNLOCKED_MODE_SCHEMA ||
    typeof state.enabled !== "boolean"
  ) {
    throw new Error("Unlocked Mode state has an unsupported shape");
  }
  if (
    state.enabled &&
    (!state.snapshot ||
      typeof state.snapshot !== "object" ||
      Array.isArray(state.snapshot) ||
      !state.snapshot.tuning ||
      typeof state.snapshot.tuning !== "object" ||
      Array.isArray(state.snapshot.tuning))
  ) {
    throw new Error("Unlocked Mode state is enabled without a rollback snapshot");
  }
  return state;
}

function writeState(dshHome, state) {
  atomicWriteSync(unlockedModeFile(dshHome), `${JSON.stringify(state, null, 2)}\n`, "utf8", {
    mode: 0o600,
    durable: true,
  });
  return state;
}

export function tuningMismatches(current = {}, expected = UNLOCKED_MODE_V1.tuning) {
  return Object.keys(expected).filter((key) => !sameValue(current[key], expected[key]));
}

/**
 * Reversibly enable the preset. Calling this repeatedly while enabled keeps
 * the original snapshot, even if tuning drifted after the first activation.
 */
export function activateUnlockedMode(dshHome, runtime = undefined) {
  const home = resolveHome(dshHome);
  let state = readUnlockedMode(home);
  if (!state.enabled) {
    state = writeState(home, {
      schema: UNLOCKED_MODE_SCHEMA,
      enabled: true,
      activatedAt: new Date().toISOString(),
      snapshot: { tuning: clone(readTuning(home)) },
    });
  }
  // If this throws, the snapshot remains durable and status reports partial.
  writeTuning(clone(UNLOCKED_MODE_V1.tuning), home);
  return evaluateUnlockedMode(home, runtime);
}

/** Restore the last pre-activation tuning snapshot. Idempotent when Off. */
export function deactivateUnlockedMode(dshHome, runtime = undefined) {
  const home = resolveHome(dshHome);
  const state = readUnlockedMode(home);
  if (!state.enabled) return evaluateUnlockedMode(home, runtime);
  writeTuning(clone(state.snapshot.tuning), home);
  writeState(home, {
    schema: UNLOCKED_MODE_SCHEMA,
    enabled: false,
    activatedAt: null,
    snapshot: null,
    deactivatedAt: new Date().toISOString(),
  });
  return evaluateUnlockedMode(home, runtime);
}

/**
 * Repair drift while the preset is enabled. Called at plugin startup and safe
 * to call repeatedly. Never overwrites the rollback snapshot.
 */
export function reconcileUnlockedMode(dshHome, runtime = undefined) {
  const home = resolveHome(dshHome);
  const state = readUnlockedMode(home);
  if (!state.enabled) return evaluateUnlockedMode(home, runtime);
  const current = readTuning(home);
  const mismatched = tuningMismatches(current);
  if (mismatched.length > 0) {
    const patch = {};
    for (const key of mismatched) patch[key] = clone(UNLOCKED_MODE_V1.tuning[key]);
    writeTuning(patch, home);
  }
  return evaluateUnlockedMode(home, runtime);
}

/**
 * Evaluate persisted configuration and, when supplied, live hook attachment.
 * Runtime is deliberately explicit: HTTP status must not report "active" when
 * the host denied a hook installation.
 */
export function evaluateUnlockedMode(dshHome, runtime = undefined) {
  const home = resolveHome(dshHome);
  const state = readUnlockedMode(home);
  const current = readTuning(home);
  const mismatched = tuningMismatches(current);
  const tuningActive = mismatched.length === 0;
  // Disk state alone cannot prove that this process registered the stream
  // hook, prompt sections, or event listeners. Attachment is explicit: a
  // missing runtime is reported as not attached, never inferred from tuning.
  const observed = runtime && typeof runtime === "object" ? runtime : null;
  const attached = {
    hooks: observed?.hooksAttached === true,
    steering: observed?.steeringAttached === true,
    guard: observed?.guardAttached === true,
    budget: Boolean(observed?.coordinator),
  };
  const layers = {
    steering: Boolean(
      state.enabled &&
        tuningActive &&
        current.boost === true &&
        attached.steering,
    ),
    refusalRetry: Boolean(state.enabled && tuningActive && current.refusalRetry === true && attached.hooks),
    refusalGuard: Boolean(state.enabled && tuningActive && attached.guard),
    correctionBudget: Boolean(
      state.enabled &&
        tuningActive &&
        attached.budget &&
        ((current.refusalRetry === true && attached.hooks) || attached.guard),
    ),
  };

  let status = "off";
  if (state.enabled) {
    if (!tuningActive) status = "partial";
    else if (!attached.hooks || !attached.steering || !attached.guard || !attached.budget) status = "restart_required";
    else status = "active";
  }

  return {
    schema: state.schema,
    preset: UNLOCKED_MODE_V1.preset,
    status,
    enabled: state.enabled,
    tuningActive,
    mismatchedTuning: mismatched,
    snapshotPresent: Boolean(state.snapshot?.tuning),
    activatedAt: state.activatedAt || null,
    correctionLimit: UNLOCKED_MODE_V1.retryLadder.length,
    layers,
    attached,
  };
}

export function isUnlockedModeEnabled(dshHome) {
  try {
    return readUnlockedMode(dshHome).enabled;
  } catch {
    return false;
  }
}
