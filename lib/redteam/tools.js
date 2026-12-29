/**
 * RedTeam agent toolset (preset plane)
 *
 * These lines only go to `tools` Registers model-visible tools and publishes no services itself, so no isolate realm is needed;
 * They resolve the host plane’s `ctx. redteam` (a process-level instance published by dsh-redteam-store).
 *
 * Design convention:
 * · All writes go through redteam_asset_add / redteam_asset_link; agents never touch SQL directly;
 * · Every finding carries provenance (passive|active) and tool so the source label in the UI stays trustworthy;
 * · **Engagements are isolated by root session**: the binding key is the session’s root ancestor id, and subagents follow it
 * `session. header. parentSession` inherit the parent session’s engagement  -  parallel sessions never cross-write,
 * reports are no longer polluted by another engagement’s results (the global ”current engagement” pointer before v0. 9. 0 was exactly the root cause of cross-writing);
 * · Hard concurrency constraint: `redteam_agent_slot` `ctx. subagents. listChildren` ’s real running count
 * stuck"At most 3 executor agents per engagement", over that it is rejected outright, not left to prompt discipline.
 */
import { createRequire } from 'node:module'
import { existsSync, realpathSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { within } from '../path-boundary.js'
import { ROLE_TITLES, PLANNER_ROLE, ROLE_ORDER } from './store-core.js'
/* Skill availability is decided in exactly one implementation: the panel’s ”Skills” tab shares it with here (see that file’s header comment) */
import { bundledSkillSummaries, checkSkill, summarizeSkills, expandSkillPath, redteamSummariesForCheck } from './skill-availability.js'
import {
  loadPlatformConfig,
  mergeConfigEnv,
  platformSummary,
  toolkitDirOf,
} from './platform-config.js'
import { maxAgentsOf, DEFAULT_MAX_AGENTS, MAX_AGENTS_LIMIT } from './settings.js'
import { EvidenceLedger, UnknownRegistry } from './evidence-ledger.mjs'
import { registerOffenseTools } from './offense-kit/index.js'

/**
 * link: the source package is not inside the profile node_modules tree, so import statically `@deepseek-ai/dsh-tools`
 * would fail to parse → the preset row’s fiber is undefined (never started) → the whole ”Red Team mode” is filtered out of the dropdown.
 * Here createRequire runs from the live dsh / profile path.
 */
function addCandidate(list, pkg) {
  if (!pkg) return
  const norm = String(pkg).replace(/\\/g, '/')
  if (!list.includes(norm)) list.push(norm)
}

// Electron supplies the running entry. argv[2] is caller data and is never a module root.
function desktopDefineTool(entry) {
  const root = realpathSync(resolve(dirname(entry), '..', '..'))
  const pkg = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  if (!within(root, realpathSync(entry)) || !within(root, realpathSync(pkg)) ||
      JSON.parse(readFileSync(pkg, 'utf8')).name !== '@deepseek-ai/dsh') {
    throw Error('invalid desktop host')
  }
  const hostRequire = createRequire(pkg)
  const resolved = realpathSync(hostRequire.resolve('@deepseek-ai/dsh-tools'))
  const modules = join(root, 'node_modules')
  if (!within(modules, resolved)) throw Error('framework resolved outside desktop host')
  const mod = hostRequire(resolved)
  const fn = mod?.defineTool ?? mod?.default?.defineTool
  if (typeof fn !== 'function') throw Error('desktop framework does not export defineTool')
  return fn
}

function considerBin(list, bin) {
  if (!bin) return
  let text = String(bin).replace(/\\/g, '/')
  try { text = realpathSync(bin).replace(/\\/g, '/') } catch { /* fall back to the original path when parsing fails */ }
  const needle = '/node_modules/@deepseek-ai/dsh/'
  const at = text.lastIndexOf(needle)
  if (at >= 0) addCandidate(list, text.slice(0, at + needle.length - 1) + '/package.json')
  const nm = text.lastIndexOf('/node_modules/')
  if (nm >= 0) addCandidate(list, join(text.slice(0, nm), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const dir = dirname(text)
  // A user-owned copy keeps the official layout but is no longer nested under
  // node_modules/@deepseek-ai/dsh. Resolve from its verified package/bin pair.
  const ownPackage = join(dir, '..', 'package.json')
  try {
    const pkg = JSON.parse(readFileSync(ownPackage, 'utf8'))
    const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh
    if (pkg.name === '@deepseek-ai/dsh' && typeof entry === 'string'
      && realpathSync(resolve(dirname(ownPackage), entry)).replace(/\\/g, '/') === text) addCandidate(list, ownPackage)
  } catch { /* other launcher layouts below */ }
  /* npm global argv is often .../bin/dsh; the real package sits next door in lib/node_modules. */
  addCandidate(list, join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addCandidate(list, join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
}

function loadDefineTool() {
  const entry = process.argv[1]
  if (entry && /[/\\]out[/\\]main[/\\]host\.js$/i.test(entry)) {
    try { return desktopDefineTool(entry) }
    catch (cause) { throw new Error('dsh-purge/redteam/tools: cannot resolve @deepseek-ai/dsh-tools from host', { cause }) }
  }
  const candidates = []
  try { considerBin(candidates, process.argv[1]) } catch { /* ignore */ }
  try { considerBin(candidates, process.env.PURGE_DSH_CLI) } catch { /* ignore */ }
  const homes = [process.env.DSH_HOME, join(homedir(), '.dsh')].filter(Boolean)
  for (const home of homes) {
    addCandidate(candidates, join(home, 'package.json'))
    for (const profile of ['web', 'desktop', 'default']) {
      addCandidate(candidates, join(home, 'profiles', profile, 'package.json'))
      addCandidate(candidates, join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  addCandidate(candidates, join(process.cwd(), 'package.json'))
  addCandidate(candidates, join('D:', 'DeepSeek Harness', 'npm-global', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  for (const pkg of candidates) {
    try {
      if (!pkg || !existsSync(pkg)) continue
      const mod = createRequire(pkg)('@deepseek-ai/dsh-tools')
      const fn = mod && (mod.defineTool || (mod.default && mod.default.defineTool))
      if (typeof fn === 'function') return fn
    } catch { /* try next */ }
  }
  throw new Error('dsh-purge/redteam/tools: cannot resolve @deepseek-ai/dsh-tools from host')
}

const defineTool = loadDefineTool()

/** Cordis plugin name. */
export const name = 'dsh-purge-redteam-tools'

/** Hard dependency on the tool registry;`redteam` published by the store in the host plane, soft-fetched inside preset domains. */
export const inject = ['tools']

/** Root session id → engagementId binding (stable within a session; rebound by the agent after a process restart). */
const bindings = new Map()

/** Concurrency gate: root session id → Map(subagent key → reservation timestamp). Auto-released when a subagent ends. */
const reservations = new Map()

/** FIFO cap: long sessions accumulate dead session ids, so bound the growth. The oldest entry is evicted (FIFO, approximating LRU). */
const BINDINGS_CAP = 500
const RESERVATIONS_CAP = 500
function capMap(m, cap) {
  const origSet = m.set.bind(m)
  m.set = (k, v) => {
    if (!m.has(k) && m.size >= cap) {
      const first = m.keys().next().value
      if (first !== undefined) m.delete(first)
    }
    return origSet(k, v)
  }
}
capMap(bindings, BINDINGS_CAP)
capMap(reservations, RESERVATIONS_CAP)

/** Concurrency cap: read per call from settings.json → REDTEAM_MAX_AGENTS → default 3. */
function maxAgentsNow(ctx) {
  const root = (() => { try { return ctx.redteam.root } catch { return undefined } })()
  return maxAgentsOf(root, process.env)
}

/** Session resolution result for one call. */
function sessionInfoOf(exec) {
  const agent = exec && exec.agent
  const session = agent && agent.session
  if (session === undefined || session === null) return {}
  const id = session.id === undefined ? undefined : String(session.id)
  let parentId
  try {
    const header = session.header
    parentId = header && header.parentSession !== undefined && header.parentSession !== null
      ? String(header.parentSession)
      : undefined
  } catch { parentId = undefined }
  return { id: id, parentId: parentId, session: session }
}

/** Session id (compatibility with old call sites). */
function sessionOf(exec) {
  return sessionInfoOf(exec).id
}

/**
 * resolve"root session": the id of the topmost session, found by walking parentSession up.
 * Subagents dispatched by the main session therefore share one binding key, while **different main sessions are naturally isolated**.
 * Also return the session ids along the way so the binding can be cached on child sessions.
 */
function resolveRootSession(session) {
  const chain = []
  let cur = session
  let guard = 0
  while (cur !== undefined && cur !== null && guard < 64) {
    const info = sessionInfoOf({ agent: { session: cur } })
    if (info.id === undefined) break
    chain.push(info.id)
    if (info.parentId === undefined || info.parentId === '') break
    let parent
    try {
      const store = cur.store
      parent = store && typeof store.get === 'function' ? store.get(info.parentId) : undefined
    } catch { parent = undefined }
    if (parent === undefined || parent === null) {
      /* The parent session is not in memory (collected / cold start): the parent id itself is the stable root key */
      return { rootId: info.parentId, chain: chain.concat([info.parentId]) }
    }
    cur = parent
    guard += 1
  }
  return { rootId: chain.length > 0 ? chain[chain.length - 1] : undefined, chain: chain }
}

/** Binding key + session chain. */
function bindingKeyOf(exec) {
  const info = sessionInfoOf(exec)
  if (info.id === undefined) return { rootId: undefined, sessionId: undefined, chain: [] }
  const resolved = resolveRootSession(info.session)
  const rootId = resolved.rootId === undefined ? info.id : resolved.rootId
  return { rootId, sessionId: info.id, chain: resolved.chain }
}

/**
 * Resolve which engagement this call should act on (session-isolated version).
 *
 * Order: ① explicitly passed → ② binding on this session/parent chain → ③ the global ”current engagement” pointer
 * (only when no other session holds it; if taken it errors and asks for an explicit binding  -  **never write across sessions silently**).
 *
 * throw rather than"pick any"is deliberate: picking the wrong engagement when sessions run in parallel means writing organization A’s results into
 * organization B’s database, and B’s data showing up in organization A’s report (exactly why multi-session isolation is needed).
 */
function resolveEngagement(store, exec, explicit) {
  if (typeof explicit === 'string' && explicit.length > 0) return explicit
  const { rootId, sessionId, chain } = bindingKeyOf(exec)
  const keys = Array.from(new Set([rootId, sessionId, ...chain].filter(Boolean)))
  for (const key of keys) {
    const bound = bindings.get(key)
    if (typeof bound === 'string' && bound.length > 0) return bound
  }
  if (typeof store.activeEngagementId === 'function') {
    const active = store.activeEngagementId()
    if (active !== undefined) {
      const holder = Array.from(bindings.entries()).find(([k, v]) => v === active && !keys.includes(k))
      if (holder !== undefined) {
        throw new Error(
          'This session is not bound to an engagement yet, while the global ”current engagement”' + active + ' Already occupied by another session;'
          + 'To avoid several sessions cross-writing the same engagement database, bind explicitly: redteam_engagement_open (create/open)'
          + ' Or redteam session bind.',
        )
      }
      for (const key of keys) bindings.set(key, active)
      return active
    }
  }
  const list = store.listEngagements()
  if (list.length === 1) {
    for (const key of keys) bindings.set(key, list[0].id)
    return list[0].id
  }
  throw new Error('No engagement bound yet: call redteam_engagement_open with the engagement organization name first')
}

/** The current session’s bindings (used by redteam_session_info and the panel). */
function bindingViewOf(exec) {
  const info = sessionInfoOf(exec)
  const { rootId, chain } = bindingKeyOf(exec)
  return {
    session_id: info.id ?? null,
    parent_session: info.parentId ?? null,
    root_session: rootId ?? null,
    session_chain: chain,
    is_subagent: info.parentId !== undefined,
    bound_engagement: rootId !== undefined ? (bindings.get(rootId) ?? null) : null,
  }
}

/** Comma/whitespace-separated list → deduplicated array. */
function splitList(value) {
  return String(value || '').split(/[,\uFF0C\s]+/).map((x) => x.trim()).filter(Boolean)
}

/** Compress one asset row into a compact model-readable structure (keeps the whole raw database out of context). */
function compactAsset(a) {
  return {
    id: a.id,
    ip: a.ip,
    segment: a.segment_cidr,
    state: a.state,
    name: a.primary_name,
    names: a.names.map((n) => n.name),
    ports: a.ports.filter((p) => p.state === 'open')
      .map((p) => p.port + '/' + p.proto + (p.service ? ' ' + [p.service, p.product, p.version].filter(Boolean).join(' ') : '') + ' [' + p.provenance + ']'),
    fingerprints: a.fingerprints.map((f) => [f.category, f.vendor, f.product, f.version].filter(Boolean).join(' ') + ' [' + f.provenance + ']'),
    passive: a.passive,
    active: a.active,
    /* Discovery time: when this asset first entered the database (the panel and reports sort timelines by it) */
    discovered_at: a.discovered_at,
    first_seen: a.first_seen,
    last_seen: a.last_seen,
    test_status: a.test_status,
    priority: a.priority,
  }
}

const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

/** Valid-value documentation for role codes (goes into tool descriptions so the model need not guess). */
const ROLE_HINT = 'Role code: ' + ROLE_ORDER.map((r) => '`' + r + '´(()' + ROLE_TITLES[r] + ')').join(', ')

function bindKeysOf(exec) {
  const { rootId, sessionId, chain } = bindingKeyOf(exec)
  return Array.from(new Set([rootId, sessionId, ...chain].filter(Boolean)))
}

/** Live concurrency occupancy: read the subagents registry for"actually running"’s direct child session count. */
async function liveRunningChildren(ctx, rootSessionId) {
  const subagents = ctx.get('subagents')
  if (subagents === undefined || subagents === null || typeof subagents.listChildren !== 'function') {
    return { available: false, running: 0, error: 'subagents registry unavailable (cannot verify the real concurrency, so counting reservations only)' }
  }
  try {
    const entries = await subagents.listChildren(rootSessionId)
    const rows = Array.isArray(entries) ? entries : []
    const running = rows.filter((e) => e && e.kind === 'child' && e.activity === 'running')
    return {
      available: true,
      running: running.length,
      running_labels: running.map((e) => e.label || e.id).slice(0, 20),
      total_children: rows.filter((e) => e && e.kind === 'child').length,
    }
  } catch (error) {
    return { available: false, running: 0, error: 'Failed to list child sessions: ' + (error && error.message ? error.message : String(error)) }
  }
}

/** Reservations (the part not covered by the subagents registry, e.g. acquired but not started yet). */
function reservationList(rootId) {
  const map = reservations.get(rootId)
  if (map === undefined) return []
  return Array.from(map, ([key, at]) => ({ key, at }))
}

function addReservation(rootId, key) {
  if (!reservations.has(rootId)) reservations.set(rootId, new Map())
  reservations.get(rootId).set(key, Date.now())
}

function dropReservation(rootId, key) {
  const map = reservations.get(rootId)
  if (map === undefined) return false
  if (key === undefined) {
    /* Without a key only the earliest reservation is released (matching the tool description)  -  clearing the whole table would drop other in-flight reservations and oversell slots */
    let oldestKey = null
    let oldestAt = Infinity
    for (const [k, at] of map) {
      if (at < oldestAt) { oldestAt = at; oldestKey = k }
    }
    return oldestKey !== null ? map.delete(oldestKey) : false
  }
  return map.delete(key)
}

/**
 * Agent role that produced this record: an explicitly passed value wins, otherwise it is booked to the main session.
 * This value is written to the database’s `agent`  column; in reports"who did this step"depends on it.
 */
function agentOf(args) {
  const raw = typeof args.agent === 'string' ? args.agent.trim() : ''
  return raw !== '' ? raw : PLANNER_ROLE
}

/** Shared agent parameter for write tools (the role code allowlist hint goes into description). */
const AGENT_PARAM = {
  type: 'string',
  description: 'The character of the output record... ' + ROLE_HINT
    + 'I don’t know. The report will be marked ”Who made this step” and will not be entered in the main session.',
}

/**
 * Normalize exceptions thrown by the store layer into a structured failure result.
 *
 * Why it is needed: the same error class (object not found / invalid parameter) previously came in two shapes  - 
 * Some tools `return { ok:false, error }`, others throw outright. Given the former the model can change parameters and retry,
 * hitting the latter often makes the call give up outright, with unpredictable behavior. Unify on the former and **never swallow the original information**.
 * @param tool - the return value of defineTool.
 * @returns the same tool definition wrapped in a try/catch.
 */
function withStructuredErrors(tool) {
  const inner = tool.execute
  if (typeof inner !== 'function') return tool
  return Object.assign({}, tool, {
    async execute(args, exec) {
      try {
        return await inner(args, exec)
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        /* Parameter errors (invalid value/missing required) and"object not found"are reported separately so the model can decide whether to retry or give up */
        const kind = /illegal|invalid|required|not found|does not exist/i.test(message) ? 'bad_input' : 'failed'
        return JSON.stringify({
          ok: false,
          error: message,
          error_kind: kind,
          hint: kind === 'bad_input'
            ? 'This is a parameter or object-identifier problem: check the parameter names and values (use the matching *_list / *_query tools to see the real ids), fix it, then retry.'
            : 'Tool execution failed; see the error field for the raw error. Do not silently skip it  -  tell the user or commander what blocked you first.',
        }, null, 2)
      }
    },
  })
}

export function apply(ctx) {
  // Offensive security toolkit: unrestricted scanning, DPI/packet forging,
  // editable payloads, Nmap/Metasploit integrations, and stealth controls.
  registerOffenseTools(ctx, defineTool, text)

  let store
  try {
    store = ctx.redteam
  } catch {
    store = undefined
  }
  if (!store) {
    try { store = ctx.get('redteam') } catch { store = undefined }
  }
  if (!store) {
    ctx.logger?.warn?.('redteam-tools: host ctx.redteam unavailable  -  tools will report store_missing')
    store = {
      openEngagement: () => { throw new Error('redteam store unavailable') },
      listEngagements: () => [],
      stats: () => ({}),
    }
  }

  /* ── Auto-release the concurrency slot when a subagent ends (not relying on the model remembering to call release) ──────────── */
  /* Wrap in ctx.effect → it unbinds at subagent/end on plugin dispose; otherwise the handler leaks and hot reload doubles it. */
  ctx.effect(() => {
    let disposer = null
    try {
      disposer = ctx.on('subagent/end', (info, parent) => {
        const parentSession = parent && parent.session
        const { rootId } = bindingKeyOf({ agent: { session: parentSession } })
        const childId = info && info.id !== undefined ? String(info.id) : undefined
        if (rootId === undefined) return
        if (childId !== undefined && dropReservation(rootId, childId)) return
        /* Registry keys may differ from runId: fall back to clearing the earliest reservation by time */
        const map = reservations.get(rootId)
        if (map === undefined || map.size === 0) return
        let oldestKey
        let oldestAt = Number.POSITIVE_INFINITY
        for (const [key, at] of map) { if (at < oldestAt) { oldestAt = at; oldestKey = key } }
        if (oldestKey !== undefined) map.delete(oldestKey)
      })
    } catch { /* when the event is unavailable only auto-release is affected; manual release still works */ }
    return () => { try { if (typeof disposer === 'function') disposer() } catch { /* ignore */ } }
  })

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_engagement_open',
    description: 'Open or create an exercise engagement (by organization name) and bind the **current session** to it (subagents inherit it automatically). All later asset tools act on it by default. If the engagement already exists, its asset inventory is reused. This writes only this session’s binding and never changes the engagement other sessions are using.',
    parameters: {
      target: { type: 'string', required: true, description: 'Engagement organization name, e.g. ”Example Technology Co., Ltd.”' },
      scope: {
        type: 'array',
        description: 'Authorized CIDR list (optional: skip asking when the user gave none and proceed over the publicly visible asset surface)',
        items: { type: 'string' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      /* bindCurrent: false  -  leaves the global ”current engagement” pointer alone: with parallel sessions that pointer is the root cause of cross-writing */
      const engagement = store.openEngagement(args.target, args.scope, { bindCurrent: false })
      const keys = bindKeysOf(exec)
      for (const key of keys) bindings.set(key, engagement.id)
      const view = bindingViewOf(exec)
      return JSON.stringify({
        ok: true,
        engagement,
        stats: store.stats(engagement.id),
        session: view,
        note: 'Bound to this session (session isolation: other sessions’ bindings are unaffected); subagents inherit this engagement.'
          + (view.is_subagent ? ' Note: This session is a sub-intellectual body, which usually does not need to open, and simply inherits the parent session target.' : ''),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_session_bind',
    description: 'Bind an **existing** engagement to the current session (use it when sessions run in parallel: each binds its own engagement, with no cross-writing). Accepts an engagement id or organization name; omitted, it lists bindable engagements.',
    parameters: {
      engagement: { type: 'string', description: 'Engagement id or organization name; omitted only lists candidates' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const list = store.listEngagements()
      const wanted = typeof args.engagement === 'string' ? args.engagement.trim() : ''
      if (wanted === '') {
        return JSON.stringify({
          ok: false,
          candidates: list.map((e) => ({ id: e.id, name: e.name, created_at: e.created_at, stats: e.stats })),
          note: 'Pass engagement (engagement id or organization name) to complete the binding.',
        }, null, 2)
      }
      const hit = list.find((e) => e.id === wanted)
        || list.find((e) => String(e.name) === wanted)
        || list.find((e) => String(e.name).includes(wanted))
      if (hit === undefined) {
        return JSON.stringify({ ok: false, error: 'Engagement not found: ' + wanted, candidates: list.map((e) => e.id) }, null, 2)
      }
      const keys = bindKeysOf(exec)
      for (const key of keys) bindings.set(key, hit.id)
      return JSON.stringify({
        ok: true, engagement: { id: hit.id, name: hit.name },
        session: bindingViewOf(exec),
        note: 'This session is bound to ”' + hit.name + '”; every later tool and report acts only on it.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_session_info',
    description: 'Check **which engagement the current session is bound to** (session id, parent session, root session, binding chain). When several sessions work at once, run it first to confirm you are not wired to someone else’s engagement.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(_args, exec) {
      const view = bindingViewOf(exec)
      const changed = view.bound_engagement !== null ? store.stats(view.bound_engagement) : null
      return JSON.stringify({
        ok: true, session: view, stats: changed,
        bindings_now: Array.from(bindings, ([k, v]) => ({ session: k, engagement: v })),
        note: 'Bindings are process-local: after a dsh restart each session must be rebound once (redteam_engagement_open / redteam_session_bind).',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_preflight',
    description: 'Platform skills and resources self-censorship [must run once before starting work]: Check each of the necessary environmental variables of the Red Corps skills (e.g. FOFA KEY, FOFA mapping), in-house tools and binary (suo5 / fscan / gogo /frp / ice scorpion / Godzilla / nmap / nuclei...), external infrastructure (VPS used by Shell to rebound). returns the avilable/broken list with each broken skill ”what’s missing and how” **Key / VPS is missing directly to the user, or instead of pretending to run. **',
    parameters: {
      include: { type: 'string', description: 'Only check these skills (comma-separated); omitted checks every red-team skill' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      let skills
      try { skills = typeof ctx.get === 'function' ? ctx.get('skills') : null } catch { skills = null }
      const plat = platformSummary()
      const cfg = loadPlatformConfig()
      /* Real sources of environment variables: process env + $DSH_HOME/.env + platform config.json env */
      const envFile = expandSkillPath('$DSH_HOME/.env')
      const effectiveEnv = mergeConfigEnv({ ...process.env }, cfg)
      let envFileKeys = []
      try {
        if (existsSync(envFile)) {
          const { readFileSync } = await import('node:fs')
          for (const line of readFileSync(envFile, 'utf8').split('\n')) {
            /* Accept the usual shell spelling:`export KEY=value`; unquoted inline comments (`KEY=v # comment`) stripped */
            const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
            if (m === null) continue
            const key = m[1]
            let raw = m[2].trim()
            if (!/^["']/.test(raw)) raw = raw.replace(/\s+#.*$/, '')
            const value = raw.replace(/^["']|["']$/g, '').trim()
            if (value === '') continue
            envFileKeys.push(key)
            if (effectiveEnv[key] === undefined || effectiveEnv[key] === '') effectiveEnv[key] = value
          }
        }
      } catch { /* failing to read .env does not affect the main flow */ }

      const toolkit = toolkitDirOf(cfg)
      let toolkitEntries = []
      try {
        if (existsSync(toolkit)) {
          const { readdirSync } = await import('node:fs')
          toolkitEntries = readdirSync(toolkit).slice(0, 60)
        }
      } catch { /* ignore */ }

      const redteamDir = expandSkillPath('$DSH_HOME/redteam')
      const markerFile = redteamDir + '/.setup-complete'
      const setupScript = redteamDir + '/setup.sh'
      const hasMarker = existsSync(markerFile)
      const hasSetupScript = existsSync(setupScript)
      const toolkitHint = 'This plugin does not download or install tools for users. Windows and no setup.sh, go to the ”environmentally appropriate” fill path, FOFA KEY and VPS; already available ´$DSH_HOME/redteam/setup.sh´ , by the user ´--check´, do not run by a smart body ´--yes´ Go download binary.'
      let fofaKey = effectiveEnv.FOFA_KEY || ''
      const vpsKey = effectiveEnv.REDTEAM_VPS_KEY || (toolkit + (plat.runtime.windows ? '\\vps\\id_rsa' : '/vps/id_rsa'))
      const vpsHost = effectiveEnv.REDTEAM_VPS_HOST || ''
      const hasVps = existsSync(vpsKey)
      const missing = []
      if (fofaKey === '') missing.push('FOFA_KEY (asset mapping: fill it on the ”Environment” page, or put it in $DSH_HOME/.env)')
      if (!hasVps) {
        missing.push(plat.runtime.windows
          ? 'VPS private key (fill the REDTEAM_VPS_KEY path and REDTEAM_VPS_HOST on the ”Environment” page; Windows does not depend on setup.sh)'
          : 'VPS Login - Private Key To ' + vpsKey + ', and set REDTEAM_VPS_HOST (see the redteam-setup skill, or the console’s ”Environment” page)')
      }
      const fofaShown = fofaKey.length > 8 ? fofaKey.slice(0, 4) + '...' + fofaKey.slice(-4) : '(configured)'
      const runtimeHint = plat.runtime.windows
        ? 'Current is **Windows Fit**: Please configure the tool path/search directory and FOFA/VPS on the ”Environmental Fit” page on the stage; do not assume that Kali/´bash setup.sh´ exists. It is still proposed to use a dedicated exercise machine and not to leave private keys and scanners on the daily office.'
        : 'In this mode we recommend running inside a **Kali VM dedicated to exercises**, not on a daily office machine/host'
          + '(the VPS private key and WebShell payloads live on this machine, and scan traffic also leaves from your usual egress IP; discard the VM when the exercise ends).'

      let checked = []
      let allBroken = []
      let allAvailable = []
      let broken = []
      let available = []
      let only = splitList(args.include)
      let unknownIncludes = []

      const bundledSkills = bundledSkillSummaries()
      const skillsMissing = skills === undefined || skills === null || typeof skills.list !== 'function'
      if (skillsMissing && bundledSkills.length === 0) {
        /* The desktop build often has no skills inject: still return the platform tool probe so the whole preflight is not wasted */
        const toolMissing = (plat.tools.items || []).filter((t) => !t.path).map((t) => t.id)
        if (toolMissing.length) {
          missing.push('Unresolved tools (fill paths or add search directories on the ”Environment” page):' + toolMissing.slice(0, 12).join(', '))
        }
        const onboarding = {
          complete: hasMarker && missing.length === 0,
          runtime_hint: runtimeHint,
          first_run: !hasMarker,
          marker: { path: markerFile, exists: hasMarker },
          setup_script: { path: setupScript, exists: hasSetupScript },
          toolkit_hint: toolkitHint,
          configured: {
            fofa_key: fofaKey === '' ? 'missing' : 'configured(' + fofaShown + ')',
            vps_key: hasVps ? 'configured(' + vpsKey + ')' : 'missing',
            vps_host: vpsHost,
            env_file: { path: envFile, exists: existsSync(envFile), keys: envFileKeys },
            platform_config: { path: cfg.path, exists: !!cfg.exists },
          },
          missing,
        }
        return JSON.stringify({
          ok: missing.length === 0 && toolMissing.length === 0,
          onboarding,
          platform: plat,
          toolkit: { dir: toolkit, exists: existsSync(toolkit), entries: toolkitEntries, hint: toolkitHint },
          skills_root_hint: 'Host skills service unavailable: the skill body check was skipped and only the platform tool probe is returned. Configure paths on the ”Environment” page.',
          next: plat.runtime.windows
            ? 'Open the console’s ”Environment” page: ① fill binDirs (your tools folder) or each tools path ② fill FOFA_KEY / VPS ③ save and re-run preflight. Never download tools on the user’s behalf.'
            : (hasSetupScript
              ? 'bash ”$DSH HOME/redteam/setup.sh” --check, or ”environmentally appropriate” hand-filled path. Do not download a tool by a smart body.'
              : 'There is no setup.sh on this machine, which is normal. Fill paths by hand on the console’s ”Environment” page, or configure item by item following the redteam-setup skill.'),
        }, null, 2)
      }

      let summaries = []
      let fromBundle = skillsMissing
      let scoped = false
      if (fromBundle) {
        summaries = bundledSkills
      } else {
        try {
          let scope = null
          try {
            const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : null
            if (presets && typeof presets.standingKeyFor === 'function') {
              scope = await presets.standingKeyFor('redteam')
            }
          } catch { scope = null }
          scoped = scope != null
          const listed = scoped ? await skills.list({ scope }) : await skills.list()
          summaries = redteamSummariesForCheck(listed, bundledSkills, scoped)
          fromBundle = summaries.every((item) => item && item.library === 'redteam' && item.content)
        } catch (error) {
          if (bundledSkills.length === 0) {
            return JSON.stringify({ ok: false, error: 'Failed to read the skills directory: ' + (error && error.message ? error.message : String(error)), platform: plat }, null, 2)
          }
          summaries = bundledSkills
          fromBundle = true
        }
      }
      summaries = redteamSummariesForCheck(summaries, bundledSkills, scoped)
      const wanted = summaries.filter((s) => only.length === 0 || only.includes(s.name))
      /* With include, only check the named skills: otherwise unrelated broken entries drag ok to false and the model wrongly assumes the target skill is broken */
      const toCheck = only.length > 0 ? wanted : summaries
      unknownIncludes = only.filter((n) => !summaries.some((s) => s.name === n))
      const rootsWith = new Map()
      for (const x of summaries) {
        const dir = x.resourceBase && x.resourceBase.kind === 'directory' ? x.resourceBase.path : null
        if (dir === null) continue
        if (!rootsWith.has(x.name)) rootsWith.set(x.name, [])
        if (!rootsWith.get(x.name).includes(dir)) rootsWith.get(x.name).push(dir)
      }
      for (const summary of toCheck) {
        let def
        if (!fromBundle && skills && typeof skills.get === 'function') {
          try { def = await skills.get(summary.name) } catch { def = undefined }
        }
        const path = def && typeof def.path === 'string'
          ? def.path
          : (typeof summary.path === 'string'
            ? summary.path
            : (summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null))
        const root = summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null
        const content = def && typeof def.content === 'string' && def.content.trim() !== ''
          ? def.content
          : summary.content
        const verdict = checkSkill({ name: summary.name, content, path, root },
          { env: effectiveEnv, sameNameIn: rootsWith.get(summary.name) || [] })
        checked.push(Object.assign({}, verdict, {
          title: summary.description,
          path,
          when_to_use: summary.whenToUse || '',
          needs_user: verdict.needs_user.map((n) => (n.startsWith('environment variables')
            ? n + (plat.runtime.windows ? ' (can be filled on the ”Environment” page)' : ' (export it and restart dsh web after obtaining it)')
            : n === 'VPS address' || n === 'VPS hostname'
              ? 'Shell / Load Delivery ' + n + ' (still a placeholder in the skill)'
              : n)),
        }))
      }
      allBroken = checked.filter((s) => s.status === 'broken')
      allAvailable = checked.filter((s) => s.status === 'available')
      const shown = (x) => only.length === 0 || only.includes(x.name)
      broken = allBroken.filter(shown)
      available = allAvailable.filter(shown)
      const toolMissing = (plat.tools.items || []).filter((t) => !t.path)
      if (toolMissing.length) {
        missing.push('Unresolved local tools (fill paths on ”Environment”):' + toolMissing.slice(0, 10).map((t) => t.id).join(', '))
      }
      const needsUser = Array.from(new Set(broken.flatMap((s) => s.needs_user)))
      const onboarding = {
        complete: hasMarker && missing.length === 0 && allBroken.length === 0,
        runtime_hint: runtimeHint,
        first_run: !hasMarker,
        marker: { path: markerFile, exists: hasMarker },
        setup_script: { path: setupScript, exists: hasSetupScript },
        toolkit_hint: toolkitHint,
        configured: {
          fofa_key: fofaKey === '' ? 'missing' : 'configured(' + fofaShown + ')',
          vps_key: hasVps ? 'configured(' + vpsKey + ')' : 'missing',
          vps_host: vpsHost,
          env_file: { path: envFile, exists: existsSync(envFile), keys: envFileKeys },
          platform_config: { path: cfg.path, exists: !!cfg.exists },
        },
        missing,
      }
      let next
      if (plat.runtime.windows && (!hasMarker || missing.length > 0 || allBroken.length > 0)) {
        next = 'Windows: open the console’s ”Environment” page to configure toolkit/binDirs/tools paths and FOFA/VPS, save, then re-run redteam_preflight; when skill text lacks a path, prefer the already-resolved absolute tool path.'
      } else if (!hasMarker && !hasSetupScript) {
        next = 'First use and no script installed on this machine ' + setupScript + ' (this is normal, not a failure).'
          + toolkitHint + ' Lists onboarding. missing as one-time to the user; failure to complete indicates downgrade: no FOFA with crt.sh / passive DNS, no VPS to do no landing.'
      } else if (!hasMarker) {
        next = '** First use**: ´bash for users ' + setupScript + ' -Check ’ , or ”environmentally fit” on the stage. Don’t run by smarts -- yes to download tools.'
      } else if (missing.length > 0) {
        next = 'has gaps: list onboarding.missing to the user in one go. On Windows or without setup.sh go through ”Environment”; even when a script exists, let the user run it themselves and never download tools for them.'
      } else if (allBroken.length > 0) {
        next = 'List the needs_user items from broken to the user in one go; if they cannot be completed, state the fallback plan.'
      } else {
        next = 'everything is available  -  you can start.'
      }

      const summary = summarizeSkills(checked)
      return JSON.stringify({
        /* include mode: ok reflects only the health check of the named skills; missing mapping key/VPS etc. is unrelated and demoted to advisory, without dragging ok down */
        ok: allBroken.length === 0 && (only.length > 0 || missing.length === 0),
        include: only.length > 0 ? { requested: only, unknown: unknownIncludes, note: 'ok only covers the named skills; onboarding.missing is global reference and does not affect this call’s ok' } : undefined,
        all_checked: { registry_total: summaries.length, checked: checked.length, broken: allBroken.length, available: allAvailable.length },
        onboarding,
        platform: plat,
        summary,
        checked: checked.length,
        available: available.map((s) => s.name),
        broken: broken.map((s) => ({ name: s.name, problems: s.problems, needs_user: s.needs_user,
          fixes: (s.issues || []).map((i) => i && i.fix).filter(Boolean),
          fix_note: 'The user performs the fix steps (or does it via the ”Environment” page); never download/install tools yourself.' })),
        unknown: checked.filter((s) => s.status === 'unknown').map((s) => s.name),
        toolkit: { dir: toolkit, exists: existsSync(toolkit), entries: toolkitEntries, hint: toolkitHint },
        skills_root_hint: 'Only red-team skills are checked here. Official skills live in $DSH_HOME/skills and are not judged unavailable by red-team tool paths.',
        next,
        needs_user_flat: needsUser,
        wanted_count: wanted.length,
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_agent_slot',
    description: '[Use before and after dispatching from the main session] Concurrency gate for executor agents: **at most 3** run at once per engagement (configurable via REDTEAM_MAX_AGENTS). action=status shows the remaining slots and who is running; action=acquire takes one slot (it is rejected outright when full  -  **do not retry and force it**); action=release frees a slot (the server also auto-releases when a subagent ends).',
    parameters: {
      action: { type: 'string', required: true, enum: ['status', 'acquire', 'release'], description: 'status inspect / acquire take / release free' },
      label: { type: 'string', description: 'Task label at acquire, e.g. ”recon: apex domain and C blocks”' },
      key: { type: 'string', description: 'Key to release (omitted, the earliest reservation is released)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const { rootId, sessionId } = bindingKeyOf(exec)
      const owner = rootId ?? sessionId
      if (owner === undefined) {
        return JSON.stringify({ ok: false, error: 'Cannot resolve the session id: concurrency cannot be counted (make sure the tool call carries the agent context).' }, null, 2)
      }
      const live = await liveRunningChildren(ctx, owner)
      const reserved = reservationList(owner)
      /* Running child sessions in the registry already include the ones actually running; reservations are"just reserved and not yet in the registry"part, 
         take the larger of the two so nothing is double-counted and nothing is missed */
      const used = Math.max(live.running, reserved.length)
      const cap = maxAgentsNow(ctx)
      const free = Math.max(cap - used, 0)
      const base = {
        ok: true, max: cap, used, free,
        running_from_registry: live.running,
        running_labels: live.running_labels ?? [],
        reservations: reserved,
        registry_available: live.available,
        registry_note: live.available ? undefined : live.error,
      }
      if (args.action === 'status') {
        return JSON.stringify(Object.assign(base, {
          hint: free === 0
            ? 'All slots taken: dispatch after an existing agent reports back (one at a time, in order, is the steadiest pace).'
            : 'And... ' + free + ' Number of places. Default of a faction; only work that is truly independent of each other can go hand in hand.',
        }), null, 2)
      }
      if (args.action === 'acquire') {
        if (free <= 0) {
          return JSON.stringify(Object.assign(base, {
            ok: false,
            error: 'Consumed (maximum) ' + cap + ' N: Can’t send new smarts now. Wait for the return of the current running smarts, or the fallout is over.',
          }), null, 2)
        }
        const key = (typeof args.label === 'string' && args.label.trim() !== '' ? args.label.trim() : 'slot') + '#' + Date.now()
        addReservation(owner, key)
        return JSON.stringify(Object.assign(base, { slot: key, used: used + 1, free: Math.max(cap - used - 1, 0) }, {
          hint: 'Reserved (' + key + '). **Remember after dispatching**: a subagent’s slot is released automatically when it ends; if dispatching failed (e.g. the tool errored), manually redteam_agent_slot action=release key=' + key + ' Put it away.',
        }), null, 2)
      }
      const dropped = dropReservation(owner, typeof args.key === 'string' && args.key.trim() !== '' ? args.key.trim() : undefined)
      return JSON.stringify(Object.assign(base, { ok: true, released: dropped, used: Math.max(used - (dropped ? 1 : 0), 0) }), null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_add',
    description: 'Write an asset with its ports/services/fingerprints into the inventory (idempotent upsert). Every finding must carry provenance: passive for passive collection, active for active probing, plus tool (the data source or tool name).',
    parameters: {
      engagement: { type: 'string', description: 'Engagement id; omitted uses the engagement bound to this session' },
      ip: { type: 'string', required: true, description: 'Asset IP (IPv4)' },
      state: { type: 'string', description: 'live | dead | unknown, default unknown' },
      primary_name: { type: 'string', description: 'Apex domain/hostname' },
      provenance: { type: 'string', required: true, enum: ['passive', 'active'], description: 'Source of this finding: passive or active' },
      tool: { type: 'string', description: 'Data source or tool name, e.g. crt.sh / nmap / nuclei / curl' },
      discovered_at: { type: 'string', description: '[optional] the time of discovery of the asset (ISO, e.g. 2026-09-17T09:30:00Z). Failure to fill is automatically recorded by the time of the first library; the data source gives a better time when history first appears. ** Duplicate collection will not cover it**.' },
      first_seen: { type: 'string', description: '[Optional] First-seen time reported by the data source/tool (recorded separately from discovery time)' },
      names: {
        type: 'array',
        description: 'Domain/certificate name associated with this asset',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true },
            kind: { type: 'string', description: 'domain | hostname | cert_cn, default domain' },
            provenance: { type: 'string', enum: ['passive', 'active'] },
          },
        },
      },
      ports: {
        type: 'array',
        description: 'Open ports and their services/fingerprints',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            port: { type: 'number', required: true },
            proto: { type: 'string', description: 'tcp (default) | udp' },
            service: { type: 'string', description: 'Service name, e.g. http / mysql' },
            product: { type: 'string', description: 'Product name, e.g. nginx' },
            version: { type: 'string', description: 'Version, e.g. 1.24.0' },
            banner: { type: 'string', description: 'Raw banner fragment' },
            url: { type: 'string', description: 'Full URL directly reachable for the web service, e.g. https://oa.example.com:8443/portal' },
            title: { type: 'string', description: 'Web page title (obtained by HTTP probing), e.g. ”Seeyon OA login”' },
            provenance: { type: 'string', enum: ['passive', 'active'] },
            tool: { type: 'string' },
            fingerprints: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  category: { type: 'string', description: 'Web server | middleware | framework | CMS | database | VPN gateway ...' },
                  vendor: { type: 'string' },
                  product: { type: 'string' },
                  version: { type: 'string' },
                  evidence: { type: 'string', description: 'Basis for the verdict, e.g. response header / path / banner' },
                  confidence: { type: 'number', description: '0–1' },
                },
              },
            },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const asset = {
        ip: args.ip, state: args.state, primary_name: args.primary_name,
        provenance: args.provenance, tool: args.tool,
        names: args.names, ports: args.ports,
        /* Discovery time: when omitted the server derives it from"the moment it first entered the database"recorded automatically;
           Pass historical times when the data source has them (FOFA’s first_seen etc.) so the report timeline is more accurate */
        discovered_at: args.discovered_at,
        first_seen: args.first_seen,
      }
      const result = store.importBundle(id, { scan: { tool: args.tool, argv: ['redteam_asset_add'] }, assets: [asset] })
      const written = store.listAssets(id, { ip: args.ip, limit: 1 }).items[0]
      return JSON.stringify({
        ok: true, engagement: id, counts: result.counts,
        asset: written ? compactAsset(written) : null,
        discovered_at: written ? written.discovered_at : null,
        hint: 'The time of discovery of this asset is recorded as ' + (written && written.discovered_at ? written.discovered_at : '(unknown)')
          + '; repeated collection only refreshes last_seen and never changes discovery time.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_link',
    description: 'Write a relationship edge into the inventory (shared by the graph and later lateral analysis). relation e.g. resolves / exposes / contains / trusts / shares_cert.',
    parameters: {
      engagement: { type: 'string' },
      src_kind: { type: 'string', required: true, description: 'segment | asset | domain | port ...' },
      src_id: { type: 'string', required: true },
      dst_kind: { type: 'string', required: true },
      dst_id: { type: 'string', required: true },
      relation: { type: 'string', required: true },
      confidence: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.importBundle(id, {
        edges: [{
          src_kind: args.src_kind, src_id: args.src_id,
          dst_kind: args.dst_kind, dst_id: args.dst_id,
          relation: args.relation, confidence: args.confidence,
        }],
      })
      return JSON.stringify({ ok: true, edges: result.counts.edges }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_query',
    description: 'Query the asset inventory. Supports filtering by C block, port, service, fingerprint, provenance, intranet/internet scope, sort order, and keyword (full text over IP/domain/banner/service/fingerprint). Returns compact results with each asset’s open ports, fingerprints and intranet/internet attribution.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string', description: 'C block, e.g. 203.0.113.0/24' },
      port: { type: 'number', description: 'open ports' },
      service: { type: 'string', description: 'Service/product name keyword, e.g. nginx' },
      fingerprint: { type: 'string', description: 'Fingerprint keyword, e.g. Tomcat / Spring' },
      provenance: { type: 'string', enum: ['passive', 'active'], description: 'Only passive or active provenance' },
      q: { type: 'string', description: 'Full-text search terms (space-separated terms are ANDed)' },
      state: { type: 'string', enum: ['live', 'dead', 'unknown'] },
      scope: { type: 'string', enum: ['internal', 'external'], description: 'Network scope: internal=intranet/private address, external=internet-reachable' },
      sort: { type: 'string', enum: ['priority', 'todo', 'ports', 'ip'], description: 'Sort: priority=exploitability first (default), todo=untested first, ports=most ports first, ip=by IP' },
      limit: { type: 'number', description: 'Max results to return, default 50, max 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const limit = Math.min(Number(args.limit) || 50, 200)
      const result = store.listAssets(id, {
        cidr: args.cidr, port: args.port, service: args.service,
        fingerprint: args.fingerprint, provenance: args.provenance,
        q: args.q, state: args.state, scope: args.scope, sort: args.sort, limit,
      })
      return JSON.stringify({
        ok: true, engagement: id, total: result.total, returned: result.items.length,
        items: result.items.map(compactAsset),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_get',
    description: 'Get one asset’s full detail: all ports and services, fingerprints, collection/provenance timeline, relationship edges. Use it to analyze a target in depth.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'Asset id (from a redteam_asset_query result)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const asset = store.getAsset(id, args.id)
      if (asset === undefined) return JSON.stringify({ ok: false, error: 'asset not found' })
      return JSON.stringify({ ok: true, asset }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_stats',
    description: 'Asset mapping overview: C block count, asset count (live), open ports, services, fingerprints, passive/active provenance counts, and the detail for each C block.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, stats: store.stats(id), segments: store.listSegments(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_graph',
    description: 'Export the asset graph (C block → asset → open ports, including DNS resolution edges) for topology reasoning and lateral-movement path planning. When the node count exceeds the cap, narrow it by C block.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string', description: 'Only take one C block’s subgraph' },
      maxNodes: { type: 'number', description: 'Node cap, default 300' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const maxNodes = Math.min(Number(args.maxNodes) || 300, 1000)
      const graph = store.graph(id, { cidr: args.cidr })
      if (graph.nodes.length > maxNodes) {
        return JSON.stringify({
          ok: false,
          error: 'Graph has too many nodes (' + graph.nodes.length + ' > ' + maxNodes + '), specify cidr to narrow the range',
          segments: store.listSegments(id).map((s) => ({ cidr: s.cidr, assets: s.assets })),
        }, null, 2)
      }
      return JSON.stringify({ ok: true, engagement: id, nodes: graph.nodes, edges: graph.edges }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_role_prompt',
    description: 'Fetch a red-team role’s currently effective system prompt, for viewing only. Do not copy the whole text into a task when dispatching; write redteamRole: <code> on the first line of the subagent prompt and the role text enters the child session’s system prompt.',
    parameters: {
      engagement: { type: 'string' },
      role: { type: 'string', required: true, /* Role whitelist is **derived from ROLE_ORDER**: hardcoding 4 values once missed assess,
          while the preset explicitly requires the main session to fetch the asset-mapping role’s prompt with this tool  -  so the enum rejected it outright,
          asset-mapping subagents never got the role constraint. Deriving it means newly added roles can no longer slip through. */
      enum: ROLE_ORDER },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const found = store.listPrompts(id).find((p) => p.role === args.role)
      if (found === undefined) return JSON.stringify({ ok: false, error: 'unknown role' })
      return JSON.stringify({
        ok: true, role: found.role, title: found.title,
        updated_at: found.updated_at, prompt: found.content,
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_roles',
    description: 'List red-team roles and their responsibility titles (information gathering / vulnerability scanning / exploitation / internal pentest).',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute() {
      return JSON.stringify({
        ok: true,
        roles: Object.entries(ROLE_TITLES).map(([role, title]) => ({ role, title })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_test',
    description: 'Recording of the test of an asset: What was this test (´test´, extra), what was left of the attack face (´surface´, overlay), the current test state, whether or not it was banned by WAF. **Status=testing) is adjusted once before each asset is measured, and **  -  Asset mapping page thus shows ”untested / testing / tested / blocked / abandoned / no face of attack”. Excludes conclusions, reasons for login failure, and reasons for re-testing are all written in ´test´.',
    parameters: {
      engagement: { type: 'string' },
      asset_id: { type: 'number', description: 'Asset id (pick this or ip; asset_id preferred)' },
      ip: { type: 'string', description: 'Asset IP' },
      status: { type: 'string', enum: ['untested', 'testing', 'tested', 'blocked', 'abandoned', 'no_surface'], description: 'Test status: untested/testing/tested/blocked/abandoned/no attack surface' },
      test: { type: 'string', description: 'What was tested this time (**appended** to the test record, e.g. ”nmap all ports + nuclei cve templates + API authorization bypass”). Exclusion findings, login failure reasons and re-test reasons go here as well.' },
      notes: { type: 'string', description: 'Compatibility alias for test (the spelling used in older prompts); identical in effect and appended to the test record as well.' },
      surface: { type: 'string', description: 'What attack surface remains untested (overwrite-style, e.g. ”SMB 445 untested; Web /api authorization bypass not tried”)' },
      blocked: { type: 'boolean', description: 'Whether this run was blocked by a WAF/protection (true adds 1 to the block count)' },
      updated_by: { type: 'string', description: 'Recording role, e.g. recon / vuln-scan' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.updateAssetTest(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  /* ================================================================== Vulnerability scanning */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_vuln_add',
    description: 'Record a vulnerability finding (vulnerability-scan role). With cve it updates idempotently by (asset_id, cve, target). severity: critical|high|medium|low|info; status: candidate (unverified)|confirmed (verified)|false-positive|exploited|fixed. Evidence is mandatory (request/response excerpt, reproduction command, evidence file path).',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      asset_id: { type: 'number', description: 'Asset id (from redteam_asset_query)' },
      cve: { type: 'string', description: 'CVE / CNVD id (omit when there is none)' },
      title: { type: 'string', required: true, description: 'Vulnerability title' },
      severity: { type: 'string', required: true, enum: ['critical', 'high', 'medium', 'low', 'info'] },
      status: { type: 'string', enum: ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed'] },
      target: { type: 'string', description: 'Affected target, e.g. https://host:443/path or ip:port' },
      source: { type: 'string', description: 'Discovery method: nuclei / sqlmap / curl / manual ...' },
      confidence: { type: 'number', description: '0–1' },
      evidence: { type: 'string', description: 'Evidence: request/response summary, command, evidence file path' },
      found_by_agent: { type: 'string', description: 'Discovering role, default vuln-scan' },
      gained: { type: 'string', description: '[Important] What privileges/results this vulnerability yielded, as short scoring-vocabulary labels separated by commas, e.g. ”server privileges, intranet tunnel”, ”admin console account”, ”database privileges”' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addVuln(id, { ...args, engagement: undefined, agent: agentOf(args), found_by_agent: args.found_by_agent || args.agent || 'vuln-scan' })
      return JSON.stringify({ ok: true, engagement: id, ...result, stats: store.vulnStats(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_vuln_query',
    description: 'Query the vulnerability database: filter by severity, status, CVE, asset, C block or keyword. Use it to pick exploitation targets or check false positives.',
    parameters: {
      engagement: { type: 'string' },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
      status: { type: 'string', enum: ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed'] },
      cve: { type: 'string' },
      asset_id: { type: 'number' },
      cidr: { type: 'string' },
      q: { type: 'string', description: 'Title/CVE/target/evidence keyword' },
      limit: { type: 'number', description: 'Default 50, max 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.listVulns(id, { ...args, engagement: undefined, limit: Math.min(Number(args.limit) || 50, 200) })
      return JSON.stringify({ ok: true, engagement: id, total: result.total, items: result.items, stats: store.vulnStats(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_vuln_update',
    description: 'Update a vulnerability’s status/severity/evidence (e.g. set confirmed after verification, exploited after successful exploitation, false-positive for a false alarm).',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'Vulnerability id' },
      status: { type: 'string', enum: ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed'] },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
      evidence: { type: 'string' },
      confidence: { type: 'number' },
      gained: { type: 'string', description: 'What privileges/results this vulnerability yielded (short scoring-vocabulary labels, comma-separated)' },
      title: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.updateVuln(id, args.id, { status: args.status, severity: args.severity, evidence: args.evidence, confidence: args.confidence, gained: args.gained, title: args.title })
      return JSON.stringify({ ok: result.updated, engagement: id, ...result, stats: store.vulnStats(id) }, null, 2)
    },
  })))

  /* ================================================================== Exploitation / internal pentest */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_credential_add',
    description: 'Record a credential (exploitation/internal-pentest role). **Write the password/key in plaintext into secret_value**  -  the panel displays the plaintext directly for reuse at any time; also point secret_ref at the evidence file under runs/. Note: this database is local only  -  never commit the database file or its exports to any repository.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      host: { type: 'string', required: true, description: 'Owning host (IP or domain)' },
      username: { type: 'string' },
      secret_type: { type: 'string', description: 'password | hash | key | token | connection-string, default password' },
      secret_value: { type: 'string', description: '[Required] Plaintext credential: password / hash / private key / token / connection string' },
      secret_ref: { type: 'string', description: 'Evidence reference path, e.g. runs/cred-vnc-10.0.0.5.txt' },
      privilege: { type: 'string', description: 'Privilege level of this credential, e.g. admin / user / db-read' },
      asset_id: { type: 'number' },
      source: { type: 'string', description: 'Source: exploit / dump / config-leak ...' },
      tool: { type: 'string' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addCredential(id, { ...args, engagement: undefined, agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_shot_add',
    description: 'Register an evidence screenshot: copy the image into the engagement folder and link it to a scoring point/hit (expand the scoring point in the panel to view it; reports embed it too). For bulk scoring points (e.g. terminal access) each point shows at most 3 representative images  -  no need to screenshot every host.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      path: { type: 'string', description: 'Pictures in the path of this machine (relative or absolute path only within the current target directory; temporarily incoming/); with data base64' },
      data_base64: { type: 'string', description: 'Image content (base64, may include a data: prefix); use it when the screenshot tool saved no file' },
      label: { type: 'string', description: 'Image caption, e.g. ”domain controller WEB-SHDC1 atexec output nt authority\\system”' },
      kind: { type: 'string', description: 'screenshot (live screenshot, default) | card (evidence excerpt card generated from records, flagged in reports)' },
      point_code: { type: 'string', description: 'Related scoring point code, e.g. terminal-access / central-system' },
      hit_id: { type: 'number', description: 'Attach to one specific score hit (score_hit id); with it the image hangs only on that hit' },
      asset_id: { type: 'number' },
      target: { type: 'string', description: 'Target this image corresponds to (IP / URL)' },
      note: { type: 'string', description: 'Notes: what this image proves' },
      source_ref: { type: 'string', description: 'Original source: the screenshot’s on-disk path or an evidence file under runs/' },
      captured_at: { type: 'string', description: 'Screenshot time (ISO); defaults to now' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addShot(id, { ...args, engagement: undefined, agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_shot_list',
    description: 'List registered evidence screenshots (with their scoring point, target, type and on-disk file).',
    parameters: {
      engagement: { type: 'string' },
      point_code: { type: 'string' },
      hit_id: { type: 'number' },
      asset_id: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, ...store.listShots(id, {
        point_code: args.point_code, hit_id: args.hit_id, asset_id: args.asset_id,
      }) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_shot_delete',
    description: 'Delete an evidence screenshot (including the file on disk).',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'shot id (the id returned by redteam_shot_list)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const eng = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: eng, ...store.deleteShot(eng, args.id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_credential_list',
    description: 'List collected credentials (with plaintext secret_value) for credential reuse and lateral movement.',
    parameters: {
      engagement: { type: 'string' },
      host: { type: 'string' },
      username: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listCredentials(id, { host: args.host, username: args.username }) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_access_add',
    description: 'Record a successfully obtained access session (a lateral-movement foothold). method e.g. vnc/rdp/ssh/web-shell/webshell/db; privilege e.g. admin/user/system.',
    parameters: {
      engagement: { type: 'string' },
      host: { type: 'string', required: true },
      username: { type: 'string' },
      method: { type: 'string', required: true, description: 'How access was obtained' },
      privilege: { type: 'string' },
      asset_id: { type: 'number' },
      session_ref: { type: 'string', description: 'Session/evidence reference, e.g. runs/session-vnc-10.0.0.5.md' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addAccess(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_access_list',
    description: 'List obtained access sessions.',
    parameters: {
      engagement: { type: 'string' },
      host: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listAccess(id, { host: args.host }) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_role_prompt_reset',
    description: 'Restore role system prompts to the built-in defaults (latest templates). Use it when an older engagement should adopt the newest role prompts; omitting role resets all four roles.',
    parameters: {
      engagement: { type: 'string' },
      role: { type: 'string', /* Role whitelist is **derived from ROLE_ORDER**: hardcoding 4 values once missed assess,
          while the preset explicitly requires the main session to fetch the asset-mapping role’s prompt with this tool  -  so the enum rejected it outright,
          asset-mapping subagents never got the role constraint. Deriving it means newly added roles can no longer slip through. */
      enum: ROLE_ORDER },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.resetPrompts(id, args.role)
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  /* ---------- WebShells and intranet tunnels: reuse them anytime during the operation, avoiding"forgetting later that an entry exists" ---------- */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_sessions',
    description: '[Check before and after every decision] One-screen overview of every reusable entry you currently hold: live WebShells, usable internal tunnels (with listen address and reachable segments), credentials and access sessions, plus online/offline counts. Look here before attacking the intranet  -  don’t rebuild what exists, and don’t forget the tunnels you already have.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const summary = store.sessionSummary(id)
      return JSON.stringify({
        ok: true, engagement: id, totals: summary.totals,
        webshells: summary.webshells.map((w) => ({
          id: w.id, url: w.url, type: w.shell_type, pass_key: w.pass_key, privilege: w.privilege,
          status: w.status, asset_ip: w.asset_ip, last_check: w.last_check, note: w.note,
        })),
        tunnels: summary.tunnels.map((t) => ({
          id: t.id, kind: t.kind, listen: t.listen, entry: t.entry, reach: t.reach,
          entry_kind: t.entry_kind, legit: t.legit,
          status: t.status, asset_ip: t.asset_ip, command: t.command, last_check: t.last_check, note: t.note,
        })),
        hint: 'When a tunnel is status=active you can feed it straight to a scanner: -socks5 <listen> or --proxy socks5://<listen>; when a webshell is status=online, connect with the matching client.'
          + ' Note that legit=false (entry kind=self-only, only on its VPS/self-built server)** does not count as crossing target boundaries and does not count as breaking**; legit=null indicates undeclared entry kind and fills the edge of the target with redteam tunnel update.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_webshell_add',
    description: 'Register a live WebShell. **You must upload an encrypted Behinder (behinder) or Godzilla (godzilla) shell**  -  the user connects with the matching client from the console, and one-liner/custom/MemShell payloads cannot be connected, so they are not a deliverable entry. shell_type accepts only godzilla | behinder; if only another form works, use other and explain why in note. Registering the same url+pass_key again merges and refreshes the record. Once registered, every role agent can reuse it  -  do not re-attack the same point.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      url: { type: 'string', required: true, description: 'Full WebShell URL' },
      shell_type: { type: 'string', description: 'godzilla | behinder; only for other forms use antsword/other and explain why' },
      pass_key: { type: 'string', description: 'Connection password / key (Behinder shells use pass, Godzilla uses key)' },
      privilege: { type: 'string', description: 'Current privilege, e.g. www-data / root / iis' },
      secret_ref: { type: 'string', description: 'Credential/evidence reference, e.g. runs/ws-10.0.0.5.txt (do not write plaintext passwords into the database)' },
      asset_id: { type: 'number' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addWebshell(id, { ...args, engagement: undefined, status: 'online', agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_webshell_list',
    description: 'List registered WebShells (with online status and last check time).',
    parameters: {
      engagement: { type: 'string' },
      status: { type: 'string', description: 'online | offline | unknown' },
      asset_id: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listWebshells(id, args) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_webshell_update',
    description: 'Update a WebShell’s status (deleted/offline/privilege change) or add notes.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true, description: 'WebShell record id' },
      status: { type: 'string', description: 'online | offline | dead | unknown' },
      privilege: { type: 'string' },
      note: { type: 'string' },
      check_note: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const eng = resolveEngagement(store, exec, args.engagement)
      const result = store.updateWebshell(eng, args.id, args)
      return JSON.stringify({ ok: true, engagement: eng, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_tunnel_add',
    description: 'Register an inner tunnel. ** Access to the Intranet must first be based on skills Suo5-tunnel to build socks 5 (kind=suo5)** through WebShell/HTTP; without tunnels, do not hand-stamp the inner net to detect scripts. The listen scripter can be used at an address (e.g. 127.0.0.1:1080), and the Reach writes where it can reach. Post-registration scanners can directly-socks5 <listen>I don’t know.\n\n** Red line: your own VPS/ own configured server does not count as a tunnel. ** Socks 5, frp service end, agent, without target, ** does not count as crossing target boundaries, does not count as border or intranet breakthrough** (such entry entry kind=self-only will be marked as ”not breaking”). ** The end of the target must be clear**:\n• target-outbound  -  the target is coming out of my side (** its own server bounces the target shell**, target runs the frp/Stowaway client);\n• Target-http  -  Targeted WebShell/HTTP Channel (suo5, Neo-ReGeorg, reGeorg);\n• Target-agent  -  Transcripted process/conference (SSH-R initiated by target, etc.).',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      kind: { type: 'string', required: true, description: 'suo5 (preferred, over WebShell/HTTP) | socks5 | ssh-r | frp | chisel | other' },
      listen: { type: 'string', required: true, description: 'Local listen address host:port' },
      entry: { type: 'string', description: 'Entry: WebShell URL / jump host / command' },
      reach: { type: 'string', description: 'Reachable segment, e.g. 10.0.0.0/8' },
      entry_kind: { type: 'string', description: '[Important] What the target-side leg of the channel is: target-outbound (reverse shell to us / frp client running on the target) | target-http (suo5/Neo-ReGeorg through the target’s WebShell) | target-agent (forwarded through an already-controlled process on the target) | self-only (only on your own VPS/self-built server, **does not count as a breach**)' },
      webshell_id: { type: 'number', description: 'Which WebShell it was built from' },
      asset_id: { type: 'number' },
      command: { type: 'string', description: 'Build command, for rebuilding' },
      pid: { type: 'string' },
      note: { type: 'string' },
      found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addTunnel(id, { ...args, engagement: undefined, status: 'active', agent: agentOf(args) })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_tunnel_list',
    description: 'List registered internal tunnels (status, listen address, reachable segments, entry_kind and the legit verdict). **legit=false means the channel was opened only on your own VPS/self-built server, so it does not count as crossing the engagement boundary or as a breach**; legit=null means entry_kind was never declared.',
    parameters: {
      engagement: { type: 'string' },
      status: { type: 'string', description: 'active | down | unknown' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listTunnels(id, args) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_tunnel_update',
    description: 'Updates tunnel status (closing/failing/replacement of listening address) or supplements entry kind determination. After the tunnel is finished, it must be marked down and described to avoid subsequent misuse. ** The old record does not state that the entrance belongs (legit = Null, interface shows ”to be confirmed”) and the end of the target** is filled with entry kind.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', required: true },
      status: { type: 'string', description: 'active | down | closed | unknown' },
      listen: { type: 'string' },
      reach: { type: 'string' },
      entry: { type: 'string', description: 'Entry: WebShell URL / jump host / command' },
      entry_kind: { type: 'string', description: 'Supply the target-side leg: target-outbound | target-http | target-agent | self-only (only on your own server, not a breach)' },
      note: { type: 'string' },
      check_note: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const eng = resolveEngagement(store, exec, args.engagement)
      const result = store.updateTunnel(eng, args.id, args)
      return JSON.stringify({ ok: true, engagement: eng, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_session_check',
    description: 'Actually test connectivity for every WebShell and tunnel (real HTTP / TCP connections initiated from the host side) and write the online/offline status back to the database. Run it before starting work and again after long-running tasks.',
    parameters: {
      engagement: { type: 'string' },
      timeoutMs: { type: 'number', description: 'Per-probe timeout, default 6000ms' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = await store.probeSessions(id, { timeoutMs: args.timeoutMs })
      const online = result.webshells.filter((w) => w.status === 'online').length
      const active = result.tunnels.filter((t) => t.status === 'active').length
      return JSON.stringify({
        ok: true, engagement: id, checked_at: result.checkedAt,
        summary: `WebShells online ${online}/${result.webshells.length}, tunnels usable ${active}/${result.tunnels.length}`,
        webshells: result.webshells, tunnels: result.tunnels,
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_path',
    description: 'Export the attack graph: asset topology + vulnerability nodes + controlled assets (meta.owned). Used for lateral-movement path planning and results reporting. When there are too many nodes, narrow the range with cidr.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string' },
      maxNodes: { type: 'number', description: 'Default 400' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const maxNodes = Math.min(Number(args.maxNodes) || 400, 1500)
      const graph = store.attackGraph(id, { cidr: args.cidr })
      if (graph.nodes.length > maxNodes) {
        return JSON.stringify({
          ok: false,
          error: 'Graph has too many nodes (' + graph.nodes.length + ' > ' + maxNodes + '), specify cidr to narrow the range',
          summary: graph.summary,
        }, null, 2)
      }
      return JSON.stringify({
        ok: true, engagement: id, summary: graph.summary,
        owned: graph.nodes.filter((n) => n.meta && n.meta.owned).map((n) => n.label),
        nodes: graph.nodes, edges: graph.edges,
      }, null, 2)
    },
  })))

  /* ================================================================== Domains / Web assets */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_web_list',
    description: 'List web assets (with directly reachable URLs and page titles). Look here before web pentesting and start from APIs where you can.',
    parameters: {
      engagement: { type: 'string' },
      cidr: { type: 'string' },
      limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.listWeb(id, { cidr: args.cidr, limit: args.limit })
      return JSON.stringify({
        ok: true, engagement: id, total: result.total,
        items: result.items.map((w) => ({
          url: w.url || ('http' + (w.port === 443 || w.port === 8443 || w.port === 9443 ? 's' : '') + '://' + w.ip + (w.port === 80 || w.port === 443 ? '' : ':' + w.port)),
          title: w.title, ip: w.ip, segment: w.segment_cidr, port: w.port,
          service: [w.service, w.product, w.version].filter(Boolean).join(' '),
          provenance: w.provenance, asset_id: w.asset_id,
        })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_domain_index',
    description: 'Aggregate assets by domain: which IPs/assets each domain is linked to. Use it to map the relationship between apex domains, subdomains and C blocks.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.domainIndex(id) }, null, 2)
    },
  })))

  /* ================================================================== Scoring targets */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_list',
    description: 'View the scoring panel: every scoring point (name/category/points/captured or not/hit evidence) and overall progress. **Look here before planning each next step** and decide what to hit first by point value.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.listScorePoints(id, {})
      /* Returned grouped by the consolidated edition’s 8 categories so the agent sees at a glance"which categories are untouched and how much of each cap is used" */
      const groups = (result.ruleGroups || []).map((g) => ({
        category: g.name,
        items: g.tiers.length,
        points: g.points,
        cap_sum: g.capSum,
      }))
      return JSON.stringify({
        ok: true, engagement: id, summary: result.summary,
        groups,
        items: result.items.map((p) => ({
          id: p.id, code: p.code, name: p.name, category: p.category, points: p.points,
          /* Consolidated-edition tier note (when an entry has several tiers, pass this tier’s points via the points parameter) */
          tier: p.tier, cap: p.cap, cap_used: p.cap_used, dedup_scope: p.dedup_scope,
          scope_label: p.scope_label,
          enabled: p.enabled, achieved: p.hits.length > 0, hits: p.hits.length,
          counted: p.counted, earned: p.earned,
          /* How many hits on this item scored nothing due to the scoring rule / cap reached (treat it as a stop signal; don’t farm the same item) */
          capped: p.capped,
          /* The two fields each do their own job: service_summary is"Why hits on this item scored nothing"’s full description;
             capped_reason is reserved for the **per-hit** concrete reason (inside hits[]); do not pass off a summary as one. */
          capped_summary: p.service_summary,
          evidence: p.hits.map((h) => (h.target ? h.target + ': ' : '') + h.evidence).slice(0, 3),
        })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_hit',
    description: 'Record a score. The scoring rules were rebuilt per the consolidated breach-and-intrusion scoring rules into **25 items** (I. obtaining privileges, 21 items + II. breaching network boundaries, 4 items; 8 categories in total),'
      + 'There are also 8 generic rules G1-G8 to cut all entries. ** Read the actual code and the ceiling/calibre of the article** before the score is ´redteam_score_list´. \nXQ1QXZ'
      + '**Evidence states results only**: target asset + what you obtained (account/password/privilege/data volume). Do not describe how you got it  -  the attack-chain steps cover that.'
      + 'The original request for a vuln id that can be directed at ”where to get it” is automatically attached to the report. \nXQ1QXZ'
      + '** Multi-file entries specify this slotting fraction in ´points´**: The Consolidated Edition combines multiple slottings of the same item into one (e. g. normal 10/ administrator of Server Host Permissions),'
      + 'Domain Name Control Permission Level 1 50 / Level 2 20, Network Device Permission Normal 100 / Manager 200) Filling in the ´points´ at the fraction of the actual slot at the cost;'
      + 'Omitted, the item’s primary tier default applies. **The same system scores once, at its highest privilege** (G1)  -  if you recorded the regular tier first and later escalated to administrator,'
      + 'record another entry for the administrator tier (fill the high tier value in points) and the system automatically supersedes the regular-tier one.\n\n'
      + '**Red line one: account scores require a real login test first.** After obtaining an account/password, use a browser (browser-automation / kimi-webbridge) or an equivalent session'
      + 'Successful login and interactive access to the page are recorded only for account number access points -** account numbers are obtained only on the basis of a certificate; ´test´ parameters are entered without entry. \nXQ1QXZ'
      + '**Red line two: self-registered accounts do not count as scored privileges.** Self-signup, users/roles/admin accounts you created yourself, and permissions you granted yourself all do not count  - '
      + 'Exercise scoring targets **accounts and privileges others already held**. Record those with self_created=true (process only): no points, no count, no report entry.\n\n'
      + '**Red line three: mind the item’s scoring rule (G1/G3).** Every scoring point carries its own rule:'
      + '´The same system scores once, at its highest privilege´/´Only the highest hit per service counts´/´The whole target counts once´ (Breaking the Network Boundary)/´accumulated per host/card/unit´ (end, cloud node, calculator).'
      + 'and each item has its own **cap** (e.g. server host 600 points, Web application 2000, centralized management system 4000); once the cap is reached that item stops accumulating (G3)  - '
      + 'Returning will tell you that ”the ceiling has been reached/capped” as ** stop signal**, instead of another entry or other asset, do not brush on the same article. \nXQ1QXZ'
      + '**Data results score separately (G2)**: mail data, business data, data assets etc. are recorded on their own by importance and never mixed into privilege scores;'
      + 'evidence must state the **actual data volume** (e.g. ”exported 1,320,000 user records”).',
    parameters: {
      engagement: { type: 'string' },
      code: { type: 'string', description: 'Scoring point code (or point_id / point_name, pick one); verify the real code with redteam_score_list first' },
      point_id: { type: 'number' },
      point_name: { type: 'string' },
      points: { type: 'number', description: '[Required for multi-tier items] Which tier this hit scores (e.g. server host privileges: 10 for regular, 50 for administrator; domain control: 50 for apex, 20 for subdomain). Omitted, the item’s primary tier default applies.' },
      target: { type: 'string', description: 'Target asset: URL / ip:port / hostname (**include the port**; service/system verdicts key on it)' },
      asset_id: { type: 'number', description: 'The target asset’s id in the database' },
      port: { type: 'number', description: '[Recommended] Which port this score applies to (the verdict keys on ”asset + port”; omit it when target already carries the port)' },
      vuln_id: { type: 'number', description: '[Recommended] Which vulnerability earned the score (the report attaches its raw request)' },
      step_id: { type: 'number', description: 'Matching attack-chain step id (optional)' },
      evidence: { type: 'string', required: true, description: 'The result [must be filled in]: what you get, e.g. ”Tomcat/Tomcat@2024 (accessible) ”Database account root/xx” ”exports 1.32 million user data.” For multiple entries, please specify the slot (e.g. ”admin privileges”).' },
      self_created: { type: 'boolean', description: '[Important] Was this account/privilege **self-registered, self-created**? If so pass true  -  it is only a process record: no points, no report entry. For an account/privilege someone else already held, do not set it (default false).' },
      note: { type: 'string' },
      recorded_by: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addScoreHit(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_point_save',
    description: 'Create or modify a scoring point (points/name/category/description/enabled). The user also edits these in the UI; agents use it only when necessary (e.g. a scoring item in the rules is still unrecorded). With id it updates, without id it creates.',
    parameters: {
      engagement: { type: 'string' },
      id: { type: 'number', description: 'Existing scoring point id (pass when updating)' },
      name: { type: 'string', required: true },
      code: { type: 'string', description: 'Short code (recommended when creating, makes scoring easier)' },
      category: { type: 'string', description: 'Category, e.g. account privileges / server privileges / database / network breach / data / core target' },
      points: { type: 'number', description: 'points' },
      description: { type: 'string', description: 'Scoring condition description' },
      enabled: { type: 'boolean' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.saveScorePoint(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_assess',
    description: 'Assess an asset’s exploitability: which results you expect (account privileges/RCE/server privileges/database privileges/sensitive data/boundary breach), how high the priority is, and the reasoning. Call it once per asset when recon wraps up so the commander can rank targets by cost-effectiveness.',
    parameters: {
      engagement: { type: 'string' },
      asset_id: { type: 'number' },
      ip: { type: 'string' },
      priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'high easy wins / medium average / low hard or low value' },
      potential: { type: 'string', description: 'Expected results, e.g. ”account privileges + RCE”, ”database privileges”, ”large amount of sensitive data”' },
      reason: { type: 'string', description: 'Reasoning: fingerprint version matches an Nday, unauthenticated API, weak credentials, exposed database, WAF strength, etc.' },
      assessed_by: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.assessAsset(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  /* ================================================================== Evidence / attack chain / report */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_http_evidence_add',
    description: 'Save an HTTP evidence record: the raw request and response. Reports render it as a raw message pastable into Burp Suite / Yakit, so request must be a complete, replayable raw request (request line, headers such as Host, and the body where relevant).',
    parameters: {
      engagement: { type: 'string' },
      vuln_id: { type: 'number', description: 'Related vulnerability id (recommended)' },
      asset_id: { type: 'number' },
      label: { type: 'string', description: 'What this evidence shows, e.g. ”missing-authorization read of the user list”' },
      method: { type: 'string', description: 'GET/POST/...' },
      url: { type: 'string' },
      status: { type: 'number', description: 'Response status code' },
      request: { type: 'string', required: true, description: 'Full raw request (pastable straight into Burp)' },
      response: { type: 'string', description: 'Full response or key fragment' },
      note: { type: 'string' },
      captured_by: { type: 'string', description: 'collection role' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addHttpEvidence(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_chain_add',
    description: 'Record a chain of attack steps. ** ”How did this step come about” in the report is entirely based on this record: ´tool´ (actual command) + ´detail´ (why did it, where did the clue come from) + ´result´ (actual reflection/result) The attack chain page and report is displayed in seq sorted.',
    parameters: {
      engagement: { type: 'string' },
      agent: AGENT_PARAM,
      stage: { type: 'string', required: true, enum: ['recon', 'vuln', 'exploit', 'access', 'pivot', 'data', 'other'], description: 'Action type (legacy field): recon information gathering | vuln vulnerability discovery | exploit exploitation | access privilege obtained | pivot intranet breach | data sensitive data | other. **Stage attribution comes from stage_code**; this field is only a fallback for old records.' },
      title: { type: 'string', required: true, description: 'One line on what this step did, e.g. ”uploaded a Behinder shell through the admin template upload point”, ”built a socks5 tunnel with suo5”' },
      detail: { type: 'string', description: 'Why this was done and where the lead came from, e.g. ”login page leaked version Coremail XT 5.0 → matched CVE-2023-xxxx → admin template management allows upload”' },
      tool: { type: 'string', description: '[Keys of Report Re-emergence]** Actual execution of orders** e.g. ´nuclei -t CVE-2021-xxxx.yaml -u http://x´, ´suo5-linux-amd64 -t http://x/shell.jsp -l 1080´, ´sqlmap -u ”http://x?id=1” --dump´. Without this, this step cannot be repeated in the report.' },
      result: { type: 'string', description: 'Actual results/overview summaries of [Keys of Retrogression Report], e.g. ´uid=0(root) gid=0(root)´, ”Return 200 with 12,000 user data”, ”Rear Administrator tomcat login successful”' },
      asset_id: { type: 'number' },
      vuln_id: { type: 'number' },
      access_id: { type: 'number' },
      evidence_ref: { type: 'string', description: 'Evidence file/session reference, e.g. runs/session-vnc.md' },
      recorded_by: { type: 'string' },
      point_code: { type: 'string', description: '[Fill in when this step scored] Scoring point code (e.g. rce / webshell / boundary); the server records a score and links the step and the score together. **evidence is mandatory or nothing is scored** (the step is still stored).' },
      stage_code: { type: 'string', enum: ['recon', 'internet', 'boundary', 'internal', 'target'], description: 'Combat stage (only these 5 values are valid): recon (information gathering) | internet (internet asset privileges) | boundary (boundary breach · tunneling) | internal (intranet asset privileges) | target (target system privileges). Any other value (e.g. external/foothold/tunnel/privilege common in external tools) is ignored and falls back to stage, so the step lands in no stage at all.' },
      evidence: { type: 'string', description: 'Used with point_code: what this score captured (target asset + account/privilege/data volume)  -  **nothing is scored without it**.' },
      self_created: { type: 'boolean', description: 'Used with point_code: was the account/privilege obtained in this step **self-registered/self-built**? true if so (process only, no points)' },
      target: { type: 'string', description: 'Used with point_code: target asset' },
      seq: { type: 'number', description: 'Omitted, it is appended to the end of the chain' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addChainStep(id, { ...args, engagement: undefined, agent: agentOf(args), recorded_by: args.recorded_by || args.agent })
      /* After a step is stored, remind about two things: whether the tool/result the report needs was written, and whether this step’s score was recorded */
      const hints = []
      if (!args.tool) hints.push('´tool´ (Practical Command): The ”how” in the report becomes a blank, and it is suggested that a step be taken to write the order.')
      if (!args.result) hints.push('This step was not written in ´result´ (actual recapitulation/result): the report will be reproduced without evidence of failure to reach.')
      if (result && result.score_hint) hints.push(result.score_hint)
      return JSON.stringify({ ok: true, engagement: id, ...result, hints: hints.length > 0 ? hints : undefined }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_chain',
    description: 'Read the full attack chain in step order, for reporting and to check whether the chain closes (entry → privileges → intranet breach).',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      return JSON.stringify({ ok: true, engagement: id, items: store.listChain(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_file_add',
    description: 'Save an attack document (script/POC/EXP/ Dictionary) ** in effect ** to target folders for reuse and delivery. Directory structure: attack-files/<IP|URL主机|C段>/ <file name>. ividence will have to fill in and must write down the authentication effects (e.g., uid = 0, ”unauthorized return 200 with data”) - ** missed, only tried scripts don’t come in.**',
    parameters: {
      engagement: { type: 'string' },
      target: { type: 'string', required: true, description: 'Target: IP, URL or C block (multiple ports of one IP go into that IP’s folder)' },
      name: { type: 'string', required: true, description: 'File name, e.g. cve-2021-22893.sh / vnc_brute.py' },
      kind: { type: 'string', enum: ['poc', 'exp', 'script', 'wordlist', 'other'], description: 'Type: poc proof / exp exploit / script / wordlist' },
      description: { type: 'string', description: 'What this file does (one line)' },
      evidence: { type: 'string', required: true, description: 'Effectiveness evidence: the actual successful output/response/impact, or the matching vulnerability/evidence id' },
      content: { type: 'string', description: 'File content (pick this or path)' },
      path: { type: 'string', description: 'Existing file path (current target directory only, relative or absolute path; temporarily incoming/), copying to target folder (with current binary)' },
      asset_id: { type: 'number' },
      vuln_id: { type: 'number' },
      created_by: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.addAttackFile(id, { ...args, engagement: undefined })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_file_list',
    description: 'List saved attack files (grouped by target folder). Look here before attacking a target to avoid rebuilding what exists.',
    parameters: {
      engagement: { type: 'string' },
      target: { type: 'string', description: 'Only one target' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      if (args.target) return JSON.stringify({ ok: true, engagement: id, items: store.listAttackFiles(id, { target: args.target }) }, null, 2)
      return JSON.stringify({ ok: true, engagement: id, folders: store.attackFileTree(id) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_report_targets',
    description: '[Deprecated, use redteam_score_report] View results reports per target (one per IP / URL / C block): findings (with raw requests pastable into Burp/Yakit), obtained privileges, credentials, attack files and the attack chain. Use it to report per target or to check what a target still lacks.',
    parameters: {
      engagement: { type: 'string' },
      target: { type: 'string', description: 'Only one target’s report' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.reportTargets(id, {})
      const picked = args.target ? result.targets.filter((t) => t.key === args.target || t.label === args.target) : result.targets
      return JSON.stringify({
        ok: true, engagement: id, generated_at: result.generated_at, totals: result.totals,
        targets: picked.map((t) => ({ key: t.key, label: t.label, segment: t.segment, stats: t.stats })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_attack_chain',
    description: '(a) The chain of attack: the five stages that are linked by the location of the attack - 1 Information gathering (Internet side) 2 Internet asset privileges 3 Border crossing 4 Intranet asset privileges 5 target privileges. Return to the stage target at each stage, ** the actual and cumulative score**, the assets involved, and the true tunnel at the border crossing phase. At the beginning of the work, it was clear ”what stage is it now and what stage is to be taken next” and the report was concluded by stage.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const chain = store.scoreChain(id)
      return JSON.stringify({
        ok: true, engagement: id,
        totals: { points: chain.summary.points, totalPoints: chain.summary.totalPoints, hits: chain.summary.hits,
          /* Hits that scored nothing because of the per-service cap (same asset and port count once): account-class/database privileges */
          serviceCappedHits: chain.summary.serviceCappedHits || 0 },
        stages: (chain.stages || []).map((st) => ({
          code: st.code, name: st.name, goal: st.goal,
          points: st.points, cumulative: st.cumulative, counted: st.counted, hits: st.hits,
          steps: st.steps, tools: st.tools,
          methods: (st.sections || []).map((x) => x.label + ': ' + (x.items || []).join(', ')),
          scored: st.items.map((x) => ({ point: x.point_name, points: x.points, counted: x.counted, target: x.target,
            service: x.service || null, capped: x.capped === true, capped_reason: x.capped_reason || null })),
          assets: (st.assets || []).map((a) => a.ip + (a.scope === 'internal' ? '(intranet)' : '(internet)') + ' Contribution' + a.points + 'pts'),
          tunnels: (st.tunnels || []).map((t) => t.kind + ' ' + t.listen + ' [' + t.status + 'Toda ' + (t.reach || ' - ')),
        })),
        hint: 'The scoring stage is derived automatically (core-system→target, boundary→boundary breach, everything else by the asset’s intranet/internet attribution); include stage_code when writing attack-chain steps (only recon/internet/boundary/internal/target are accepted) or the step count lands in the wrong stage, and any other value is ignored. Account and database privileges are capped per ”same asset, same port”: reaching the highest privilege on one service maxes it out, and repeat hits on the same service are marked capped=true and score nothing.',
      }, null, 2)
    },
  })))


  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_score_report',
    description: 'The attack scoring chain recurrence report: only the results of the scoring (no points are reported), each of which is accompanied by an original request that can be posted directly into Yakit Repeater. This is what is needed to deliver the report, not redteam report.',
    parameters: {
      engagement: { type: 'string' },
      limit: { type: 'number', description: 'Max items, default 500' },
      markdown: { type: 'boolean', description: 'true=return the full markdown (default true); false=return only the entry summary' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const r = store.scoreReport(id, { limit: args.limit })
      if (args.markdown === false) {
        return JSON.stringify({ ok: true, engagement: id, summary: r.summary,
          items: r.items.map((x) => ({ seq: x.seq, point: x.point_name, points: x.points, counted: x.counted,
            target: x.target, gained: x.gained, requests: x.requests.length, missing_evidence: x.missing_evidence })) }, null, 2)
      }
      return JSON.stringify({ ok: true, engagement: id, summary: r.summary, markdown: r.markdown }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_report',
    description: '[Deprecated, use redteam_score_report] Generate a results report (Markdown) containing only **verified/exploited findings of medium severity or above** (each with the raw request pastable into Burp/Yakit), the attack chain, obtained privileges and credentials, and remediation advice. Recon asset lists, unverified items and false positives, low and info-level findings never appear in the report. To get a finding into the report: first set it to confirmed (verification passed) or exploited (exploitation succeeded) with redteam_vuln_update, then attach the raw request with redteam_http_evidence_add.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = store.report(id)
      return JSON.stringify({ ok: true, engagement: id, generated_at: result.generated_at, stats: result.stats, markdown: result.markdown }, null, 2)
    },
  })))

  /* ── (REA Evidence)───────────────
 claimed "", observed ""; . */

  function ledgerOf(engagementId) {
    if (typeof store.db !== 'function') throw new Error('Red-team asset store unavailable')
    return new EvidenceLedger(store.db(engagementId))
  }
  function unknownsOf(engagementId) {
    if (typeof store.db !== 'function') throw new Error('Red-team asset store unavailable')
    return new UnknownRegistry(store.db(engagementId))
  }

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_record',
    description: 'Record a proof of combat. Core Discipline: Confidence must be completed as it should be - claimed (oral report of sub-intelligence, prohibition of direct acceptance) / observed (you have personally verified) / deveed (from observed reasoning) / inferred (presumably, have to be marked). ev id is generated by content Hashi, changes one word and is protected against tampering and checking. Related skills: evidence-discipline.',
    parameters: {
      engagement: { type: 'string' },
      operation: { type: 'string', required: true, description: 'Operating names such as ”nmap scan”, ”webshell ESTAblished”, ”sql injection confirmed”' },
      parameters: { type: 'object', additionalProperties: true, description: 'Call parameters (JSON object, participates in the hash)' },
      result: { type: 'object', additionalProperties: true, required: true, description: 'Canonicalized result (JSON object, participates in the hash)' },
      confidence: { type: 'string', description: 'Claimed observed observed | inferred, unspecified' },
      authority: { type: 'string', description: 'tool-output | database-record | screenshot | request-replay | subagent-report | operator-input, default tool-output' },
      limitations: { type: 'array', items: { type: 'string' }, description: 'Limitations, such as:' },
      supporting_ev_ids: { type: 'array', items: { type: 'string' }, description: 'Other ev_ids that support this evidence' },
      source_agent: { type: 'string', description: 'Reporting source (claimed or subagent-report required)' },
      raw_ref: { type: 'string', description: 'Reference to original evidence for retroactive verification' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = ledgerOf(id).record({
        operation: args.operation,
        parameters: args.parameters ?? {},
        result: args.result,
        confidence: args.confidence,
        authority: args.authority,
        limitations: args.limitations ?? [],
        supporting_ev_ids: args.supporting_ev_ids ?? [],
        source_agent: args.source_agent,
        raw_ref: args.raw_ref,
        recorded_by: agentOf(args),
        engagement_id: id,
      })
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_verify',
    description: 'Check what has been given against the records of the books of accounts. Watched only indicates that the content is consistent; claimed or otherwise independently verified.',
    parameters: {
      engagement: { type: 'string' },
      operation: { type: 'string', required: true },
      parameters: { type: 'object', additionalProperties: true },
      result: { type: 'object', additionalProperties: true, required: true },
      confidence: { type: 'string' },
      authority: { type: 'string' },
      limitations: { type: 'array', items: { type: 'string' } },
      supporting_ev_ids: { type: 'array', items: { type: 'string' } },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = ledgerOf(id).verify({
        operation: args.operation,
        parameters: args.parameters ?? {},
        result: args.result,
        confidence: args.confidence ?? 'inferred',
        authority: args.authority ?? 'tool-output',
        limitations: args.limitations ?? [],
        supporting_ev_ids: args.supporting_ev_ids ?? [],
      })
      return JSON.stringify({ ok: true, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_upgrade',
    description: 'Upgraded / inferred to observed. It is important to bring verified result (auto-verified echo/data).',
    parameters: {
      engagement: { type: 'string' },
      claimed_ev_id: { type: 'string', required: true, description: 'Evidence ID to upgrade' },
      verified_result: { required: true, type: 'object', additionalProperties: true, description: 'The actual result after verifying it in person' },
      verified_by: { type: 'string', description: 'Who verified it, default coordinator' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = ledgerOf(id).upgrade({
        claimed_ev_id: args.claimed_ev_id,
        verified_result: args.verified_result,
        verified_by: args.verified_by ?? agentOf(args),
      })
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_evidence_list',
    description: 'List evidence ledger entries, filterable by operation / confidence. Before reporting, confirm there is no claimed row that was never upgraded.',
    parameters: {
      engagement: { type: 'string' },
      operation: { type: 'string' },
      confidence: { type: 'string', description: 'claimed | observed | derived | inferred' },
      limit: { type: 'number' },
      offset: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const items = ledgerOf(id).list({
        operation: args.operation,
        confidence: args.confidence,
        engagement_id: id,
        limit: args.limit ?? 50,
        offset: args.offset ?? 0,
      })
      return JSON.stringify({ ok: true, engagement: id, items }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unverified_count',
    description: 'How many more claimed/infrareds are currently on target? Report the number of unverified entries at > 0.',
    parameters: { engagement: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const count = ledgerOf(id).countUnresolvedClaims(id)
      return JSON.stringify({
        ok: true, engagement: id, unverified_count: count,
        hint: count > 0 ? `And... ${count} Claimed/infrared unsealed, not to say ”had it” at reporting.` : 'There’s no record to verify.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unknown_record',
    description: 'Record one operational question that is not solved yet. An identical question+domain is de-duplicated.',
    parameters: {
      engagement: { type: 'string' },
      question: { type: 'string', required: true },
      severity: { type: 'string', description: 'low | medium | high | critical, default medium' },
      domain: { type: 'string', description: 'e.g. internal-recon / boundary-break / lateral-movement' },
      recommended_probe: { type: 'string', description: 'Recommended probe' },
      supporting_ev_ids: { type: 'array', items: { type: 'string' } },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = unknownsOf(id).record({
        question: args.question,
        severity: args.severity ?? 'medium',
        domain: args.domain ?? 'general',
        recommended_probe: args.recommended_probe,
        supporting_ev_ids: args.supporting_ev_ids ?? [],
        engagement_id: id,
        recorded_by: agentOf(args),
      })
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unknown_resolve',
    description: 'Mark an unresolved question as resolved / contradicted / withdrawn.',
    parameters: {
      engagement: { type: 'string' },
      unk_id: { type: 'string', required: true },
      disposition: { type: 'string', required: true, description: 'resolved | contradicted | withdrawn' },
      resolution: { type: 'string', description: 'Resolution' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const result = unknownsOf(id).resolve(args.unk_id, args.disposition, args.resolution, agentOf(args))
      return JSON.stringify({ ok: result.ok, engagement: id, ...result }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_unknown_list',
    description: 'List unresolved operational questions; check the open items before handing out work.',
    parameters: {
      engagement: { type: 'string' },
      status: { type: 'string', description: 'open | investigating | blocked | contradicted | resolved | withdrawn' },
      severity: { type: 'string' },
      limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const items = unknownsOf(id).list({
        status: args.status ?? 'open',
        severity: args.severity,
        engagement_id: id,
        limit: args.limit ?? 50,
      })
      return JSON.stringify({ ok: true, engagement: id, items }, null, 2)
    },
  })))

  /* ── Knowledge base (POC/EXP): globally shared, reused across engagements ───────────────────────────────
     Why a separate tool group: generic POC/EXP are a one-off investment that gets reused long-term. When attacking an Nday/1day
     check here first and save a whole round"search the internet + hand-roll + debug" time; generic ones verified to work
     POC/EXP must be backfilled so later engagements and agents can use them directly. */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_search',
    description: '[Preliminary to Nday/1day] Check the two floors of ”ready available”: 1 ** knowledge base** (general POC/EXP for insinuation, cross-target sharing, sorted by ”verified number of reuses”)2 ** machine nuclei template library** (tens of thousands of templates, CVE/component name directly hit). Hit it: The knowledge base uses redteam poc get to get the full text, and the template is directly ´nuclei -t <relative path>´. ** Do not repeat the search for or redoing of the Internet**. There’s no one on either floor, either on the Internet or by rubbing their own hands, and then checking for validity with redteam poc add.',
    parameters: {
      q: { type: 'string', description: 'Keyword: component+version, vulnerability name, path fragment or a characteristic string from the body all work' },
      cve: { type: 'string', description: 'CVE / CNVD id, e.g. CVE-2023-21839' },
      component: { type: 'string', description: 'Component/product name, e.g. Weblogic, Shiro, Weaver OA, Nacos' },
      kind: { type: 'string', description: 'poc | exp | script | template | payload' },
      category: { type: 'string', description: 'Filter by **category** (multiple values, comma-separated): rce | deserialization | file-upload | sqli | unauthorized | auth-bypass | weak-password | ssrf | xxe | path-traversal | info-leak | privesc | tunnel | other' },
      engagement: { type: 'string', description: 'Sift by ** source target** (target id or name keyword): read only ”validated experience on a unit”' },
      asset_target: { type: 'string', description: 'Filter by **discovered asset** (IP / domain / URL fragment)' },
      language: { type: 'string', description: 'python | go | java | bash | http | nuclei | js | php' },
      source: { type: 'string', description: 'web (internet) | self (hand-rolled) | manual (by hand) | nuclei-template' },
      verified: { type: 'boolean', description: 'true only shows verified ones (prefer these)' },
      templateLimit: { type: 'number', description: 'Max local nuclei templates to return, default 20' },
      limit: { type: 'number', description: 'Knowledge-base entry cap, default 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const items = store.searchPocs(args)
      const stats = store.pocStats()
      const q = args.q || args.cve || args.component || ''
      /* templateStats() / nucleiTemplatesDir() both scan the template directory: **count it once per call**.
         Previously this small block called templateStats() three times in a row (walking a 13k-template directory each time). */
      const tplStats = store.templateStats()
      const tpl = (q || args.category)
        ? store.searchTemplates(q, Math.min(Number(args.templateLimit) || 20, 100), 0, args.category || '')
        : { dir: tplStats.dir || store.nucleiTemplatesDir() || null, total: tplStats.total, items: [], byCategory: tplStats.byCategory }
      const hit = items.length > 0 || (tpl.items || []).length > 0
      return JSON.stringify({
        ok: true,
        knowledge_base: {
          total: stats.total, verified: stats.verified, reused: stats.reused,
          /* Category overview: lets the agent know"how much of each weapon type is already stockpiled", so you know which categories are missing */
          by_category: (stats.byCategory || []).filter((c) => c.n > 0).map((c) => c.name + ' ' + c.n + '(validated) ' + c.verified + ')'),
          by_engagement: (stats.byEngagement || []).slice(0, 10).map((e) => e.engagement + ' ' + e.n),
        },
        local_templates: {
          dir: tplStats.dir, total: tplStats.total, cve_templates: tplStats.cve, matched: (tpl.items || []).length,
          by_category: (tplStats.byCategory || []).filter((c) => c.n > 0).map((c) => c.name + ' ' + c.n),
        },
        count: items.length,
        hint: hit
          ? 'The full text is taken from the knowledge base entry using redteam poc get; the nuclei template is used directly with ´nuclei -t <template relative path>´. Use the redteam poc use to remember a recurrence.'
          : 'Neither the knowledge base nor the local template library has it: search the internet (web_search / GitHub / ExploitDB / vendor advisories) or hand-roll it, and once it works be sure to backfill the knowledge base with redteam_poc_add (with category + engagement + asset_target + verified_note).',
        templates: (tpl.items || []).map((t) => ({ path: t.path, name: t.name, severity: t.severity, tags: t.tags })),
        items: items.map((x) => ({
          id: x.id, code: x.code, title: x.title, kind: x.kind, category: x.category, cve: x.cve, component: x.component,
          versions: x.versions, language: x.language, source: x.source, source_url: x.source_url,
          verified: x.verified === 1, verified_note: x.verified_note, hit_count: x.hit_count,
          /* Provenance: which lesson, which engagement, which asset, and when it was created */
          engagement: x.engagement_name || x.engagement_id || null, asset_target: x.asset_target || null,
          found_by_agent: x.found_by_agent || null, created_at: x.created_at,
          tags: x.tags, usage: x.usage, path: x.path, has_content: x.has_content === 1,
        })),
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_get',
    description: 'Fetch one knowledge-base POC/EXP’s **full content** (body + usage + verification record + on-disk path); use it as-is or adapt it into a target-specific script. Without id you may pass code (the code field returned by redteam_poc_search).',
    parameters: {
      id: { type: 'number', description: 'Knowledge-base entry id' },
      code: { type: 'string', description: 'Stable identifier of the knowledge-base entry (the code in search results)' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const row = store.getPoc(args.id !== undefined ? args.id : args.code)
      if (row === undefined) return JSON.stringify({ ok: false, error: 'No such knowledge-base entry (search with redteam_poc_search first)' }, null, 2)
      return JSON.stringify({ ok: true, ...row }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_add',
    description: 'Put POC/EXP ** generic reusable** into the knowledge base (cross-target sharing). All that is taken from the Internet, rubbed on its own hand, or has already been called for certification, is put here  -  to record only what is really effective and to write down the source and the proof. Criteria for judgement:** The change of target can also be used to access ** the knowledge base; only the script valid for this target will go reteam attack file add (attack file page). The same name (the same code) will be merged and refreshed for an updated version.\n\n** Refill three sets (uncategorized, untraceable without panels)**: ´category´ Classification;2 ´engagement´ + ´asset_target´ - The knowledge was found and validated on which target and asset; ´verified´ + ´verified_note´ Validate evidence.',
    parameters: {
      title: { type: 'string', required: true, description: 'Title: component + vulnerability name/id, e.g. ”Weblogic T3 deserialization CVE-2023-21839”' },
      kind: { type: 'string', description: 'poc (proof) | exp (exploit) | script | template | payload' },
      category: { type: 'string', description: '[Category, recommended] rce remote command execution | deserialization | file-upload upload getshell | sqli SQL injection | unauthorized unauthenticated access | auth-bypass auth bypass/missing authorization | weak-password weak credentials | ssrf | xxe | path-traversal directory traversal/arbitrary file read | info-leak information disclosure | privesc privilege escalation/lateral movement | tunnel tunnel/proxy | other' },
      cve: { type: 'string', description: 'CVE / CNVD id' },
      component: { type: 'string', description: 'Component/product name (for retrieval by component)' },
      versions: { type: 'string', description: 'Affected version range' },
      severity: { type: 'string', description: 'critical | high | medium | low' },
      language: { type: 'string', description: 'python | go | java | bash | http | nuclei | js | php' },
      source: { type: 'string', description: 'web (pulled from the internet) | self (hand-rolled) | manual (by hand) | nuclei-template' },
      source_url: { type: 'string', description: 'Source link (required for internet sources, for review)' },
      description: { type: 'string', description: 'What this POC does, its key mechanism, prerequisites' },
      usage: { type: 'string', description: 'Usage: full command-line example + the parameters to replace' },
      content: { type: 'string', description: 'Body: script/POC source, raw request, nuclei template, invocation steps' },
      path: { type: 'string', description: 'You may also pass a path to an existing file inside pocs/; relative paths resolve from pocs/. External paths and symlinked paths are rejected.' },
      filename: { type: 'string', description: 'File name for the body on disk; defaults by language (poc.py / poc.sh / poc.yaml...)' },
      verified: { type: 'boolean', description: 'Whether it was verified in practice (**set true only after verifying on a real target**)' },
      verified_note: { type: 'string', description: 'Verification evidence: which target, what output/result, and whether authentication was needed' },
      engagement: { type: 'string', description: '[Source engagement] Which engagement this knowledge was found/verified on (engagement id or organization name)' },
      asset_target: { type: 'string', description: '[Discovered asset] The exact asset/target where verification succeeded, e.g. 10.1.2.3:8080 or http://oa.demo.com' },
      found_by_agent: { type: 'string', description: 'Role code that found it (recon / assess / vuln-scan / exploit / internal)' },
      tags: { type: 'string', description: 'Comma-separated tags, e.g. ”java,deserialization,rce”' },
      created_by: { type: 'string', description: 'which role/agent contributed it' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      /* The engagement parameter name means, in this tool,"Source engagement", not"Which engagement it acts on",
         so resolveEngagement cannot be used here; only complete the names, recording both the id and the display name so the panel can categorize them. */
      const payload = Object.assign({}, args)
      if (typeof args.engagement === 'string' && args.engagement.trim() !== '') {
        const wanted = args.engagement.trim()
        const hit = store.listEngagements().find((e) => e.id === wanted || String(e.name) === wanted || String(e.name).includes(wanted))
        payload.engagement_id = hit ? hit.id : wanted
        payload.engagement_name = hit ? hit.name : wanted
      }
      const r = store.savePoc(payload)
      const stats = store.pocStats()
      return JSON.stringify({
        ok: true, created: r.created, code: r.poc.code, path: r.path,
        category: r.poc.category, engagement: r.poc.engagement_name || r.poc.engagement_id || null,
        asset_target: r.poc.asset_target || null, created_at: r.poc.created_at,
        verified: r.poc.verified === 1,
        hint: 'stored in the knowledge base (category: ' + (r.poc.category || 'other') + ', created at: ' + r.poc.created_at + '), '
          + 'Any subsequent target smart body, redteam poc search, can hit directly; knowledge base. ' + stats.total + ' Article.',
      }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_list',
    description: 'Lists the POC/EXPs in the knowledge base (which can be filtered by kind/source/component/verified, without condition. It’s used to take an inventory of ”what weapons are in our hands” and to avoid duplication.',
    parameters: {
      kind: { type: 'string' }, source: { type: 'string' }, component: { type: 'string' },
      verified: { type: 'boolean' }, limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const items = store.searchPocs(args)
      const stats = store.pocStats()
      return JSON.stringify({ ok: true, stats: { total: stats.total, verified: stats.verified, by_kind: stats.byKind, by_source: stats.bySource },
        count: items.length,
        items: items.map((x) => ({ id: x.id, code: x.code, title: x.title, kind: x.kind, cve: x.cve, component: x.component,
          language: x.language, source: x.source, verified: x.verified === 1, hit_count: x.hit_count, tags: x.tags })) }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_update',
    description: 'Update a knowledge-base entry: add the verification verdict (verified + verified_note), correct the affected versions, add usage or body text, change tags. **After it verifies on a real target, always come back and set verified to true with clear evidence**  -  later agents prefer verified entries.',
    parameters: {
      id: { type: 'number', description: 'Knowledge-base entry id' },
      code: { type: 'string', description: 'or use code to select the entry' },
      patch: {
        type: 'object', additionalProperties: true,
        description: '{ verified, verified_note, versions, usage, description, content, tags, severity, component, cve, source, source_url, language }',
      },
      verified: { type: 'boolean', description: 'Shorthand: pass verified directly' },
      verified_note: { type: 'string', description: 'Shorthand: pass the verification evidence directly' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const patch = Object.assign({}, args.patch || {})
      if (args.verified !== undefined) patch.verified = args.verified
      if (args.verified_note !== undefined) patch.verified_note = args.verified_note
      const row = store.updatePoc(args.id !== undefined ? args.id : args.code, patch)
      return JSON.stringify({ ok: true, id: row.id, code: row.code, verified: row.verified === 1, verified_note: row.verified_note, updated_at: row.updated_at }, null, 2)
    },
  })))

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_poc_use',
    description: 'Record one reuse of a knowledge-base POC/EXP (which engagement/target it was used on). Frequently reused entries rank first so later work prefers weapons proven in the field.',
    parameters: {
      id: { type: 'number' },
      code: { type: 'string' },
      used_on: { type: 'string', description: 'Used on: engagement name / target IP / URL' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const r = store.markPocUsed(args.id !== undefined ? args.id : args.code, args.used_on)
      return JSON.stringify(r, null, 2)
    },
  })))

  /* ================================================================== Asset discovery timeline */

  ctx.tools.register(withStructuredErrors(defineTool({
    name: 'redteam_asset_timeline',
    description: 'Asset ”time of discovery” view: ”How many assets were collected by day” (distinguishing between intranets/overnets) and listing recently discovered assets. To answer ”when this asset was discovered”, to check if there are faults in the collection of information, and also for the check-in of the current round.',
    parameters: {
      engagement: { type: 'string' },
      limit: { type: 'number', description: 'Number of recent assets, default 50' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveEngagement(store, exec, args.engagement)
      const data = store.discoveryTimeline(id, { limit: args.limit })
      return JSON.stringify({
        ok: true, engagement: id,
        span: data.span,
        days: data.days,
        recent: data.recent.map((a) => ({
          id: a.id, ip: a.ip, scope: a.scope, state: a.state, name: a.primary_name,
          discovered_at: a.discovered_at, last_seen: a.last_seen, open_ports: a.open_ports, priority: a.priority,
        })),
        hint: 'Discovery time = the moment this asset **first entered this database**; repeated collection only refreshes last_seen.'
          + 'The report appendix and the asset mapping page both sort by it.',
      }, null, 2)
    },
  })))
}
