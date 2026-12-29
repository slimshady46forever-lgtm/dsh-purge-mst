/**
 * RedTeam console - Host half
 *
 * Responsibility: give the browser half a Package-private HTTP bridge `POST /redteam/api`:
 *   · Asset-store ops are handed to `ctx.redteam`(the process-level service published by dsh-redteam-store);
 *   · The session connectivity op (probeSessions) really opens TCP/HTTP probes on the host side;
 *   · The skill catalog ops (skillCatalog / skillRead) read `ctx.skills`, per the red-team preset
 *     ’s standing scope as the directory - skills are managed by DSH’s native skill system ($DSH_HOME/skills,
 *     project .dsh/skills, .agents/skills); the console only browses them.
 *
 * Why webServer rather than typert/@Remote: this package and the store package both deliberately keep zero external dependencies
 * (node_modules cannot be resolved under the profile), so a named route is the smallest stable seam.
 * HTTP calls require the Host owner; Origin checks remain additional guards.
 */
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { spawn, execFileSync } from 'node:child_process'
import { request as httpsRequest } from 'node:https'
import { dispatch, dispatchAsync } from './store-core.js'
import { allowOwnerRequest } from '../owner-admission.js'
import { isConnectionClosing, sendJsonAndClose, sendJsonResponse } from '../http-response.js'
import { readBoundedRequestBody } from '../http-body.js'
import { headerOf, hostTrustedHosts, allowPluginRequest, trustedHostnames } from '../request-authority.js'
import { hostErrorLogCode } from '../host-write-guard.js'
import { runInRequestOrder } from '../http-request-order.js'
import { assertWithinRoots, assertNoLinkedDescendants } from '../path-boundary.js'
/* Skill availability is decided in exactly one implementation, shared with redteam_preflight (env vars / local paths / placeholders) */
import { checkSkill, officialSkillSummaries, skillLibraryOf, summarizeSkills } from './skill-availability.js'
import { maxAgentsOf, maxAgentsSourceOf, saveMaxAgents, DEFAULT_MAX_AGENTS, MAX_AGENTS_LIMIT } from './settings.js'
import {
  loadPlatformConfig, mergeConfigEnv, redteamRoot, envAdaptStatus, markEnvAdaptSkip,
  platformSummary, savePlatformConfig, assignToolkitFolder,
} from './platform-config.js'

/** DSH_HOME: an explicit env var wins; HOME is often empty on Windows, so fall back to homedir(). */
function dshHomeOf() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME
  return join(homedir(), '.dsh')
}

/**
 * Candidate skill directories bundled with this package.
 * When the desktop side loads through a profile/node_modules symlink, building a relative path from import.meta.url alone
 * may point at a location that does not exist (spaces in the path, an unresolved junction); hence several probes plus realpath.
 * packagePaths is not imported from index.js, so the cordis plugin entry does not drag it in cyclically.
 */
/** `$DSH_HOME` ’s two possible sources (the plugin process env and the home the host’s dshHomePath uses can diverge). */
function dshHomeCandidates() {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  push(process.env.DSH_HOME)
  push(join(homedir(), '.dsh'))
  return out
}

function resolvePluginSkillsDir() {
  const candidates = []
  try {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    candidates.push(join(root, 'skills', 'redteam'))
  } catch { /* ignore */ }
  try {
    candidates.push(resolve(fileURLToPath(new URL('../../skills/redteam/', import.meta.url))))
  } catch { /* ignore */ }
  /* Where installBundledSkills writes: skills stay listable even when the in-package path is gone. Both candidate homes are probed. */
  for (const home of dshHomeCandidates()) {
    candidates.push(join(home, 'redteam', 'skills'))
    for (const profile of ['desktop', 'web', 'headless']) {
      candidates.push(join(home, 'profiles', profile, 'node_modules', 'dsh-purge', 'skills', 'redteam'))
    }
  }
  /* Official $DSH_HOME/skills is not scanned: skills come from this package or the synced copy only (matching in-package distribution upstream). */
  for (const raw of candidates) {
    if (!raw) continue
    try {
      if (!existsSync(raw)) continue
      const real = realpathSync(raw)
      const md = readdirSync(real).filter((f) => f.endsWith('.md'))
      if (md.length > 0 || /skills[/\\]redteam$/i.test(real) || /[/\\]skills$/i.test(real)) return real
    } catch { /* try next */ }
  }
  return null
}

const PLUGIN_SKILLS_DIR = resolvePluginSkillsDir()

function readOfficialSkill(name) {
  if (typeof name !== 'string' || name.length === 0) return { ok: false, error: 'name required' }
  const found = officialSkillSummaries().find((skill) => skill.name === name)
  if (!found) return { ok: false, error: 'skill not found: ' + name }
  return {
    ok: true,
    name: found.name,
    description: found.description,
    whenToUse: '',
    provider: 'dsh',
    source: 'official',
    path: found.path,
    content: found.content,
    library: 'official',
  }
}

function officialCatalogItems() {
  return officialSkillSummaries().map((skill) => ({
    name: skill.name,
    description: skill.description,
    whenToUse: '',
    provider: 'dsh',
    source: 'official',
    dir: skill.resourceBase && skill.resourceBase.path,
    path: skill.path,
    modelInvocable: true,
    userInvocable: true,
    fromPlugin: false,
    library: 'official',
    availability: 'listed',
    problems: [],
    needs_user: [],
  }))
}

function withBothLibraries(payload) {
  if (!payload || payload.ok === false || !Array.isArray(payload.items)) return payload
  const redteam = payload.items.map((item) => Object.assign({ library: 'redteam' }, item, {
    library: item.library === 'official' ? 'official' : 'redteam',
  }))
  const seen = new Set(redteam.filter((item) => item.library === 'official').map((item) => item.name))
  const official = officialCatalogItems().filter((item) => !seen.has(item.name))
  const items = redteam.concat(official)
  return Object.assign({}, payload, {
    items,
    total: items.length,
    libraries: {
      redteam: items.filter((item) => item.library !== 'official').length,
      official: items.filter((item) => item.library === 'official').length,
    },
  })
}
/** Directory comparison must be normalized: the registry gives `/a/b/skills`, while a built URL may carry a trailing slash. */
const sameDir = (a, b) => {
  if (a === null || b === null) return false
  try {
    const left = existsSync(a) ? realpathSync(a) : resolve(a)
    const right = existsSync(b) ? realpathSync(b) : resolve(b)
    return left === right
  } catch {
    try { return resolve(a) === resolve(b) } catch { return false }
  }
}

