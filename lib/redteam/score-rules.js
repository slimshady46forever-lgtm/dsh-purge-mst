/**
 * Scoring rules: acceptance scope + default score points (zero dependencies, only node: built-in modules).
 *
 * A module extracted from core.js and **the single file most worth reading on its own** in this project:
 * The console / report / attack chain totals must agree, and that rests on applyScoreCaps here plus
 * evaluateScoreBoard is the **single implementation** —— writing it three times guarantees three different scopes.
 *
 * Division of labor:
 *   · applyScoreCaps       —— given scored rows, mark which row scores and which is capped/over the cap;
 *   · evaluateScoreBoard   —— takes the"read metadata + call applyScoreCaps + write back the markers"wrap into one entry point;
 *   · DEFAULT_SCORE_POINTS —— score point definitions expanded from the rule document (src/rule/cap/dedup_scope).
 */

/* targetHasIpv6Host decides whether IPv6 literals match by:reusing ip-utils as the single implementation,so the two regexes cannot drift apart */
import { isIpv6 } from './ip-utils.js'

/* ------------------------------------------------------------------ decision Rule */

/* ------------------------------------------------------------------ decision Rule */

/**
 * what counts as"a real tunnel"(counts as proof of a boundary / intranet break): **the target boundary must actually have been crossed**,
 * That is, one end of the channel is on the target side. Three cases:
 *   · target-outbound: the target connects out to my server (reverse shell landing, frp/Stowaway client running on the target)
 *   · target-http: through the WebShell/HTTP channel of the target (suo5, Neo-ReGeorg, reGeorg, a custom HTTP tunnel)
 *   · target-agent: a tunnel forwarded through a controlled process/session on the target (SSH -R initiated by the target, etc.)
 * Not counted: self-only —— a proxy or server started only on my own VPS / self-hosted server that never touched the target.
 */
const TUNNEL_ENTRY_KINDS = {
  'target-outbound': 'The target connects out on its own (reverse shell / frp client running on the target)',
  'target-http': 'Through a WebShell/HTTP channel on the target (suo5 / Neo-ReGeorg)',
  'target-agent': 'Forwarded through a controlled process/session on the target (SSH -R, etc.)',
  'self-only': 'Only on my own VPS / self-hosted server (not a break-in)',
}
export { TUNNEL_ENTRY_KINDS }

/** Whether this tunnel counts as a"crossed the target boundary". Returns null when undeclared (old data / left blank); the UI then"to be confirmed" instead. */
export function tunnelIsLegit(entryKind) {
  const k = String(entryKind || '').trim()
  if (k === '') return null
  return k !== 'self-only'
}

/**
 * Account/permission score points: **accounts you registered or created yourself do not count as gaining permission** (exercise scores target"taking an account someone else already has").
 * hits on these score points require declaring self_created so self-service signups are not counted as results.
 */
const ACCOUNT_POINT_CODES = ['web-account-user', 'web-account-admin', 'server-shell', 'db-access', 'internal-pivot', 'core-system']
export { ACCOUNT_POINT_CODES }

/**
 * Score points capped by "service": **one port of one asset scores once**.
 *
 *   · Account type (web-account-user / web-account-admin) —— holding the highest-privilege account fills that service:
 *     Ordinary account 10 points, admin 20 points, and farming more accounts on the same service adds nothing
 *     (Both account kinds count as **one class**: taking an ordinary account first and an admin account later scores only the admin row, and the total follows the highest row).
 *   · Database type (db-access) —— same scope: one database fills the permission, and farming a second database account on the same service does not score again.
 *
 * Other score points (webshell/rce/sensitive-data/boundary/…) stay uncapped and accumulate per hit.
 */
const SERVICE_CAPPED_POINT_CODES = ['web-account-user', 'web-account-admin', 'db-access']
export { SERVICE_CAPPED_POINT_CODES }

/**
 * Parse the port out of target:`http://h:8080/x`,`10.0.0.5:6379`,`10.0.0.5:22`.
 * Without a port, or when it cannot be parsed, return null (**never invent 80/443**, or different services get merged into one).
 */
