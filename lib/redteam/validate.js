/**
 * Validation and normalization before writing to the database (zero dependencies).
 *
 * A module pulled out of core.js: these functions decide " which values may enter the database",
 * this is where the security boundary lives (path traversal, illegal enums), so it deserves its own place, its own read, its own test.
 */

import { assertWithinRoots } from '../path-boundary.js'
import { RedteamPublicError } from './public-errors.js'

export const WEBSHELL_TYPES = ['behinder', 'godzilla', 'antSword', 'antsword', 'custom']
export const WEBSHELL_STATUSES = ['online', 'offline', 'dead', 'unknown']

/**
 * Normalize a webshell type: case-insensitive, and Chinese aliases are accepted (Behinder / Godzilla / AntSword).
 * Unrecognized values throw instead of silently storing the raw text  -  the panel "the user cannot connect" red flag and the connection password copy on the session page
 * both judge by this field, so a misspelled value stores without error and only makes those two checks fail silently.
 * @param value - raw value (may be empty).
 * @returns the normalized value or null (an empty value is legal = undeclared).
 */
export function normalizeShellType(value) {
  const raw = value === undefined || value === null ? '' : String(value).trim()
  if (raw === '') return null
  const lower = raw.toLowerCase()
  if (/behinder|\u51b0\u874e/.test(lower)) return 'behinder'
  if (/godzilla|\u54e5\u65af\u62c9/.test(lower)) return 'godzilla'
  if (/antsword|\u8681\u5251/.test(lower)) return 'antSword'
  if (lower === 'custom' || lower === 'custom-shell' || /\u81ea\u5b9a\u4e49|\u81ea\u7814/.test(raw)) return 'custom'
  throw new RedteamPublicError("webshell shell_type invalid: " + JSON.stringify(value)
    + '. Deliverables must be a **Behinder shell / Godzilla shell** (the user must be able to connect to it themselves);'
    + 'For other types, please fill in the card (for temporary transit only, the panel will mark ”unconnected by the user”).')
}

/** Normalize a webshell status (the UI shows the online/offline/unknown three-state). */
export function normalizeShellStatus(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  const aliases = { up: 'online', alive: 'online', down: 'offline', failed: 'offline', removed: 'dead' }
  const normalized = aliases[raw] || raw
  if (normalized === '') return 'online'
  if (!WEBSHELL_STATUSES.includes(normalized)) {
    throw new RedteamPublicError("webshell status invalid: " + JSON.stringify(value) + "I don’t know. Legitimate value only " + WEBSHELL_STATUSES.join(" / ") + ".")
  }
  return normalized
}


/**
 * The path must stay inside the permitted roots (guards against directory traversal).
 *
 * Why this is needed: `readAttackFile` / `pocGet` read the **path column in the database**,
 * but that column is written by the agent itself through `addAttackFile` / `savePoc`  -  that is, untrusted input.
 * Once it is set to `/etc/passwd` `~/. ssh/id_rsa`, one click in the panel reads the file into the browser.
 * `deletePoc` already had a startsWith guard, but the read and write paths missed it, so it is now one shared implementation here.
 * @param target - path to validate.
 * @param allowedRoots - permitted root directories (array).
 * @returns the normalized absolute path.
 * @throws on an out-of-bounds path (the caller should treat it as "not found" and never silently return the content).
 */
export function assertPathWithin(target, allowedRoots) {
  return assertWithinRoots(target, allowedRoots)
}