/** Cordis plugin name. */
export const name = 'dsh-purge-redteam-ui'

/**
 * Hard dependencies are reduced to the asset store + HTTP.
 * On the desktop side skills / agentPresets are often registered later or under different names; a hard dependency would leave the whole
 * `/redteam/api` fails to mount, and the UI can read neither the skill library, the knowledge base nor SQLite.
 */
export const inject = ['redteam', 'webServer']

/** Request body cap (an asset import can be large). */
const MAX_BODY_BYTES = 8 * 1024 * 1024

/* ------------------------------------------------------------------ Version and update */

/** Run a shell command with a timeout; returns `{ code, stdout, stderr, timedOut }`. */
function run(command, args, options = {}) {
  return new Promise((resolvePromise) => {
    let child
    try {
      /* ⚠️ All three have been hit:
         · env must be passed explicitly as process.env - spawn defaults to an empty environment, and with an empty PATH
           npm/pnpm will just `spawn npm ENOENT`(the version check always fails);
         · cwd must be a directory that **really exists** - passing a nonexistent path is also ENOENT
           (the error looks like"command not found", which is easy to misread);
         · On Windows npm/npx/pnpm/yarn are .cmd batch files, and Node’s spawn does not go through
           so it cannot find the executable at all - it must be `shell: true`(or append the .cmd suffix)
           to resolve PATHEXT; otherwise the red-team panel’s ”Check for updates” is always code=-1. */
      const cwd = typeof options.cwd === 'string' && options.cwd !== '' && existsSync(options.cwd) ? options.cwd : undefined
      const isWin = process.platform === 'win32'
      const needsShim = isWin && /^(npm|npx|pnpm|pnpx|yarn)$/i.test(command)
      child = spawn(needsShim ? `${command}.cmd` : command, args, {
        cwd,
        env: options.env || process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: needsShim,
        windowsHide: isWin,
      })
    } catch (error) {
      resolvePromise({ code: -1, stdout: '', stderr: error && error.message ? error.message : String(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const CHILD_IO_CAP = 1 << 20 // cap child stdout/stderr at 1MB each, so a runaway child cannot OOM the host
    const done = (value) => { if (!settled) { settled = true; resolvePromise(value) } }
    const cleanupPipes = () => {
      try { child.stdout.removeAllListeners(); child.stderr.removeAllListeners() } catch { /* ignore */ }
      try { child.stdout.destroy(); child.stderr.destroy() } catch { /* ignore */ }
    }
    // kill descendants: child.kill only kills direct children; grandchildren (npm → node → tool) stay alive. On Windows use taskkill /T to kill the tree,
    // POSIX backstop: SIGKILL plus an attempt at a process-group kill.
    const killTree = () => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      try {
        if (process.platform === 'win32' && child.pid) {
          execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
            stdio: 'ignore', windowsHide: true, timeout: 2000,
          })
        } else if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL') } catch { /* not the group leader, ignore */ }
        }
      } catch { /* a failed taskkill is fine, child.kill already fired */ }
    }
    const timer = setTimeout(() => {
      killTree()
      cleanupPipes()
      done({ code: -1, stdout: stdout, stderr: stderr, timedOut: true })
    }, Math.max(Number(options.timeoutMs) || 30000, 1000))
    child.stdout.on('data', (c) => {
      if (settled) return
      if (stdout.length + c.length > CHILD_IO_CAP) {
        killTree()
        clearTimeout(timer); cleanupPipes()
        done({ code: -1, stdout, stderr, oversize: 'stdout' }); return
      }
      stdout += c.toString('utf8')
    })
    child.stderr.on('data', (c) => {
      if (settled) return
      if (stderr.length + c.length > CHILD_IO_CAP) {
        killTree()
        clearTimeout(timer); cleanupPipes()
        done({ code: -1, stdout, stderr, oversize: 'stderr' }); return
      }
      stderr += c.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer); cleanupPipes()
      done({ code: -1, stdout: stdout, stderr: String((error && error.message) || error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer); cleanupPipes()
      done({ code: code === null ? -1 : code, stdout: stdout, stderr: stderr })
    })
  })
}

/** This plugin’s package identity (attached by the store shell after reading package.json; if unreadable it reports"Unknown version"). */
function pluginIdentity(ctx) {
  const store = ctx.redteam
  const info = store && store.plugin ? store.plugin : null
  return {
    name: (info && info.name) || 'dsh-purge',
    version: (info && info.version) || null,
    description: (info && info.description) || '',
    homepage: (info && info.homepage) || null,
  }
}

/**
 * Profile directory: DSH’s `ctx. baseUrl` is exactly it (the base of loader. internal. import(name, profileDir)).
 * ⚠️ `ctx. baseUrl` is actually `file: ///. . . ` URL - passing it straight to join/existsSync as a path puts
 * `node_modules` onto the end of the URL, `updatePreflight` `devLinked` permanently true,
 * after which the panel’s ”Update” button stays greyed out forever. It must go back to a system path via fileURLToPath.
 */
function profileDirOf(ctx) {
  try {
    const raw = ctx && typeof ctx.baseUrl === 'string' ? ctx.baseUrl : ''
    if (raw) return raw.startsWith('file://') ? fileURLToPath(raw) : raw
  } catch { /* ignore: a failed conversion takes the fallback path */ }
  return join(dshHomeOf(), 'profiles', 'web')
}

/**
 * Environment op: the panel’s EnvTab reads and writes `$DSH_HOME/redteam/config.json`.
 * @returns JSON result, or undefined when this is not this op.
 */
function handlePlatformOp(store, request) {
  const op = request && request.op
  if (op !== 'platformConfigGet' && op !== 'platformConfigSave' && op !== 'platformAssignToolkit'
    && op !== 'platformEnvAdaptStatus' && op !== 'platformEnvAdaptSkip') {
    return undefined
  }
  const root = (store && store.root) || redteamRoot()
  // EnvAdaptSendGate polls until ready / ”configure later”; without this branch the front end never gets ready.
  if (op === 'platformEnvAdaptStatus') return Object.assign({ ok: true }, envAdaptStatus(root))
  if (op === 'platformEnvAdaptSkip') {
    return Object.assign({ ok: true }, markEnvAdaptSkip(root, request.skip === undefined ? true : !!request.skip))
  }
  if (op === 'platformConfigGet') return platformSummary(root)
  if (op === 'platformConfigSave') {
    savePlatformConfig(request.config || {}, root)
    return platformSummary(root)
  }
  return assignToolkitFolder(request.dir, root)
}

/** Read the profile’s package.json (dependency declarations + dsh.profile.bundles). */
function readProfilePackage(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  } catch { return null }
}