export function parseTargetPort(target) {
  const t = String(target || '').trim()
  if (t === '') return null
  const url = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i.exec(t)
  const authority = url !== null ? url[1] : (/^([^\s/?#]+)/.exec(t) || [])[1]
  if (!authority) return null
  const m = /:(\d{1,5})$/.exec(authority)
  if (m === null) return null
  const n = Number(m[1])
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null
}

/** A port value from the database (older rows may be null/0/an empty string). */
function normalizePort(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null
}

/**
 * Take the "service identity" from target: host[: port].
 * · Use the port as written; when absent infer the protocol default (http→80, https→443, otherwise→no inference),
 * this way `http: //h/x` `http: //h: 80/y` land on the same service;
 * · drop paths/parameters/query strings entirely (`http: //h: 8080/a/b?c=1` → `h: 8080`).
 * Returns null when no host can be parsed.
 */
function targetAuthority(target) {
  const t = String(target || '').trim()
  if (t === '') return null
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s]+)/i.exec(t)
  const scheme = url !== null ? url[1].toLowerCase() : null
  const authority = url !== null ? url[2] : (/^([^\s/?#]+)/.exec(t) || [])[1]
  if (!authority) return null
  const host = authority.replace(/:\d{1,5}$/, '').toLowerCase()
  if (host === '') return null
  let port = parseTargetPort(t)
  /* fill in the protocol default port when none is written: so two spellings of one service are not treated as two services and double-counted */
  if (port === null) {
    if (scheme === 'http') port = 80
    else if (scheme === 'https') port = 443
  }
  return port === null ? host : host + ':' + port
}

/**
 * "Service" key: the granularity of score capping = one port of one asset.
 *   · target parses to host[:port] → use that (`t10.20.30.40:3306`) ——
 *     One service may be scored by different people, some with an asset_id, some with only a target,
 *     only the target can group them together;
 *   · target cannot be parsed (missing / name only) → fall back to the asset: with a port use `a<id>:<port>`,
 *     with no port, record `a<id>:0`(the unknown port of the asset);
 *   · Neither available → null (no service information, so this row takes no part in capping).
 */
export function scoreServiceKey(hit = {}) {
  const authority = targetAuthority(hit.target)
  if (authority !== null) return 't' + authority
  const assetId = hit.asset_id === null || hit.asset_id === undefined || hit.asset_id === '' ? null : Number(hit.asset_id)
  if (assetId === null) return null
  const port = normalizePort(hit.port)
  return 'a' + assetId + ':' + (port === null ? 0 : port)
}

/** "service: human-readable label,used in alerts/reports (e.g. `10.1.2.3:8080`). */
export function serviceLabel(hit = {}, assetIp) {
  const ip = assetIp || hit.asset_ip || ''
  const port = normalizePort(hit.port) ?? parseTargetPort(hit.target)
  if (ip !== '') return port === null ? ip : ip + ':' + port
  /* With no asset id, use the target host[: port](strip the pathand query parameters, never treat the whole URL as the service name);
 When the port comes from the database column but is missing in target, fill it in, so it is obvious at a glance which service it is. */
  const authority = targetAuthority(hit.target)
  if (authority === null) return hit.target ? String(hit.target) : '(service not stated)'
  if (port !== null && !/:\d{1,5}$/.test(authority)) return authority + ':' + port
  return authority
}

/**
 * The **single implementation** of score capping and dedup (data-driven since v0.11.0).
 *
 * The judgment fields come from the score point itself (`score_point.rule / cap / dedup_scope`), no longer relying on a hard-coded list in the code:
 *   · `dedup_scope = service` —— one (asset, port) scores only the highest-value row;
 *   · `dedup_scope = system`  —— one (asset, port, system name) scores only the highest-permission row,
 *     used for"One system scores its highest permission points only once"(mail/OA/central systems, etc.);
 *   · `dedup_scope = target`  —— scores once for the whole target (network boundary break, IPv6 bonus);
 *   · `dedup_scope = none`    —— no dedup; accumulate by unit/card/node count (compute cards etc.).
 * then by `rule` accumulate per group; beyond that rule `cap` part is marked `capped`(cap = 0 means no cap).
 *
 * `self_created = 1`(self-registered / self-created accounts) never score and therefore neither compete nor take a slot.
 *
 * @param {Array} rows - scored rows (must carry code / points / asset_id / port / target / recorded_at;
 *                       optional system_key for the system scope)
 * @param {Map|Object|null} pointsByCode - code → `{rule, cap, dedup_scope, points}`;
 *                       when omitted it degrades to"each code forms its own group, deduped but not capped"(back-compat for old calls)
 * @returns {{capped:number, items:Array, caps:Map}} marked rows + number of capped rows + per-rule cap usage
 */
export function applyScoreCaps(rows = [], pointsByCode = null, nameByAsset = null) {
  const metaOf = (r) => {
    const m = pointsByCode === null || pointsByCode === undefined
      ? undefined
      : (typeof pointsByCode.get === 'function' ? pointsByCode.get(r.code) : pointsByCode[r.code])
    const rule = m && m.rule !== null && m.rule !== undefined ? Number(m.rule) : null
    const legacyScope = legacyCapGroup(r.code)
    return {
      group: rule === null ? 'code:' + String(r.code || '') : 'rule:' + rule,
      cap: m && Number(m.cap) > 0 ? Number(m.cap) : 0,
      scope: (m && m.dedup_scope) || legacyScope || 'none',
      rule,
    }
  }
  const flagged = (rows || []).map((r) => {
    const m = metaOf(r)
    return {
      ...r, capped: false, capped_by_id: null, capped_reason_kind: null,
      service_key: null, cap_group: m.group, dedup_scope: m.scope, rule: m.rule, rule_cap: m.cap,
    }
  })

  /* ① Scoringscope deduplication: within one scoring key keep only the row with the highest value (on a tie, take the one recorded earlier, keeping the order stable) */
  const buckets = new Map()
  for (const r of flagged) {
    if (Number(r.self_created) === 1) continue
    const scope = r.dedup_scope
    if (scope === 'none' || scope === null || scope === undefined) continue
    let key
    if (scope === 'target') key = 'target'
    else if (scope === 'system') key = 'sys:' + String(systemKeyOf(r, nameByAsset) || '')
    else {
      /* `service` scopes must have a real service key (`t<host[:port]>` / `a<id>:<port>`).
         **do not join the dedup** when no service information is available, rather than falling back to"each forms its own key" —— the latter lets
         `svc:#hit7` Such a key makes every hit in one scope cancel the others: measured, 62 rows with no target
         61 of the terminal-access hits were judged deduped and unscored with only 1 kept, silently eating the results.
         Better to under-cap than to cap wrongly:if a service cannot be identified, score each one separately. */
      const svc = scoreServiceKey(r)
      if (svc === null || svc === undefined || String(svc) === '') continue
      key = 'svc:' + String(svc)
    }
    if (key === '' || key === 'svc:null' || key === 'sys:null') continue
    const k = r.cap_group + '|' + key
    if (!buckets.has(k)) buckets.set(k, [])
    buckets.get(k).push(r)
  }
  let capped = 0
  for (const list of buckets.values()) {
    if (list.length < 2) continue
    const best = pickBestHit(list)
    for (const r of list) {
      if (r === best) continue
      r.capped = true
      r.capped_by_id = best.id
      r.capped_by_points = Number(best.points) || 0
      r.capped_by_evidence = best.evidence || null
      r.capped_reason_kind = 'dedup'
      capped += 1
    }
  }

  /* ② rule cap: hits from the same rule scorecumulatively may not exceed the cap (accumulate byscore value from highest to lowest, excess capped) */
  const caps = new Map()
  const byRule = new Map()
  for (const r of flagged) {
    if (r.capped === true || Number(r.self_created) === 1) continue
    if (r.rule_cap <= 0) continue
    if (!byRule.has(r.cap_group)) byRule.set(r.cap_group, [])
    byRule.get(r.cap_group).push(r)
  }
  for (const [group, list] of byRule.entries()) {
    const cap = list[0].rule_cap
    const ordered = [...list].sort((a, b) => {
      const pa = Number(a.points) || 0; const pb = Number(b.points) || 0
      if (pb !== pa) return pb - pa
      return Number(a.id) - Number(b.id)
    })
    let used = 0; let nCapped = 0
    for (const r of ordered) {
      const pts = Number(r.points) || 0
      if (used + pts > cap) {
        r.capped = true
        r.capped_reason_kind = 'cap'
        r.capped_by_points = null
        nCapped += 1
        capped += 1
      } else {
        used += pts
      }
    }
    caps.set(group, { rule: list[0].rule, cap, used, capped: nCapped })
  }
  return { capped, items: flagged, caps }
}

/**
 * participate `system` of the scope dedup"system key".
 *
 * The rule text is"One system scores its highest permission points only once"(mail, OA, central systems, etc.).
 * Judgment order:
 *   ① the value of the hit itself `system_key`(explicitly supplied by the caller, the most accurate);
 *   ② the value of the asset `primary_name`(the primary name of the system name / domain); the asset name is often the same system, the closest"the same system";
 *   ③ Fall back to the service key (asset:port).
 * When none of the three is available return null —— then **do not join the dedup of that scope**; better no cap than a wrong cap.
 */
function systemKeyOf(hit = {}, nameByAsset = null) {
  const svc = scoreServiceKey(hit)
  const svcText = svc === null || svc === undefined ? '' : String(svc)

  /* ① A caller-supplied system_key:**only trust it when it carries a service-key prefix (t<host[:port]> / a<id>:<port>)) is trusted**.
     Callers (listScorePoints / scoreReport / scoreChain) pre-build `asset name|port` such a key,
     degrades to the ... while the asset still has no name `"|8080"` —— trusted as-is, 10.7.7.7:8080 and 10.7.7.8:8080
     get merged into"the same system", capping the results of another host for nothing.
     When it cannot be trusted, **keep going**,falling back to the service key,rather than dropping the whole system scope. */
  const explicit = String(hit.system_key || '').trim()
  if (explicit !== '' && (svcText === '' || explicit.includes(svcText))) {
    /* When there is no service key to validate against,require"name field is non-empty" (this keeps a bare port key from merging every service together) */
    const head = explicit.split('|')[0]
    if (svcText !== '' || String(head).trim() !== '') return explicit
  }

  /* ② asset name (system name/preferred domain name)+ service key —— **this is system scope's main path**.
     The rule text is"One system scores its highest permission points only once"; the coverage is"Same system + same port":
     One system running on several hosts and ports is several instances, each scoring its own highest permission once.
     ⚠️ If you really need"counts once across hosts and ports"requires giving system_key explicitly and using the same value
     (see ①) ——but then confirm for yourself that these hits really arethe same system instances. */
  const id = hit.asset_id === null || hit.asset_id === undefined || hit.asset_id === '' ? null : Number(hit.asset_id)
  const nameOf = (assetId) => {
    if (assetId === null || nameByAsset === null || nameByAsset === undefined) return null
    const raw = typeof nameByAsset.get === 'function' ? nameByAsset.get(assetId) : nameByAsset[assetId]
    const text = raw === null || raw === undefined ? '' : String(raw).trim()
    return text === '' ? null : text
  }
  const name = nameOf(id)
  if (name !== null) return name + '|' + svcText

  /* ③ Falling back to the service key: the same (asset, port)scores once, at the highest privilege only - service scoring is equivalent,
 this is"On one host, system, application and database permissions score once at the highest permission only" (G1) fallback. */
  if (svcText !== '') return svcText

  /* ④ When none of the three is available (no asset_id,no system name,target resolves to no host):
     fall back to **the id of this hit itself** —— that is,"mutually distinct", each scored on its own.
     Better to cap too little than to cap wrongly: judging two indistinguishable hits"the same system"would eat the results of the user for nothing.
     ⚠️ Math.random() **must not** be used here: the same hit, across two calls (console / report / attack chain),
     different hits would land on different keys,Scoringmaking the scoring scope unstable. */
  return '#hit' + String(hit.id ?? '0')
}

/** Pick"the row that scores": the highest by value; on a tie, take, on a tiethe earlier-recorded one (smallerid)). */
function pickBestHit(list) {
  return list.reduce((a, b) => {
    const pa = Number(a.points) || 0; const pb = Number(b.points) || 0
    if (pb !== pa) return pb > pa ? b : a
    return Number(b.id) < Number(a.id) ? b : a
  }, list[0])
}

/** Legacy grouping scopes (compatible with v0. 10 and earlier: accountand database points cap at"same asset, same port")). */
function legacyCapGroup(code) {
  const c = String(code || '').trim()
  if (c === 'web-account-user' || c === 'web-account-admin') return 'service'
  return SERVICE_CAPPED_POINT_CODES.includes(c) ? 'service' : null
}


/**
 * Read the score point metadata (code → `{ rule, cap, dedup_scope, points, enabled, builtin, src }`).
 * Shared by the console / report / attack chain, so that"reading the same rules three times and dropping one field each time".
 * @param db - target database handle.
 */
function loadScoreMeta(db) {
  return new Map(db.prepare('SELECT code, rule, cap, dedup_scope, points, enabled, builtin, src FROM score_point')
    .all()
    .map((r) => [String(r.code), {
      rule: r.rule === null || r.rule === undefined ? null : Number(r.rule),
      cap: Number(r.cap) || 0,
      dedup_scope: r.dedup_scope || 'service',
      points: Number(r.points) || 0,
      enabled: r.enabled === null || r.enabled === undefined ? 1 : Number(r.enabled),
      builtin: Number(r.builtin) === 1,
      src: r.src === null || r.src === undefined ? null : Number(r.src),
    }]))
}

/**
 * Asset id → system name (primary_name),`system` the scope uses it to"the same set of systems"group them together.
 * @param db - target database handle.
 */
function loadAssetNames(db) {
  return new Map(db.prepare('SELECT id, primary_name FROM asset').all()
    .filter((a) => a.primary_name).map((a) => [Number(a.id), a.primary_name]))
}

/**
 * The **actual value** of this hit = tier value × multiplier.
 *   · Tier value: the value of the hit itself wins (merged rows carry several tiers); otherwise fall back to the default value of the score point;
 *   · Multiplier: G5 data volume doubling (over 100 million rows / 10TB, or controlling knowledge-base related systems) ×2,
 *     G6 IPv6 results ×3. The multiplier applies to the **permission points**, so it is folded into the value and capped together with the cap
 *     (the document requires"the cap still follows the original cap for that system type and is never exceeded because of the multiplier").
 */
function hitPointsOf(hit = {}, metaByCode = null) {
  let base = 0
  if (hit.points !== null && hit.points !== undefined && hit.points !== '') {
    base = Number(hit.points) || 0
  } else {
    const code = hit.code === null || hit.code === undefined ? null : String(hit.code)
    if (code !== null && metaByCode !== null && metaByCode !== undefined) {
      const meta = typeof metaByCode.get === 'function' ? metaByCode.get(code) : metaByCode[code]
      if (meta !== undefined && meta !== null) base = Number(meta.points) || 0
    }
  }
  const mult = Number(hit.multiplier)
  return Math.round(base * (Number.isFinite(mult) && mult > 0 ? mult : 1))
}

/**
 * Is the host part of this target an IPv6 literal (http://[2001:db8::1]:8080/x, 2001:db8::1, [::1]:22).
 *
 * A crude character-class regex is no substitute: IPv6 mixes in hexadecimal letters (a-f),
 * Writing it as /^\[[0-9a-f:]+\]/ like this"looking only at colons and hex"misses addresses containing letters
 * (Measured: db8 inside 2001:db8::1 was missed, so the G6 ×3 never took effect).
 * So hand the host part to isIpv6() —— the same implementation used by cidrOf / scopeOfIp.
 */
function targetHasIpv6Host(target) {
  const text = String(target || "").trim()
  if (text === "") return false
  const bracket = /^[a-z][a-z0-9+.-]*:\/\/(\[[^\]]+\])/i.exec(text)
  if (bracket !== null) return isIpv6(bracket[1].replace(/^\[|\]$/g, ""))
  const url = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i.exec(text)
  const authority = url !== null ? url[1] : (/^([^\s/?#]+)/.exec(text) || [])[1]
  if (!authority) return false
  /* A bare IPv6 needs brackets to carry a port,so strip the brackets here before trying to peel off the port */
  const host = authority.replace(/^\[|\]$/g, "").replace(/:\d{1,5}$/, "")
  return isIpv6(host)
}

/**
 * Turn the G5 / G6 multiplier rules into a multiplier value (applies to permission points only and never breaks the original cap —— the cap absorbs it).
 *   · `ip_version === 6` or target is an IPv6 literal → ×3 (G6);
 *   · `data_scale === "large"` → ×2 (G5: over 100 million rows or 10TB);
 *   · `data_scale === "knowledge-base"` → ×2 (G5: controlling knowledge-base related systems);
 *   · Both hit → multiply. The document does not forbid stacking, so take the reading favorable to the exercise side and **state the reason honestly**.
 * @param hit - hit parameters (ip_version / data_scale / target).
 * @returns `{ multiplier, reasons }`
 */
function scoreMultiplierOf(hit = {}) {
  const reasons = []
  let multiplier = 1
  const target = String(hit.target || "")
  const ipv6 = Number(hit.ip_version) === 6 || targetHasIpv6Host(target)
    /* A bare IPv6 fallback regex must contain ≥2 colons, covering:dc01:389 / ad01:8080 internal host:port names:port
       With only one colon,the old regex would misread them as IPv6 and silently lose the finding ×3 */
    || /(^|\/\/)(?:\[[0-9a-f:]+\]|[0-9a-f]*(?::[0-9a-f]*){2,})/i.test(target)
  if (ipv6) { multiplier *= 3; reasons.push("G6 IPv6 results ×3") }
  const scale = String(hit.data_scale || "").trim().toLowerCase()
  if (scale === "large") { multiplier *= 2; reasons.push("G5 data volume over 100 million rows / 10TB ×2") }
  else if (scale === "knowledge-base" || scale === "kb") { multiplier *= 2; reasons.push("G5 controlling knowledge-base related systems ×2") }
  return { multiplier, reasons }
}

/**
 * **Unified scoring evaluation**: the console / report / attack chain all call this one function to compute"which row scores and which is capped".
 *
 * Input is a group of"hit rows", and output their scoring markers. Callers only need to make sure each row carries
 * `{ id, code, points, asset_id, port, target, self_created }` and **the actual value of this hit**
 * (`points` field; do not pass the default value of the score point —— merged rows carry several tiers, and passing the default flips which row scores).
 *
 * @param db - target database handle.
 * @param rows - array of hit rows.
 * @param options - `{ meta?, names?, enabledOnly? }`: reuse the metadata already read;`enabledOnly` to true
 *                  when"deactivated score points"hits are marked unscored directly (the report and console scopes must agree).
 * @returns `{ byId, items, caps, meta, names, disabledIds }`
 */
function evaluateScoreBoard(db, rows = [], options = {}) {
  const meta = options.meta || loadScoreMeta(db)
  const names = options.names || loadAssetNames(db)
  const prepared = (rows || []).map((h) => {
    const code = h.code === null || h.code === undefined ? null : String(h.code)
    const m = code === null ? undefined : meta.get(code)
    const nm = h.asset_id === null || h.asset_id === undefined ? null : names.get(Number(h.asset_id))
    return Object.assign({}, h, {
      code,
      /* points must be"the actual value of this hit"(see) */
      points: hitPointsOf(h, meta),
      rule: m === undefined || m.rule === undefined ? null : m.rule,
      cap: m === undefined ? 0 : m.cap,
      dedup_scope: m === undefined ? 'service' : m.dedup_scope,
      cap_group: m === undefined || m.rule === null || m.rule === undefined ? 'code:' + String(code) : 'rule:' + m.rule,
      rule_cap: m === undefined ? 0 : m.cap,
      system_key: [nm || '', normalizePort(h.port) ?? parseTargetPort(h.target) ?? ''].join('|'),
    })
  })
  const evaluated = applyScoreCaps(prepared, meta, names)
  const byId = new Map(evaluated.items.map((x) => [x.id, x]))
  const disabledIds = new Set()
  if (options.enabledOnly === true) {
    for (const h of prepared) {
      const m = h.code === null ? undefined : meta.get(h.code)
      if (m !== undefined && Number(m.enabled) !== 1) disabledIds.add(h.id)
    }
  }
  return { byId, items: evaluated.items, caps: evaluated.caps, meta, names, disabledIds }
}

/**
 * Why this hit does not score (one shared sentence for the alert / UI / report so the three cannot drift).
 * @param hit - scored row (with code / target / port / rule / rule_cap / capped_reason_kind)
 * @param bestPoints - which row won the dedup (the value of that row)
 */
export function scoreCapReasonText(hit = {}, bestPoints) {
  const label = serviceLabel(hit)
  if (hit.capped_reason_kind === 'cap') {
    return '"' + label + '" does not score:'
      + (hit.rule === null || hit.rule === undefined ? '' : 'Rule ' + hit.rule + ' ')
      + ' has **accumulated to the cap of that rule (' + (Number(hit.rule_cap) || 0) + ' (minutes)** — Part of the same rule above the ceiling is no longer cumulative.'
      + 'Spend effort on other rules or other assets; do not keep farming a rule that has hit its cap.'
  }
  return '"' + label + '" permissions on this target are already maxed out (scoring scope: per target only the highest row counts'
    + (bestPoints === undefined || bestPoints === null ? '' : ', +' + bestPoints + ' pts')
    + ') —— this one no longer scores under the rules and only leaves a trace; **move to another target or another rule, do not farm the same kind of result on one target**.'
}

/** Kept for compatibility (beforev0.10 this was called serviceCapReason). */
export const serviceCapReason = scoreCapReasonText


/**
 * The **rough screening threshold** for data scale: 1 million rows/lines.
 * Its purpose changed from a scoring item for large volumes of sensitive information into the G5 multiplier magnitude self-check —— see the warning in addScoreHit.
 * The official G5 threshold in the document is "over 100 million rows or 10TB"; a lower tier is used here for"whether a magnitude is written"rough screening,
 * Below it a check prompt appears, but scoring is not blocked.
 */
export const SENSITIVE_DATA_MIN_ROWS = 1000000

/**
 * Parse the data volume (row/record counts) out of the evidence text.
 * Supports "120 ×10, 000 items""1300 ×10, 000 rows""1, 200, 000 records""2. 5 ×10, 000 rows""1200000 records".
 * **Only forms carrying a counter (//entries/records/rows) or a Chinese magnitude (/…)** - 
 * Bare numbers are not accepted, or digits inside a passphrase get `123456`and port numbers as data volumes.
 * Return null when it cannot be parsed (the caller prompts for the magnitude; never guess or invent numbers).
 */
export function parseRowCount(evidence) {
  const text = String(evidence || '')
  if (text.trim() === '') return null
  const units = { 亿: 1e8, 千万: 1e7, 百万: 1e6, 十万: 1e5, 万: 1e4, 千: 1e3 }
  const nums = []
  /* "number + unit + //entries": the unit is a Chinese quantifier, or the English records/rows/entries */
  const cn = /(\d[\d,]*(?:\.\d+)?)\s*(亿|千万|百万|十万|万|千)?\s*(条|行|记录|数据|records?|rows?|entries)/gi
  for (const m of text.matchAll(cn)) {
    const base = Number(String(m[1]).replace(/,/g, ''))
    if (!Number.isFinite(base)) continue
    const mult = m[2] === undefined ? 1 : units[m[2]]
    nums.push(Math.round(base * mult))
  }
  if (nums.length > 0) return Math.max(...nums)
  /* A bare"exported 120 10k form (no counter such as/)is recognized too, but it must carry a Chinese magnitude */
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(亿|千万|百万|十万|万|千)/g)) {
    const base = Number(String(m[1]).replace(/,/g, ''))
    if (Number.isFinite(base)) nums.push(Math.round(base * units[m[2]]))
  }
  return nums.length === 0 ? null : Math.max(...nums)
}

/** Thousands for readability,so numbers read more naturally in alerts. */
export function formatRows(n) {
  return Number(n).toLocaleString('en-US')
}


/* ------------------------------------------------------------------ default scoring points */

/**
 * Score point → delivery criteria (what counts as obtaining it, what proves it, how to reproduce it).
 *
 * Why a separate table instead of stuffing it into `score_point.description`:
 * The description is"terms of the rules document"(used by the agent to judge the tier); this table is"the reproduction scope shown to the reviewer",
 * The two have different audiences and different depth. Reports and the UI look these notes up by code,
 * Updating the rules document need not touch this table, and vice versa.
 *
 * Fields:
 *   · need   —— acceptance test: what must hold for this item to count as obtained (for the reviewer to reconcile)
 *   · proof  —— self-evidence: what evidence to attach (the G7 evidence requirements)
 *   · replay —— reproduction entry: which request / command to replay with ("reproducible"the most direct answer)
 *   · script —— the action a front-line operator can follow directly (copy-pasteable where possible)
 */
export const SCORE_CONFIRM = {
  'domain-control': {
    need: 'The resolution records of the target domain are changed to something we control (NS/A records live), or the domain admin console is operable',
    proof: 'Admin console screenshot + dig/nslookup before and after the record change',
    replay: 'nslookup <domain> <our NS>; or the raw request from the admin console',
    script: 'dig NS <domain> @8.8.8.8\ndig <domain> @<our-NS>',
  },
  'terminal-access': {
    need: 'Can give instructions to the terminal and retrieve the results.',
    proof: 'Output of id/hostname on the controlled endpoint + proof of its relationship to the target organization (G7)',
    replay: 'Running id in the remote-control session; or the check-in log of the trojan/remote-control agent',
    script: 'id; whoami; hostname',
  },
  'server-host': {
    need: 'Executed a command on the host and got output back (WebShell / reverse shell / remote control all qualify)',
    proof: 'Command output (id / hostname) + WebShell connection details or session records',
    replay: 'Raw WebShell request (directly replayable); or the listener log of a reverse shell',
    script: 'id; uname -a; cat /etc/passwd | head',
  },
  'db-credential': {
    need: 'Connected to the database with an account and ran a query (unauthenticated access counts too: connecting is enough)',
    proof: 'Query output after a successful login (select user(), version()) + the permission level of the account',
    replay: 'mysql -h <host> -P <port> -u <user> -p\'<pass>\' -e "select user(),version()"',
    script: 'mysql -h <host> -u <user> -p -e "select user(),version(),current_user()"',
  },
  'web-app': {
    need: 'Logged into the system with an existing target account (ordinary or admin) and accessed a protected page',
    proof: 'Post-login page content/output + session Cookie or Token (proving it is not just a password)',
    replay: 'Raw login request (with the witness Cookie/Token) + one protected-page request carrying the session',
    script: '"Curl-i-s-X POST"-d "username"<u>&password=<p>" -c cookie.txt\nCurl-s-b cookies.txt < Protected Pages>',
  },
  'central-system': {
    need: 'Logged into a central system such as a bastion host / domain controller / SSO / endpoint management backend and obtained admin rights',
    proof: 'Manage background pageshot + to reflect the operation of "controlled subnodes" (20% login, hosting node or 20)',
    replay: 'Raw login request + the request and response of one control action (such as listing managed hosts)',
    script: '"Curl-s-b cookies.txt"',
  },
  'bigdata-system': {
    need: 'Obtaining admin or ordinary rights on a big data platform (Hadoop/Spark/ES, etc.)',
    proof: 'Platform management page/API output + the accessible data volume (row count or capacity)',
    replay: 'Raw platform API request (for example ES _cat/indices, YARN /ws/v1/cluster/apps)',
    script: 'curl-s "The Platform Interface"',
  },
  netdev: {
    need: 'Logged into a network device (firewall/router/switch/VPN/gateway) and obtained permission',
    proof: 'Device management page screenshot + routing table or connection-count screenshot (explicitly required by G7)',
    replay: 'Raw device login request + the output of the command that read the routing table',
    script: 'show ip route    # or display ip routing-table',
  },
  'netdev-redirect': {
    need: 'The device actually changed traffic flow (policy/route/DNS change took effect)',
    proof: 'Routing table or policy comparison before and after the change + evidence that our node received the traffic',
    replay: 'Raw policy configuration request + packet capture/access logs on a node we control',
    script: 'tcpdump -ni any port <port> -c 10',
  },
  'netdev-implant': {
    need: 'An executable remote-control/persistence payload was implanted on the device **and** used to complete further attacks',
    proof: 'Evidence of the remote-control process or persistence entry + records of later results launched through that device',
    replay: 'Raw request/command of the implant action + access logs of later traffic through that device',
    script: '',
  },
  iiot: {
    need: 'Obtaining admin rights on an industrial internet system, or bulk control of the connected devices under it',
    proof: 'Admin console screenshot + the list and count of controlled devices',
    replay: 'Raw login request + the device-list API response',
    script: '',
  },
  'cloud-platform': {
    need: 'Admin rights on a cloud management platform; or bulk control of cloud nodes via ak/sk (node points require ≥100 nodes)',
    proof: 'Screenshot of the platform management page; for ak/sk include the list and count of controlled nodes, or proof of admin rights (adding nodes / changing permissions)',
    replay: 'Raw platform API request (listing instances, creating users, etc.)',
    script: 'curl-s-H "Authorization: Bearer <token>"',
  },
  'iot-platform': {
    need: 'Obtaining rights on an IoT management platform, or bulk-controlling devices through its connection points',
    proof: 'Platform management page screenshot + connection-point/device counts',
    replay: 'Raw platform login plus the device-list API output',
    script: '',
  },
  'iot-corenet': {
    need: 'Pivoted from an IoT endpoint device into the core network and controlled business production or other important systems',
    proof: 'Path description (which endpoint → core network → which system) + control evidence for that system',
    replay: 'The lateral-movement command issued from the endpoint + the login/operation request against the core-network system',
    script: '',
  },
  secdev: {
    need: 'Obtaining admin rights on a non-central security device (IPS/IDS/audit/WAF)',
    proof: 'Device management page screenshot + an action showing the policy is controllable',
    replay: 'Raw login request + one policy-read API response',
    script: '',
  },
  'file-storage': {
    need: 'Obtaining backend access to a file storage system (FTP/NAS/network drive/object storage), or an ordinary account on it',
    proof: 'Directory listing screenshot + the list of readable files (data results score separately, see G2)',
    replay: 'Raw directory-listing request (FTP LIST / S3 ListObjects / WebDAV PROPFIND)',
    script: 'Curl-s "Stolen Interface"',
  },
  'ai-agent': {
    need: 'Control of a model agent / skill or other agent tooling and **actually driving it to execute an action**',
    proof: 'Conversation or call logs + the action the agent was driven to perform and its result (the range is judged by depth of control)',
    replay: 'Raw request that drove the agent + the output of the action it executed',
    script: '',
  },
  'model-compute': {
    need: 'Obtaining system admin rights on a compute management platform / training data and knowledge-base system',
    proof: 'Admin console screenshot + an action showing compute scheduling or readable/writable data',
    replay: 'Raw platform login plus the scheduling/data API output',
    script: '',
  },
  'model-data': {
    need: 'Obtaining admin rights on a model-related data system (can affect training/inference/operations or steal or tamper with weights)',
    proof: 'Admin console screenshot + the list of readable/writable models and datasets',
    replay: 'Raw platform API output (listing models, downloading weights)',
    script: '',
  },
  'computepower-admin': {
    need: 'Obtaining admin rights on compute infrastructure',
    proof: 'Admin console screenshot + proof of schedulable resources',
    replay: 'Raw platform login plus the resource-list API output',
    script: '',
  },
  'computepower-cards': {
    need: 'Actually obtaining compute-card resources (10 points per card) or control of a card-pooling platform',
    proof: 'Card resource list (with count) + evidence of submitting jobs or exclusive card allocation',
    replay: 'nvidia-smi output / the card-list API of the platform',
    script: 'nvidia-smi -L',
  },
  'boundary-logical': {
    need: 'Established a channel to the intranet from the target side and can **actually reach intranet targets**',
    proof: 'Tunnel registration (the entry must be on the target side) + output/screenshots of reaching intranet targets through it (G7)',
    replay: 'the command and output of reaching the intranet target through the tunnel; the tunnel setup command',
    script: 'curl --socks5-hostname 127.0.0.1:<port> http://<intranet-ip>/ -i',
  },
  'boundary-strong': {
    need: 'Breaking through gateway-type hard isolation, entering the hard-isolated business intranet and actually reaching intranet targets',
    proof: 'Screenshots of control over gateway-type isolation devices + screenshots proving intranet access (G7)',
    replay: 'The command and output of reaching the intranet target through the hard-isolated channel',
    script: '',
  },
  'boundary-physical': {
    need: 'Breaking physical isolation / entering the core production network and actually reaching the target',
    proof: 'Screenshots of control over the firewall/VPN/multi-NIC host/gateway + a screenshot showing intranet access (G7)',
    replay: 'The command and output of reaching the target after entering the core network',
    script: '',
  },
  'boundary-supply': {
    need: 'Reached the intranet of a defended organization through a supply-chain ops channel or cloud service (scored separately by case)',
    proof: 'Control evidence on the supply chain / cloud side + proof of reaching the intranet of the defended organization; state which case applies',
    replay: 'The command and output of entering the intranet through the supply-chain channel',
    script: '',
  },
}

/** Delivery criteria for one score point; returns null when there is no dedicated entry (the report then falls back to showing only evidence). */
export function scoreConfirmOf(code) {
  const key = String(code || '').trim()
  return SCORE_CONFIRM[key] === undefined ? null : SCORE_CONFIRM[key]
}

export const DEDUP_SCOPES = ['service', 'system', 'target', 'none']

/**
 * The complete definition of one score point (a factory function, avoiding repeated fields across 22 objects).
 *
 * The two numbers serve different purposes, **do not mix them**:
 *   · `src`  —— The ""original index"(merged rows record the first original index),
 *               used only to reconcile item by item with the original table; appears in docs and code comments;
 *   · `rule` —— **cap grouping key** internal to this implementation (`applyScoreCaps` cap accumulates against it).
 *               It must be **unique**: historically the original item number served as the group key, which merged the 16/17 rows and
 *               the two sub-items of 19 shared one key —— one hit would eat the cap of the other,
 *               and `rule` The numbering has duplicates (two 19s) and gaps (6/17/20/21),
 *               the model reads"Rule 19 has hit its cap"makes them indistinguishable.
 *               now unified as contiguous unique 1..N, matching array order one to one.
 */
const sp = (src, rule, tier, code, name, category, points, cap, dedup_scope, description) => ({
  src, rule, tier, code, name, category, points, cap, dedup_scope, description,
})

/* ── general rule (G1–G8, cutting across every scoring point; not scored on their own, written into the docsprompts)────────────
 G1 highest permission scores once ｜ G2 data results score separately ｜ G3 caps apply per defending organization ｜
 G4 devices scored per unit ｜ G5 data volume doubling ｜ G6 IPv6 ×3 (never above the original cap) ｜
 G7 evidence requirements ｜ G8 fallback: other systems are scored after review by the specialist team.
 See docs/scoringrule-merged. md. */
export const SCORE_GENERAL_RULES = [
  { code: 'G1', name: 'highest permission only, scored once', detail: 'When several permissions are obtained on the same system, host or database, score once at the highest level (obtaining both admin and ordinary permission scores only the admin permission).' },
  { code: 'G2', name: 'Data results score separately', detail: 'Mail data, business data, data assets and similar results score separately by data importance and are never mixed into permission points.' },
  { code: 'G3', name: 'cap scope', detail: 'The cap of each item applies to a single defending organization and all of its subordinate units; nothing accrues past the cap.' },
  { code: 'G4', name: 'Devices/endpoints scored per unit', detail: 'Printers, wifi routers 5 minutes/desk; PC, Pad, mobile phones, cameras, large electronic screen 10 minutes/stand; cloud host, container, hosting interconnectivity, physical connection points, etc. Batch control is converted to "the alleged node".' },
  { code: 'G5', name: 'Data volume doubling', detail: 'Systems with a large data volume (important data over 100 million rows or 10TB) double their score; controlling knowledge-base related systems doubles the score. Ordinary log data generated by the system does not count.' },
  { code: 'G6', name: 'IPv6 multiplier', detail: 'Results obtained over IPv6 score ×3, but the cap still follows the original cap for that system type and is never exceeded because of the multiplier.' },
  { code: 'G7', name: 'required evidence', detail: 'Breaking a network boundary requires control screenshots of the isolation device and screenshots proving intranet access; controlled phones, Pads and other endpoint devices must be shown to belong to the target organization; network device permission requires evidence such as routing tables or screenshots of connection counts.' },
  { code: 'G8', name: 'fallback clause', detail: 'Permissions on other systems, servers, devices and the like carry no preset value; the specialist team assigns points after review.' },
]

/**
 * Default score points - **strictly aligned with the Intrusion Break-in Scoring Rules (merged edition), 25 items in total**
 * (I. 21 permission items + II. 4 network boundary items, 8 categories in total; among them"different billing units within one row"split into standalone score points, such as admin rights on compute infrastructure and compute cards).
 *
 * Difference from the previous version: no longer grouped by"permission tiers within one rule"split into rows - one row = one line of the merged edition
 * (`tier` state the tier/sub-item of the row in the field), and only tiers with **different billing units** keep sub-items
 * (such as the case of compute infrastructure"admin permission""compute cards 10 points per card").
 *
 * Field meanings:
 * · src as defined in the merged edition: "original index"(used to reconcile item by item with the original table);
 * · group UI grouping: GENERAL = control of general systems, WEB = control of web application systems,
 * CENTRAL = control of central systems, BIGDATA = control of big data systems,
 * NETINFRA = control of network infrastructure, STORAGE = file storage systems,
 * MODEL = control of model-related systems, BOUNDARY = network boundary break;
 * · points per-hit value (for a row with several tiers use its primary tier and spell out each tier in the explanation);
 * · cap the cap of the item (0 = no cap); dedup_scope is the scoring scope.
 */
export const SCORE_GROUPS = [
  { code: 'GENERAL', name: 'Control of general systems' },
  { code: 'WEB', name: 'Control of web application systems' },
  { code: 'CENTRAL', name: 'Control of central systems' },
  { code: 'BIGDATA', name: 'Control of big data systems' },
  { code: 'NETINFRA', name: 'Control of network infrastructure' },
  { code: 'STORAGE', name: 'File storage systems' },
  { code: 'MODEL', name: 'Control of model-related systems' },
  { code: 'BOUNDARY', name: 'Breaking network boundaries' },
]

export const DEFAULT_SCORE_POINTS = [
  /* ══, obtaining privileges (18)══════════════════════════════════════════════ */

  /* 1 Domain control permission */
  sp(1, 1, 'top-level 50 / second-level 20 points each', 'domain-control', 'Domain control permission', 'GENERAL', 50, 400, 'system',
    '**Top-level domain 50 points each, second-level domain 20 points each**, scored by domain type; this item caps at 400 points (G3).\n'
    + 'State the domain and its type in the evidence when scoring; for a second-level domain set the per-hit value to 20.'),

  /* 2 terminal access */
  sp(2, 2, '5 / 10 points per unit', 'terminal-access', 'Endpoint permission (phones, pads, PCs, printers, cameras, wifi routers, etc.)', 'GENERAL', 10, 600, 'system',
    '**Printers and wifi routers 5 points each; PCs, Pads, phones, cameras, electronic display walls 10 points each** (G4), accumulated per device; this item caps at 600 points (G3).\n'
    + 'Controlled endpoint devices must be shown to belong to the target organization (G7); for a 5-point tier device set the per-hit value to 5.\n'
    + 'Endpoints obtained through phishing score under this item as well; state the role of the target person in the evidence (general office / IT operations / business operations).'),

  /* 3 server host privileges */
  sp(3, 3, 'ordinary 10 / admin 50 points each', 'server-host', 'Server host permission (WebShell permission included)', 'GENERAL', 50, 600, 'system',
    '**Ordinary permission 10 points each, admin permission 50 points each**; this item caps at 600 points (G3).\n'
    + 'One host scores once at its highest permission (G1) —— after root/SYSTEM the same host no longer adds ordinary permission.\n'
    + 'taking 1 server host is not penalized; for an ordinary permission set the per-hit value to 10.'),

  /* 4 database connection credentials */
  sp(4, 4, 'ordinary 10 / admin 50 / unauthenticated 10 points each', 'db-credential', 'Database connection account and password (SQL injection included)', 'GENERAL', 50, 400, 'system',
    '**Ordinary user permission 10 points each, admin permission 50 points each; redis and other blank-password or unauthorized-access findings all score 10 points each**; this item caps at 400 points (G3).\n'
    + 'The same permission level on one database (admin included) scores once; system, application and database permissions on one host score once at the highest level (G1).\n'
    + 'Data results score separately (G2); for an ordinary permission / unauthenticated access set the per-hit value to 10.'),

  /* 5, 6 mailbusiness production systems (in the original table both items shared onerule cap) */
  sp(5, 5, 'admin 100 / ordinary 50 points each', 'web-app', 'Mail systems / office automation and business production systems / other web application system permissions', 'WEB', 100, 2000, 'system',
    '**Admin permission 100 points each, ordinary user permission 50 points each; a system scores its highest permission only once** (G1); this item caps at 2000 points (G3).\n'
    + 'Merge items 5 and 6 of the original table (the rule is identical to the ceiling),** the category "Control Web Application System"**; the score indicates the type of system: \n'
    + '· **Mail systems**;\n'
    + '· **Office automation and business production systems** (office OA, ERP, direct-report messaging, finance systems, business production systems, data warehouses, etc. —— systems whose compromise or outage affects the business production, operations management or daily office work of an industry or an organization);\n'
    + '· **Other web application systems (catch-all category)**: HTTP/HTTPS sites where an account from the credential list **verifiably logs in**,'
    + 'Anything that fits no more specific score point category (central systems go to item 7, big data systems to item 8, cloud management platforms to item 11, IoT control platforms to item 12, security devices to item 13, etc.),'
    + 'A uniform score by item (administrator 100/ Normal 50). ** Only `host:port`, Web login (backstage, management end, operating platform, self-study operating system, etc.) is registered in the certificate.**'
    + 'A prior determination of whether there is a more appropriate category is not classified as "control Web application" and is not omitted by "not seeing if it is a mailbox/OA".'
    + 'Points `target` Writes the actual login URL (with port), evidence writes "what station + what account number + administrator/salent" and press the red line first to check in first.\n'
    + 'Mail data scores separately by importance (G2); for an ordinary user permission set the per-hit value to 50.'),

  /* 7 centralized management systems */
  sp(7, 6, 'admin 500 / ordinary 50 points each', 'central-system', 'Central system permission (operations / identity / networking / endpoint management backend)', 'CENTRAL', 500, 4000, 'system',
    '**System administrator permission 500 points each, ordinary permission 50 points each**; each permission level scores once, so obtaining both admin and ordinary permission scores only the admin permission (G1); this item caps at 4000 points (G3).\n'
    + 'Central systems fall into four classes:\n'
    + '· **Operations central-control systems**: bastion hosts, centralized monitoring, unified resource publishing and the like;\n'
    + '· **Identity and permission management systems**: SSO, 4A, IAM and the like;\n'
    + '· **Network central-control systems**: domain controllers, certificate authorities, SDWAN unified controllers and the like;\n'
    + '· **Endpoint host management backends**: endpoint management software backends, zero-trust control centers and the like.\n'
    + '⚠️ Cross-class references to the sub-values of "control general systems" for mainframe, terminal, etc. hosted systems** (e.g. PC, mobile terminal 10 minutes/desk, G4) —'
    + '**Do not score it at the 500-point top tier for central systems**, that would run far too high; bulk control needs proof: logging in to at least 20% of the managed nodes, capped at 20 nodes.'),

  /* 8 big-data systems */
  sp(8, 7, 'admin 1000 / ordinary 100 points each', 'bigdata-system', 'Big data system permission', 'BIGDATA', 1000, 4000, 'system',
    '**Admin permission 1000 points, ordinary permission 100 points each**; each permission level scores once, so obtaining both admin and ordinary permission scores only the admin permission (G1); this item caps at 4000 points (G3).\n'
    + 'Data scores separately (G2); **under 500 million valid rows or 1TB it is treated as an ordinary database** (that is, use the item 4 values instead).'),

  /* 9 network device privileges */
  sp(9, 8, 'ordinary 100 / admin 200 / bonus 200·1000 points', 'netdev', 'Network device permission (firewalls, routers, switches, gateways, optical diodes, data diodes, VPNs, etc.)', 'NETINFRA', 200, 2000, 'service',
    '**Ordinary user permission 100 points, admin permission 200 points**; this item caps at 2000 points (G3). Requires evidence such as routing tables or screenshots of connection counts (G7).\n'
    + 'Doing the following on the same device **adds points** (score at the tier reached):\n'
    + '· Using the device for **network redirection or business hijacking**: +200 points;\n'
    + '· **Implanting a remote-control program on the device and successfully following up with attacks**: 1000 points.\n'
    + 'For an ordinary permission or a bonus sub-item, set the per-hit value to the actual tier.'),

  /* 10 industrial internet systems */
  sp(10, 9, 'admin 200 / device 10 points each', 'iiot', 'Industrial internet system permission', 'NETINFRA', 200, 2000, 'system',
    '**Admin permission on the management console 200 points; managed interconnected devices 10 points each** (G4); this item caps at 2000 points (G3).\n'
    + 'Includes connected vehicles, smart manufacturing, remote diagnostics, intelligent transport and similar. To accumulate devices per unit, use a separate hit record (with the value set to 10).'),

  /* 11 cloud management platforms */
  sp(11, 10, 'admin 500 / node 10 points per node', 'cloud-platform', 'Control of a cloud management platform (including PaaS platforms such as K8S, Red Hat OpenShift, etc.)', 'NETINFRA', 500, 2000, 'system',
    '**Admin permission 500 points; cloud hosts and containers 10 points each** (G4); this item caps at 2000 points (G3). Cloud business systems score separately under the important-system rules.\n'
    + 'Bulk control through ak/sk by default **scores only the controlled nodes and no admin points**, unless admin permission is proven (for example adding cloud nodes, managing user permissions).\n'
    + '⚠️ **Under 100 nodes it scores as an ordinary web application and the nodes score nothing** (that is, use the item 5 and 6 scope).'),

  /* 12 IoT device management platforms */
  sp(12, 11, 'platform 200 / connection point 10 / core network +5000 points', 'iot-platform', 'IoT device management platform permission', 'NETINFRA', 200, 2000, 'system',
    '**An IoT platform with control functions 200 points; 10 points per device counted from connection points on the platform** (G4); this item caps at 2000 points (G3).\n'
    + '**Pivoting through an IoT endpoint device into the core network and controlling business production or other important systems adds 5000 points separately** (not bound by the 2000-point cap of this item; recorded as its own hit).'),

  /* 13 security devices */
  sp(13, 12, 'admin 200 points', 'secdev', 'Security device permission (IPS, IDS, audit devices, WAFs and other non-central security devices)', 'NETINFRA', 200, 1000, 'service',
    '**Admin permission 200 points**; this item caps at 1000 points (G3). Limited to non-central security devices (central ones go to item 7).'),

  /* 14 File storage systems */
  sp(14, 13, 'admin 50 / ordinary 10 points each', 'file-storage', 'File storage system permission (FTP, object storage, enterprise NAS, enterprise network drives, etc.)', 'STORAGE', 50, 500, 'system',
    '**Admin permission 50 points each; ordinary user permission, empty systems, or systems holding only test data 10 points each**; this item caps at 500 points (G3).\n'
    + 'Includes FTP, object storage (scored per system), enterprise NAS, enterprise drives and similar; data scores separately (G2). When only ordinary permission is held, set the per-hit value to 10.'),

  /* 15 model agents / agent  tools */
  sp(15, 14, '100–500 points each', 'ai-agent', 'Model agents, skills and other agent tooling (and the ability to operate the agent to attack)', 'MODEL', 100, 4000, 'service',
    '**100–500 points each**, a range judged by depth of control and operation; this item caps at 4000 points (G3).\n'
    + 'Includes model agents, skills and other agent tooling; state the depth of control/operation in the evidence when scoring, and adjust the per-hit value to the assessed tier.'),

  /* 16,17 compute management platforms + training data/knowledge base systems (in the original table the two items wereruleword-for-word identical) */
  sp(16, 15, 'System admin permission 500 points each', 'model-compute', 'Compute management platform permission / training data and knowledge-base system permission', 'MODEL', 500, 4000, 'system',
    '**System admin permission 500 points each**; this item caps at 4000 points (G3).\n'
    + 'This item merges items 16 and 17 of the original table (identical wording); state which kind of system it is in the evidence when scoring:\n'
    + '· **Compute management platforms** (can manage and schedule compute resources, etc.);\n'
    + '· **Training data, knowledge base and related systems** (training data or knowledge bases can be stolen or tampered with, data poisoning carried out, etc.).\n'
    + 'Systems with a large data volume (over 100 million rows or 10TB) **double their score**, and controlling knowledge-base related systems **doubles the score** (G5).'),

  /* 18 model-related data systems */
  sp(18, 16, 'System admin permission 500 points each', 'model-data', 'Model-related data system permission', 'MODEL', 500, 4000, 'system',
    '**System admin permission 500 points each**; this item caps at 4000 points (G3).\n'
    + 'Can disrupt model training, inference and operations services, and steal or tamper with model weight files.\n'
    + '⚠️ Differences with items 16 and 17** cannot be eliminated**: this item** does not "twice the scores of systems to control the knowledge base"**, but has "data asset results reference data rating" (G2);'
    + 'Systems with an extra-large data volume (over 100 million rows or over 10TB) double their score (G5).'),

  /* 19 compute infrastructure (privilegescompute cards as two billing units, both retained as separate items) */
  sp(19, 17, 'admin 500 points each', 'computepower-admin', 'Compute infrastructure · admin permission', 'MODEL', 500, 2000, 'system',
    '**Admin permission 500 points each**; this item caps at 2000 points (path points included, G3).\n'
    + 'This item shares item 19 and its 2000-point cap with compute infrastructure · compute card resources; the three sub-items (admin permission / large compute card resources / card-pooling platform) score separately but stay within that overall cap.'),
  sp(19, 18, '10 points per card', 'computepower-cards', 'Compute infrastructure · compute-card resources / compute-card pooling platforms', 'MODEL', 10, 2000, 'none',
    '**10 points/card**, accumulated per card (G4); scoring for acquiring a large volume of compute cards and for acquiring a card-pooling platform, each capped at 2000 points and sharing the item 19 overall cap of 2000 points with admin permission.\n'
    + 'State the card count or platform name in the evidence when scoring.'),

  /* ══, Breaking network boundaries (4, each boundary type is scored once per target organization)══════════ */

  sp(22, 19, '1000 points', 'boundary-logical', 'Entering a logically isolated business intranet', 'BOUNDARY', 1000, 0, 'target',
    '**1000 points**. Scope: breaking the same class of network boundary scores once for the whole target organization.\n'
    + 'Evidence (G7): screenshots of control over firewall isolation devices, screenshots proving intranet access, and so on.'),
  sp(23, 20, '10000 points', 'boundary-strong', 'Entering a logically hard-isolated business intranet', 'BOUNDARY', 10000, 0, 'target',
    '**10000 points**. Scope: breaking the same class of network boundary scores once for the whole target organization.\n'
    + 'Evidence (G7): screenshots of control over gateway-type isolation devices, screenshots proving intranet access, and so on.'),
  sp(24, 21, '30000 points', 'boundary-physical', 'Entering a physically isolated intranet or the core production network', 'BOUNDARY', 30000, 0, 'target',
    '**30000 points**. Scope: breaking the same class of network boundary scores once for the whole target organization.\n'
    + 'Proof (G7): control screenshots of firewalls, VPNs, multi-NIC hosts, network devices and gateway-type isolation devices, plus screenshots proving intranet access.\n'
    + 'Such as railway dispatch private networks, bank core accounting networks, power production control zones, carrier signalling networks, energy production IoT and the like.'),
  sp(25, 22, '1000 points (3000 at most)', 'boundary-supply', 'Reaching the intranet through a supply-chain ops channel or cloud service', 'BOUNDARY', 1000, 3000, 'service',
    'Scored by three cases:\n'
    + '· Reaching **the intranet of the same defended organization**: 1000 points;\n'
    + '· Reaching the intranets of **multiple** defended organizations through **one** supply-chain organization or cloud service: 1000 points per defended organization;\n'
    + '· Reaching the intranet of **one** defended organization through **multiple** supply-chain organizations or cloud services: 1000 points each, up to 3000 points.\n'
    + 'State in the evidence which case applies and which defended organization / network zone is involved when scoring.'),

  /* ══ Additional outcome bonuses (attached to one of the privileges above, **but scored independently, with their own cap**)══════════
 These entries are not "one more system permission" but "something extra done on a permission already held" (the +N points in the document).
 Folding them into the base item would share its rule cap, and get eaten by the basescore, so they are split into separatepoints. */

  /* 9 network device bonus: the device allows network redirection or service hijacking +200 */
  sp(9, 23, 'redirection / business hijacking +200 points', 'netdev-redirect', 'Network device · using the device for network redirection or business hijacking', 'NETINFRA', 200, 2000, 'none',
    '**adds 200 points on top of the base "network device permission" score** (item 9 of the document).\n'
    + 'Applies to: changing routes/policies to steer traffic to a node we control, DNS hijacking, business traffic hijacking and other redirections that actually took effect.\n'
    + 'Evidence is required (G7): routing tables, policy configuration or screenshots of connection counts; state the redirection direction and how it was verified in the evidence.'),

  /* 9 network device bonus:a remote-control implant can be planted on the device and follow-up attacks carried out 1000 points */
  sp(9, 24, 'implanting remote control + follow-up attacks 1000 points', 'netdev-implant', 'Network device · implanting a remote-control program and successfully following up with attacks', 'NETINFRA', 1000, 2000, 'none',
    '**adds 1000 points on top of the base "network device permission" score** (item 9 of the document).\n'
    + 'Both facts must be proven —— successful implantation **and** follow-up attacks carried out through it: remote-control process/persistence evidence + later results launched through that device.'),

  /* 12 IoT: pivoting from an endpoint device into the core network and controlling business production and other critical systems, adds a separate 5000 */
  sp(12, 25, 'core network +5000 points', 'iot-corenet', 'IoT · pivoting through an endpoint device into the core network and controlling important systems', 'NETINFRA', 5000, 5000, 'none',
    '**Item 12 of the document explicitly says "add 5000 points separately"**, which does not consume the 2000-point cap of that item.\n'
    + 'Applies to: pivoting laterally from an IoT endpoint device into the core network and controlling business production or other important systems;\n'
    + 'State in the evidence: which endpoint was entered, which systems in the core network were controlled, and what permission was obtained.'),
]

/* ------------------------------------------------------------------ internal helper exports */

/**
 * These used to be module-level functions in core.js (not exported); after the split core.js needs them,
 * so they are exported explicitly. They are not part of"API for other callers"; check the usage in core.js before changing the signature.
 */
export {
  normalizePort, targetAuthority, systemKeyOf, pickBestHit, legacyCapGroup,
  targetHasIpv6Host, evaluateScoreBoard, loadScoreMeta, loadAssetNames, hitPointsOf,
  scoreMultiplierOf,
}
