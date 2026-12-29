/**
 * RedTeam asset store  -  Cordis Host plugin shell
 *
 * Responsibility: publish {@link RedteamStore} as a process-level service `ctx.redteam`, so that
 *   · the client UI (through the HTTP bridge of dsh-redteam-ui)
 *   · the tool lines of each role agent (preset plane, injecting ctx.redteam)
 * they all read the same SQLite fact database.
 *
 * Plane ownership: host. Asset data must be shared across sessions by later vulnerability detection / exploitation / internal-network agents,
 * so the service instance must be process-level unique and cannot live in a preset.
 *
 * Zero external dependencies: only node: built-in modules, so a profile never fails to resolve node_modules.
 */
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { RedteamStore } from './store-core.js'

/** Cordis plugin name. */
export const name = 'redteam-store'

/** No hard dependencies: the data layer activates without depending on other services. */
export const inject = []

/**
 * Resolves the data root: explicit config > REDTEAM_HOME > $DSH_HOME/redteam.
 * The composition layer usually passes `!!js dshHomePath('redteam')` to give the absolute path directly.
 */
function resolveRoot(config) {
  if (config && typeof config.root === 'string' && config.root.length > 0) return config.root
  if (process.env.REDTEAM_HOME) return process.env.REDTEAM_HOME
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'redteam')
}

/**
 * This plugin’s own package name and version (used by the UI’s ”version + auto-update”).
 *
 * Why both places are tried: the marketplace package `dsh-redteam-mode` ’s package.json sits next to this file
 * (the generated lib/); one level higher when this package is mounted on its own. Returns null when unreadable, and
 * the UI shows"version unknown"with no effect on any feature.
 */
function readSelfPackage() {
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
      if (pkg && typeof pkg.name === 'string' && typeof pkg.version === 'string') {
        return {
          name: pkg.name,
          version: pkg.version,
          description: typeof pkg.description === 'string' ? pkg.description : '',
          homepage: typeof pkg.homepage === 'string' ? pkg.homepage : null,
        }
      }
    } catch { /* try the next candidate */ }
  }
  return null
}

/**
 * @param ctx - plugin context.
 * @param config - `{ root?: string }`.
 */
export function apply(ctx, config = {}) {
  const root = resolveRoot(config)
  const store = new RedteamStore(root)
  /* Package identity hangs on the store: the UI bridge layer (redteam-ui) reads the version display and update logic from here,
     so the generated artifact never hardcodes a version number. */
  const self = readSelfPackage()
  if (self !== null) {
    try { store.plugin = Object.freeze(self) } catch { /* ignore */ }
  }

  // The service closes as the fiber unloads: every SQLite handle is released in one place.
  ctx.effect(() => () => store.close())

  ctx.provide('redteam', store)
}

export { RedteamStore }