/** Package manager: use pnpm when the profile has pnpm-lock / pnpm-workspace, otherwise npm. */
function packageManagerOf(dir) {
  if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return 'pnpm'
  return 'npm'
}

/**
 * Update preflight: is this a published install (can the profile resolve this package name),
 * and whether any agents are running (the update restarts dsh web and interrupts them).
 */
async function updatePreflight(ctx) {
  const dir = profileDirOf(ctx)
  const pkg = pluginIdentity(ctx)
  const profilePkg = readProfilePackage(dir)
  const deps = (profilePkg && profilePkg.dependencies) || {}
  const declared = typeof deps[pkg.name] === 'string' ? deps[pkg.name] : null
  const installedDir = join(dir, 'node_modules', pkg.name)
  const blockers = []
  const notes = []

  /* (1) Dev mode (source symlink): this package name is not in the profile → the package manager cannot update it */
  const devLinked = declared === null && !existsSync(join(installedDir, 'package.json'))
  if (devLinked) {
    blockers.push('Current **Deployed** (profile dependent not available) ' + pkg.name + ', is source-coded soft chain/manual mounted) and package manager updates are not applicable.')
    notes.push('The development status should be upgraded in this warehouse: ´git pull && npm run build:client´, restart DeepSeek Harness.')
  }

  /* (2) Agents are running: a restart interrupts them */
  let running = []
  try {
    const subagents = ctx.get('subagents')
    const sessions = ctx.get('sessions')
    if (subagents !== undefined && subagents !== null && sessions !== undefined && sessions !== null && typeof sessions.list === 'function') {
      const roots = sessions.list().filter((s) => {
        const header = s && s.header
        return header && (header.parentSession === undefined || header.parentSession === null)
      })
      for (const root of roots) {
        try {
          const kids = await subagents.listChildren(root.id)
          for (const k of Array.isArray(kids) ? kids : []) {
            if (k && k.kind === 'child' && k.activity === 'running') running.push({ session: String(root.id), label: k.label || String(k.id) })
          }
        } catch { /* one unreadable session does not affect the others */ }
      }
    }
  } catch { /* an unavailable registry does not block (just one layer of protection less) */ }
  if (running.length > 0) {
    blockers.push('有 ' + running.length + ' A smart body is running.' + running.map((r) => r.label).join('I don’t know.') + ': The update is to restart the current host and will interrupt them. Please wait for them to end.')
  }
  return { dir, declared, packageManager: packageManagerOf(dir), devLinked, running, blockers, notes }
}

/** Extract from package.json’s homepage/repository `owner/repo`; when absent it returns the default repository. */
function githubRepoOf(homepage) {
  const m = String(homepage || '').match(/github\.com[/:]+([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/#?].*)?$/i)
  if (m) return `${m[1]}/${m[2]}`
  return 'YuJunZhiXue/dsh-purge'
}

/** Bare-bones JSON fetch (10s timeout, 30xx is not followed - api.github.com never redirects). */
function fetchJsonFromGithub(url) {
  return new Promise((resolveP) => {
    try {
      const req = httpsRequest(url, {
        method: 'GET',
        headers: {
          'user-agent': 'dsh-purge-updater',
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
      }, (res) => {
        if (res.statusCode !== 200) {
          res.resume()
          resolveP({ ok: false, error: `HTTP ${res.statusCode}` })
          return
        }
        let body = ''
        const BODY_CAP = 1 << 20 // 1MB: github tags/releases JSON is usually a few KB to tens of KB; 1MB is plenty and still guards against OOM
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          if (body.length + chunk.length > BODY_CAP) {
            try { res.destroy(new Error('body too large')) } catch { /* ignore */ }
            resolveP({ ok: false, error: 'response body too large' })
            return
          }
          body += chunk
        })
        res.on('end', () => {
          try { resolveP({ ok: true, data: JSON.parse(body) }) }
          catch { resolveP({ ok: false, error: 'JSON parse error' }) }
        })
      })
      // req.setTimeout only takes effect once a socket is assigned; a hang in the DNS phase never triggers it. A setTimeout backstop covers that.
      const extTimer = setTimeout(() => {
        try { req.destroy(new Error('timeout')) } catch { /* ignore */ }
        resolveP({ ok: false, error: 'timeout' })
      }, 12000)
      req.setTimeout(10000, () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
      req.on('error', (e) => { clearTimeout(extTimer); resolveP({ ok: false, error: String(e && e.message || e) }) })
      req.on('close', () => clearTimeout(extTimer))
      req.end()
    } catch (e) {
      resolveP({ ok: false, error: String(e && e.message || e) })
    }
  })
}

/** Prerelease version-name detection:`-beta`/`-rc`/`-pre` and the like do not count as stable. */
function isPrereleaseName(name) {
  return /[-._](?:alpha|beta|rc|pre|preview|dev|snapshot|test)(?:[-._\d]|$)/i.test(String(name || ''))
}

/** GitHub Tags fallback: dsh-purge is not published to npm,`npm view` always 404s. Only stable tags are used as the fallback. */
async function checkLatestFromGithub(homepage) {
  const repo = githubRepoOf(homepage)
  const r = await fetchJsonFromGithub(`https://api.github.com/repos/${repo}/tags?per_page=50`)
  if (!r.ok || !Array.isArray(r.data)) return { ok: false, error: r.error || 'GitHub tags not available' }
  let latest = null
  for (const row of r.data) {
    const name = String(row && row.name || '').trim()
    if (!/^v?\d+\.\d+\.\d+/.test(name)) continue
    const ver = name.replace(/^v/, '')
    /* A prerelease tag (1.2.0-beta.1, 2.0.0-rc1) whose core number is higher than stable, taken directly,
       would count an unpublished version as ”latest” - so following update.js’s latestStableVersion rule,
       skip it. */
    if (isPrereleaseName(ver)) continue
    if (!latest || versionLess(latest, ver)) latest = ver
  }
  if (!latest) return { ok: false, error: 'There are no identifiable stable versions of tag on GitHub' }
  return { ok: true, latest, registry: 'github' }
}

/** Query the npm registry for the latest version (through the package manager, avoiding a bundled network stack). dsh-purge is not on npm → go straight to GitHub. */
async function checkLatest(ctx, dir, name) {
  const pkg = pluginIdentity(ctx)
  const pm = packageManagerOf(dir)
  const args = ['view', name, 'version', '--json']
  const r = await run(pm, args, { cwd: dir, timeoutMs: 60000 })
  if (r.code === 0) {
    const raw = String(r.stdout || '').trim().replace(/^"|"$/g, '')
    const latest = raw.split('\n').map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean).pop() || null
    if (latest) return { ok: true, latest, registry: pm }
  }
  /* npm fallback failed (most often 404 - dsh-purge was never published to npmjs, upstream issue #93) or a Windows
     ENOENT from an unset PATH, both fall to GitHub Tags: the authoritative version source for this repository. */
  const gh = await checkLatestFromGithub(pkg.homepage)
  if (gh.ok) return gh
  const stderr = String(r.stderr || r.stdout || '').trim().slice(0, 400)
  return { ok: false, error: `Could not close temporary folder: %s${pm} view: ${stderr || 'code ' + r.code}; github: ${gh.error}I’m not sure.` }
}

/** `a < b`(only the numeric fields are compared, which is enough; a prerelease suffix is treated as"older"). */
function versionLess(a, b) {
  const parse = (v) => String(v || '').split('-')[0].split('.').map((x) => Number(x) || 0)
  const [x, y] = [parse(a), parse(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] || 0) < (y[i] || 0)) return true
    if ((x[i] || 0) > (y[i] || 0)) return false
  }
  return false
}

