/**
 * Plugin-level settings (zero dependencies): currently a single item  -  **max concurrent executing agents**.
 *
 * Why not an environment variable:`REDTEAM_MAX_AGENTS` can only be set before startup, and changing it means restarting dsh web;
 * while"how many executing agents to dispatch at once"is the item most often adjusted in daily use, so the panel should be able to change it directly.
 * So we keep a JSON file in the fact store root:`$DSH_HOME/redteam/settings.json`.
 *
 * Precedence: settings.json → environment variable `REDTEAM_MAX_AGENTS` → default 3.
 * The tool side (the redteam_agent_slot gate) and the panel side (the Agents page) read the same copy, so the two definitions never drift apart.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from './atomic-write.js'
import { RedteamPublicError } from './public-errors.js'
import { join } from 'node:path'

/** Default concurrency ceiling (user decision: 3 executing agents per project by default). */
export const DEFAULT_MAX_AGENTS = 3

/** Hard ceiling: more is never faster  -  the concurrency and rate limits of a single API key arrive first and only disturb the test. */
export const MAX_AGENTS_LIMIT = 32

/** Settings file path (same root as the fact store, backed up and migrated together with it). */
export function settingsPathOf(root) {
  return join(String(root || '.'), 'settings.json')
}

const UNSAFE_SETTINGS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SETTINGS_REFUSED = 'Settings could not be read; refusing to overwrite the existing file.'
const SETTINGS_SHAPE = 'Settings update must be an object.'

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasUnsafeKey(value) {
  return Object.keys(value).some((key) => UNSAFE_SETTINGS_KEYS.has(key))
}

/** Read all settings (unreadable or corrupt both yield an empty object, never throws). */
export function readSettings(root) {
  try {
    const parsed = JSON.parse(readFileSync(settingsPathOf(root), 'utf8'))
    return isPlainObject(parsed) && !hasUnsafeKey(parsed) ? parsed : {}
  } catch { return {} }
}

/** Merge-write several settings and return the complete settings after the write. */
export function writeSettings(root, patch) {
  if (!isPlainObject(patch) || hasUnsafeKey(patch)) throw new RedteamPublicError(SETTINGS_SHAPE)
  const dir = String(root || '.')
  const file = settingsPathOf(dir)
  let prev = {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!isPlainObject(parsed) || hasUnsafeKey(parsed)) throw new Error('invalid settings shape')
    prev = parsed
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw new RedteamPublicError(SETTINGS_REFUSED)
  }
  const next = {}
  for (const key of Object.keys(prev)) next[key] = prev[key]
  for (const key of Object.keys(patch)) next[key] = patch[key]
  mkdirSync(dir, { recursive: true })
  atomicWriteFileSync(file, JSON.stringify(next, null, 2) + '\n')
  return next
}

/** Clamp any input to an integer within [1, MAX_AGENTS_LIMIT]. */
export function clampMaxAgents(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return DEFAULT_MAX_AGENTS
  return Math.min(Math.max(n, 1), MAX_AGENTS_LIMIT)
}

/**
 * The concurrency ceiling currently in effect.
 * @param root - fact store root directory (`ctx.redteam.root`).
 * @param env - environment variable table (injectable for tests).
 * @returns the effective integer ceiling.
 */
export function maxAgentsOf(root, env = process.env) {
  const fromFile = Number(readSettings(root).maxAgents)
  if (Number.isFinite(fromFile) && fromFile > 0) return clampMaxAgents(fromFile)
  const fromEnv = Number(env && env.REDTEAM_MAX_AGENTS)
  if (Number.isFinite(fromEnv) && fromEnv > 0) return clampMaxAgents(fromEnv)
  return DEFAULT_MAX_AGENTS
}

/** Save the concurrency ceiling and return the value actually in effect. */
export function saveMaxAgents(root, value) {
  const applied = clampMaxAgents(value)
  writeSettings(root, { maxAgents: applied })
  return applied
}

/** Where the current setting comes from (the panel must state it honestly, to avoid the"I changed it and it did not take effect" illusion). */
export function maxAgentsSourceOf(root, env = process.env) {
  const fromFile = Number(readSettings(root).maxAgents)
  if (Number.isFinite(fromFile) && fromFile > 0) return 'settings'
  const fromEnv = Number(env && env.REDTEAM_MAX_AGENTS)
  if (Number.isFinite(fromEnv) && fromEnv > 0) return 'env'
  return 'default'
}