/**
 * Restart script: wait for the old process to exit and the port to be released, then start dsh web with the same arguments.
 *
 * What it generates is a **self-contained node script** (not a shell script) that does three things:
 *   ① wait for the old pid to exit (at most 60s);
 *   ② wait until the port is no longer listened on (at most 30s, probed with net, no ss/lsof dependency);
 *   ③ spawn(command, ARGS_ARRAY) starts the new process with an argv array.
 *
 * Why no shell: the original implementation joined command and arguments into a shell string, needing a hand-written quoting layer
 * (single quotes inside single quotes, double quotes escaped again), and one missed spot is command injection -
 * And this script is exactly"generated by a program and executed as the user", and it is the last thing that should have an injection surface.
 * Once the argv array reaches spawn the shell plays no part at all, and escaping problems disappear at the root.
 *
 * @param pid - current process pid (wait for it to exit).
 * @param port - the dsh web port (wait for it to be released).
 * @param command - executable (usually process.argv[0]).
 * @param args - argument array (process.argv.slice(1)).
 * @param logPath - log file path (appended to).
 * @param cwd - working directory of the new process.
 * @returns the script body.
 */
function restartScript(pid, port, command, args, logPath, cwd) {
  const payload = {
    oldPid: Number(pid),
    port: Number(port) || 0,
    command: String(command),
    args: args.map((a) => String(a)),
    log: String(logPath),
    cwd: String(cwd),
  }
  return [
    '#!/usr/bin/env node',
    '/* Generated by the RedTeam console’s ”auto update”: wait for the old dsh web to exit, then relaunch it with the original argv.',
    '   Parameters are passed in arrays to spawn -shell does not participate, so there is no problem of citation and command injection. */',
    "'use strict'",
    'const { spawn } = require("node:child_process")',
    'const { appendFileSync, mkdirSync } = require("node:fs")',
    'const { connect } = require("node:net")',
    'const { dirname } = require("node:path")',
    'const CFG = ' + JSON.stringify(payload, null, 2),
    '',
    'const log = (msg) => {',
    '  const line = "[" + new Date().toISOString() + "] " + msg + "\\n"',
    '  Try {mkdirSync(dirname(CFG.log), {recursive: true}); appendFileSync(CFG.log, line)} catch(e){/* log not written should not affect restart*/}',
    '}',
    '',
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms))',
    '',
    '/** Is the old process still alive (the equivalent of kill -0). */',
    'const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return false } }',
    '',
    '/** Is anyone still listening on the port (no ss/lsof dependency). */',
    'const portBusy = (port) => new Promise((resolve) => {',
    '  if (!port) { resolve(false); return }',
    '  const sock = connect({ host: "127.0.0.1", port: port })',
    '  let done = false',
    '  const finish = (busy) => { if (!done) { done = true; try { sock.destroy() } catch (e) {} resolve(busy) } }',
    '  sock.setTimeout(800)',
    '  sock.on("connect", () => finish(true))',
    '  sock.on("timeout", () => finish(false))',
    '  sock.on("error", () => finish(false))',
    '})',
    '',
    'async function main() {',
    '  log(”Waiting for old process pid=”+ CFG.oldPid+ ”Quit...”)',
    '  for (let i = 0; i < 60; i += 1) {',
    '    if (!alive(CFG.oldPid)) break',
    '    await sleep(1000)',
    '  }',
    '  for (let i = 0; i < 30; i += 1) {',
    '    if (!(await portBusy(CFG.port))) break',
    '    await sleep(1000)',
    '  }',
    '  Log(”Start:”+CFG.command+ ”+CFG.args.join”)',
    '  const child = spawn(CFG.command, CFG.args, {',
    '    cwd: CFG.cwd,',
    '    detached: true,',
    '    stdio: ["ignore", "ignore", "ignore"],',
    '    env: process.env,',
    '  })',
    '  child.unref()',
    '  Log (”Pid=”+child.pid)',
    '}',
    '',
    '}',
    '',
  ].join('\n')
}

/** Apply an update: install the new version + generate the restart script + let the current process exit. */
async function applyUpdate(ctx, dir, name, targetVersion) {
  const pm = packageManagerOf(dir)
  const spec = targetVersion ? name + '@' + targetVersion : name
  const args = pm === 'pnpm' ? ['add', spec] : ['install', spec, '--save']
  const r = await run(pm, args, { cwd: dir, timeoutMs: 300000 })
  if (r.code !== 0) {
    return { ok: false, error: 'Installation failed (%1)' + pm + ' ' + args.join(' ') + ':' + String(r.stderr || r.stdout || '').trim().slice(0, 1200) }
  }
  /* Restart: replay the current process’s start command verbatim */
  const argv = process.argv.slice()
  const command = argv[0]
  const rest = argv.slice(1)
  const port = (() => {
    try { return String(ctx.webServer.port) } catch { return '3080' }
  })()
  const root = (() => {
    try { return ctx.redteam.root } catch { return join(process.env.DSH_HOME || '.', 'redteam') }
  })()
  mkdirSync(root, { recursive: true })
  const logPath = join(root, 'update.log')
  const scriptPath = join(root, 'restart-dsh-web.sh')
  writeFileSync(scriptPath, restartScript(process.pid, port, command, rest, logPath, process.cwd()), { encoding: 'utf8', mode: 0o755 })
  const child = spawn(process.execPath, [scriptPath], { detached: true, stdio: 'ignore' })
  child.unref()
  /* Leave the browser a window to receive the response, then exit - the new process is started by the script with the original command line */
  setTimeout(() => { process.exit(0) }, 1200).unref()
  return {
    ok: true, installed: spec, packageManager: pm,
    restart: { script: scriptPath, log: logPath, port, command: [command].concat(rest).join(' '), pid: process.pid },
  }
}


/** Log only a machine error code for exceptional API failures; never echo raw diagnostics to the browser. */
function logRedteamFailure(operation, error) {
  try { console.warn(`[dsh-purge] red-team ${operation} failed/${hostErrorLogCode(error)}`) } catch { /* diagnostics must not mask the failure */ }
}

/** Skill availability cache:`{ at, scope, byName: Map }`; reused within 30 seconds. */
let skillAvailabilityCache = null
const SKILL_AVAILABILITY_TTL_MS = 30000

/**
 * Get a Cordis service safely: without inject both ctx.get and property access throw, and that must not bubble up as a 400.
 */
function softService(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') return ctx.get(name)
  } catch { /* not injected */ }
  try {
    return ctx[name]
  } catch { /* proxy throw */ }
  return undefined
}

/**
 * Per-skill availability (read the body → shared decision module).
 * @param skillsSvc - the already obtained skills service (may be null).
 * @param list - `skills.list()` ’s return value (SkillSummary[]).
 * @param scope - current scope.
 * @param force - when true, skip the fast-path cache.
 */
async function skillAvailabilityOf(skillsSvc, list, scope, force) {
  const now = Date.now()
  // the scope signature is part of the cache key: switching presets changes the scope, and an old cache may hold the wrong skill-availability snapshot.
  const scopeSig = scope == null ? '' : String(scope)
  if (!force && skillAvailabilityCache !== null
    && now - skillAvailabilityCache.at < SKILL_AVAILABILITY_TTL_MS
    && skillAvailabilityCache.size === list.length
    && skillAvailabilityCache.scope === scopeSig) {
    return { at: skillAvailabilityCache.at, cached: true, byName: skillAvailabilityCache.byName }
  }
  const rootsWith = new Map()
  for (const x of list) {
    const dir = x.resourceBase && x.resourceBase.kind === 'directory' ? x.resourceBase.path : null
    if (dir === null) continue
    if (!rootsWith.has(x.name)) rootsWith.set(x.name, [])
    if (!rootsWith.get(x.name).includes(dir)) rootsWith.get(x.name).push(dir)
  }
  const byName = new Map()
  for (const summary of list) {
    let def
    try {
      def = skillsSvc && typeof skillsSvc.get === 'function'
        ? await skillsSvc.get(summary.name, { scope })
        : undefined
    } catch { def = undefined }
    const path = def && typeof def.path === 'string'
      ? def.path
      : (summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null)
    const root = summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null
    const verdict = checkSkill({ name: summary.name, content: def && def.content, path, root },
      { env: mergeConfigEnv(process.env, loadPlatformConfig(redteamRoot())), sameNameIn: rootsWith.get(summary.name) || [] })
    byName.set(summary.name, verdict)
  }
  skillAvailabilityCache = { at: now, scope: scope == null ? '' : String(scope), size: list.length, byName }
  return { at: now, cached: false, byName }
}

/**
 * Skill catalog: on the desktop side, by default read this package’s `skills/redteam/*.md`;
 * Uses the native registry only when both skills + agentPresets are available.
 */
async function handleSkillOp(ctx, request) {
  if (request.op !== 'skillCatalog' && request.op !== 'skillRead') return undefined

  /* On the desktop side "without inject" must never bubble up: always softService + a file fallback. */
  const skillsSvc = softService(ctx, 'skills')
  const presetsSvc = softService(ctx, 'agentPresets')

  let scope = null
  let registryReady = false
  if (skillsSvc && typeof skillsSvc.list === 'function' && presetsSvc) {
    const standing = presetsSvc.standingKeyFor
    if (typeof standing === 'function') {
      try {
        scope = await standing.call(presetsSvc, 'redteam')
        registryReady = scope != null
      } catch {
        registryReady = false
      }
    }
  }

  if (!registryReady) {
    return withBothLibraries(handleSkillOpFromPluginDir(request))
  }

  if (request.op === 'skillCatalog') {
    let list = []
    try {
      list = await skillsSvc.list({ scope })
    } catch {
      list = []
    }
    if (!Array.isArray(list) || list.length === 0) {
      return withBothLibraries(handleSkillOpFromPluginDir(request))
    }
    const redteamList = list.filter((s) => skillLibraryOf(s) !== 'official')
    const availability = await skillAvailabilityOf(skillsSvc, redteamList, scope, request.refresh === true)
    const pluginDir = resolvePluginSkillsDir()
    const bySource = new Map()
    const byDir = new Map()
    const items = list.map((s) => {
      const dir = s.resourceBase && s.resourceBase.kind === 'directory' ? s.resourceBase.path : null
      const name = dir === null ? '(non-file system source)' : dir
      byDir.set(name, (byDir.get(name) || 0) + 1)
      bySource.set(s.source, (bySource.get(s.source) || 0) + 1)
      const library = skillLibraryOf(s) === 'official' ? 'official' : 'redteam'
      const avail = availability.byName.get(s.name)
      return {
        name: s.name,
        description: s.description,
        whenToUse: s.whenToUse || '',
        provider: s.provider,
        source: s.source,
        dir: dir,
        modelInvocable: s.invocation ? s.invocation.modelInvocable !== false : true,
        userInvocable: s.invocation ? s.invocation.userInvocable !== false : true,
        fromPlugin: sameDir(dir, pluginDir),
        library,
        availability: library === 'official' ? 'listed' : (avail ? avail.status : 'unknown'),
        problems: library === 'official' ? [] : (avail ? avail.problems : ['Not checked']),
        needs_user: library === 'official' ? [] : (avail ? avail.needs_user : []),
      }
    })
    const availSummary = summarizeSkills(Array.from(availability.byName.values()))
    return withBothLibraries({
      ok: true,
      total: items.length,
      fromPlugin: items.filter((x) => x.fromPlugin).length,
      availability: {
        summary: availSummary,
        checked_at: availability.at,
        cached: availability.cached,
        broken: Array.from(availability.byName.values()).filter((x) => x.status === 'broken')
          .map((x) => ({ name: x.name, problems: x.problems, needs_user: x.needs_user })),
        note: 'Availability = skills files exist and the body is loaded. Missing tools, missing keys, VPS placeholders are in the gap and the whole skill is not marked as not available.',
      },
      bySource: Array.from(bySource, ([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
      byDir: Array.from(byDir, ([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
      note: 'Red team skills and official skills are separated. The red team skills perform a tool path check; the official skills are in $DSH HOME/skills and are called by the host on a mission basis.',
      items,
    })
  }
  if (request.library === 'official') return readOfficialSkill(request.name)
  if (typeof request.name !== 'string' || request.name.length === 0) {
    return { ok: false, error: 'name required' }
  }
  try {
    const skill = await skillsSvc.get(request.name, { scope })
    if (skill !== undefined) {
      return {
        ok: true,
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse || '',
        provider: skill.provider,
        source: skill.source,
        path: skill.path || null,
        content: skill.content || '',
      }
    }
  } catch { /* fall through */ }
  return handleSkillOpFromPluginDir(request)
}

/** Build a skill catalog from this package’s skills/redteam directory and run a real availability check (not relying on host skills injection). */
function handleSkillOpFromPluginDir(request) {
  const dir = resolvePluginSkillsDir() || PLUGIN_SKILLS_DIR
  if (!dir || !existsSync(dir)) {
    return { ok: false, error: 'This package skills/redteam directory does not exist and host skills services are not available' }
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'))
  const parseMeta = (text) => {
    const out = { description: '', whenToUse: '' }
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
    if (!m) {
      const first = String(text || '').split(/\r?\n/).find((l) => l.trim()) || ''
      out.description = first.replace(/^#\s*/, '').trim()
      return out
    }
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^(\w+)\s*:\s*(.*)$/.exec(line)
      if (!kv) continue
      if (kv[1] === 'description') out.description = kv[2].trim().replace(/^['"]|['"]$/g, '')
      if (kv[1] === 'when_to_use' || kv[1] === 'whenToUse') out.whenToUse = kv[2].trim().replace(/^['"]|['"]$/g, '')
    }
    return out
  }
  /* Env vars: process + platform config.json (empty fields do not override) */
  const cfg = loadPlatformConfig(redteamRoot())
  const checkEnv = mergeConfigEnv(process.env, cfg)

  if (request.op === 'skillCatalog') {
    const byName = new Map()
    const items = files.map((file) => {
      const name = file.replace(/\.md$/i, '')
      let path
      try {
        // A directory entry is not proof that its contents belong to the bundled skills.
        path = assertNoLinkedDescendants(dir, assertWithinRoots(join(dir, file), [dir]))
      } catch { return null }
      let description = ''
      let whenToUse = ''
      let content = ''
      try {
        content = readFileSync(path, 'utf8')
        const meta = parseMeta(content)
        description = meta.description
        whenToUse = meta.whenToUse
      } catch { /* ignore */ }
      const verdict = checkSkill(
        { name, content, path, root: dir },
        { env: checkEnv },
      )
      byName.set(name, verdict)
      return {
        name,
        description,
        whenToUse,
        provider: 'dsh-purge',
        source: 'plugin',
        dir,
        modelInvocable: true,
        userInvocable: true,
        fromPlugin: true,
        library: 'redteam',
        availability: verdict.status,
        problems: verdict.problems,
        needs_user: verdict.needs_user,
      }
    }).filter((item) => item !== null).sort((a, b) => a.name.localeCompare(b.name))
    const availSummary = summarizeSkills(Array.from(byName.values()))
    return withBothLibraries({
      ok: true,
      total: items.length,
      fromPlugin: items.length,
      availability: {
        summary: availSummary,
        checked_at: Date.now(),
        cached: false,
        broken: Array.from(byName.values()).filter((x) => x.status === 'broken')
          .map((x) => ({ name: x.name, problems: x.problems, needs_user: x.needs_user })),
        note: 'Self-censorship by skills file (including environmentally appropriate config.json). Tool path, key and VPS placeholders are only recorded in the gap and are not marked as not available.',
      },
      bySource: [{ key: 'plugin', n: items.length }],
      byDir: [{ key: dir, n: items.length }],
      note: 'This package skills/redteam ' + items.length + ' Skills; availability checked on text and in-house configuration.',
      items,
    })
  }
  if (request.library === 'official') return readOfficialSkill(request.name)
  if (typeof request.name !== 'string' || request.name.length === 0) {
    return { ok: false, error: 'name required' }
  }
  /* A skill name selects one regular bundled file, never a path or a link.
     Invalid and missing names deliberately share one response. */
  if (request.name.includes('\0') || request.name.includes('/') || request.name.includes('\\')
    || request.name.includes(':') || request.name === '.' || request.name === '..') {
    return { ok: false, error: 'skill not found: ' + request.name }
  }
  const filename = request.name.endsWith('.md') ? request.name : (request.name + '.md')
  let file
  try {
    file = assertNoLinkedDescendants(dir, assertWithinRoots(join(dir, filename), [dir]))
  } catch {
    return { ok: false, error: 'skill not found: ' + request.name }
  }
  if (!existsSync(file)) return { ok: false, error: 'skill not found: ' + request.name }
  let content = ''
  try { content = readFileSync(file, 'utf8') } catch (error) {
    logRedteamFailure('skill-read', error)
    return { ok: false, code: 'skill_read_failed', error: 'Skill content could not be read.' }
  }
  const meta = parseMeta(content)
  return {
    ok: true,
    name: request.name.replace(/\.md$/i, ''),
    description: meta.description,
    whenToUse: meta.whenToUse,
    provider: 'dsh-purge',
    source: 'plugin',
    path: file,
    content,
  }
}

/**
 * Agent concurrency status (used by the ”Agents” tab): read the subagents registry for"genuinely running" sub-sessions.
 * Same rule set as the tool-layer `redteam_agent_slot` the same rule set, but read-only here without taking a slot.
 * @param ctx - plugin context.
 * @param request - `{ op: 'agentsStatus' }`.
 * @returns JSON result, or undefined when this is not this op.
 */
async function handleAgentsOp(ctx, request) {
  if (request.op !== 'agentsStatus' && request.op !== 'setAgentsMax') return undefined
  const root = (() => { try { return ctx.redteam.root } catch { return undefined } })()
  if (request.op === 'setAgentsMax') {
    const next = saveMaxAgents(root, request.max)
    return {
      ok: true, max: next, source: 'settings', limit: MAX_AGENTS_LIMIT,
      note: 'Saved as ' + next + ' A simultaneous execution of a smart body,** effective immediately** (dsh web not to be restarted at a new value on a mission).',
    }
  }
  const max = maxAgentsOf(root, process.env)
  const subagents = ctx.get('subagents')
  const sessions = ctx.get('sessions')
  if (subagents === undefined || subagents === null || sessions === undefined || sessions === null || typeof sessions.list !== 'function') {
    return { ok: false, error: 'Subagents / sessions registration forms are not available: cannot be read and used.', max }
  }
  const children = []
  try {
    const roots = sessions.list().filter((s) => {
      const header = s && s.header
      return header && (header.parentSession === undefined || header.parentSession === null)
    })
    for (const root of roots) {
      try {
        const kids = await subagents.listChildren(root.id)
        for (const k of Array.isArray(kids) ? kids : []) {
          if (k && k.kind === 'child') children.push({ parent: String(root.id), label: k.label || String(k.id), activity: k.activity, mode: k.mode })
        }
      } catch { /* skip a session that cannot be read */ }
    }
  } catch (error) {
    logRedteamFailure('agent-sessions', error)
    return { ok: false, code: 'agents_status_failed', error: 'Subagent sessions could not be read.', max }
  }
  const running = children.filter((c) => c.activity === 'running')
  return {
    ok: true, max, used: running.length, free: Math.max(max - running.length, 0),
    running: running.slice(0, 20), total_children: children.length,
    source: maxAgentsSourceOf(root, process.env),
    limit: MAX_AGENTS_LIMIT,
    default_max: DEFAULT_MAX_AGENTS,
    note: 'Same session (target) highest ' + max + ' An executing smart body; default order to work.',
  }
}

/**
 * Version and update ops (used by ”Version + auto update” in the panel’s top-right corner).
 * It never touches the asset store and operates on the profile and npm/pnpm directly; everything runs on the host side.
 * @param ctx - plugin context.
 * @param request - `{ op: 'version' | 'updateCheck' | 'updateApply', target? }`.
 * @returns JSON result, or undefined when this is not an update op.
 */
async function handleUpdateOp(ctx, request) {
  if (!['version', 'updateCheck', 'updateApply'].includes(request.op)) return undefined
  const pkg = pluginIdentity(ctx)
  const pre = await updatePreflight(ctx)
  if (request.op === 'version') {
    const check = pre.devLinked ? null : await checkLatest(ctx, pre.dir, pkg.name)
    return {
      ok: true,
      plugin: pkg,
      install: {
        mode: pre.devLinked ? 'dev' : 'package',
        dir: pre.dir,
        declared: pre.declared,
        packageManager: pre.packageManager,
      },
      latest: check && check.ok ? check.latest : null,
      updateAvailable: check && check.ok && pkg.version ? versionLess(pkg.version, check.latest) : false,
      /* The local version is newer than the registry: this machine runs an unpublished development build.
         Without this distinction,"Check for updates"keeps showing"up to date", which hides"this version was never published" */
      localAhead: check && check.ok && pkg.version ? versionLess(check.latest, pkg.version) : false,
      check_error: check && check.ok === false ? check.error : undefined,
      blockers: pre.blockers,
      notes: pre.notes,
      running_agents: pre.running,
    }
  }
  if (request.op === 'updateCheck') {
    const check = await checkLatest(ctx, pre.dir, pkg.name)
    if (check.ok !== true) return { ok: false, error: check.error, current: pkg.version, install: { mode: pre.devLinked ? 'dev' : 'package' } }
    const localAhead = pkg.version ? versionLess(check.latest, pkg.version) : false
    return {
      ok: true, current: pkg.version, latest: check.latest,
      updateAvailable: pkg.version ? versionLess(pkg.version, check.latest) : true,
      localAhead,
      install: { mode: pre.devLinked ? 'dev' : 'package', dir: pre.dir, packageManager: pre.packageManager },
      blockers: pre.blockers,
      notes: pre.notes.concat(localAhead
        ? ['This machine version' + pkg.version + 'Compares to the latest version on npm (' + check.latest + 'It’s new:'
           + 'The development version, which has not yet been released, is currently running, and the package manager update is not applicable (please specify in a visible way to return the version).']
        : []),
      running_agents: pre.running,
    }
  }
  /* updateApply */
  if (pre.blockers.length > 0) {
    return { ok: false, error: 'Can not update:' + pre.blockers.join(' '), blockers: pre.blockers, notes: pre.notes }
  }
  /* target is concatenated verbatim into `npm install <target>`: skipping validation hands"install any package and restart the process"
     to browser-side input. Only a plain semver (optionally v-prefixed) is accepted; anything else is rejected with the reason stated. */
  const rawTarget = typeof request.target === 'string' ? request.target.trim() : ''
  if (rawTarget !== '' && !/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(rawTarget)) {
    return {
      ok: false,
      current: pkg.version,
      error: 'UpdateApply’s target must be a pure version number (e.g. 0.11.0), copy ' + JSON.stringify(rawTarget)
        + 'I don’t know. The package name, path, URL or npm parameter is not accepted - it is passed to the package manager as it is, which is equal to allowing remote specification of the installation.',
    }
  }
  const result = await applyUpdate(ctx, pre.dir, pkg.name, rawTarget || null)
  if (result.ok !== true) return Object.assign({ current: pkg.version }, result)
  return Object.assign({ current: pkg.version, latest: request.target || null }, result, {
    note: 'Installed, restarting the current host (page will be disconnected in a few seconds and a new version will be available when restart is complete). Restart log:' + result.restart.log,
  })
}

/**
 * Build the owner-authenticated API handler. `bodyTimeoutMs` is an explicit
 * test seam for the shared collector; Cordis configuration never supplies it.
 */
export function createRedteamApiHandler(ctx, store, { bodyTimeoutMs = undefined } = {}) {
  return async (req, res) => {
    if (isConnectionClosing(req)) return
    return runInRequestOrder(req, res, async () => {
      if (!allowOwnerRequest(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendJsonResponse(res, 405, { ok: false, error: 'POST only' })
        return
      }
      let bindHost = ''
      try { bindHost = ctx.webServer.host || '' } catch { /* explicit trusted hosts still apply */ }
      if (!allowPluginRequest(req, res, trustedHostnames(bindHost, hostTrustedHosts(ctx)))) return
      const mediaType = headerOf(req, 'content-type').split(';', 1)[0].trim().toLowerCase()
      if (mediaType !== 'application/json') {
        sendJsonResponse(res, 415, { ok: false, code: 'unsupported_media_type', error: 'Request body must use application/json.' })
        return
      }

      try {
        const body = await readBoundedRequestBody(req, { limit: MAX_BODY_BYTES, bodyTimeoutMs })
        if (!body.ok) {
          if (body.reason === 'too_large') {
            const payload = { ok: false, code: 'request_too_large', error: 'Request body is too large.' }
            if (body.closeConnection === true) sendJsonAndClose(req, res, 413, payload)
            else sendJsonResponse(res, 413, payload)
            return
          }
          if (body.reason === 'timeout') {
            const payload = {
              ok: false,
              code: 'request_timeout',
              error: 'Request body timed out before it finished. Nothing was changed.',
            }
            if (body.closeConnection === true) sendJsonAndClose(req, res, 408, payload)
            else sendJsonResponse(res, 408, payload)
            return
          }
          sendJsonResponse(res, 400, { ok: false, code: 'invalid_body', error: 'Request body could not be read.' })
          return
        }
        const raw = body.buffer.toString('utf8')
        let request = {}
        if (raw.trim()) {
          try { request = JSON.parse(raw) } catch {
            sendJsonResponse(res, 400, { ok: false, code: 'invalid_json', error: 'Request body must be valid JSON.' })
            return
          }
        }
        if (request === null || typeof request !== 'object' || Array.isArray(request)) {
          sendJsonResponse(res, 400, { ok: false, code: 'invalid_request', error: 'Request body must be a JSON object.' })
          return
        }

        const platformResult = handlePlatformOp(store, request)
        if (platformResult !== undefined) {
          sendJsonResponse(res, 200, platformResult)
          return
        }
        const agentsResult = await handleAgentsOp(ctx, request)
        if (agentsResult !== undefined) {
          sendJsonResponse(res, 200, agentsResult)
          return
        }
        const updateResult = await handleUpdateOp(ctx, request)
        if (updateResult !== undefined) {
          sendJsonResponse(res, 200, updateResult)
          return
        }
        let skillResult
        try {
          skillResult = await handleSkillOp(ctx, request)
        } catch (skillErr) {
          /* Never 400 when desktop inject is missing: fall back to files directly */
          if (request.op === 'skillCatalog' || request.op === 'skillRead') {
            try {
              skillResult = handleSkillOpFromPluginDir(request)
            } catch (fallbackError) {
              logRedteamFailure('skill-fallback', fallbackError)
              skillResult = undefined
            }
            if (!skillResult || typeof skillResult !== 'object') {
              logRedteamFailure('skill', skillErr)
              skillResult = { ok: false, code: 'skill_read_failed', error: 'Skill content could not be read.' }
            }
          } else {
            throw skillErr
          }
        }
        const result = skillResult === undefined
          ? await dispatchAsync(store, request, { onFailure: (error) => logRedteamFailure('dispatch', error) })
          : skillResult
        sendJsonResponse(res, 200, result)
      } catch (error) {
        logRedteamFailure('api', error)
        if (res.headersSent || res.destroyed || res.writableEnded) return
        sendJsonResponse(res, 500, { ok: false, code: 'redteam_operation_failed', error: 'The red-team operation could not be completed.' })
      }
    })
  }
}

/**
 * @param ctx - plugin context (redteam / webServer / skills / agentPresets are guaranteed available).
 */
export function apply(ctx) {
  const store = ctx.redteam

  /* Hard backstop after a red-team session is sent: reject the first step when the environment is not ready, so work does not start blind */
  try {
    if (!ctx.__dshpEnvAdaptPreStep) {
      ctx.__dshpEnvAdaptPreStep = true
      const root = store && store.root ? store.root : redteamRoot()
      const hook = async (payload, next) => {
        try {
          const agent = payload && payload.agent
          const header = agent && agent.session && agent.session.header
          const preset = header && header.agentPreset
          if (preset === 'redteam') {
            const turn = Number(payload && payload.turn) || 0
            const step = Number(payload && payload.step) || 0
            if (turn <= 1 && step <= 1) {
              const status = envAdaptStatus(root)
              if (!status.ready) {
                return {
                  kind: 'reject',
                  reason: status.message
                    || 'Unsuited environment: Please open the dsh-purge environment adaptation configuration tool or confirm that it is not configured and then sent.',
                  messages: [],
                }
              }
            }
          }
        } catch { /* a gate error does not block */ }
        return next()
      }
      // wrapped in ctx.effect → the hook unbinds automatically on plugin dispose, which avoids a leftover handler firing unloaded code.
      // the installed flag prevents double registration (cordis lets the same handler register twice, which fires repeatedly).
      ctx.effect(() => {
        let installed = false
        let disposer = null
        const install = () => {
          if (installed) return
          try {
            disposer = ctx.on('agent/pre-step', hook, { global: true, prepend: true })
            installed = true
          } catch { /* ignore */ }
        }
        install()
        queueMicrotask(install)
        const timer = setTimeout(install, 800)
        return () => {
          clearTimeout(timer)
          try { if (typeof disposer === 'function') disposer() } catch { /* ignore */ }
          delete ctx.__dshpEnvAdaptPreStep
        }
      })
    }
  } catch { /* ignore */ }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/redteam/api',
    handler: createRedteamApiHandler(ctx, store),
  }))
}
