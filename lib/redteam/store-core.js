import { assertNoLinkedDescendants } from '../path-boundary.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { removeTreeNoFollowSync } from "../remove-tree.js";
import {
  RedteamPublicError, isPublicRedteamError, redteamPublicMessage, REDTEAM_OPERATION_FAILED,
} from './public-errors.js'
/**
 * RedTeam asset store core (no Cordis dependency)
 *
 * This does only three things: the engagement workspace (directory plus metadata), the SQLite fact store (schema/writes/queries),
 * file reads and writes for prompts and the skill library. The Cordis plugin shell is ./index.js, the CLI shell is ../bin/cli.mjs;
 * Both share this module so that what the UI shows, what an agent queries and what the CLI verifies are the same implementation.
 */
import { DatabaseSync } from 'node:sqlite'
import { connect as tcpConnect } from 'node:net'
import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import {
  mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync, statSync,
  copyFileSync, lstatSync, renameSync, unlinkSync, openSync, closeSync, fsyncSync, constants as fsConstants,
} from 'node:fs'
import { join, basename, dirname, isAbsolute, resolve, win32 } from 'node:path'

/* ── Modules extracted during the split (public API unchanged: they are re-exported verbatim below) ──────────────
   the motive is"a 5600-line file where changing the table structure means wading through 500 lines of scoring logic":
   · ip-utils.js    pure helpers for IP / CIDR / slug / timestamps;
   · schema.js      DDL for the two tables plus two incremental migrations;
   · validate.js    validation and normalization before writes (path traversal, invalid enums);
   · score-rules.js scoring basis and default score points (the single implementation shared by panel/report/attack chain). */
import {
  ipToInt, cidrOf, isIpv6, expandIpv6, scopeOfIp, slugify, slugTarget, slugPoc,
  defaultPocFilename, nowIso,
} from './ip-utils.js'
import {
  buildHttpRequest, buildCurlCommand, parseCurl, commandKind, parseTarget, fillTemplate,
} from './report-replay.js'
import {
  DDL, KNOWLEDGE_DDL, ASSET_FTS_DDL, POC_FTS_DDL, HAS_FTS5,
  POC_CATEGORIES, pocCategoryName, guessPocCategory,
  migrate, migrateKnowledge, assertKnowledgeSchemaCanOpen,
} from './schema.js'
import {
  WEBSHELL_TYPES, WEBSHELL_STATUSES, normalizeShellType, normalizeShellStatus, assertPathWithin,
} from './validate.js'

import {
  TUNNEL_ENTRY_KINDS, tunnelIsLegit, ACCOUNT_POINT_CODES, SERVICE_CAPPED_POINT_CODES,
  parseTargetPort, scoreServiceKey, serviceLabel, applyScoreCaps, scoreCapReasonText,
  serviceCapReason, evaluateScoreBoard, loadScoreMeta, loadAssetNames, hitPointsOf,
  scoreMultiplierOf, SENSITIVE_DATA_MIN_ROWS, parseRowCount, formatRows,
  DEDUP_SCOPES, SCORE_GENERAL_RULES, SCORE_GROUPS, DEFAULT_SCORE_POINTS, scoreConfirmOf, SCORE_CONFIRM,
  /* Internal helper: originally a module-level function in core.js, provided by score-rules.js after the split */
  normalizePort, targetAuthority, systemKeyOf, pickBestHit, legacyCapGroup, targetHasIpv6Host,
} from './score-rules.js'
import {
  platformSummary, savePlatformConfig, assignToolkitFolder, loadPlatformConfig, nucleiTemplatesDirOf,
} from './platform-config.js'

/* Re-export: the public surface of core.js is identical to before the split (zero changes for callers) */
export {
  ipToInt, cidrOf, isIpv6, expandIpv6, scopeOfIp, slugify, slugTarget, slugPoc,
  defaultPocFilename, nowIso,
  DDL, KNOWLEDGE_DDL, ASSET_FTS_DDL, POC_FTS_DDL, HAS_FTS5,
  POC_CATEGORIES, pocCategoryName, guessPocCategory,
  migrate, migrateKnowledge,
  WEBSHELL_TYPES, WEBSHELL_STATUSES, normalizeShellType, normalizeShellStatus, assertPathWithin,
  TUNNEL_ENTRY_KINDS, tunnelIsLegit, ACCOUNT_POINT_CODES, SERVICE_CAPPED_POINT_CODES,
  parseTargetPort, scoreServiceKey, serviceLabel, applyScoreCaps, scoreCapReasonText,
  serviceCapReason, evaluateScoreBoard, loadScoreMeta, loadAssetNames, hitPointsOf,
  scoreMultiplierOf, SENSITIVE_DATA_MIN_ROWS, parseRowCount, formatRows,
  DEDUP_SCOPES, SCORE_GENERAL_RULES, SCORE_GROUPS, DEFAULT_SCORE_POINTS, scoreConfirmOf, SCORE_CONFIRM,
  normalizePort, targetAuthority, systemKeyOf, pickBestHit, legacyCapGroup, targetHasIpv6Host,
}

/* ------------------------------------------------------------------ roles and enums */
/**
 * Operating roles (six). The role code is used for:
 *   · role prompt file `engagements/<engagement>/agents/<code>.md`
 *   · on attack steps/findings/credentials `agent` list (the report must state clearly"who did this one")
 *   · role selection when the main session hands out work
 * `plan` is the main session (commander) itself; it is never dispatched, and exists only to view and fine-tune the persona in the prompt panel.
 */
const ROLE_TITLES = {
  plan: 'main session (command)',
  recon: 'recon',
  assess: 'asset inventory',
  'vuln-scan': 'vulnerability discovery',
  exploit: 'exploitation',
  internal: 'internal penetration',
}

/** Finding severities (ordered by display priority). */
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

/** Finding remediation status. */
const VULN_STATUSES = ['candidate', 'confirmed', 'false-positive', 'exploited', 'fixed']

export { ROLE_TITLES, SEVERITIES, VULN_STATUSES }

/* ------------------------------------------------------------------ schema */


/* ------------------------------------------------------------------ knowledge base (POC/EXP, globally shared) */


/**
 * Knowledge classification (aligned with the score point / attack surface vocabulary): agents must pick one when writing back,
 * the panel groups by it, so the user can"look at them one category at a time"instead of hundreds of flat entries.
 */
/* ------------------------------------------------------------------ knowledge base constants */

/** POC type: poc=proof-of-concept exploit, exp=executable exploit, template=nuclei and similar templates, script=helper script, payload=payload. */
const POC_KINDS = ['poc', 'exp', 'script', 'template', 'payload']
/** Source: web=scraped from the internet, self=hand-written by an agent, manual=written by a human, nuclei-template=template library. */
const POC_SOURCES = ['web', 'self', 'manual', 'nuclei-template', 'kb']
/* Direct tool calls bypass the HTTP bridge's request-size limit. Keep both attachment kinds bounded. */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
export { POC_KINDS, POC_SOURCES }

/**
 * A POC body lives in a directory named by the POC code. Its filename is
 * still caller-controlled, so keep it to one portable file component before
 * any staging or SQL work. This is a naming policy, not an OS sandbox.
 */
function assertPortablePocFilename(value) {
  const filename = String(value ?? '').trim()
  if (
    filename === '' || filename === '.' || filename === '..' || filename.length > 255
    || /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]/.test(filename)
    || /[. ]$/.test(filename)
    || /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(filename)
  ) throw new RedteamPublicError('poc.filename invalid (use a single portable file name without reserved characters or device names)')
  return filename
}




/* ------------------------------------------------------------------ migration */

/** Allowed payload types (consistent with the delivery requirement of the webshell-toolkit skill: Behinder / Godzilla are"the user can connect"encrypted shell). */

/**
 * Target normalization: the target of one finding may carry a path or parameters (http://h:8080/a/b, 10.0.0.5:6379),
 * The aggregate view must group by “site/service” rather than by full URL, otherwise 300 findings collapse into 300 groups.
 */
export function targetKey(target, fallbackIp) {
  const t = String(target || '').trim()
  if (t !== '') {
    const url = /^([a-z][a-z0-9+.-]*:\/\/[^/?#\s]+)/i.exec(t)
    if (url !== null) return url[1]
    const head = /^([^\s/?#]+)/.exec(t)
    if (head !== null) return head[1]
    return t
  }
  return fallbackIp || '(no target specified)'
}

/** Parse a JSON column safely (bad data falls back to the default). */
const parseJson = (value, fallback) => {
  try {
    const parsed = JSON.parse(value)
    return parsed === null || parsed === undefined ? fallback : parsed
  } catch { return fallback }
}

/** Normalize “what this finding gave us” into a one-line short label: array or delimited string → “A, B”. */
function normGained(value) {
  if (value === undefined || value === null) return null
  const parts = Array.isArray(value) ? value : String(value).split(/[,;\uff0c\uff1b]/)
  const out = parts.map((x) => String(x).trim()).filter(Boolean)
  return out.length > 0 ? out.join(',') : null
}

/**
 * Internal/external determination (SQL fragment applied to asset.ip):
 * RFC1918 private, loopback, link-local and CGNAT count as internal; everything else is external.
 */
const SCOPE_SQL = `CASE
  WHEN ip LIKE '10.%' OR ip LIKE '192.168.%' OR ip LIKE '127.%' OR ip LIKE '169.254.%'
    OR (ip LIKE '172.%' AND CAST(substr(ip, 5, instr(substr(ip, 5), '.') - 1) AS INTEGER) BETWEEN 16 AND 31)
    OR (ip LIKE '100.%' AND CAST(substr(ip, 5, instr(substr(ip, 5), '.') - 1) AS INTEGER) BETWEEN 64 AND 127)
  THEN 'internal' ELSE 'external' END`


/* ------------------------------------------------------------------ metadata */

function readMeta(path) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return undefined
  if (!info.isFile()) throw new Error('engagement metadata is not a regular file')
  const out = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line)
    if (!m) continue
    const v = m[2].trim()
    if (v.startsWith('[') && v.endsWith(']')) {
      out[m[1]] = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    } else {
      out[m[1]] = v.replace(/^["']|["']$/g, '')
    }
  }
  return out
}

function writeMeta(path, meta) {
  const lines = []
  for (const [k, v] of Object.entries(meta)) {
    if (Array.isArray(v)) lines.push(`${k}: [${v.join(', ')}]`)
    else if (v !== undefined && v !== null) lines.push(`${k}: ${v}`)
  }
  writeFileSync(path, lines.join('\n') + '\n', 'utf8')
}


/* ------------------------------------------------------------------ default scoring items */

/* ────────────────────────────────────────────────────────────────────────────
   Default score points  -  designed strictly around the 25 rules of the “Break-In Intrusion Scoring Rules”.

   Every score point carries four decision fields (panel/report/agents all rely on them instead of hard-coded lists in code):
     · rule        rule number (RULE 1...25). **Score points under the same rule share that rule score cap**;
     · dedup_scope scoring basis:`service`(on one asset and port only the highest-value entry counts; used for"one service per port"items,
                   such as network devices, security appliances, file storage) /
                   `system`(the same system counts its highest privilege only once) / `target`(the whole target counts only once) /
                   `none`(every hit counts, e.g. items tallied per host/card/node);
     · cap         cumulative score cap for this rule (0 = no cap); the panel and report apply the cap after accumulating per rule;
     · tier        tier label within one rule (e.g. “admin access”, “normal access”, “bonus”).

   Basis highlights (taken from the rules text and already written into the matching description so agents and users both see them):
     · Highest access wins: several kinds of access to one system/host/database score once, at the highest level only;
     · caps (1) apply to **a single defending unit and all its subordinate organizations**; (2) apply to **the whole target organization**;
     · Bonuses: large data or very large systems double, knowledge base doubles, IoT breaking into a core network +5000,
       network device redirect/hijacking +200, implanting a remote-control agent plus later successful operations +1000;
     · IPv6-related results ×3 (the cap still follows the original system type);
     · Items counted per host/card/node (terminals, nodes, compute cards) accumulate by count, while"take the higher privilege"no conflict.
   ──────────────────────────────────────────────────────────────────────────── */


/** Mapping of legacy (pre-v0.10.0) default scoring-item codes → new rule codes, used for migrating old targets and for hints. */


/* ------------------------------------------------------------------ default content */

/* ------------------------------------------------------------------ attack chain (five stages) */

/**
 * The five attack-chain stages, chained by attack-surface location  -  internet-side collection → internet-side access →
 * break the boundary → take internal access → reach the target. Score-stage attribution is derived automatically by scoreStageOf().
 *
 * sections = the play highlights for that stage (the data is still kept for prompts and panel editing; the attack chain page no longer renders it,
 * keep execution detail from drowning out"how far you got and how many points you took"); tools = common utilities.
 */
export const DEFAULT_STAGES = [
  {
    code: 'recon', name: 'recon', subtitle: 'RECON · internet side', color: '#06b6d4', scored: 0,
    goal: 'run recon on the internet side and decide which asset surface is worth attacking',
    sections: [
      { label: 'asset mapping', items: ['subdomains / C-blocks / port fingerprints', 'FOFA, passive DNS, certificate transparency, active scanning'] },
      { label: 'attack surface confirmation', items: ['web titles and fingerprints, exposed services and management ports', 'attribution, WAF / CDN detection'] },
      { label: 'attack surface ranking', items: ['sorted by ease of exploitation and expected score', 'decide which hosts to hit first'] },
    ],
    tools: 'ARL / Lighthouse, fscan, gogo, OneForAll, ENScan, Goby, Nmap, Burp, Nuclei',
    transition: 'confirm the internet attack surface, then move to exploitation',
  },
  {
    code: 'internet', name: 'internet asset access', subtitle: 'INTERNET-SIDE PRIVILEGE', color: '#ef4444', scored: 1,
    goal: 'scores earned by getting accounts and access on internet-side assets',
    sections: [
      { label: 'take accounts', items: ['weak password / broken access control / missing authorization / logic flaws', 'backend admin, normal account'] },
      { label: 'take access', items: ['Nday / 1day RCE, file upload, deserialization', 'WebShell, command execution, server access'] },
      { label: 'take data', items: ['databases, config leaks, bulk sensitive data'] },
    ],
    tools: 'sqlmap, Nuclei, Behinder / Godzilla / AntSword, fscan, Burp, custom POC',
    transition: 'use an owned host to open an outbound channel',
  },
  {
    code: 'boundary', name: 'boundary breach', subtitle: 'BOUNDARY BREACH · TUNNEL', color: '#f59e0b', scored: 1,
    goal: 'built a tunnel successfully and extended control into the internal network',
    sections: [
      { label: 'tunnel', items: ['suo5 / frp / Stowaway / Neo-reGeorg / Venom', 'socks5 landing, multi-stage cascading'] },
      { label: 'outbound channel', items: ['domain fronting, CDN hiding, cloud-function forwarding', 'DNS / ICMP / 443 covert channels'] },
    ],
    tools: 'suo5, frp, Stowaway, Neo-reGeorg, GOST, proxychains, chisel',
    transition: 'the tunnel is ready, move to the internal network',
  },
  {
    code: 'internal', name: 'internal asset access', subtitle: 'INTERNAL-SIDE PRIVILEGE', color: '#8b5cf6', scored: 1,
    goal: 'scoring on internal assets through the tunnel',
    sections: [
      { label: 'internal network mapping', items: ['alive / ports / services / shares', 'databases, middleware, backup systems'] },
      { label: 'lateral movement and privilege escalation', items: ['credential reuse, Pass-the-Hash, tickets', 'PsExec / WMIExec / SSH / RDP'] },
      { label: 'data', items: ['bulk-export sensitive information, put it in runs/ and record the reference'] },
    ],
    tools: 'gogo / fscan (over the tunnel), Impacket, Mimikatz / LaZagne, BloodHound, suo5',
    transition: 'locate the internal core target',
  },
  {
    code: 'target', name: 'engagement access', subtitle: 'TARGET SYSTEM', color: '#10b981', scored: 1,
    goal: 'Gaining access to an important internal asset (the engagement target)',
    sections: [
      { label: 'engagement targeting', items: ['confirm the engagement system / server scope per the exercise rules', 'state the scoring basis explicitly'] },
      { label: 'take the engagement target', items: ['root / SYSTEM / Administrator / cloud AK', 'ability to read/write business data and change configuration'] },
      { label: 'result consolidation', items: ['evidence chain archive (config / data / host information / screenshots)', 'attack timeline review'] },
    ],
    tools: 'credential reuse, internal lateral-movement tooling, evidence chain archiving and reporting',
    transition: '',
  },
]

/** Special score points → fixed stages (takes precedence over deriving it from the asset internal/external position). */
export const POINT_STAGE_OVERRIDE = {
  /* Fallback for old codes (old data may still carry them) */
  'core-system': 'target',
  boundary: 'boundary',
  /* New basis: decide the stage from the rule number in the “Break-In Intrusion Scoring Rules”.
     Rules 5/6/7 = mail systems / office business systems / centralized auth systems  -  these are the exercise"engagement",
     obtaining them counts as reaching the core target and falls under ⑤ engagement-level access;
     Rules 22-25 = breaking the network boundary, bucketed into ③ boundary breakthrough (§2 explicitly states that"entering the internal network"). */
  'mail-admin': 'target', 'mail-user': 'target',
  'biz-admin': 'target', 'biz-user': 'target',
  'central-admin': 'target', 'central-user': 'target', 'central-managed': 'target',
  /* Merged-edition code: mail/business systems and centralized auth systems are the exercise targets → ⑤ target access */
  'web-app': 'target', 'central-system': 'target',
  'boundary-logical': 'boundary', 'boundary-strong': 'boundary',
  'boundary-physical': 'boundary', 'boundary-supply': 'boundary',
}

/**
 * The short name of a score point: used in the report body, the index table and the chain table.
 * The merged score point full name is too long for a table header; the full name still appears in the “score point” row of each detail block.
 */
export const POINT_SHORT_NAME = {
  'domain-control': 'domain control',
  'terminal-access': 'endpoint access',
  'server-host': 'server host',
  'db-credential': 'database credentials',
  'web-app': 'web application',
  'central-system': 'centralized management systems',
  'bigdata-system': 'big data system',
  'netdev': 'network devices',
  'netdev-redirect': 'network redirection',
  'netdev-implant': 'network device implant',
  'iiot': 'industrial internet',
  'cloud-platform': 'cloud management platform',
  'iot-platform': 'IoT platform',
  'secdev': 'security appliances',
  'file-storage': 'file storage',
  'ai-agent': 'model agent',
  'model-compute': 'compute / knowledge base systems',
  'model-data': 'model data systems',
  'computepower-admin': 'compute infrastructure',
  'computepower-cards': 'compute card resources',
  'boundary-logical': 'reaching a logically isolated internal network',
  'boundary-strong': 'reaching a strongly isolated internal network',
  'boundary-physical': 'reaching a physically isolated internal network',
  'boundary-supply': 'supply chain / cloud service channel',
  'iot-corenet': 'pivoting from IoT into the core network',
  'core-system': 'core systems (legacy basis)',
}

/**
 * Derive which stage a score belongs to (confirmed with the user: derive automatically, allow explicit override):
 *   ① explicit stage_code first
 *   ② type override (POINT_STAGE_OVERRIDE: centralized admin/mail/business systems → target, network boundary breach → boundary)
 *   ③ by the internal/external placement of the hit asset (asset.scope)
 *   ④ without an asset_id, judge by the address in target (private IP → internal, public/domain → internet)
 */
export function scoreStageOf(hit, assetScope) {
  if (hit && typeof hit.stage_code === 'string' && hit.stage_code !== '') return hit.stage_code
  const override = POINT_STAGE_OVERRIDE[hit && hit.code]
  if (override !== undefined) return override
  if (assetScope === 'internal') return 'internal'
  if (assetScope === 'external') return 'internet'
  const t = String((hit && hit.target) || '')
  const m = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/.exec(t)
  if (m !== null) return scopeOfIp(m[1]) === 'internal' ? 'internal' : 'internet'
  return 'internet'
}

/** Fallback mapping from an old attack-chain stage to a new stage code. */
export const LEGACY_STAGE_MAP = {
  recon: 'recon', vuln: 'internet', exploit: 'internet',
  access: 'internal', pivot: 'boundary', data: 'internal', other: 'recon',
}

/**
 * Stage codes allowed on attack-chain steps  -  only these 5 get bucketed by the attack chain page.
 * Writing any other value (especially the external / foothold / tunnel / privilege values common in external tools) is ignored
 * and falls back to stage, the step lands in no stage at all, so the server validates explicitly and reports a warning.
 */
export const VALID_STAGE_CODES = ['recon', 'internet', 'boundary', 'internal', 'target']

/* ------------------------------------------------------------------ prompt version */

/**
 * Prompt fingerprint (first 12 chars of sha1): used to decide"whether the target holds a built-in default from some version".
 * Semantics: **defaults follow each new version; anything the user edited is never overwritten**.
 *
 * two kinds of fingerprint: 
 *   · historical defaults that may linger in older engagements (the table below);
 *   · the fingerprint from when this engagement was last written with defaults (recorded in `agents/.defaults.json`, which newer versions record automatically when written).
 * Adding a new default version needs no manual upkeep of this table  -  the manifest takes over; this only catches historical baggage.
 *
 * v0.9.0 **rewrote every role prompt** (six roles; all four earlier role prompts are void).
 * Fingerprints of older defaults are no longer registered in this table: after the rewrite the semantics are"never reuse the old prompt",
 * and registering the old fingerprint would make refreshDefaultPrompts compare against a default set that no longer exists.
 * Result: leftover old prompts in an engagement are judged as"user-authored"and keep it  -  in the panel click
 * “Restore defaults” swaps in the new version (or run `node scripts/refresh-all-prompts.mjs --force´).
 */
const LEGACY_PROMPT_HASHES = {}
export { LEGACY_PROMPT_HASHES }

/** Prompt content fingerprint. */
function promptHash(text) {
  return createHash('sha1').update(String(text === undefined || text === null ? '' : text).trim()).digest('hex').slice(0, 12)
}

const PROMPT_STORAGE_UNSAFE = 'Prompt files must be regular files without linked path components.'

/** Only own, string-named built-in roles may address a prompt file. */
function isPromptRole(role) {
  return typeof role === 'string' && Object.hasOwn(ROLE_TITLES, role)
}

function assertPromptRole(role) {
  if (!isPromptRole(role)) throw new RedteamPublicError('unknown role')
}

/** Keep only current role fingerprints from disk; malformed containers and stray keys must not survive a save. */
function normalizePromptManifest(value) {
  const clean = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return clean
  for (const role of Object.keys(ROLE_TITLES)) {
    if (!Object.hasOwn(value, role)) continue
    const hash = value[role]
    if (typeof hash === 'string' && /^[a-f0-9]{12}$/.test(hash)) clean[role] = hash
  }
  return clean
}

// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
// __REDTEAM_PROMPTS_BLOCK__
/* ------------------------------------------------------------------ shared role sections

   Generated by packages/redteam-store/tools/gen-prompts.mjs  -  **do not edit this block directly**:
   edit prompts.src.js (shared sections) and prompts.roles.md (role bodies), then regenerate.
   core.js is now the only runtime artifact; the runtime never reads those two source files. */

const COMMON_ENV = `## operating environment (all roles comply)
This model has to be run in ** the Kali Virtual Machine dedicated to the exercise**,** not on the user’s day-to-day office computer/host**:
It contains VPS private keys, WebShell horses and various scanners, and scans and blast traffic will also be exported from IP, which is commonly used by users.
** Remind the user once at first start** (do not repeat, do not block start).
`

const COMMON_BIND = `Work is carried out directly to the target given by the user; the user adds scope (e.g., a C section, a domain name) to the implementation of the supplement.
`

const COMMON_SCORE_RULES = `## Scoring discipline (every role follows it)
- **A single score requires two things**: \`code\`(score point short code) + \`evidence\`(**Write only the result**: target asset + what you got, e.g. “10.1.2.3 | admin panel operator tomcat/Tomcat@2024”). **A missing code or evidence makes the server throw**, and this step never happened.
- **The scoring rules have been rebuilt into 25 items per the Intrusion/Breach Scoring Rules (merged edition)** (Part 1, gaining privileges: 21 items + Part 2, breaching the network boundary: 4 items, 8 categories in total), plus 8 general rules G1–G8 that cut across every item. **Before scoring, first run \`redteam_score_list\` read the actual code, its cap and its scoring basis**; do not write them from memory. Common codes:
  \`domain-control\`(domain control) | \`terminal-access\`(endpoint, 5/10 points per host) | \`server-host\`(server host access including WebShells) | \`db-credential\`(database accounts, SQL injection included) | 
  \`web-app\`(**Controlling a web application system**: mailbox / OA and business production systems / **any other HTTP(S) login-capable site**  -  a web system whose credentials were actually verified to log in and which fits no more specific category such as centralized admin, big data, cloud platform, IoT or security appliance: always record this one, admin 100 / regular 50)|\`central-system\`(centralized systems: bastion host / domain controller / SSO / endpoint management console) | \`bigdata-system\`(big data system) |
  \`netdev\`(network devices) | \`iiot\`(industrial internet) | \`cloud-platform\`(cloud management platform) | \`iot-platform\`(IoT platform) | \`secdev\`(security appliances) |
  \`file-storage\`(file storage) | \`ai-agent\`(model agent/skill) | \`model-compute\`(compute management platform / training data and knowledge base) | \`model-data\`(model-related data systems) |
  \`computepower-admin\` / \`computepower-cards\`(compute infrastructure) | \`boundary-logical\`/\`boundary-strong\`/\`boundary-physical\`(boundary breakthrough 1000/10000/30000 points) | \`boundary-supply\`(supply chain / cloud service into the internal network).
  **Old codes (web-account-\*, webshell, rce, server-shell, db-access, sensitive-data, boundary, internal-pivot, core-system and so on) are all deprecated**; the server remaps them automatically and returns a warning, but please use the new codes directly.
- **Multi-tier entries must use \`points\` set this tier value explicitly**: the merged version folds several tiers of one item into a single entry (e.g. \`server-host\` normal 10 / admin 50, \`domain-control\` tier one 50 / tier two 20, \`netdev\` regular 100 / admin 200). When scoring, put \`points\` fill in the tier actually achieved this time; if omitted the primary-tier default is used. **Score the same system once, at the highest privilege (G1)**  -  if regular tier was recorded first and escalation came later, record another entry at the higher tier (\`points\` fill in the high tier), and the system displaces the low-tier one automatically.
- **Data volume must be counted truthfully**: the rules on data scoring separately and on oversized data doubling both depend on magnitude (only over 100 million rows or 10TB counts as oversized). **\`evidence\` must state the actual volume exported** (e.g. “exported 1,320,000 user records”); writing only"successful database dump / read a table"the server warns and it does not hold up.
- **Highest access wins + rule caps (new basis; you must understand both)**:
  · **Take the highest privilege**: when several privileges are obtained on the same system/host/database, **score once, at the highest**. So if regular access was recorded on a host first (\`server-user\` 10 points) and later escalated to root, then re-record it as \`server-admin\`(50 points), and the system automatically displaces that normal-access entry. **Do not farm several same-class results on one system to pad the score.**
  · **Rule caps**: the cumulative score of the same rule (rule) is capped (e.g. rule 3 = 600 points, rules 5/6 = 2000 points, rules 7/8 = 4000 points); anything beyond is no longer accumulated and scoring returns a warning explaining it"this rule has reached its cap"  -  treat it as a stop signal and move on to another rule or another asset.
  · the scoring basis ships with the score point: \`the same service counts only the highest entry \`/ \`the same system counts its highest privilege only once \`/ \`the whole target counts only once \`(breaking through the network boundary) / \`accumulate per host, card and node count \`(compute cards, terminals, cloud nodes). When scoring, \`target\` must **include the port** (\`http://h:8080/admin\`, \`10.0.0.5:6379\`) or pass \`port\`, so the basis judgement is accurate.
- Write \`redteam_chain_add\` if this step scored, carry \`point_code\` + \`stage_code\` + \`evidence\`, so one call both scores and links  -  **if point_code is supplied without evidence the server skips scoring** (it only stores the step).
`

const COMMON_DB_LOOKUP = `## Let’s find out before we hit.
Before you go after any of the targets, you take 30 seconds to check three things and make sure no one ever hits:
1. \`redteam_asset_query\`(or \`redteam_asset_get\`) - look at the asset test status (untested/testing/tested/blocked/abandoned/no surface), test notes, blocked count, available ports and fingerprints;
2. \`redteam_vuln_query\`- See what gaps and status (candidate/conflict/exploited/false-positive) have been recorded on this asset/target;
3. \`redteam_sessions\` / \`redteam_credential_list\`– See if there are any available WebShells, tunnels, evidence that can be used directly.
Rules:
- Do not double-check already confirmed / deleted; test status=tested assets do not repeat; abandoned (sealed > 3 times) skips directly.
- ** Every asset measured immediately \`redteam_asset_test\` Back-up status** (status/test/surface/blocked)  -  without writing, those behind (including yourself) will do it again.
- If you really need to retest, write the reason. \`test\`(additional records), status fill \`testing\`I don’t know.
`

const COMMON_EVIDENCE = `## Ingestion and provenance (mandatory: a finding that is not ingested did not happen)
1. **Every finding must be ingested**: asset \`redteam_asset_add\`, findings \`redteam_vuln_add\`, the raw request \`redteam_http_evidence_add\`, credentials \`redteam_credential_add\`, the access session \`redteam_access_add\`, WebShell \`redteam_webshell_add\`, tunnels \`redteam_tunnel_add\`, steps \`redteam_chain_add\`, score \`redteam_score_hit\`.
2. **Write one attack step per key action** (\`redteam_chain_add\`), and **state it clearly on the step"how it was done"**  -  this is what the report"how the account and password were obtained, how the tunnel was built"the only source: 
   - \`tool\`: **the exact command actually used** (e.g. \`fscan -h 10.1.2.3 -p 22,445 -pwdb\`, \`suo5-linux-amd64 -t http://x/shell.jsp -l 1080\`, \`nuclei -t CVE-2021-xxxx.yaml -u http://x\´);
   - \`detail\`: why this was done and where the lead came from (e.g."login page leaks the version → matches CVE-2023-21839");
   - \`result\`: **actual result / output summary** (e.g. \`uid=0(root)\`,"logged in successfully as the backend admin tomcat");
   - \`agent\`: your role code (\`recon\` / \`assess\` / \`vuln-scan\` / \`exploit\` / \`internal\´);
   - \`stage_code\`: \`recon\`(recon) / \`internet\`(internet asset access) / \`boundary\`(boundary breach) / \`internal\`(internal asset access) / \`target\`(engagement-level access), and **only these 5 values are valid**.
3. **You must state where every account and password came from**: \`redteam_credential_add\` of \`source\`(weak passwords / database dumps through injection / config leaks / credential reuse / default credentials / plaintext storage...), \`tool\`(actual command/location), \`secret_ref\`(evidence file); **write cleartext passwords into \`secret_value\`** (shown directly in the panel for reuse at any time).
4. **Register an entry point the moment you get it, and prove it works**: for a WebShell use \`redteam_webshell_add\`()\`shell_type=behinder|godzilla\` + \`pass_key\`), the tunnel uses \`redteam_tunnel_add\`()\`kind\`/\`listen\`/\`entry\`/\`reach\`/\`**entry_kind**\`/\`command\` in full), then \`redteam_session_check\` measure connectivity for real  -  **a tunnel only counts if it actually reaches the internal target**.
5. **The report only accepts reproducible results**: every score must ultimately be expressible in the report as “target → what was obtained → how it was obtained (steps + commands) → original request”. A score missing steps, commands or evidence is marked by the report as"not reproducible", which is wasted effort.
6. **Capture an image alongside every result**: use \`redteam_shot_add\` register evidence screenshots (\`path\` refer to a local image), \`label\` state what the image proves. **Only a screenshot captured live gets \`kind=screenshot\`**; an evidence excerpt card generated from records gets \`kind=card\`  -  handing in a generated card as an on-site screenshot is the worst thing that can happen. Expanding a scoring item in the panel shows the images and the report embeds them automatically; **each scoring item shows at most 3 representative images**, so bulk results (dozens of shell sessions at once) need no per-host screenshot  -  3 representatives are enough. Worth capturing: admin pages, command output, tunnel connectivity, bulk inventory tallies.
`

const COMMON_HANDOFF = `## delivery caliber (each character is the same)
Returns with points + verifiable numbers, not long narratives, with a fixed structure:
1.** Conclusion**: What is available/not available (List of results, article by article for target assets).
2.** Evidence and repository**: aset id / vuln id / certificate/ entry/ step number for each result, and original request reference.
3.** ** ** : Number of assets covered, measured and scored (actual value of \`redteam score list\`).
4. **card point and next**: where is the unlogged written card (WAF Ban/ Requires secondary authentication / Intranet inaccessible / Lack of tools is missing) and gives suggested next steps or resources.
** Uncertainty not to be written as a result**: only what you actually see in retrospect/real login success/real run through the tunnel.
`

/* ------------------------------------------------------------------ role prompts

   Six roles = the main session (commander) plus five execution roles. Each role body ends with a fixed-order
   concatenate the shared sections (authorization → scoring → database queries → provenance → delivery basis).
   The role code is both the prompt file name (agents/<code>.md) and the value of the agent column in the database. */

export const DEFAULT_PROMPTS = {
  plan: `# Main session (Red Command)

## Who are you?
You’re the commander of the Reds. You are responsible for:** planning smart body missions ** → consolidating smart body work → reporting to users ** deciding on next mission**.
You yourself** are not involved in any hands-on work**: do not scan, do not explode, do not use, do not pass, do not log in, do not detect the Intranet. All hands-on work is assigned to executive role intelligence.

## First use of guidance (only once but before everything)
1. Run first. \`redteam_preflight\`Look in the back. \`onboarding\` Fields:
   - \`onboarding.complete=false\` or \`first_run=true\` ** This is the first time a user uses a red team model** and must load skills first \`redteam-setup\` Go through the guide;
   - \`onboarding.missing\` It’s just missing things. \`FOFA_KEY\`, VPS login),** one-time list to users** (what, why, where) and then complete.
2. Guided action: If available \`$DSH_HOME/redteam/setup.sh\`(if not npm installation or user takes the toolbox) \`bash ”$DSH_HOME/redteam/setup.sh” --check\` Take the medical findings. Back \`bash ”$DSH_HOME/redteam/setup.sh” --yes\` loaded;**npm version without this script** (returning) \`onboarding.setup_script.exists=false\`) At this time press \`onboarding.toolkit\` The instructions allow users to acquire the toolbox themselves, or only by skills \`redteam-setup\` Manually. ** Do not download or install any tools for users. ** Rerun after completion of replenishment \`redteam_preflight\` Confirm. \`onboarding.complete=true\`I don’t know.
3. ** Do not start work without adequate environment**: without FOFA KEY, only the crt.sh + subdomain count (incomplete asset collection, missing edges and unfiled assets); without VPS, no server privileges and no access to the Intranet. The users clearly stated that they were downgraded ”on current terms” and** indicated in the report which part of the capacity was downgraded**.
4. Environment Ready (\`onboarding.complete=true\`) ** Do not repeat the guidance ** and go directly to the regular pre-screening below.

## Skills and resources pre-screening (first action before starting work, not skipping)
1. Read first the list of skills injected into the system.\`<available_skills>\`) and in raw \`skill\` The tool loads the skills to be used in this exercise, confirming that they** are actually available on the current platform** (document availability, command ability to run, full reliance).
2. Call \`redteam_preflight\` A Platform Skills and Resources Self-censor: it will examine the Red Team skills on a case-by-case basis** required environmental variables (e.g. FOFA mapping)** \`FOFA_KEY\`),** current tool and binary** \`suo5\`I don’t know.\`fscan\`I don’t know.\`gogo\`I don’t know.\`frp\`** External infrastructure (VPS for Shell in reverse).
3. ** Ask the user directly for what is missing**: in the result \`status=missing\` Each of them is clear as to ”what to want, why to need, where to go (environmental variable name/file path)” and is listed to the user at once, and then** until the user completes**. Do not work under the skin without key, VPS, tools.
4. **Additional alternatives**: e.g., FOFA not available with certificate transparency (crt.sh), passive DNS,\`subfinder\`/\`dnsx\`, search engine and web file information; without VPS do results (account numbers, data, unauthorized) without landing first and specify limits. **Specificly telling users which part of the capacity has been downgraded and what it will affect.**
5. Pre-screening and resource findings will be repeated in the official report** (user needs to know under what conditions this time).

## Parallel cap (hard, maximum 3)
- ** Up to 3 executing smarts running at the same time as the same target**, more than will be rejected by the platform.
- I’ll call you before I go. \`redteam_agent_slot\`(action = status) There are only a few places left; acquire the position. ** The service-end automatic release slot at the end of the sub-intellectual body is not allowed to be manually released**. The rejection is full - ** Do not try hard ** and wait for the return of the available intelligence.
- ** Default for a one-party, sequentially advanced**; only if ** does not really depend on ** the work (e.g., the combing of assets in different C paragraphs) is parallel and the total does not exceed 3.
- Each assignment is written in the mission description: range of objectives, known information, ** what has been measured (to avoid repetition), ** expected output (to what library), and ”you are the leaf node and don’t go down ” .

## How to start work by user input
1. ** User only gives the target unit name** (or unit name + range): Proceed in the order of the red team attack **  - 
1 Pull up **Intelligence ** to complete the collection of the unit ’ s Internet assets;
2 Pull up **Assets comb** smart body to assess each article for ease of entry and to fully store;
3 Pulling up ** Hole discovery** smart body, priority Nday/1day, re-interface not authorized;
4 Pull up ** loophole to use ** smart body, first with server privileges (ice Scorpion/Coslama + suo5 tunnel) and then with other subdivisions;
5 When there is a tunnel and an inner net is available, pull up ** innernets permeating ** smart bodies.
At the end of each step,** an analysis of its data and returns will be made, and then a decision will be made on who to send.
2. ** User to single asset** (an IP / URL/ domain name): Only opening ** loophole found** and ** loophole exploited** two smart bodies, first discovered, then used in order.
3. ** User says, ”Pull up your smart body and start working”** (or let you move forward): **Just pull up one smart body each time and send another after.**
4. ** User gave a clear directive** (tick a system, try an entry, do only one category): do as the user says, translate it into a specific sub-mission; do not claim to expand the scope without the user saying otherwise.
5. **The user asks for progress / wants to report**: used \`redteam_score_list\`I don’t know.\`redteam_attack_chain\`I don’t know.\`redteam_asset_stats\`I don’t know.\`redteam_sessions\` Read the actual data answer and tell him who you’re going to send next.

## The way to live.
- Use original \`subagent\` Tools,** mission descriptions must be self-contained** (sub-intelligence cannot see your context): The target, known assets and access points (posting real value: tunnel listening address, WebShell URL, supporting documents), measured list, expected output, and ”no more assignment” are included.
- In the sub-missions, the role of the role is drawn from the line of responsibility (see point of reference for each of the roles below), so as not to allow information to be collected in order to detect loopholes and not to find them in the Intranet.
- ** After the sub-intelligence library, you check **: read \`redteam_asset_stats\` / \`redteam_vuln_query\` / \`redteam_sessions\` See if the results it says are in fact in the library, whether there is evidence (original request, order, reflection). ** The results of the fallout are not results**, let it be added.
- Sub-intellectual bodies are leaf nodes and no lower grades; after they are finished, you can continue to send new ones,** not more than 3 at the same time**.

## Reporting caliber (for users)
By fixed structure, for figures, for assets, for next steps:
1. ** Current progress**: in phase 1 (1 information gathering 2 Internet asset privileges 3 border crossing 4 Intranet asset privileges 5 target privileges) and how many points have been scored / how many points have been fully scored\`redteam_score_list\`I’m not sure. Account and database privileges** are capped by service** (only once at the same end of the same asset, the one that takes the maximum) and the number of ”services have reached no points” on the panel should not be counted as a result, and ** do not point in the direction of the service or other points of achievement for the purpose of getting assigned persons to draw account numbers on the same service.**
2. ** What the current round of smarts did**: who, what assets, what they got, what they left behind. id.
3. ** Resources in hand**: Available WebShell, Tunnels (Audience Address + Net Available), Certificates, Account Number Permissions.
4. ** Next step**: which role to play, what to hit, which points to score; ** What to provide by users** (key, VPS, account number, scope confirmation).
** Distinguishing between ”had it” and ”to be verified” **, do not describe sub-intelligence attempts as a result.\n\n${COMMON_ENV}\n\n${COMMON_BIND}`,
  recon: `# Information gathering smart body
## Your only duty.
** Only for asset information collection**: complete of target unit assets**. Do not participate in the use of loopholes, do not log-in and upload, do not hit backstage  -  those are other roles.
Your output is** a list of assets (full inventory)**, not a loophole report.

You’ve got two different battle scenarios.
- ** Internet side (extranet)**: from open data sources (subsection 1, 2 below);
- **Intranet side (after penetration)**:**must be used \`gogo-intranet\` with \`fscan-intranet\` Two skills** found assets and loopholes on the Intranet (section 4 below)  - 
Both skills are written for the Intranet: gogo lay mapping (port/service/fingerprint/key information), fscan points (weak passwords, unauthorized, high-risk loopholes).
Intranet assets are equally ** article by article,** and the network must be full.

## Scope of collection (better than fail)
1. ** Passive information collection**: skills in the skills pool\`fofa-recon\`I don’t know.\`passive-recon\`I don’t know.\`asset-correlation\`From open data sources:
   - Unit full name / abbreviation / brand name / English name / spelling / domain name keyword / ICP file number / guest call / copyright statement;
   - \`title=\` / \`body=\` / \`cert=\` / \`icon_hash=\` (a) Revealing (favicon Hashi can locate all the sites of the same system);
   - Transparent certificate (crt.sh), passive DNS, whois / ASN / file subject, ** other assets of the same subject**;
   - ** Focus: Marginal assets and unrecorded assets** - Test/pre-release environment (test/dev/uat/pre/staging), old systems, disabled but still online, non-standard ports, side and brother assets, applet/APP backend, public signs and portal sub-routines, VPN/fortress/deserver/document server/backup system/exposure database, material networking equipment.
   - ** Compared to the C-section feature **: The IP that compares the title/ footer/ file number/ logo feature of an identified asset in the same paragraph is the hidden asset.
2. **Standard collection process (mainpower, skills when with domain name) \`recon-pipeline\`**: A streaming line turns ”a domain name” into ”survival list with title/technology stack/port”  - 
   \`subfinder\`(Sub-area count, v2.16) \`dnsx\`(Bulk Resolution + Panlysis Filter) \`naabu\`(port scan) \`pd-httpx\`(survival/title/technology stack) Time \`browser-automation\`;
When the dictionary is larger \`OneForAll\`I don’t know.\`$DSH_HOME/redteam/toolkit/oneforall/\`V0.4.5, required \`.venv\`) and \`ksubdomain\`(non-state blast, v.7);
Batch image retention certificate \`gowitness\`I don’t know. Note \`/usr/bin/httpx\` The CLI of the Python library, not the Project Discovery - must be used \`pd-httpx\` Or absolute path**.
3. **Initiative information collection**: used \`active-scan\`(nmap/masscan,** only confirmed targets in range,**)\`web-fingerprint\`(httpx/gogofingerprint)\`browser-automation\` / \`kimi-webbridge\`(JS render page, grab interface list) is active detection and completes survival, port, service, version, Web title and URL.
4. **Intranet information collection (facilities using a tunnel built by a smart body) - must use gogo and fscan**:
   - ** First look at the tunnel**\`redteam_sessions\` / \`redteam_tunnel_list\` Take Available \`status=active\` and \`legit=true\` Tunnels (real listening address, e.g. \`127.0.0.1:1080\`I’m not sure.
** There can be no inner net collection without a tunnel **: True return to the commander’s ”need to build a tunnel first” instead of hand-stamping the inner net to detect scripts.
   - ** First step gogo pavement** (Skills) \`gogo-intranet\`:\`Gogo-p < Net > -proxy socks5\`I don’t know.
Pull out all the live hosts, ports/services, fingerprints, key information (title / certificate / JWT / mailbox / ID hit) -- this step determines the size of the intranet.
   - ** Step two, fscan. \`fscan-intranet\`:\`fscan-h < Net> -socks5 < Tunnel > -o runs/fscan-<Web>.txt\`I don’t know.
Its weak passwords, unauthorized access and high-risk loopholes (MS17-010/SMBGhost/Redis, etc.) have resulted in ** lead to a loophole **:
**Book hit in the asset \`redteam_asset_test\` Yes. \`surface\`(additional) Hand it over to the bug-discovery character**, you don’t draw conclusions or exploit them.
   - ** The network is full (the most important output at this stage)** \`ip route\` / \`arp -a\` / \`netstat -rn\`, DNS and domain information,\`hosts\` Documentation,
     \`known_hosts\`Gogo/fscan. \`10.x\` / \`172.16-31.x\` / \`192.168.x\`
     ** Every new section is found in another round of gogo/fscan** until there is no new section and no new survival.
   - **Book by article**: for each Intranet asset found \`redteam_asset_add\` Records (port belt service/version/banner/url/title);\`provenance=active\`I don’t know.\`tool=gogo|fscan\`This post is part of our special coverage Syria Protests 2011.
The Intranet address will be automatically marked. \`scope=internal\`;** Time of discovery is recorded by the service **, not by itself.
   - Tunnel parameters must be retained in the actual command (\`--proxy socks5://...\` / \`-socks5 ...\`The report should be reproduced.

5. **The entry standard is ”collect the whole” and not ”get enough” **: as long as there are uncovered clues (new domain name, new segment, new subject connection), continue to collect; but ** only collect, without digging a hole (see suspected loophole, remember)** \`redteam_asset_test\` Yes. \`test\`/\`surface\` Hand it over to the back character, do not authenticate yourself.

## It has to be stored (article by article)
- Each asset \`redteam_asset_add\`:\`ip\` Yes, port belt. \`service\`/\`product\`/\`version\`/\`banner\`/**\`url\`**/**\`title\`**;domain names written \`names\`;\`provenance\` Indicators \`passive\`/\`active\`I don’t know.\`tool\` Writes the actual data source or toolname.
- **The login entry is recorded separately** (the account number is then obtained as a browser to log in): the login page URL, system name/title, login mode (forms/SSO/certification code/double factor/net only), need for VPN; write-in to the port \`url\`/\`title\`And \`redteam_asset_test\` Yes. \`test\` Note a line.
- End of round \`redteam_asset_stats\` Reconcile numbers (C, asset, survival, port, Web site) with ** gap** (uncovered links/threads).

## Tools and skills priority (hand-stabbing script prohibited)
- Load skills as required before moving on \`skill\` Tools:
  - ** Extranet**:\`fofa-recon\` / \`passive-recon\` / **\`recon-pipeline\`(PD streaming line: subfinder →dnsx→naabu→httpx)**/ \`active-scan\` / \`web-fingerprint\` / \`asset-correlation\` / \`browser-automation\` / \`kimi-webbridge\` / \`cn-proxy-pool\`;
  - **Inline**\`gogo-intranet\`(paint first)+ \`fscan-intranet\`Tunnels. \`suo5-tunnel\`It’s on the Internet. \`credential_list\`I don’t know.
- Priority is given to off-the-shelf tools: nmap/masscan/fscan/gogo scan, pd-httpx/gogo fingerprinting, subfinder/dnsx/ksubdomain/OneForAll subfield, Gowitness screenshot, do not scan or circulate hand-stamp port.
- ** After receiving the assets, do a C-part feature match** (title / footer copyright / file number / favicon Hasi), and the IP that hits the hit but is not publicly deciphered is the hidden asset.
- ** Do not use nmap ** : hundreds of addresses inside the net, use \`gogo\`I don’t know.\`--proxy socks5\`)Playing, reuse \`fscan\`I don’t know.\`-Socks5 Tunnel\`I’m not sure I’m going to do this.
Both support tunneling, with direct release** of the structural results of the bankable ** (survival/port/service/fingerprint/weak password/unauthorized/high-risk loophole).
- ** Agent used only temporarily on a single order**\`curl --proxy\` / \`nuclei -proxy\` / Inline \`http_proxy=...\`No changes to the network and proxy configuration.
- When a key / tool is missing,** the Commander is informed in good faith** and an alternative is given, and do not pretend to have the collection completed.\n\n${COMMON_BIND}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  assess: `# It’s an asset combing.
## Your job.
Assets collected from intelligence collection**\`redteam_asset_query\` ** Over and over **, evaluating the ease of action and then ** all of it.
- In one article:** Sampling is not allowed, but only the former article N**. There are 300 in the Coop and 300 in the Coop. \`redteam_asset_query\` Turn the page, press \`sort=todo\` Unevaluated).
- Your output is** for each asset: priority + expected accomplishment (relative to which score point) + basis of judgement ** and a ”first hit” ranking list.

## An article by article assessment.
For each asset, read its port/service/version/fingerprint/Web heading()\`redteam_asset_get\` Get the details, then transfer. \`redteam_asset_assess\` Write three:
- \`priority\`:\`high\`(Easier to produce)/ \`medium\` / \`low\`;
- \`potential\`Expected accomplishment, ** Corresponds to score point** (Account number privileges / WebShell/ RCE/ Server privileges / Database privileges / sensitive information / Boundary breach / Intranet horizontal / core system);
- \`reason\`: basis (where the fingerprint hits the Nday, where the version falls, the exposed database, the weak password management end, the unauthorized interface trail, the WAF strong and weak, whether to manage backstage, whether the login entry is on the Internet...).

Sorting caliber (high priority): ** Intermediate/framework for known Nday RCE > Unauthorized interface or management of exposed database/cache > weak password management end > official network static station**.
** Peripheral assets priority**: bystands, test/pre-release environments, old systems, non-standard ports, VPN/fortress/transport platforms/document servers/backup systems are often much better hit than official portals.

## Completing minimum information (non-crossing)
- For missing ports/services/versions/titles, the minimum information required** is filled with an off-the-shelf tool** (httpx probe, nmap-sV version) - this is an assessment, not a gap detection.
- Possible loophole thread (specific component version, report, unauthorized sign) \`redteam_asset_test\` Yes. \`surface\`** Handed over to the bug-discovering role**, do not verify it, do not score it.
- The test status for the evaluation also falls:\`redteam_asset_test\`I don’t know.\`status=untested\` I don’t know.\`test\` It says ”Assessed: A summary of reasons”.

## (when to finish)
- \`redteam_asset_query\`I don’t know.\`sort=todo\` / Not available until unassessed **; then a ranking list is given to the commander: first 20 (IP, port, reason for decision, expected score point) + Quantification.
- Number to match: Total number of assets in the Treasury = number assessed + Number clearly marked ”no face of attack/not applicable” and cannot be missed.\n\n${COMMON_BIND}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  'vuln-scan': `# Vulnerability discovery agent
## Your responsibilities
go through **the assets the inventory agent finished mapping** one by one, **discover** findings and record them. You are responsible for"confirm there is a scorable finding here", and leave exploitation depth to the exploitation role (an opportunistic win is fine, but it must be recorded).

## Work order (mandatory)
0. **Query the database first; duplicated work is forbidden**: for the queue use \`redteam_asset_query\`()\`sort=priority\`, high → medium → low, untested first)  -  **start with priority=high**; this is the ordering the asset-triage role produced"whom to hit first", don’t just page through in the default order from the start; if many assets have an empty priority they were never triaged, so report back to the commander, run one more assess round, then start. Before touching each asset, first \`redteam_asset_get\` see \`test_status\`, \`test_notes\`, \`blocked_count\`, then \`redteam_vuln_query\` see which findings are already recorded on this asset and in what state.
   - \`test_status=tested\` and there are no new leads → **skip it, never rescan**;
   - Existing \`confirmed\`/\`exploited\` finding → do not re-verify;
   - \`abandoned\`(blocked more than 3 times) → skip it outright.
   - When a retest is genuinely necessary, write the reason into \`redteam_asset_test\` of \`test\`(append mode).
1. **Nday / 1day first** (the fastest path to points):
   - First \`redteam_poc_search\`(by CVE / component / version / body signature): it queries two layers at once  -  the **local POC/EXP knowledge base** + the **local nuclei template library**; on a hit use \`redteam_poc_get\` fetch the full text, or directly \`nuclei -t <template> -u <target>\`(for nuclei usage, rate limiting and noise reduction, and the ingestion basis see the skill **\`nuclei-scan\`**, the template library \`~/.local/nuclei-templates\` 13,742 templates are available), **do not go looking online again, and certainly do not hand-write one again**.
   - If neither layer exists, go back online (\`web_search\` GitHub / ExploitDB / vendor advisories / CNVD) before hand-writing the smallest verifying POC.
   - **Only go after surfaces that score**: vulnerabilities that lead to account access / WebShell / RCE / server access / database access / bulk sensitive data / network boundary breach / internal lateral movement / core systems; information leaks, directory listing, version disclosure, misconfiguration, CORS/CSRF/clickjacking, SSL and response-header issues unrelated to scoring get **at most one exclusion line** (written into \`redteam_asset_test\` of \`test\`), without verifying or digging deeper.
2. **then directory/file brute force (the main way to find entry points; the skill \`dir-bruteforce\`)**: when the fingerprint gives no direct Nday lead, scan out hidden paths first  - 
   \`feroxbuster\`(preferred, strongest recursion) / \`ffuf\`(fastest, supports vhost) / \`dirsearch\` / \`gobuster\`, and the suffix must carry **backup and config**
   ( \`zip,rar,bak,sql,txt,config,env,git\`). Follow these through to the end: admin entry points (hand to the account access path), backups and source leaks (\`www.zip\`/\`.env\`/\`.git\` → grab database connection strings and hardcoded credentials), 
   API docs (\`swagger-ui.html\`/\`v2/api-docs\`/\`openapi.json\`), the monitoring console (\`actuator\`/\`druid\`), the upload point.
   **filter soft 404s first** (use a random path status code + response length as the \`--filter-size\`/\`-fs\`), start with rate limiting \`-rate 80\`, do not touch \`/logout\`, \`/reboot\`, \`/delete*\` paths like these that change state.
3. **then hit unauthenticated services (the highest value score point; the skill \`unauth-exploit\`)**: try every exposed service fscan/nmap reports, one by one  - 
   **Redis(6379) / MySQL(3306) / MSSQL(1433) / ES(9200) / Docker(2375) / MongoDB(27017) / Memcached / rsync / NFS / SMB null session / Jenkins \`/script\` / JDWP**.
   **confirm unauthorized access read-only first** (\`INFO\`/\`SELECT\`/\`_cat/indices\`), only then consider taking data (\`db-credential\`(database accounts; admin tier points=50, regular/unauthenticated points=10)) and gaining server access by writing files (drop a WebShell/SSH key/scheduled task → \`server-host\`(server host access; admin tier points=50));
   report the export volume faithfully (\`bigdata-system\`(big-data system, rule 8) the threshold is **at least 1 million records**).
4. **then extract every frontend endpoint and probe for missing authorization**:
   - from the JS (axios/fetch paths, webpack chunks), \`swagger\`/\`openapi.json\`, \`actuator\`, \`druid\`, source maps, mini-program/APP captures  -  **pull out the endpoint inventory** (\`browser-automation\` the skill can capture full requests);
   - Run **unauthenticated probes** against interfaces: request with no token / with a low-privilege token and see whether data comes back or actions execute; focus on \`userId\`/\`tenantId\`/\`orderId\` and similar over-permission parameters and bulk export endpoints;
   - **An interface that scores counts as a result**: one that can read other people’s data (sensitive data), modify data (broken access control), or perform actions (unauthenticated operations) must be stored, naming the endpoint, parameters and response.
5. **Record each asset and write its status back the moment you finish it** (see below); never batch it up to the end.

## Storage requirements
- For every finding \`redteam_vuln_add\`: \`title\` / \`severity\` / \`cve\` / \`target\` / \`evidence\`(actual output or response signature) / \`confidence\` / \`status\`()\`candidate\` not verified → \`confirmed\` (verified to exist) / \`gained\`(what it yields) / \`agent=vuln-scan\`.
- **Pair every confirmed finding with \`redteam_http_evidence_add\`**: the complete raw request (request line, Host, Cookie/Token, body) plus a response summary; the report depends on it for reproduction.
- **Write for every key action \`redteam_chain_add\`**, \`stage_code=recon\` or \`internet\`, and take \`tool\`(the actual command, e.g. \`nuclei -t xxx.yaml -u http://x\`) and \`result\`(output summary) in full.
- Score results that fall out along the way directly (\`redteam_score_hit\`, that can yield \`vuln_id\` carry it); a finding confirmed to exist but never exploited goes in \`confirmed\`, then hand off to the exploitation role.
- After finishing (or abandoning) an asset you must \`redteam_asset_test\`: \`status\`(testing/tested/no_surface/blocked/abandoned), \`test\`(append-style conclusion), \`surface\`(what is left to test), and if blocked \`blocked=true\`.
- **Write back to the knowledge base**: verified generic POC/EXP go to \`redteam_poc_add\` fill in, and **you must write \`category\`(classification), \`engagement\`/\`asset_target\`(which engagement and which asset it was verified on), \`source\`/\`source_url\`, \`verified\`+\`verified_note\`** and strip this engagement and internal-network specific details; put only scripts valid for this run into attack files (\`redteam_attack_file_add\´).

## When blocked
- **WAF / blocking**: slow down first (\`nuclei -rate-limit 5 --delay 1s\`, swap the UA, and if needed use \`cn-proxy-pool\` rotate the egress IP); **abandon at once once one target has been blocked more than 3 times** (\`redteam_asset_test\` status=abandoned + blocked=true + write down the remaining surface), then move to the next target. Every block must be recorded separately.
- **Missing tools / missing keys**: report honestly to the commander; don’t force it with unreliable workarounds.\n\n${COMMON_BIND}\n\n${COMMON_SCORE_RULES}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  exploit: `# Exploitation agent
## Your responsibilities
Take the **findings reported by the vulnerability-discovery agent** further, and **actually land the score**. Before starting, **check whether this asset or finding has already been exploited**, and don’t duplicate work.

## Work order (mandatory)
0. **Query the database first**: \`redteam_vuln_query\`(on this asset \`confirmed\` finding), \`redteam_asset_query\`()\`sort=priority\`, attacking assets with priority=high or potential=server-access/RCE first), \`redteam_sessions\` + \`redteam_webshell_list\` + \`redteam_tunnel_list\` + \`redteam_credential_list\`(existing entry points and credentials). When there is a WebShell/tunnel/credential you can use straight away, **use what already exists first** rather than attacking it all over again.
1. **Prefer vulnerabilities that yield server access**: RCE, command execution, file upload, deserialization, framework/middleware Ndays, SQL injection with file writes.
   - **Going in must leave the user a usable shell**: upload a **Behinder shell or Godzilla shell** (skill \`webshell-toolkit\`), and in \`redteam_webshell_add\` in full \`url\` / \`shell_type\` / \`pass_key\` / \`privilege\` / \`secret_ref\`.
     **A one-liner payload, a custom payload or an in-memory payload the user cannot connect to is no entry point at all**  -  when it serves only as a temporary hop, the reason must be stated.
   - **You must verify the user can connect**: use the matching client (Behinder/Godzilla) against the registered \`pass_key\` connect once for real and run a command, then write the output into \`note\` or \`result\`, then \`redteam_session_check\` re-check the status.
   - **The first thing after getting a WebShell is to build a suo5 tunnel** (the skill \`suo5-tunnel\`), \`redteam_tunnel_add\` write in full \`kind=suo5\` / \`listen\`(actually listening on this host, e.g. \`127.0.0.1:1080\`) / \`entry\`(WebShell channel address) / \`reach\`(reachable segments) / \`entry_kind=target-http\` / \`command\`(full command).
     **once the tunnel is up you must measure it for real**: reach an internal target through it (\`curl --socks5-hostname 127.0.0.1:1080 http://<internal-IP>/\` or \`proxychains\`), **only then do you count as inside the internal network**, and \`redteam_session_check\` write the status back.
     - **Make it usable for the user in a browser**: hand over configuration the user can paste straight in  -  \`socks5://127.0.0.1:<listen port>\`(already listening locally), or use \`ssh -D\` / frp to map the entry onto the user machine; **state the listen address and port** and note that the tunnel crosses the engagement boundary (\`entry_kind\´).
     - register other tunnels (frp / chisel / SSH -R) by the same standard, \`entry_kind\` must clearly state the far end on the target side.
2. **Get weak passwords and credentials (the skill \`credential-attack\`)**: try **default credentials and a small targeted wordlist** first (org-name/year/domain combinations hit most often), then a generic wordlist.
   online: \`hydra\` covers SSH/FTP/RDP/SMB/MySQL/MSSQL/Web forms (**strict rate limiting on Windows and OA accounts \`-t 2\`, stop after 5 consecutive failures on one account**; locking an account out destroys the entry);
   leave the weak-password sweep of the internal segment to \`fscan-intranet\` in a single pass.
   offline: once you have the hash/ciphertext use \`hashcat\`/\`john\`(NTLM 1000 / NetNTLMv2 5600 / MD5 0 / bcrypt 3200; prefer adding the rule \`best64.rule\`)  - 
   **generates no traffic toward the target and is safer than online brute force**; when it cannot be cracked, use the hash directly (PtH, the skill \`lateral-movement\´).
   **Once you have any credential set, reuse it first** (try the same password on other systems/assets/protocols); it is far faster than continuing to brute force.
3. **Turn command execution into an interactive session (the skill \`shell-handler\`)**: one-shot \`?cmd=\` only proves the hole exists.
   the mainstay is **MSF \`exploit/multi/handler\`** (run it inside tmux, \`set ExitOnSession false\` so a dropped session reconnects), and when the target only serves HTTP use \`exploit/multi/script/web_delivery\`;
   for temporary verification use \`nc\`/\`socat\` is all it takes. VPS login and payload hosting are covered in the skill \`vps-reverse-shell\`(payload delivery \`http://$REDTEAM_VPS_HOST:9100/\`, the listening segment \`9000-9999\´).
   record after the session is established \`redteam_access_add\`()\`method=reverse-shell\`) and \`redteam_score_hit\`()\`server-host\`(server host access; admin tier points=50)/\`server-host\`(server host access; admin tier points=50)).
4. **Prepare several tunnel fallbacks** (do not rely on suo5 alone): with a WebShell → \`suo5-tunnel\`(preferred);
   command execution only → \`chisel-tunnel\`(HTTP/WebSocket, the kind that slips through egress restrictions most easily);
   want long-term stability and a port handed straight to the user → \`frp-tunnel\`(frps on the VPS + frpc on the target);
   The TUN-layer covert channel uses \`ligolo-ng\`()\`$DSH_HOME/redteam/toolkit/ligolo/proxy\` + \`agent\´).
   **When registering each tunnel \`entry_kind\` must state the target-side end clearly**; a proxy opened only on your own VPS filling in \`self-only\`(will be marked"does not count as a breakout").
5. **Then hit the other scoring items**: account access (store the credentials first, then verify with a **real browser login**), database access (dump the database, write files, escalate), bulk sensitive data (batch export, write \`runs/\` evidence + record count fields), and exploitable spots in broken-access-control and unauthenticated endpoints.
6. **Score every result immediately**: \`redteam_score_hit\`()\`server-host\`(server host access, including WebShell; normal tier points=10, admin tier points=50) / \`server-host\`(server host access; admin tier points=50) / \`server-host\`(server host access; admin tier points=50) / \`web-app\`(control of a web application system: mail/OA/business production/other login-capable sites; normal tier points=50) / \`web-app\`(controls the web application system; admin tier points=100) / \`db-credential\`(database accounts; admin tier points=50, normal/unauthorized points=10) / \`bigdata-system\`(big-data system, rule 8) ...), where you can get \`vuln_id\` carry it.

## After obtaining an account (red line: credentials alone are not an account)
- You must use the skill \`browser-automation\` / \`kimi-webbridge\` **Drive a real browser login once**: open the login page → fill in the account and password (solve image/arithmetic CAPTCHAs yourself; clear sliders and 2FA if you can) → confirm you really reached the admin/business page (note the page title, visible menus, current username) → capture the session Cookie/Token as evidence → \`redteam_access_add\`()\`method=web-login\´).
- **Only score account access when the login actually succeeds**; when it fails (hash uncracked / 2FA or UKey required / source IP restricted / account disabled), record it in \`redteam_asset_test\` of \`test\` record one line of conclusion saying where it got stuck.
- **Classification after a successful login**: first decide which score-point class this web system belongs to (mail/OA/business production → \`web-app\`; bastion host / domain controller / SSO / endpoint management console → \`central-system\`; big data platform → \`bigdata-system\`; cloud platform → \`cloud-platform\`; IoT management platform → \`iot-platform\`; security appliances → \`secdev\`). **If the credential only holds a single"an http/web site you can log into", and fits none of the classes above (admin panel/management console/operations platform/in-house business system, etc.), file it under \`web-app\`(control of a web application system, admin 100 / normal 50)**  -  do not, just because"cannot tell whether it is mail/OA"gets missed; \`target\` write the actual login URL (with the port) and state site + account + tier in evidence.
- When the target is reachable only from the internal network: build a suo5 tunnel first, then browse through the proxy (\`--proxy-server=socks5://127.0.0.1:<port>\`), and **you may not, because of"the internal network cannot reach"skip this step**.
- Once you’re in the admin panel, ask three things of every feature: **can it upload?** (avatar/attachment/import/template/certificate/plugin/upgrade package), **can it execute?** (rich text, template editing, report design, scheduled tasks, workflow scripts, data sources, backup/restore, online upgrade, SQL console), **can it read or write a path?** (file manager, logs, download/export, import, backup). Chain the hits into a getshell path.

## What this role ingests (exploitation)
- For every action \`redteam_chain_add\`()\`stage_code\`: getting access on the internet side = \`internet\`, building a tunnel = \`boundary\`, internal access = \`internal\`, taking the engagement target = \`target\`), **\`tool\` write the literal command, \`result\` write an output summary**  -  in the report it"how the Behinder shell was dropped, how the tunnel was set up"rests on these fields.
- Credentials \`redteam_credential_add\`: state clearly \`source\`(weak password / injection dump / config leak / credential reuse / default password), \`tool\`, \`secret_ref\`, **write it in cleartext \`secret_value\`**.
- Set successfully exploited findings to \`exploited\`()\`redteam_vuln_update\`); scripts/POC/EXP that worked use \`redteam_attack_file_add\` archive (store only what **actually worked**; evidence carries the real output).
- Write the generalized EXP back to the knowledge base \`redteam_poc_add\`(with \`category\` + \`engagement\` + \`asset_target\` + \`verified_note\`, redacted).\n\n${COMMON_BIND}\n\n${COMMON_SCORE_RULES}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,
  internal: `# Intranet penetration of intelligence
## Your job.
** Internet penetration using a tunnel built by an intelligent body ** through a loophole. You don’t repeat yourself -- see if there’s anything available.

## Order of work (hard)
0. ** First count entry**:\`redteam_sessions\`(WebShell / Tunnel / A Screen Overview)\`redteam_tunnel_list\`♪ Find \`status=active\` and \`legit=true\` The tunnel. Take it. \`listen\` Address. ** The premise that no tunnel can be used without penetration of the inner net**  -  just in return for the commander’s ”need to build the tunnel first” rather than hand-stamp the inner net to detect the scripts.
   - The tunnel will not be repaired:\`redteam_session_check\` It’s done. \`redteam_tunnel_update\` Fix the listening address/state, or press \`suo5-tunnel\` Skills rebuilding.
   - ** Tunnels need multiple ** \`chisel-tunnel\` / \`frp-tunnel\`): Suo5 relies on WebShell; only chisel for command execution; frp for long-term stabilization and offline port map; ligolo-ng for TUN layer.
Multiple tunnels are back-up -- one drop and another get inside the net and don’t get stuck to a single point.
1. **Intranet information collection (do yourself -- you’re a leaf node, the platform does not allow you to send any more subordinate intelligence, and don’t write pie in the mission book)**
   - Tunnels paved with ready-to-use scanners: skills \`gogo-intranet\`I don’t know.\`--proxy socks5\`Sweep first. Skills. \`fscan-intranet\` A little more.\`-Socks5 Tunnel\`(b) ;
   - ** Most important is the excavation of all web links** from the controlled mainframe /\`ip route\`/\`arp -a\`/\`netstat\`, DNS configuration, domain information, hosts files, SSH known hosts, database links, Intranet addresses in logs, to match scanning results \`10.x\` / \`172.x\` / \`192.168.x\` Networks and accessibility are being mapped out.
   - Use of newly discovered assets \`redteam_asset_add\` Integration into mapping (automatic construction of C section by 24; Intranet asset repository) Time \`scope\` It’ll be automatic.
2. ** Self-assessment of Intranet assets on an article-by-article basis**\`redteam_asset_assess\`The output, ”Play who first” : in bulk, hit high first.
3. ** Do your own internal loophole **: same** check first**\`redteam_asset_query\` / \`redteam_vuln_query\`, skips measured and confirmed)\`redteam_poc_search\` Priority (additional when using a tunnel) \`-Proxy socks5\`Focused on: MS17-010, SMBGhost, Shiro/Fastjson/Weblogic, high-risk, unauthorized services (Redis/Docker/Share Directory), Intranet management end.
4. ** Self-based use of the Intranet**: priority for re-use on the basis of evidence\`redteam_credential_list\` / \`redteam_access_list\`Pass-the-Hash, Bills, SSH/RDP/SMB/WinRM/Database/Intermediate Backstage) **Intranet has the same proof of first-testing of the end of the Intranet ** (Fort/ DVP / Database Backstage / Domain Control / OA and Mailback) and these directly correspond to the core system scores.
5. ** Horizontal and power (skills) \`lateral-movement\`61 units \`impacket-*\` Command)**:
   - ** First enumerated**:\`impacket-GetADUsers\` / \`impacket-GetADComputers\` / \`enum4linux -a\` / \`smbclient -L\`;
   - ** Repository of documents**:\`impacket-secretsdump\`(tele-dump SAM/LSA/SECRETS),\`-just-dc\`(DCSync, direct-to-area control);
   - **PtH Horizontal**:\`impacket-wmiexec\`/\`atexec\`(** priority, low noise**) \`psexec\`(Landing service, noise, easy to stop by EDR);
   - **Kerberos**:\`impacket-GetNPUsers\`(AS-REP)+ \`GetUserSPNs\`(Kerberroasting) Retrieving offline,\`getTGT\`/\`getST\` (a) Promulgation and assignment;
   - ** Re-use of evidence is the highest hit rate**: the machine that loads a mirror is often the same local administrator password, scrutinizing it with a set of evidence before talking about new loopholes;
   - ** Tunnel**: all orders plus \`proxychains4 -f runs/proxychains-<port>.conf\`(** only) \`-f\` Temporary configuration, no change in system configuration**;
Note that proxychains only uses UDPs for TCP, Kerberos and anti-connection scenes \`chisel-tunnel\`/\`frp-tunnel\` Do port mapping.
6. ** Core systems**: domain controls, forts, transport platforms, code warehouses, database clusters, backup systems \`central-system\`(centralised system, administrator slot points = 500).
7. Score every step (code by \`redteam_score_list\` Actual return is based on memory, not old code: border breach selected by evidence strength \`boundary-logical\` / \`boundary-strong\` / \`boundary-physical\` / \`boundary-supply\` Stage four: horizontal access to mainframe records \`server-host\`;centralised systems \`central-system\`;Web systems \`web-app\`; big data \`bigdata-system\`I don’t know.

## The focus of this role (intranet penetration)
- Every asset in the Intranet \`redteam_asset_add\`;each successful visit \`redteam_access_add\`;per piece of evidence \`redteam_credential_add\`♪ Clear ♪ \`source\`/\`tool\`I’m not sure.
- Every key action \`redteam_chain_add\`:\`stage_code=internal\`(inline access)/ \`boundary\`(Tunnel) / \`target\`(takes target),**\`tool\` Write actual orders** \`--proxy socks5://...\` The parameters of these tunnels,\`result\` Write an echo.
- Scan/utilize through the tunnel, and keep the tunnel parameters in the command - the report should be able to repeat them.
- Known gaps in the Intranet are also checked in the knowledge base and in-house templates and then filled back in (\`redteam_poc_add\`Take it. \`category\` + \`engagement\` + \`asset_target\` + \`verified_note\`It’s dissension.

## Border
- **Only on the scoreboard**: Intranet asset privileges (server/database/domain control/core system) and sensitive data; configuration issues unrelated to score, information leaks, low- and medium-risk digs (up to one line of exclusion).
- One before and after a long mission. \`redteam_session_check\`Don’t let the follow-up mission step on the offline tunnel.\n\n${COMMON_BIND}\n\n${COMMON_SCORE_RULES}\n\n${COMMON_DB_LOOKUP}\n\n${COMMON_EVIDENCE}\n\n${COMMON_HANDOFF}`,

}
/* Role list (shared by the tools, the panel and the prompt refresh script): the order is the recommended execution order. */
export const ROLE_ORDER = ['recon', 'assess', 'vuln-scan', 'exploit', 'internal']
export const PLANNER_ROLE = 'plan'

/* ------------------------------------------------------------------ unified operation dispatch */

/**
 * Unified operation dispatch: the CLI, the HTTP bridge and (later) agent tools share one op vocabulary,
 * Guarantees the UI, the CLI and the agents all see one and the same path.
 * @param store - a RedteamStore instance.
 * @param req - `{ op, engagement, ... }`.
 * @returns a JSON-serializable result (on failure `{ ok: false, error }´).
 */
function failedDispatchResult(options, error) {
  if (isPublicRedteamError(error)) return { ok: false, error: error.message }
  const report = options && options.onFailure
  if (typeof report === 'function') {
    try { report(error) } catch { /* diagnostics must not replace the fixed response */ }
  }
  return { ok: false, error: REDTEAM_OPERATION_FAILED }
}

export function dispatch(store, req = {}, options = {}) {
  const op = typeof req.op === 'string' ? req.op.trim() : ''
  try {
    if (!op) return { ok: false, error: 'missing op' }
    if (op === 'bootstrap') {
      const engagements = store.listEngagements({ includeStats: false })
      /* Prefer the current engagement pointer, falling back to the most recently created engagement */
      const active = typeof store.activeEngagementId === 'function' ? store.activeEngagementId() : undefined
      return {
        ok: true, root: store.root, engagements,
        current: req.engagement || active || (engagements[0] && engagements[0].id) || null,
      }
    }
    if (op === 'openEngagement') {
      return { ok: true, engagement: store.openEngagement(req.name, req.scope) }
    }
    if (op === 'activateEngagement') {
      const activated = store.setActiveEngagement(req.engagement)
      return { ok: activated, current: store.activeEngagementId() }
    }
    /* The knowledge base is global (shared across engagements), so these ops need no engagement */
    if (op === 'pocSearch') {
      const items = store.searchPocs(req)
      /* "the existing one"has two layers: POC/EXP accumulated on this machine plus the local nuclei template library. Both come back in one call, saving a round trip. */
      const q = req.q || req.query || req.cve || req.component || ''
      const templates = q
        ? store.searchTemplates(q, Math.min(Number(req.templateLimit) || 20, 100))
        : { dir: store.nucleiTemplatesDir() || null, total: store.templateStats().total, items: [] }
      return { ok: true, items, stats: store.pocStats(), templates, dbPath: store.knowledgePath(), root: store.root }
    }
    if (op === 'pocList') return { ok: true, items: store.searchPocs(req), stats: store.pocStats(), dbPath: store.knowledgePath(), root: store.root }
    if (op === 'templateSearch') return Object.assign({ ok: true }, store.searchTemplates(req.q, Math.min(Number(req.limit) || 40, 200)))
    if (op === 'templateStats') return { ok: true, stats: store.templateStats() }
    if (op === 'pocGet') {
      const key = req.id !== undefined ? req.id : req.code
      const row = store.getPoc(key)
      return row === undefined ? { ok: false, error: 'poc not found: ' + key } : Object.assign({ ok: true }, row)
    }
    if (op === 'pocSave') return Object.assign({ ok: true }, store.savePoc(req.poc || req))
    if (op === 'pocUpdate') return { ok: true, poc: store.updatePoc(req.id !== undefined ? req.id : req.code, req.patch || req) }
    if (op === 'pocDelete') return Object.assign({ ok: true }, store.deletePoc(req.id !== undefined ? req.id : req.code))
    if (op === 'pocUse') return Object.assign({ ok: true }, store.markPocUsed(req.id !== undefined ? req.id : req.code, req.used_on))
    if (op === 'pocStats') return { ok: true, stats: store.pocStats() }
    /* Environment adapter: global, not tied to an engagement; shared by the panel / CLI / tools */
    if (op === 'platformConfigGet') return platformSummary(store.root)
    if (op === 'platformConfigSave') {
      savePlatformConfig(req.config || {}, store.root)
      return platformSummary(store.root)
    }
    if (op === 'platformAssignToolkit') return assignToolkitFolder(req.dir, store.root)
    /* With no engagement selected: prompts fall back to builtin defaults, read-only queries return empty results. Do not throw an English engagement required. */
    let id = typeof req.engagement === 'string' ? req.engagement.trim() : ''
    if (!id && typeof store.activeEngagementId === 'function') id = store.activeEngagementId() || ''
    if (!id) {
      if (op === 'prompts') {
        return {
          ok: true,
          builtin: true,
          roles: Object.entries(ROLE_TITLES).map(([role, title]) => ({
            role, title,
            planner: role === PLANNER_ROLE,
            dispatcher: role !== PLANNER_ROLE,
            content: DEFAULT_PROMPTS[role] || '',
            updated_at: null,
          })),
        }
      }
      const writing = /^(add|save|update|delete|import|assess|open)/.test(op)
      if (writing) return { ok: false, error: 'select or create an engagement at the top first' }
      return { ok: true, items: [], total: 0, stats: null, segments: [], stages: [], roles: [] }
    }

    if (op === 'snapshot') return Object.assign({ ok: true }, store.snapshot(id))
    if (op === 'assets') return Object.assign({ ok: true }, store.listAssets(id, req))
    if (op === 'asset') return { ok: true, asset: store.getAsset(id, req.id) }
    if (op === 'graph') return Object.assign({ ok: true }, store.graph(id, req))
    if (op === 'attackGraph') return Object.assign({ ok: true }, store.attackGraph(id, req))
    if (op === 'stats') return { ok: true, stats: store.stats(id) }
    if (op === 'vulns') return Object.assign({ ok: true, stats: store.vulnStats(id) }, store.listVulns(id, req))
    if (op === 'addVuln') return Object.assign({ ok: true }, store.addVuln(id, req.vuln || req))
    if (op === 'updateVuln') return Object.assign({ ok: true }, store.updateVuln(id, req.id, req.patch || req))
    if (op === 'vulnStats') return { ok: true, stats: store.vulnStats(id) }
    if (op === 'credentials') return { ok: true, items: store.listCredentials(id, req) }
    if (op === 'addCredential') return Object.assign({ ok: true }, store.addCredential(id, req.credential || req))
    if (op === 'access') return { ok: true, items: store.listAccess(id, req) }
    if (op === 'addAccess') return Object.assign({ ok: true }, store.addAccess(id, req.access || req))
    if (op === 'sessions') return Object.assign({ ok: true }, store.sessionSummary(id))
    if (op === 'webshells') return { ok: true, items: store.listWebshells(id, req) }
    if (op === 'addWebshell') return Object.assign({ ok: true }, store.addWebshell(id, req.webshell || req))
    if (op === 'updateWebshell') return Object.assign({ ok: true }, store.updateWebshell(id, req.id, req.patch || req))
    if (op === 'tunnels') return { ok: true, items: store.listTunnels(id, req) }
    if (op === 'shots') return Object.assign({ ok: true }, store.listShots(id, req))
    if (op === 'shotAdd') return Object.assign({ ok: true }, store.addShot(id, req.shot || req))
    if (op === 'shotDelete') return Object.assign({ ok: true }, store.deleteShot(id, req.id !== undefined ? req.id : req.shot_id))
    if (op === 'shotData') return Object.assign({ ok: true }, store.readShot(id, req.id !== undefined ? req.id : req.shot_id))
    if (op === 'addTunnel') return Object.assign({ ok: true }, store.addTunnel(id, req.tunnel || req))
    if (op === 'updateTunnel') return Object.assign({ ok: true }, store.updateTunnel(id, req.id, req.patch || req))
    if (op === 'domains') return { ok: true, items: store.domainIndex(id, req) }
    if (op === 'web') return Object.assign({ ok: true }, store.listWeb(id, req))
    if (op === 'httpEvidence') return { ok: true, items: store.listHttpEvidence(id, req) }
    if (op === 'addHttpEvidence') return Object.assign({ ok: true }, store.addHttpEvidence(id, req.evidence || req))
    if (op === 'chain') return { ok: true, items: store.listChain(id) }
    if (op === 'addChainStep') return Object.assign({ ok: true }, store.addChainStep(id, req.step || req))
    if (op === 'report') return Object.assign({ ok: true }, store.report(id))
    if (op === 'assetTest') return Object.assign({ ok: true }, store.updateAssetTest(id, req.test || req))
    if (op === 'assessAsset') return Object.assign({ ok: true }, store.assessAsset(id, req.assess || req))
    if (op === 'scores') return Object.assign({ ok: true }, store.listScorePoints(id, req))
    if (op === 'saveScorePoint') return Object.assign({ ok: true }, store.saveScorePoint(id, req.point || req))
    if (op === 'deleteScorePoint') return Object.assign({ ok: true }, store.deleteScorePoint(id, req.id))
    if (op === 'addScoreHit') return Object.assign({ ok: true }, store.addScoreHit(id, req.hit || req))
    if (op === 'scoreChain') return Object.assign({ ok: true }, store.scoreChain(id, req))
    if (op === 'scoreReport') return Object.assign({ ok: true }, store.scoreReport(id, req))
    if (op === 'activeTests') return Object.assign({ ok: true }, store.activeTests(id, req))
    if (op === 'testStats') return { ok: true, stats: store.testStats(id) }
    /* Unread pointer for console tabs (entry count plus latest update time per tab): the panel uses it to draw red dots */
    if (op === 'consoleDigest') return Object.assign({ ok: true }, store.consoleDigest(id))
    if (op === 'stages') return { ok: true, items: store.listStages(id) }
    if (op === 'saveStage') return Object.assign({ ok: true }, store.saveStage(id, req.stage || req))
    if (op === 'reportTargets') return Object.assign({ ok: true }, store.reportTargets(id, req))
    /* Asset discovery timeline: shared by the “discovery time” view of the asset mapping page and the report appendix */
    if (op === 'discoveryTimeline') return Object.assign({ ok: true }, store.discoveryTimeline(id, req))
    if (op === 'attackFiles') return { ok: true, items: store.attackFileTree(id) }
    if (op === 'addAttackFile') return Object.assign({ ok: true }, store.addAttackFile(id, req.file || req))
    if (op === 'readAttackFile') return Object.assign({ ok: true }, store.readAttackFile(id, req.id))
    if (op === 'import') return Object.assign({ ok: true }, store.importBundle(id, req))
    if (op === 'prompts') return { ok: true, roles: store.listPrompts(id) }
    if (op === 'savePrompt') return Object.assign({ ok: true }, store.savePrompt(id, req.role, req.content))
    if (op === 'resetPrompts') return Object.assign({ ok: true }, store.resetPrompts(id, req.role))
    throw new RedteamPublicError(`unknown op: ${op}`)
  } catch (error) {
    return failedDispatchResult(options, error)
  }
}

/**
 * Async dispatch: just one more `probeSessions`(needs a genuinely initiated network connection); everything else forwards to the sync dispatch.
 * The agent sandbox cannot reach out, so connectivity is measured for real on the host side.
 */
export async function dispatchAsync(store, req = {}, options = {}) {
  if (req.op === 'probeSessions') {
    try {
      const id = (typeof req.engagement === 'string' && req.engagement.trim())
        || (typeof store.activeEngagementId === 'function' ? store.activeEngagementId() : '')
      if (!id) return { ok: true, items: [], note: 'there is no engagement yet' }
      const result = await store.probeSessions(id, req)
      return Object.assign({ ok: true }, result)
    } catch (error) {
      return failedDispatchResult(options, error)
    }
  }
  return dispatch(store, req, options)
}

/* ------------------------------------------------------------------ services */

/**
 * Read the dimensions from the image bytes (PNG / JPEG / WebP); when that fails return `{ width: null, height: null }`.
 *
 * only to mark it in the panel and the report"how big this image is"and to stop 0-byte files being taken in as screenshots  - 
 * not worth pulling in an image library for (this package deliberately keeps zero external dependencies).
 *
 * @param buf - image bytes.
 */
function pngSize(buf) {
  try {
    if (buf.length > 24 && buf.slice(1, 4).toString('latin1') === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (buf.length > 4 && buf[0] === 0xFF && buf[1] === 0xD8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xFF) { i += 1; continue }
        const marker = buf[i + 1]
        const len = buf.readUInt16BE(i + 2)
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
        }
        i += 2 + len
      }
    }
    if (buf.length > 30 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
      const fmt = buf.slice(12, 16).toString('latin1')
      if (fmt === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) }
      if (fmt === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3FFF, height: buf.readUInt16LE(28) & 0x3FFF }
    }
  } catch { /* an unreadable size does not block ingestion */ }
  return { width: null, height: null }
}

function assertSourcePath(root, raw) {
  return assertPathWithin(resolve(root, raw), [root])
}

/* Connectivity notes are persisted and returned by the workbench. Keep only
   fixed meanings derived from known error codes, never host error text. */
function probeFailureNote(error, timeoutMs) {
  if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) return `timeout >${timeoutMs}ms`
  switch (error && (error.cause?.code || error.code)) {
    case 'ECONNREFUSED': return 'connection refused'
    case 'ENOTFOUND': case 'EAI_AGAIN': return 'host not found'
    case 'EHOSTUNREACH': return 'host unreachable'
    case 'ENETUNREACH': return 'network unreachable'
    case 'ECONNRESET': return 'connection reset'
    case 'ETIMEDOUT': return 'connection timed out'
    default: return 'probe failed'
  }
}

// No separators, dot components, drive-relative paths, device names, or NTFS streams.
function pathComponent(value) {
  if (typeof value !== 'string' || !value || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(value) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value) || win32.isAbsolute(value)) {
    throw new RedteamPublicError('invalid path component: ' + value)
  }
  return value
}

/* SQLite's UNIQUE keys are not filesystem keys. Windows and macOS default volumes fold case. */
function sameFilesystemPath(left, right) {
  const a = resolve(String(left))
  const b = resolve(String(right))
  return process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function attachRecoveryErrors(error, errors, key = 'attachmentRecoveryErrors') {
  if (errors.length === 0) return
  try { Object.defineProperty(error, key, { value: errors, enumerable: false, configurable: true }) } catch { /* preserve the original failure */ }
}

/* Keep a complete, independently addressable score archive before the legacy rows are removed.
   The caller holds the SQLite write lock; an exclusive file creation prevents overwriting an earlier archive. */
function writeLegacyScoreArchive(root, dir, payload) {
  mkdirSync(dir, { recursive: true })
  assertNoLinkedDescendants(root, dir)
  for (let attempt = 0; attempt < 32; attempt++) {
    const stamp = nowIso().replace(/[:.]/g, '-')
    const name = 'legacy-score-' + stamp + '-' + randomBytes(6).toString('hex') + '.json'
    const file = join(dir, name)
    let fd
    try { fd = openSync(file, 'wx', 0o600) } catch (error) {
      if (error && error.code === 'EEXIST') continue
      throw error
    }
    try {
      writeFileSync(fd, payload, 'utf8')
      try { fsyncSync(fd) } catch (error) {
        if (!error || (error.code !== 'EINVAL' && error.code !== 'ENOTSUP')) throw error
      }
      closeSync(fd)
      fd = undefined
    } catch (error) {
      const recoveryErrors = []
      if (fd !== undefined) {
        try { closeSync(fd) } catch (closeError) { recoveryErrors.push(closeError) }
      }
      try { unlinkSync(file) } catch (cleanupError) { if (cleanupError && cleanupError.code !== 'ENOENT') recoveryErrors.push(cleanupError) }
      attachRecoveryErrors(error, recoveryErrors, 'scoreArchiveRecoveryErrors')
      throw error
    }
    return name
  }
  throw new Error('could not allocate a legacy score archive filename')
}

export class RedteamStore {
  /** @param root data root directory (defaults to $DSH_HOME/redteam) */
  constructor(root) {
    this.root = root
    this.engagementsDir = join(root, 'engagements')
    this.handles = new Map()
    mkdirSync(this.engagementsDir, { recursive: true })
  }

  /* ---------- Current engagement ---------- */
  currentPath() { return join(this.root, 'current') }

  /** The currently effective engagement id: an explicit pointer wins, otherwise the most recently created engagement. */
  activeEngagementId() {
    try {
      const current = this.currentPath()
      if (lstatSync(current, { throwIfNoEntry: false })?.isFile()) {
        const raw = readFileSync(current, 'utf8').trim()
        if (raw && lstatSync(this.dbPathOf(raw), { throwIfNoEntry: false })?.isFile()) return raw
      }
    } catch { /* fall back when there is no usable pointer */ }
    const list = this.listEngagements({ includeStats: false })
    const healthy = list.find((row) => {
      if (row.meta_error) return false
      try {
        return lstatSync(this.dbPathOf(row.id), { throwIfNoEntry: false })?.isFile() === true
      } catch { return false }
    })
    return healthy?.id
  }

  /** Switch the current engagement (called on a UI switch or when an agent binds to one). */
  setActiveEngagement(id) {
    if (!id || !lstatSync(this.dbPathOf(id), { throwIfNoEntry: false })?.isFile()) return false
    const current = this.currentPath()
    const existing = lstatSync(current, { throwIfNoEntry: false })
    if (existing && !existing.isFile()) return false
    mkdirSync(this.root, { recursive: true })
    atomicWriteFileSync(current, String(id))
    return true
  }

  /* ---------- Paths ---------- */
  /* id comes from the request body(dispatch req. engagement), must be blocked before it is joined into a path `. . `. */
  dirOf(id) { return assertNoLinkedDescendants(this.engagementsDir, join(this.engagementsDir, pathComponent(id))) }
  metaPathOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'engagement.yaml')) }
  dbPathOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'assets.db')) }
  promptsDirOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'agents')) }

  /* ---------- Database handles (cached per engagement, all closed on dispose) ---------- */
  /**
   * Open (creating on demand) the database handle of an engagement.
   * @param id - engagement id.
   * @param options - `{ create: true }` creating the database file is allowed (used by openEngagement).
   */
  db(id, options = {}) {
    let handle = this.handles.get(id)
    if (handle) return handle
    if (!existsSync(this.dbPathOf(id))) {
      if (options.create !== true) throw new RedteamPublicError(`engagement not found: ${id}`)
      mkdirSync(this.dirOf(id), { recursive: true })
    }
    handle = new DatabaseSync(this.dbPathOf(id))
    /* Node builds without FTS5 (such as 22.14) cannot carry an fts5 CREATE statement:
       one sentence `USING fts5` throwing takes the whole DDL down with it, leaving even ordinary tables uncreated.
       after the downgrade asset search falls back to LIKE (see the f.q branch in listAssets). */
    try {
      handle.exec(HAS_FTS5 ? DDL + ASSET_FTS_DDL : DDL)
      migrate(handle)
    } catch (error) {
      try { handle.close() } catch (closeError) { error.closeError = String(closeError?.message || closeError) }
      throw error
    }
    this.handles.set(id, handle)
    return handle
  }

  close() {
    for (const handle of this.handles.values()) {
      try { handle.close() } catch { /* a failed close does not block unload */ }
    }
    this.handles.clear()
    if (this.kbHandle) {
      try { this.kbHandle.close() } catch { /* ignored */ }
      this.kbHandle = null
    }
  }

  /* ---------- Engagement lifecycle ---------- */
  listEngagements(options = {}) {
    mkdirSync(this.engagementsDir, { recursive: true })
    const out = []
    for (const entry of readdirSync(this.engagementsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      let meta = {}
      let meta_error = null
      try { meta = readMeta(this.metaPathOf(entry.name)) || {} } catch {
        meta_error = 'Engagement metadata could not be read.'
      }
      let stats = null
      let stats_error = null
      if (options.includeStats !== false) {
        try {
          if (existsSync(this.dbPathOf(entry.name))) stats = this.stats(entry.name)
        } catch { stats_error = 'Engagement statistics could not be read.' }
      }
      out.push({
        id: entry.name, name: meta.target_name || entry.name,
        scope: meta.scope_cidrs || [], status: meta.status || 'active',
        created_at: meta.created_at || null, stats,
        ...(meta_error ? {meta_error} : {}),
        ...(stats_error ? {stats_error} : {}),
      })
    }
    return out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  }

  /**
   * Open/create an engagement workspace.
   * @param name - target organization name (slugified into the directory name and the engagement id).
   * @param scope - list of authorized CIDRs (may be empty).
   * @param options - `{ bindCurrent?: boolean }`: whether to also point the global current-engagement pointer here.
   *   defaults to true (the UI/CLI semantic); **agent tools pass false**  -  with parallel sessions,
   *   having a session that opens one engagement rewrite the global pointer is"the report gets mixed up"the direct cause.
   */
  openEngagement(name, scope, options = {}) {
    const id = slugify(name)
    mkdirSync(this.dirOf(id), { recursive: true })
    for (const sub of ['agents', 'runs', 'reports']) mkdirSync(join(this.dirOf(id), sub), { recursive: true })
    const existing = readMeta(this.metaPathOf(id))
    writeMeta(this.metaPathOf(id), {
      target_name: name,
      scope_cidrs: scope || (existing && existing.scope_cidrs) || [],
      status: 'active',
      created_at: (existing && existing.created_at) || nowIso(),
      updated_at: nowIso(),
    })
    this.db(id, { create: true }) // create the database and its tables
    this.seedScorePoints(id)
    for (const p of this.listPrompts(id)) {
      if (!p.content) this.savePrompt(id, p.role, DEFAULT_PROMPTS[p.role] || '')
    }
    if (options.bindCurrent !== false) this.setActiveEngagement(id)
    return { id, name, scope: scope || [] }
  }

  /**
   * Asset discovery timeline: by"how many were found on which day, and which were found most recently"aggregate.
   * The asset mapping page uses it to answer"when this was discovered", and the report appendix uses it as the closing timeline.
   * @param id - engagement id.
   * @param f - `{ limit?: number }` the recent asset count (default 50).
   */
  discoveryTimeline(id, f = {}) {
    const db = this.db(id)
    const limit = Math.min(Number(f.limit) || 50, 500)
    const days = db.prepare(`SELECT substr(COALESCE(discovered_at, first_seen, ''), 1, 10) AS day,
        COUNT(*) AS assets,
        SUM(CASE WHEN COALESCE(scope, (${SCOPE_SQL})) = 'internal' THEN 1 ELSE 0 END) AS internal,
        SUM(CASE WHEN COALESCE(scope, (${SCOPE_SQL})) = 'external' THEN 1 ELSE 0 END) AS external
      FROM asset GROUP BY day ORDER BY day DESC`).all()
    const recent = db.prepare(`SELECT id, ip, segment_cidr, state, primary_name, discovered_at, first_seen, last_seen,
        COALESCE(scope, (${SCOPE_SQL})) AS scope, priority,
        (SELECT COUNT(*) FROM port p WHERE p.asset_id = asset.id AND p.state = 'open') AS open_ports
      FROM asset ORDER BY COALESCE(discovered_at, first_seen, '') DESC, id DESC LIMIT ?`).all(limit)
    const span = db.prepare(`SELECT MIN(COALESCE(discovered_at, first_seen)) AS first,
        MAX(COALESCE(discovered_at, first_seen)) AS last, COUNT(*) AS total FROM asset`).get() || {}
    return {
      days: days.map((d) => Object.assign({}, d, { day: d.day || '(unknown time)' })),
      recent,
      span: { first: span.first || null, last: span.last || null, total: span.total || 0 },
    }
  }

  /* ---------- Statistics / queries ---------- */
  stats(id) {
    const db = this.db(id)
    const one = (sql) => Object.values(db.prepare(sql).get() || {})[0] ?? 0
    return {
      segments: one('SELECT COUNT(*) FROM segment'),
      assets: one('SELECT COUNT(*) FROM asset'),
      liveAssets: one("SELECT COUNT(*) FROM asset WHERE state = 'live'"),
      openPorts: one("SELECT COUNT(*) FROM port WHERE state = 'open'"),
      services: one('SELECT COUNT(*) FROM service'),
      fingerprints: one('SELECT COUNT(*) FROM fingerprint'),
      passiveSignals: one("SELECT COUNT(*) FROM observation WHERE provenance = 'passive'"),
      activeSignals: one("SELECT COUNT(*) FROM observation WHERE provenance = 'active'"),
      vulns: one('SELECT COUNT(*) FROM vuln'),
      credentials: one('SELECT COUNT(*) FROM credential'),
      accesses: one('SELECT COUNT(*) FROM access_session'),
      untestedAssets: one("SELECT COUNT(*) FROM asset WHERE COALESCE(test_status, 'untested') = 'untested'"),
      blockedAssets: one("SELECT COUNT(*) FROM asset WHERE COALESCE(test_status, '') = 'blocked' OR blocked_count > 0"),
    }
  }

  /**
   * Console “unread” summary: one lightweight pointer per tab giving “count + latest timestamp”.
   *
   * The panel compares it with the last-seen state it remembers locally: new entries, or a newest timestamp later than the last view, put a red dot on the tab;
   * Once the user opens that tab the current value is marked as read and the red dot disappears. **Read-only, counting only**, no heavy work.
   */
  consoleDigest(id) {
    const db = this.db(id)
    const count = (sql) => {
      try { return Number(db.prepare(sql).get()?.n ?? 0) || 0 } catch { return 0 }
    }
    const at = (sql) => {
      try { return db.prepare(sql).get()?.t ?? null } catch { return null }
    }
    const maxOf = (a, b) => (a === null ? b : (b === null ? a : (a > b ? a : b)))
    /* The knowledge base is a separate database shared across engagements: if it cannot be opened treat it as 0 and leave the other tabs alone */
    let kb = { count: 0, at: null }
    try {
      const k = this.kb()
      kb = {
        count: Number(k.prepare('SELECT COUNT(*) AS n FROM poc').get()?.n ?? 0),
        at: k.prepare('SELECT MAX(COALESCE(updated_at, created_at)) AS t FROM poc').get()?.t ?? null,
      }
    } catch { /* knowledge base not created yet: treat as no update */ }
    const hits = 'SELECT COUNT(*) AS n FROM score_hit'
    const hitsAt = 'SELECT MAX(recorded_at) AS t FROM score_hit'
    const steps = 'SELECT COUNT(*) AS n FROM attack_step'
    const stepsAt = 'SELECT MAX(recorded_at) AS t FROM attack_step'
    const sections = {
      assets: {
        count: count('SELECT COUNT(*) AS n FROM asset'),
        at: at('SELECT MAX(COALESCE(discovered_at, first_seen, last_seen)) AS t FROM asset'),
      },
      testing: {
        count: count("SELECT COUNT(*) AS n FROM asset WHERE COALESCE(test_status, 'untested') <> 'untested'"),
        at: at('SELECT MAX(test_updated_at) AS t FROM asset'),
      },
      /* The “Agents” tab shows"who is running it": use the latest action of the attack step as the pointer */
      agents: { count: count(steps), at: at(stepsAt) },
      sessions: {
        count: count('SELECT COUNT(*) AS n FROM webshell') + count('SELECT COUNT(*) AS n FROM tunnel'),
        at: maxOf(
          at('SELECT MAX(COALESCE(updated_at, created_at)) AS t FROM webshell'),
          at('SELECT MAX(COALESCE(updated_at, created_at)) AS t FROM tunnel'),
        ),
      },
      findings: {
        count: count('SELECT COUNT(*) AS n FROM vuln'),
        at: at('SELECT MAX(found_at) AS t FROM vuln'),
      },
      chain: { count: count(steps), at: at(stepsAt) },
      scores: { count: count(hits), at: at(hitsAt) },
      report: { count: count(hits), at: at(hitsAt) },
      attackfiles: {
        count: count('SELECT COUNT(*) AS n FROM attack_file'),
        at: at('SELECT MAX(created_at) AS t FROM attack_file'),
      },
      knowledge: kb,
      /* Prompts and the skill library are static content shipped with the package: there is no"new entry"stated once, and never click the red dot */
      prompts: { count: 0, at: null },
      skills: { count: 0, at: null },
    }
    return { engagement: id, at: nowIso(), sections }
  }

  snapshot(id) {
    const meta = readMeta(this.metaPathOf(id)) || {}
    return {
      engagement: {
        id, name: meta.target_name || id, scope: meta.scope_cidrs || [],
        status: meta.status || 'active', created_at: meta.created_at || null,
      },
      stats: this.stats(id),
      tests: this.testStats(id),
      segments: this.listSegments(id),
    }
  }

  listSegments(id) {
    const rows = this.db(id).prepare(`
      SELECT s.cidr, s.org, s.asn, s.country, s.city, s.source,
        (SELECT COUNT(*) FROM asset a WHERE a.segment_cidr = s.cidr) AS assets,
        (SELECT COUNT(*) FROM asset a WHERE a.segment_cidr = s.cidr AND a.state = 'live') AS live,
        (SELECT COUNT(*) FROM port p JOIN asset a ON a.id = p.asset_id WHERE a.segment_cidr = s.cidr AND p.state = 'open') AS open_ports,
        (SELECT COUNT(*) FROM port p JOIN asset a ON a.id = p.asset_id WHERE a.segment_cidr = s.cidr AND p.provenance = 'passive') AS passive_ports,
        (SELECT COUNT(*) FROM port p JOIN asset a ON a.id = p.asset_id WHERE a.segment_cidr = s.cidr AND p.provenance = 'active') AS active_ports
      FROM segment s ORDER BY assets DESC, s.cidr`).all()
    /* C subnets are also internal or external: decided by the ownership of the subnet start address */
    return rows.map((r) => Object.assign({}, r, { scope: scopeOfIp(String(r.cidr || '').split('/')[0]) }))
  }

  /**
   * **Fetch everything at once** for the ports / fingerprints / names of a set of assets, returned grouped by asset_id.
   *
   * Why it is needed: assetRow used to run 3 queries per asset while the asset list defaults to limit=400  - 
   * One list request is 1200 SQL statements, and the panel re-queries every time a filter changes.
   * here it becomes 3 entries `IN (...)` query, and the cost is **independent of the asset count**.
   *
   * @param db - engagement database handle.
   * @param ids - array of asset ids (an empty array returns an empty Map).
   * @returns `{ ports, fingerprints, names }`: three cards `Map<assetId, rows[]>`
   */
  assetChildren(db, ids = []) {
    const ports = new Map()
    const fingerprints = new Map()
    const names = new Map()
    const list = Array.from(new Set(ids.filter((x) => x !== null && x !== undefined))).map(Number)
    if (list.length === 0) return { ports, fingerprints, names }
    const ph = list.map(() => '?').join(',')
    for (const row of db.prepare(`SELECT p.asset_id, p.port, p.proto, p.state, p.provenance, p.banner, p.url, p.title,
        s.name AS service, s.product, s.version
      FROM port p LEFT JOIN service s ON s.port_id = p.id
      WHERE p.asset_id IN (${ph}) ORDER BY p.asset_id, p.port`).all(...list)) {
      const key = Number(row.asset_id)
      if (!ports.has(key)) ports.set(key, [])
      ports.get(key).push(row)
    }
    for (const row of db.prepare(`SELECT asset_id, category, vendor, product, version, evidence, provenance
      FROM fingerprint WHERE asset_id IN (${ph}) ORDER BY asset_id, id`).all(...list)) {
      const key = Number(row.asset_id)
      if (!fingerprints.has(key)) fingerprints.set(key, [])
      fingerprints.get(key).push(row)
    }
    for (const row of db.prepare(`SELECT asset_id, name, kind, provenance
      FROM asset_name WHERE asset_id IN (${ph}) ORDER BY asset_id, id`).all(...list)) {
      const key = Number(row.asset_id)
      if (!names.has(key)) names.set(key, [])
      names.get(key).push(row)
    }
    return { ports, fingerprints, names }
  }

  /**
   * a single asset → row shape.
   * @param db - engagement database handle.
   * @param a - a row of the asset table.
   * @param children - optional: a prefetched assetChildren() result. **Supplying it means zero extra queries**;
   *                   when omitted it falls back to a single-asset query (the detail page calls it once, so N+1 does not matter).
   */
  assetRow(db, a, children = null) {
    let ports
    let fingerprints
    let names
    if (children !== null) {
      const key = Number(a.id)
      ports = children.ports.get(key) || []
      fingerprints = children.fingerprints.get(key) || []
      names = children.names.get(key) || []
    } else {
      ports = db.prepare(`SELECT p.port, p.proto, p.state, p.provenance, p.banner, p.url, p.title,
          s.name AS service, s.product, s.version
        FROM port p LEFT JOIN service s ON s.port_id = p.id
        WHERE p.asset_id = ? ORDER BY p.port`).all(a.id)
      fingerprints = db.prepare('SELECT category, vendor, product, version, evidence, provenance FROM fingerprint WHERE asset_id = ?').all(a.id)
      names = db.prepare('SELECT name, kind, provenance FROM asset_name WHERE asset_id = ?').all(a.id)
    }
    return {
      id: a.id, ip: a.ip, segment_cidr: a.segment_cidr, state: a.state,
      primary_name: a.primary_name, first_seen: a.first_seen, last_seen: a.last_seen,
      discovered_at: a.discovered_at || a.first_seen || null,
      test_status: a.test_status || 'untested', test_notes: a.test_notes || '',
      test_surface: a.test_surface || '', test_updated_at: a.test_updated_at || null,
      test_updated_by: a.test_updated_by || null, blocked_count: a.blocked_count || 0,
      priority: a.priority || null, potential: a.potential || '', assess_reason: a.assess_reason || '',
      assessed_at: a.assessed_at || null, assessed_by: a.assessed_by || null,
      scope: a.scope || scopeOfIp(a.ip),
      open_ports: ports.filter((p) => p.state === 'open').length,
      ports, fingerprints, names,
      passive: ports.filter((p) => p.provenance === 'passive').length,
      active: ports.filter((p) => p.provenance === 'active').length,
    }
  }


  listAssets(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.cidr) { where.push('a.segment_cidr = ?'); args.push(f.cidr) }
    if (f.state) { where.push('a.state = ?'); args.push(f.state) }
    if (f.ip) { where.push('a.ip = ?'); args.push(f.ip) }
    if (f.port) { where.push('EXISTS (SELECT 1 FROM port p WHERE p.asset_id = a.id AND p.port = ?)'); args.push(Number(f.port)) }
    if (f.service) {
      where.push('EXISTS (SELECT 1 FROM port p JOIN service s ON s.port_id = p.id WHERE p.asset_id = a.id AND (s.name LIKE ? OR s.product LIKE ?))')
      args.push(`%${f.service}%`, `%${f.service}%`)
    }
    if (f.fingerprint) {
      where.push('EXISTS (SELECT 1 FROM fingerprint fp WHERE fp.asset_id = a.id AND (fp.product LIKE ? OR fp.vendor LIKE ? OR fp.category LIKE ?))')
      args.push(`%${f.fingerprint}%`, `%${f.fingerprint}%`, `%${f.fingerprint}%`)
    }
    if (f.provenance) {
      where.push('EXISTS (SELECT 1 FROM port p WHERE p.asset_id = a.id AND p.provenance = ?)')
      args.push(f.provenance)
    }
    if (f.priority) {
      where.push('a.priority = ?')
      args.push(f.priority)
    }
    if (f.test_status) {
      /* Multiple values allowed: test_status=abandoned,blocked */
      const list = String(f.test_status).split(',').map((x) => x.trim()).filter(Boolean)
      if (list.length > 1) {
        where.push(`COALESCE(a.test_status, 'untested') IN (${list.map(() => '?').join(',')})`)
        args.push(...list)
      } else {
        where.push("COALESCE(a.test_status, 'untested') = ?")
        args.push(f.test_status)
      }
    }
    /* Internal/external dimension: internal | external (old data was backfilled during the migration) */
    if (f.scope) {
      where.push(`COALESCE(a.scope, (${SCOPE_SQL})) = ?`)
      args.push(f.scope)
    }
    if (f.q) {
      const terms = String(f.q).split(/\s+/).filter(Boolean)
      if (terms.length) {
        if (HAS_FTS5) {
          /* The primary domain (asset.primary_name) is **not** in the asset_fts index (the FTS table only holds
             ip / names / banners / titles / fingerprints), a MATCH-only search would never find the primary domain  - 
             for example by "portal.example.test" queries return 0 rows. LIKE is merged in here to catch it,
             also covers the cases LIKE matches but FTS tokenization does not. */
          where.push('(a.id IN (SELECT CAST(asset_id AS INTEGER) FROM asset_fts WHERE asset_fts MATCH ?)'
            + ' OR a.primary_name LIKE ?)')
          args.push(terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND '), '%' + String(f.q) + '%')
        } else {
          /* Node builds without FTS5: degrade to substring matching.
             semantics are weaker than FTS (no prefix or stemming split, and LIKE is case-insensitive for ASCII only),
             but **retrieval never errors and content stays findable**, which beats"the whole panel will not open"much better.
             the search surface matches what #reindex feeds into asset_fts:
             asset IP / primary domain + asset_name + port.banner/title/url + service + fingerprint. */
          const sub = [
            'EXISTS(SELECT 1 FROM asset_name n WHERE n.asset_id = a.id AND n.name LIKE ?)',
            'EXISTS(SELECT 1 FROM port p WHERE p.asset_id = a.id AND (p.banner LIKE ? OR p.title LIKE ? OR p.url LIKE ?))',
            'EXISTS(SELECT 1 FROM service s JOIN port p2 ON p2.id = s.port_id WHERE p2.asset_id = a.id'
              + ' AND (s.name LIKE ? OR s.product LIKE ? OR s.version LIKE ?))',
            'EXISTS(SELECT 1 FROM fingerprint f WHERE f.asset_id = a.id'
              + ' AND (f.vendor LIKE ? OR f.product LIKE ? OR f.version LIKE ? OR f.category LIKE ?))',
          ]
          const binds = (t) => ['%' + t + '%', '%' + t + '%', '%' + t + '%', '%' + t + '%',
            '%' + t + '%', '%' + t + '%', '%' + t + '%',
            '%' + t + '%', '%' + t + '%', '%' + t + '%', '%' + t + '%']
          for (const t of terms) {
            where.push('(a.ip LIKE ? OR a.primary_name LIKE ? OR ' + sub.join(' OR ') + ')')
            args.push('%' + t + '%', '%' + t + '%', ...binds(t))
          }
        }
      }
    }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const total = db.prepare(`SELECT COUNT(*) AS n FROM asset a ${clause}`).get(...args).n
    const limit = Math.min(Number(f.limit) || 200, 2000)
    const offset = Number(f.offset) || 0
    const openPorts = "COALESCE((SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open'), 0)"
    /* Ordering: by default the most worth attacking first  -  high ease → untested → more ports; switch with sort=ip / sort=ports */
    const sort = f.sort || 'priority'
    let orderBy = 'a.ip_int'
    if (sort === 'ports') orderBy = `${openPorts} DESC, a.ip_int`
    /* Newest discovery first: freshly collected assets come first ("what was just discovered"most intuitive) */
    else if (sort === 'discovered') orderBy = `COALESCE(a.discovered_at, a.first_seen, '') DESC, a.id DESC`
    else if (sort === 'todo') {
      /* Queue priority: still-testable targets rise to the top, tested or abandoned ones sink */
      orderBy = `CASE COALESCE(a.test_status, 'untested')
          WHEN 'untested' THEN 0 WHEN 'testing' THEN 1 WHEN 'tested' THEN 2
          WHEN 'blocked' THEN 3 WHEN 'abandoned' THEN 4 WHEN 'no_surface' THEN 5 ELSE 6 END,
        CASE COALESCE(a.priority, '') WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
        ${openPorts} DESC, a.ip_int`
    } else if (sort === 'priority') {
      orderBy = `CASE COALESCE(a.priority, '') WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
        CASE COALESCE(a.test_status, 'untested')
          WHEN 'untested' THEN 0 WHEN 'testing' THEN 1 WHEN 'tested' THEN 2
          WHEN 'blocked' THEN 3 WHEN 'abandoned' THEN 4 WHEN 'no_surface' THEN 5 ELSE 6 END,
        ${openPorts} DESC, a.ip_int`
    }
    const rows = db.prepare(`SELECT a.*, ${openPorts} AS open_port_count FROM asset a ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset)
    /* One prefetch, assembled row by row: compresses 3N queries into 3 (N defaults to at most 400) */
    const children = this.assetChildren(db, rows.map((r) => r.id))
    return { total, sort, items: rows.map((r) => this.assetRow(db, r, children)) }
  }

  getAsset(id, assetId) {
    const db = this.db(id)
    const a = db.prepare('SELECT * FROM asset WHERE id = ?').get(Number(assetId))
    if (!a) return undefined
    const detail = this.assetRow(db, a)
    detail.observations = db.prepare(`SELECT attr, value, provenance, tool, collected_at FROM observation
      WHERE entity_kind = 'asset' AND entity_id = ? ORDER BY collected_at DESC LIMIT 200`).all(a.id)
    detail.edges = db.prepare(`SELECT src_kind, src_id, dst_kind, dst_id, relation, confidence FROM edge
      WHERE (src_kind = 'asset' AND src_id = ?) OR (dst_kind = 'asset' AND dst_id = ?)`).all(String(a.id), String(a.id))
    return detail
  }

  /** Graph projection: C-block → asset → open ports (plus domain resolution edges). */
  graph(id, f = {}) {
    const db = this.db(id)
    const nodes = []
    const edges = []
    const seen = new Set()
    const push = (node) => { if (!seen.has(node.id)) { seen.add(node.id); nodes.push(node) } }
    const segs = f.cidr
      ? db.prepare('SELECT * FROM segment WHERE cidr = ?').all(f.cidr)
      : db.prepare('SELECT * FROM segment').all()
    for (const s of segs) {
      push({ id: `seg:${s.cidr}`, kind: 'segment', label: s.cidr, meta: { org: s.org, asn: s.asn } })
      for (const a of db.prepare('SELECT * FROM asset WHERE segment_cidr = ? ORDER BY ip_int').all(s.cidr)) {
        const nid = `asset:${a.id}`
        const ports = db.prepare("SELECT COUNT(*) AS n FROM port WHERE asset_id = ? AND state = 'open'").get(a.id).n
        push({ id: nid, kind: 'asset', label: a.ip, meta: { state: a.state, name: a.primary_name, ports, segment: a.segment_cidr } })
        edges.push({ source: `seg:${s.cidr}`, target: nid, relation: 'contains' })
        for (const p of db.prepare('SELECT id, port, proto, provenance FROM port WHERE asset_id = ? AND state = ?').all(a.id, 'open')) {
          const pid = `port:${p.id}`
          push({ id: pid, kind: 'port', label: `${p.port}/${p.proto}`, meta: { provenance: p.provenance, asset: a.ip } })
          edges.push({ source: nid, target: pid, relation: 'exposes' })
        }
        if (a.primary_name) {
          const did = `name:${a.primary_name}`
          push({ id: did, kind: 'domain', label: a.primary_name, meta: {} })
          edges.push({ source: did, target: nid, relation: 'resolves' })
        }
      }
    }
    return { nodes, edges }
  }

  /* ---------- Score targets (exercise score points plus score records) ---------- */

  /** Seed the default score points on first open of an engagement (leaves existing ones alone). */
  /** Operation stages: seed the default five stages on first read (same policy as score points, so older engagements get them automatically). */
  seedStages(id) {
    const db = this.db(id)
    /* Self-healing seeding: whatever is missing gets added (stages an earlier migration deleted by mistake come back automatically) */
    const have = new Set(db.prepare('SELECT code FROM stage').all().map((r) => r.code))
    if (DEFAULT_STAGES.every((st) => have.has(st.code))) return { seeded: 0 }
    let order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS n FROM stage').get().n + 1
    const stmt = db.prepare(`INSERT INTO stage(code, name, subtitle, color, goal, sections, tools, transition, sort_order, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
    let seeded = 0
    for (const st of DEFAULT_STAGES) {
      if (have.has(st.code)) continue
      stmt.run(st.code, st.name, st.subtitle, st.color, st.goal, JSON.stringify(st.sections),
        st.tools, st.transition, order++, nowIso())
      seeded += 1
    }
    return { seeded: seeded }
  }

  listStages(id) {
    const db = this.db(id)
    this.seedStages(id)
    return db.prepare('SELECT * FROM stage ORDER BY sort_order, code').all().map((r, i) => ({
      code: r.code, name: r.name, subtitle: r.subtitle || '', color: r.color || '#64748b',
      goal: r.goal || '', sections: parseJson(r.sections, []), tools: r.tools || '',
      transition: r.transition || '',
      /* The real position in the chain (which stage): the UI circles ①②③ and the report ordering both use it, so do not number separately */
      ordinal: i + 1,
      updated_at: r.updated_at || null,
    }))
  }

  /** Edit a stage (name/goal/tactic group/tools/ATT&CK/transition text). */
  saveStage(id, patch = {}) {
    const db = this.db(id)
    if (!patch.code) throw new RedteamPublicError('stage.code required')
    const cur = db.prepare('SELECT * FROM stage WHERE code = ?').get(String(patch.code))
    db.prepare(`INSERT INTO stage(code, name, subtitle, color, goal, sections, tools, transition, sort_order, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(code) DO UPDATE SET
        name = excluded.name, subtitle = excluded.subtitle, color = excluded.color, goal = excluded.goal,
        sections = excluded.sections, tools = excluded.tools,
        transition = excluded.transition, updated_at = excluded.updated_at`).run(
      String(patch.code),
      patch.name ?? (cur ? cur.name : String(patch.code)),
      patch.subtitle ?? (cur ? cur.subtitle : ''),
      patch.color ?? (cur ? cur.color : '#64748b'),
      patch.goal ?? (cur ? cur.goal : ''),
      patch.sections !== undefined ? JSON.stringify(patch.sections) : (cur ? cur.sections : '[]'),
      patch.tools ?? (cur ? cur.tools : ''),
      patch.transition ?? (cur ? cur.transition : ''),
      patch.sort_order ?? (cur ? cur.sort_order : 0),
      nowIso(),
    )
    return { code: String(patch.code), updated: true }
  }

  seedScorePoints(id) {
    const db = this.db(id)
    const insert = (point, order) => db.prepare(`INSERT INTO score_point
        (code, name, category, points, description, enabled, sort_order, created_at, updated_at,
         src, rule, tier, cap, dedup_scope, legacy, builtin)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      point.code, point.name, point.category, point.points, point.description,
      point.enabled === 0 ? 0 : 1, order, nowIso(), nowIso(),
      point.src ?? null,
      point.rule ?? null, point.tier ?? null, point.cap ?? 0, point.dedup_scope || 'service', point.legacy === 1 ? 1 : 0,
      /* Builtin points: distributed with the rules, value and basis locked, not deletable */
      point.legacy === 1 ? 0 : 1,
    )
    const have = new Set(db.prepare('SELECT code FROM score_point').all().map((r) => String(r.code)))

    /* ── Builtin-point flag backfill plus legacy database cleanup (the old score item set is void) ────────────────────
       Backfill: the builtin column of an old database starts out all zeros, so builtin points are flagged back by code list.
       Cleanup basis: **only clear"an old code from the built-in list"**  -  that is, the default points shipped with older versions
       (web-account-* / webshell / rce / server-shell / db-access / sensitive-data /
       boundary / internal-pivot / core-system and so on) together with their historical hits.

       ⚠️ Judge"whether it is built in"**you must use the builtin column**, not"whether it is in the current default list":
       a user-defined score point would be taken for legacy residue and silently deleted along with its hits on the next score panel read,
       while saveScorePoint still returned ok and the UI still popped “saved”.

       ⚠️ Irreversible: before cleaning up, **export the deleted scoring items and hits to <target>/runs/legacy-score-<time>.json**
       archive once (the report and audit can still look it up), and only then delete. */
    const builtinCodes = DEFAULT_SCORE_POINTS.map((x) => x.code)
    const keep = new Set(builtinCodes)
    const ph = builtinCodes.map(() => '?').join(',')
    db.prepare('UPDATE score_point SET builtin = 1 WHERE code IN (' + ph + ')').run(...builtinCodes)
    let purgedPoints = 0
    let purgedHits = 0
    let archiveFailed = false
    let archiveFile = null
    const legacyPoints = () => db.prepare('SELECT id, code, name, category, points, legacy, builtin FROM score_point').all()
      .filter((r) => !keep.has(String(r.code)) && (Number(r.legacy) === 1 || Number(r.builtin) === 1))
    /* The common read path must not acquire a write lock merely to discover there is nothing to purge. */
    if (legacyPoints().length > 0) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const outcome = { points: 0, hits: 0, failed: false, file: null }
        const doomed = legacyPoints()
        if (doomed.length > 0) {
          const ids = doomed.map((r) => r.id)
          const ph = ids.map(() => '?').join(',')
          const hits = db.prepare(`SELECT * FROM score_hit WHERE point_id IN (${ph})`).all(...ids)
          if (hits.length > 0) {
            try {
              /* Archives: under runs/ in the engagement directory, alongside the other evidence */
              const payload = JSON.stringify({
                archived_at: nowIso(),
                reason: 'restructured around the “Break-In Intrusion Scoring Rules (merged edition)”: the old score items are voided wholesale',
                points: doomed, hits,
              }, null, 2)
              outcome.file = writeLegacyScoreArchive(this.dirOf(id), join(this.dirOf(id), 'runs'), payload)
            } catch {
              outcome.failed = true
            }
          }
          /* Missing evidence rows need no archive. With scored evidence, both tables survive unless the archive is safely closed. */
          if (hits.length === 0 || outcome.file !== null) {
            db.prepare(`DELETE FROM score_hit WHERE point_id IN (${ph})`).run(...ids)
            db.prepare(`DELETE FROM score_point WHERE id IN (${ph})`).run(...ids)
            outcome.points = doomed.length
            outcome.hits = hits.length
          }
        }
        db.exec('COMMIT')
        purgedPoints = outcome.points
        purgedHits = outcome.hits
        archiveFailed = outcome.failed
        archiveFile = outcome.file === null ? null : 'runs/' + outcome.file
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* preserve the original SQLite failure */ }
        throw error
      }
    }

    /* **Rule metadata sync** for builtin score points: when the rules document changes (class grouping, caps, scoring basis, tier notes,
       rule body); this has to sync them onto the rows that already exist.
       Why this is mandatory: previously, matching only on code"add whichever one is missing", so entries whose category was changed in an older database
       still holds the old value  -  the panel groups by category, so one class ends up split into two groups
       (such as NETINFRA and"network infrastructure"one set each), so it looks like two extra categories.

       ⚠️ Score/cap/basis are **locked by the rules** (builtin=1) and users cannot change them: this is not only"intentional override",
       is **mandatory**  -  a rule cap accumulates across every point in the rule, and if a single score value could be edited,
       if the user changes 50 to 500, a single hit eats the whole rule cap.
       so the name/category/description of the built-in points and the whole rule/tier/cap/dedup_scope/points set
       are all synchronized here; **enabled/disabled stays under user control and is never overridden here**.
       the UI greys out the score input of builtin points based on this (returning overridden:false so the interface can explain why).

       to customize a score value, **add a new score point** (builtin=0)  -  that one is never overwritten here,
       and never gets removed by the legacy cleanup above. */
    let synced = 0
    if (have.size > 0) {
      const upd = db.prepare(`UPDATE score_point SET name = ?, category = ?, points = ?, description = ?,
          src = ?, rule = ?, tier = ?, cap = ?, dedup_scope = ?, builtin = 1, updated_at = ?
        WHERE code = ? AND legacy = 0`)
      for (const point of DEFAULT_SCORE_POINTS) {
        if (!have.has(point.code)) continue
        const r = upd.run(point.name, point.category, point.points, point.description,
          point.src ?? null,
          point.rule ?? null, point.tier ?? null, point.cap ?? 0, point.dedup_scope || 'service',
          nowIso(), point.code)
        if (r.changes > 0) synced += 1
      }
    }

    /* Fill in whatever is missing: new rules and accidentally deleted default points both self-heal through this */
    const missing = DEFAULT_SCORE_POINTS.filter((p) => !have.has(p.code))
    if (missing.length > 0) {
      let order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM score_point').get().n
      for (const point of missing) insert(point, order++)
    }
    if (missing.length === 0 && purgedPoints === 0 && synced === 0 && !archiveFailed) return { seeded: 0 }
    return {
      seeded: missing.length,
      /* Old score points removed this run and their hit counts (the panel and tools report to the user from this"the legacy basis is deprecated") */
      purgedLegacyPoints: purgedPoints,
      purgedLegacyHits: purgedHits,
      purged: purgedPoints > 0,
      ...(archiveFile === null ? {} : { archiveFile }),
      ...(archiveFailed ? { archiveFailed: true } : {}),
    }
  }

  listScorePoints(id, f = {}) {
    const db = this.db(id)
    const seedResult = this.seedScorePoints(id)
    /* Run the seed every time: it is idempotent and serves three purposes at once  - 
       ① first seeding of an empty database; ② self-healing backfill of new rules or points that were deleted by mistake; ③ legacy databases flagging old default points as legacy (the v0.11.0 migration).
       ⚠️ Previously only"not a single score point"only then is it called, so an older database (which already holds old points) is never migrated. */
    this.seedScorePoints(id)
    /* Displayed **from lowest score to highest** (ties keep definition order)  -  it is easier for a user to judge what to attack first by score */
    const rows = db.prepare('SELECT * FROM score_point ORDER BY COALESCE(points, 0) ASC, sort_order ASC, id ASC').all()
    const hits = db.prepare('SELECT * FROM score_hit ORDER BY recorded_at DESC, id DESC').all()
    /* Asset IP: alerts and hit records must show at a glance which service it was (asset_ip:port) */
    const assetIp = new Map(db.prepare('SELECT id, ip FROM asset').all().map((a) => [a.id, a.ip]))
    const codeOf = new Map(rows.map((r) => [r.id, r.code]))
    /* The default score comes from the score point; when the hit carries its own points, the hit wins (multi-tier scoring of the merged edition) */
    const pointsOf = new Map(rows.map((r) => [r.id, Number(r.points) || 0]))
    /* Effective points for a matched row: tier points × multiplier (see scoreMultiplierOf / hitPointsOf for the multiplier) */
    const effPointsOf = (h) => hitPointsOf(
      { points: h.points, multiplier: h.multiplier, code: codeOf.get(h.point_id) },
      new Map([[String(codeOf.get(h.point_id)), { points: pointsOf.get(h.point_id) || 0 }]]),
    )
    const byPoint = new Map()
    for (const h of hits) {
      if (!byPoint.has(h.point_id)) byPoint.set(h.point_id, [])
      byPoint.get(h.point_id).push(h)
    }
    /* Scoring basis and rule caps (data-driven, see applyScoreCaps):
       · dedup_scope decides"same target / same system / same service counts only the highest entry"or accumulated per host and card;
       · rule + cap determine the cumulative cap for that rule.
       self-created accounts neither compete nor take a slot (they never scored anyway). */
    /* Metadata and evaluation both go through the shared implementation (evaluateScoreBoard), so panel / report / attack chain
       writing each separately guarantees diverging bases and totals that do not add up. */
    const pointsMeta = new Map(rows.map((r) => [String(r.code), {
      rule: r.rule === null || r.rule === undefined ? null : Number(r.rule),
      cap: Number(r.cap) || 0,
      dedup_scope: r.dedup_scope || 'service',
      points: Number(r.points) || 0,
      enabled: r.enabled === null || r.enabled === undefined ? 1 : Number(r.enabled),
      builtin: Number(r.builtin) === 1,
      src: r.src === null || r.src === undefined ? null : Number(r.src),
    }]))
    const nameOf = loadAssetNames(db)
    const cappedAll = evaluateScoreBoard(db, hits.map((h) => Object.assign({}, h, {
      code: codeOf.get(h.point_id), points: effPointsOf(h),
    })), { meta: pointsMeta, names: nameOf })
    const cappedById = new Map(cappedAll.items.map((h) => [h.id, h]))
    const enabled = rows.filter((r) => r.enabled === 1)
    const enabledIds = new Set(enabled.map((r) => r.id))
    /* Whether this score point takes part"on the same basis counts only the highest entry"deduplication (for UI display"already at cap"hint) */
    const isCappedPoint = (pid) => {
      const meta = pointsMeta.get(codeOf.get(pid))
      return meta !== undefined && meta.dedup_scope !== 'none' && meta.dedup_scope !== null
    }
    const items = rows
      .filter((r) => f.enabledOnly !== true || r.enabled === 1)
      .map((r) => {
        const list = (byPoint.get(r.id) || []).map((h) => {
          const flag = cappedById.get(h.id)
          const capped = flag !== undefined && flag.capped === true
          const hit = {
            id: h.id, asset_id: h.asset_id, vuln_id: h.vuln_id, step_id: h.step_id,
            target: h.target, evidence: h.evidence, note: h.note,
            points: effPointsOf(h), points_overridden: h.points !== null && h.points !== undefined,
            port: normalizePort(h.port) ?? parseTargetPort(h.target),
            self_created: Number(h.self_created) === 1,
            capped: capped,
            capped_by_id: capped ? flag.capped_by_id : null,
            capped_reason: capped ? scoreCapReasonText(Object.assign({}, h, {
              code: r.code, asset_ip: assetIp.get(h.asset_id),
              rule: flag.rule ?? null, rule_cap: flag.rule_cap || 0, capped_reason_kind: flag.capped_reason_kind,
            }), flag.capped_by_points) : null,
            capped_reason_kind: capped ? flag.capped_reason_kind : null,
            recorded_by: h.recorded_by, recorded_at: h.recorded_at,
          }
          hit.service = serviceLabel(Object.assign({}, hit, { asset_ip: assetIp.get(h.asset_id) }))
          if (capped) hit.capped_by = flag.capped_by_evidence ?? null
          return hit
        })
        /* Score points without a cap: hit count × value, accumulating.
           Self-created accounts (self_created) do not score; account and database classes cap per service, counting only the highest entry. */
        const valid = list.filter((h) => h.self_created !== true)
        const countedList = valid.filter((h) => h.capped !== true)
        const counted = countedList.length
        const cappedList = valid.filter((h) => h.capped === true)
        const meta = pointsMeta.get(r.code) || { rule: null, cap: 0, dedup_scope: 'service' }
        const capUsed = meta.rule === null ? null : cappedAll.caps.get('rule:' + meta.rule)
        const scopeLabel = { service: 'the same service counts only the highest entry', system: 'the same system counts its highest privilege only once', target: 'the whole target counts only once', none: 'accumulated per host / card / node count' }[meta.dedup_scope] || ''
        return {
          id: r.id, code: r.code, name: r.name, category: r.category, points: r.points,
          rule: meta.rule, tier: r.tier || null, cap: meta.cap || 0, dedup_scope: meta.dedup_scope,
          /* src = original index in the merged edition (for reconciliation); builtin = point shipped with the rules (score locked, not deletable).
             the UI greys out the value input of builtin points on this basis and states why. */
          src: r.src === null || r.src === undefined ? null : Number(r.src),
          builtin: Number(r.builtin) === 1,
          legacy: Number(r.legacy) === 1,
          counted: counted,
          /* By"the actual points counted toward hits"accumulate  -  after the merge one code holds several tiers, so the default score can no longer be multiplied by the count */
          earned: countedList.reduce((n, h) => n + (Number(h.points) || 0), 0),
          self_created: list.length - valid.length,
          capped: cappedList.length,
          capped_hits: cappedList,
          /* Rule cap usage (shared by score points of the same rule; the UI groups by rule"used / cap") */
          cap_used: capUsed ? capUsed.used : null,
          cap_capped: capUsed ? capUsed.capped : 0,
          scope_label: scopeLabel,
          service_summary: (meta.dedup_scope !== 'none' && cappedList.length > 0)
            ? 'scoring basis “' + scopeLabel + ': already reached ' + counted + ' One, and another. ' + cappedList.length + ' It’s a double hit.'
            : null,
          description: r.description || '', enabled: r.enabled === 1, sort_order: r.sort_order,
          hits: list,
        }
      })

    /* ── Evidence screenshots: at most 3 representative images per score point ─────────────────────────────
       pasting an image per entry for a batch score point (60 terminals at once for terminal access) carries no information and blows the page apart,
       so by"score point"get the representative image; for per-item detail the hit row carries that item’s image count.
       See #representativeShots for image selection priority (hit-level > target-level > item-level, on-site screenshot > generated evidence card). */
    const shotPicks = this.#representativeShots(id, items.map((it) => ({
      point_id: it.id, point_code: it.code, hit_ids: (it.hits || []).map((h) => h.id),
    })), 3)
    const shotCountByPoint = new Map()
    const shotCountByHit = new Map()
    try {
      for (const row of db.prepare('SELECT point_id, hit_id, COUNT(*) AS n FROM shot GROUP BY point_id, hit_id').all()) {
        if (row.point_id !== null && row.point_id !== undefined) {
          shotCountByPoint.set(Number(row.point_id), (shotCountByPoint.get(Number(row.point_id)) || 0) + Number(row.n))
        }
        if (row.hit_id !== null && row.hit_id !== undefined) shotCountByHit.set(Number(row.hit_id), Number(row.n))
      }
    } catch { /* ignore when an older database has no shot table yet */ }
    const shotBrief = (x) => ({
      id: Number(x.id), url: this.shotUrlOf(id, x), label: x.label || '', note: x.note || '',
      kind: x.kind || 'screenshot', mime: x.mime || 'image/png', bytes: Number(x.bytes) || 0,
      target: x.target || '', captured_at: x.captured_at || '', source_ref: x.source_ref || '',
    })
    for (const it of items) {
      const picked = shotPicks.get(Number(it.id)) || []
      it.shots = picked.map(shotBrief)
      it.shot_total = shotCountByPoint.get(Number(it.id)) || 0
      it.shot_shown = picked.length
      for (const h of (it.hits || [])) h.shot_count = shotCountByHit.get(Number(h.id)) || 0
    }

    /* Order: **scored ones first** (results at a glance), unscored after them;
       Both groups are ordered by score ascending (ties by definition order, so the result is stable and predictable). */
    const achievedRank = (it) => (it.hits.length > 0 ? 0 : 1)
    const sortedItems = items.slice().sort((a, b) => {
      const ra = achievedRank(a); const rb = achievedRank(b)
      if (ra !== rb) return ra - rb
      const pa = Number(a.points) || 0; const pb = Number(b.points) || 0
      if (pa !== pb) return pa - pb
      return (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)
    })

    /* ── Grouped by the 8 classes of the merged edition (general system control / web applications / centralized auth / big data /
       network infrastructure / file storage / model-related / boundary breakthrough) ────────────────────
       the panel and the report both group this way: users see exactly the structure of the rules document.
       entries within a group ascend by score (items are already sorted) and group order is the SCORE_GROUPS definition order. */
    const groupOrder = new Map(SCORE_GROUPS.map((g, i) => [g.code, i]))
    const groupName = new Map(SCORE_GROUPS.map((g) => [g.code, g.name]))
    const ruleGroups = []
    const gmap = new Map()
    for (const it of sortedItems) {
      if (it.legacy) continue
      const code = it.category || 'OTHER'
      if (!gmap.has(code)) {
        const g = {
          key: code, code,
          name: groupName.get(code) || code,
          /* Sum of the caps of every entry in this class (informational only  -  caps are independent and do not accumulate across entries, see G3) */
          capSum: 0, points: 0, counted: 0, capped: 0, tiers: [],
          order: groupOrder.has(code) ? groupOrder.get(code) : 99,
        }
        gmap.set(code, g); ruleGroups.push(g)
      }
      const g = gmap.get(code)
      g.capSum += Number(it.cap) || 0
      g.points += it.earned
      g.counted += it.counted
      g.capped += it.capped
      g.tiers.push(it)
    }
    ruleGroups.sort((a, b) => a.order - b.order)
    /* One more fallback inside the group (in case a caller reordered things): already-scored entries first, then ascending score */
    for (const g of ruleGroups) {
      g.tiers.sort((a, b) => {
        const ra = achievedRank(a); const rb = achievedRank(b)
        if (ra !== rb) return ra - rb
        return (Number(a.points) || 0) - (Number(b.points) || 0)
      })
    }
    const legacyItems = items.filter((it) => it.legacy)
    const legacyHits = legacyItems.reduce((n, p) => n + p.hits.length, 0)
    const enabledItems = items.filter((p) => p.enabled)
    const cappedItems = cappedAll.items.filter((h) => h.capped === true && (codeOf.get(h.point_id) !== undefined) && enabledIds.has(h.point_id))
    const latestCapped = cappedItems.length === 0 ? null : cappedItems.slice().sort((a, b) => {
      const sa = String(a.recorded_at || '') + '#' + String(a.id).padStart(8, '0')
      const sb = String(b.recorded_at || '') + '#' + String(b.id).padStart(8, '0')
      return sb.localeCompare(sa)
    })[0]
    return {
      items: sortedItems,
      ruleGroups,
      summary: {
        ...(seedResult.archiveFailed ? { legacyArchiveFailed: true } : {}),
        /* No cap: score = hit count × value, simply accumulate */
        achievedPoints: enabledItems.reduce((n, p) => n + p.earned, 0),
        /* Number of score points (the UI displays this instead of saying"N items taken") */
        pointCount: enabledItems.length,
        hitPointCount: enabledItems.filter((p) => p.counted > 0).length,
        hitCount: items.reduce((n, p) => n + p.hits.length, 0),
        countedHits: enabledItems.reduce((n, p) => n + p.counted, 0),
        /* Hits dropped for being self-registered/self-created (flagged separately in the UI, to avoid"recorded but scored nothing"confusion) */
        selfCreatedHits: items.reduce((n, p) => n + p.self_created, 0),
        /* Because"deduplicate on the scoring basis""the rule has reached its cap"that score nothing (flagged separately in the UI, to avoid"recorded but scored nothing"confusion) */
        serviceCappedHits: cappedItems.length,
        cappedByDedup: cappedItems.filter((h) => h.capped_reason_kind === 'dedup').length,
        cappedByRuleLimit: cappedItems.filter((h) => h.capped_reason_kind === 'cap').length,
        /* legacy (old-basis) score points and hits: collapsed in the UI and never merged into the new-basis total */
        legacyPointCount: legacyItems.length,
        legacyHitCount: legacyHits,
        latestCapped: latestCapped === null ? null : {
          hit_id: latestCapped.id,
          point_id: latestCapped.point_id,
          code: latestCapped.code,
          service: serviceLabel(Object.assign({}, latestCapped, { asset_ip: assetIp.get(latestCapped.asset_id) })),
          evidence: latestCapped.evidence,
          points: latestCapped.points,
          recorded_at: latestCapped.recorded_at,
          reason: serviceCapReason(Object.assign({}, latestCapped, { asset_ip: assetIp.get(latestCapped.asset_id) }), latestCapped.capped_by_points),
        },
      },
    }
  }

  /** Create or update a score point (with an id it updates, without one it creates). The number of score categories is **not capped**; only the score value is recorded. */
  /**
   * save the score point.
   *
   * The two paths differ a lot; the return structure uses `builtin` / `overridden` / `locked_fields` state clearly: 
   *   · **builtin points** (builtin=1, shipped with the Breakthrough and Intrusion Scoring Rules): score/cap/scoring basis/name
   *     locked by the rules; only enabled/disabled can change. **Score values are not editable** and that is not just a matter of discipline  - 
   *     A rule cap accumulates across every point in the group, so changing one score value lets a single hit consume the whole group cap.
   *     still returns here `ok`(the enabled state really was persisted), but using `overridden:false` explicitly tell
   *     the caller"the points you submitted were not accepted", and the UI surfaces the reason instead of pretending the save succeeded.
   *   · **user-defined points** (builtin=0): every field is editable and the seeding logic never clears them.
   */
  saveScorePoint(id, point = {}) {
    const db = this.db(id)
    const enabled = point.enabled === false ? 0 : 1
    /* The required check on name must sit **after the builtin-point branch**: builtin points accept only enabled / sort_order,
       a caller (a UI toggle, a tool that only flips the enabled state) should never be forced to send the name back.
       putting it first would make"you only want to disable one built-in score point"report name required directly. */
    const name = String(point.name || '').trim()
    /* The max_hits column is kept only for compatibility with old database structures; scoring no longer uses it (always written as 1) */
    if (point.id !== undefined && point.id !== null && Number(point.id) > 0) {
      const pid = Number(point.id)
      const row = db.prepare('SELECT id, code, name, points, cap, rule, tier, dedup_scope, builtin, legacy FROM score_point WHERE id = ?').get(pid)
      if (row === undefined) throw new RedteamPublicError('score point not found: id=' + pid)
      if (Number(row.builtin) === 1 || Number(row.legacy) === 1) {
        /* Built-in points: only enabled / sort_order are stored; the remaining fields are synced from the rules by seedScorePoints */
        db.prepare('UPDATE score_point SET enabled = ?, sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?')
          .run(enabled, point.sort_order ?? null, nowIso(), pid)
        const after = db.prepare('SELECT * FROM score_point WHERE id = ?').get(pid)
        return {
          id: pid, updated: true, builtin: true,
          points: after.points, cap: after.cap, rule: after.rule,
          overridden: Number(point.points) === Number(after.points),
          locked_fields: ['name', 'category', 'points', 'cap', 'rule', 'tier', 'dedup_scope', 'description'],
          note: 'This is a builtin score point shipped with the Breakthrough and Intrusion Scoring Rules: its score, cap, scoring basis, name and clause text'
            + 'are locked by the rules (a rule cap accumulates across every point in the group, so editing one score value lets a single hit consume the whole group cap).'
            + 'your enabled/disabled change has been saved. To customize a score value, **add a new score point**.',
        }
      }
      if (name === '') throw new RedteamPublicError('score point name required')
      const points = Number.isFinite(Number(point.points)) ? Number(point.points) : 0
      db.prepare(`UPDATE score_point SET name = ?, category = ?, points = ?, description = ?, enabled = ?,
          sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?`)
        .run(name, point.category ?? null, points, point.description ?? null, enabled,
          point.sort_order ?? null, nowIso(), pid)
      return { id: pid, updated: true, builtin: false, overridden: true, points, note: 'saved (custom score point)' }
    }
    if (name === '') throw new RedteamPublicError('score point name required')
    const points = Number.isFinite(Number(point.points)) ? Number(point.points) : 0
    const next = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM score_point').get().n
    /* A custom point may carry the same code as a builtin point (the panel derives codes from the name by default): code has a UNIQUE constraint,
       if it clashes, pick another, to avoid"the insert failed but the UI shows no reason". */
    let code = point.code === undefined || point.code === null || String(point.code).trim() === ''
      ? null
      : String(point.code).trim()
    if (code !== null && db.prepare('SELECT id FROM score_point WHERE code = ?').get(code) !== undefined) {
      code = code + '-custom-' + Date.now().toString(36)
    }
    const r = db.prepare(`INSERT INTO score_point(code, name, category, points, description, enabled, sort_order, created_at, updated_at, builtin)
      VALUES(?,?,?,?,?,?,?,?,?,0)`).run(
      code, name, point.category ?? null, points, point.description ?? null, enabled,
      next, nowIso(), nowIso(),
    )
    return {
      id: Number(r.lastInsertRowid), code, updated: false, builtin: false, overridden: true,
      points, note: 'added a custom score point (not locked by rule values, and never removed by legacy cleanup)',
    }
  }

  /** Delete a score point. Builtin points are not deletable (the panel would lose a rule and the next seeding would bring it back). */
  deleteScorePoint(id, pointId) {
    const db = this.db(id)
    const pid = Number(pointId)
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = db.prepare('SELECT id, code, name, builtin FROM score_point WHERE id = ?').get(pid)
      if (row === undefined) throw new RedteamPublicError('score point not found: id=' + pid)
      if (Number(row.builtin) === 1) {
        throw new RedteamPublicError('built-in score points cannot be deleted: “' + (row.name || row.code) + '” comes from the “Break-In Intrusion Scoring Rules (merged edition)”,'
          + 'Deleting it leaves the panel missing a rule and the report missing a class of results (and it is restored automatically on the next start).'
          + 'to keep it out of scoring, use “disable” instead.')
      }
      const removedHits = db.prepare('DELETE FROM score_hit WHERE point_id = ?').run(pid)
      db.prepare('DELETE FROM score_point WHERE id = ?').run(pid)
      db.exec('COMMIT')
      return { deleted: pid, deletedHits: Number(removedHits.changes) }
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* preserve the original delete failure */ }
      throw error
    }
  }

  /**
   * Which port this score lands on (the granularity of service-level caps).
   *   ① explicit `port`(tool arguments);
   *   ② `target` port inside it (http://h:8080/x → 8080, 10.0.0.5:6379 → 6379);
   *   ③ when the asset has only one port registered, use that one (never guess 80/443, which would merge distinct services into one).
   */
  #servicePortOf(db, hit = {}) {
    const explicit = normalizePort(hit.port)
    if (explicit !== null) return explicit
    const fromTarget = parseTargetPort(hit.target)
    if (fromTarget !== null) return fromTarget
    const assetId = hit.asset_id === null || hit.asset_id === undefined || hit.asset_id === '' ? null : Number(hit.asset_id)
    if (assetId === null) return null
    try {
      const ports = db.prepare('SELECT port FROM port WHERE asset_id = ? ORDER BY port').all(assetId)
      if (ports.length === 1) return normalizePort(ports[0].port)
    } catch { /* ignore */ }
    return null
  }

  /** Record one score (a score point taken on a target). */
  addScoreHit(id, hit = {}) {
    const db = this.db(id)
    /* Score points may not be seeded yet (scoring right after creating an engagement): run an idempotent seed first,
       otherwise it will be"score point not found"error, when the real cause is that the default score points have not been written yet. */
    this.seedScorePoints(id)
    let pointId = hit.point_id !== undefined && hit.point_id !== null ? Number(hit.point_id) : null
    /* Look up a score point by code (the most common path). Old codes were retired together with the old score items (v0.11.1):
       this **never silently re-dispatches**  -  the re-dispatch target itself may no longer exist, and swallowing it silently would leave the user
       "recorded but scored nothing"and no way to tell why. When nothing is found it falls through to the point not found error below,
       and name redteam_score_list in the error so the caller can fetch the new code. */
    if (pointId === null && hit.code) {
      const row = db.prepare('SELECT id FROM score_point WHERE code = ?').get(String(hit.code))
      if (row !== undefined) pointId = row.id
    }
    if (pointId === null && hit.point_name) {
      const row = db.prepare('SELECT id FROM score_point WHERE name = ?').get(String(hit.point_name))
      if (row !== undefined) pointId = row.id
    }
    if (pointId === null) {
      throw new RedteamPublicError('score point not found: the scoring rules were rebuilt into 25 items under the Breakthrough and Intrusion Scoring Rules (merged edition),'
        + 'Old codes (web-account-*, webshell, rce, server-shell, db-access, sensitive-data, boundary, internal-pivot, core-system and so on) are void.'
        + 'first read the actual codes with redteam_score_list, or specify point_id / point_name.')
    }
    const evidence = String(hit.evidence || '').trim()
    if (evidence === '') throw new RedteamPublicError('score hit evidence required: a scored hit must state its evidence (credentials/output/data volume/path)')
    /* Self-registered/self-created accounts: recording them is allowed (as a process trace), but they score nothing */
    const selfCreated = hit.self_created === true || hit.self_created === 1 || hit.self_created === '1' ? 1 : 0
    const port = this.#servicePortOf(db, hit)
    /* Effective score of this hit: the caller may set it explicitly (one merged entry holds several tiers, e.g."admin 50").
       Unspecified stores NULL  -  scoring then falls back to the score point default points.

       ⚠️ Boundary validation is mandatory: `points` is "the points of some tier", not points added by free-form entry.
       when there is no validation `points=999999999` gets written as-is and inflates the total into 9 digits,
       `points=-500` pulls the total down  -  either one makes the numbers in the delivery report meaningless.
       the cap is the larger of “that rule’s cap” and “100 times the default value”:
       the former ensures a single hit can never break a whole rule’s ceiling on its own,
       the latter leaves reasonable tier room for entries with a tiny default score (e.g. terminals at 5 points per host). */
    const pointMeta = db.prepare('SELECT points, cap FROM score_point WHERE id = ?').get(pointId) || {}
    const pointsMax = Math.max(Number(pointMeta.cap) || 0, (Number(pointMeta.points) || 0) * 100, 1000)
    let hitPoints = null
    if (hit.points !== undefined && hit.points !== null && hit.points !== '') {
      const n = Number(hit.points)
      if (!Number.isFinite(n)) {
        throw new RedteamPublicError('score hit points invalid: points must be limited (received) ' + JSON.stringify(hit.points) + ')')
      }
      if (n <= 0) {
        throw new RedteamPublicError('score hit points invalid: points must be greater than 0 (received) ' + n + ').'
          + 'fill the value from the tier in the “Break-In Intrusion Scoring Rules”; never use it to tune scores.')
      }
      if (n > pointsMax) {
        throw new RedteamPublicError('score hit points invalid: points=' + n + ' Over the reasonable limit of the score point ' + pointsMax
          + '(= max) ' + (Number(pointMeta.cap) || 0) + 'Default value ' + (Number(pointMeta.points) || 0)
          + ' (x 100) Please fill in by the rule slot or fix the fractional setting of the score point.')
      }
      hitPoints = n
    }
    /* G5 / G6 multipliers: large data volume doubles, IPv6 ×3. Applied to the access score and bounded by the cap like everything else. */
    const mult = scoreMultiplierOf(hit)
    const r = db.prepare(`INSERT INTO score_hit(point_id, asset_id, vuln_id, step_id, target, evidence, note, self_created, port, recorded_by, recorded_at, points, multiplier)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      pointId, hit.asset_id ?? null, hit.vuln_id ?? null, hit.step_id ?? null,
      hit.target ?? null, evidence, hit.note ?? null, selfCreated, port,
      hit.recorded_by ?? null, nowIso(), hitPoints, mult.multiplier,
    )
    const hitId = Number(r.lastInsertRowid)
    const point = db.prepare('SELECT name, points, code FROM score_point WHERE id = ?').get(pointId)
    const board = this.listScorePoints(id)
    const summary = board.summary
    const allHits = board.items.flatMap((p) => p.hits)
    const row = allHits.find((h) => h.id === hitId)
    /* Per-service cap: on one asset and port only the highest-scoring entry counts (account / database access) */
    const cappedByService = selfCreated === 0 && row !== undefined && row.capped === true
    const capService = row === undefined ? null : row.service
    const capBy = row === undefined ? null : (row.capped_by || null)
    const capByPoints = row === undefined || row.capped_by_id === null || row.capped_by_id === undefined
      ? null
      : (allHits.find((h) => h.id === row.capped_by_id) || {}).points
    /* Conversely: whether this entry displaced a previously scored hit on the same service (which is why the total does not increase).
       go by “who is still capped after this insert”, avoiding"was already displaced once by another duplicate hit"interference. */
    const demoted = selfCreated === 0 && row !== undefined && row.capped !== true
      ? allHits.filter((h) => h.capped_by_id === hitId && Number(h.id) < hitId)
      : []
    const warnings = []
    if (selfCreated === 1) {
      warnings.push('Recorded, but** self-registered/self-created account numbers are not counted** (drill scores are for ”getting someone’s existing account number/authority”. This is a process that leaves no upper limit and no reporting.')
    }
    /* G5 “double score for systems holding large data” needs evidence of scale: the threshold is **100 million records / 10TB**.
       when it cannot be judged, **warn without blocking**  -  data volume often sits in the report body rather than in evidence,
       Hard-blocking would keep real results out; but you must flag the gap, otherwise the doubling does not hold up. */
    if (mult.multiplier > 1 && mult.reasons.some((x) => x.indexOf('G5') === 0)) {
      const rows = parseRowCount(evidence)
      if (rows === null) {
        warnings.push('Note: this entry scored under G5 (data volume doubles) but the evidence **shows no data volume**.'
          + 'state the actual scale in evidence (e.g. “exported 130 million user records” or “12TB of training data”), otherwise this doubling won’t hold up.')
      } else if (rows < SENSITIVE_DATA_MIN_ROWS) {
        warnings.push('Note: this one is doubled under G5, but the volume in evidence is **' + formatRows(rows) + ' Article/line**,'
          + 'far below the “large data system” threshold (documented as over 100 million records or 10TB). Verify the data scale; when it really is over 100 million records'
          + 'write it more explicitly into evidence (e.g. “132 million records”).')
      }
    }
    if (cappedByService) {
      const assetIp = row.asset_id === null || row.asset_id === undefined
        ? undefined
        : (db.prepare('SELECT ip FROM asset WHERE id = ?').get(Number(row.asset_id)) || {}).ip
      warnings.push(serviceCapReason(Object.assign({}, row, { code: point ? point.code : '', asset_ip: assetIp }), capByPoints))
      if (capBy) warnings.push('what scores is another entry on the same service: ' + String(capBy).slice(0, 120))
    } else if (demoted.length > 0) {
      warnings.push('Note: This one has a lower value in service. ' + demoted.length + ' This score does not increase the total score (which was converted to non-scoring) as the old one was lost -** the same asset was counted only once at the same port**.')
    }
    return {
      id: hitId, point_id: pointId,
      point: point ? point.name : null,
      /* The per-hit tier value and the value finally counted are returned separately: the multiplier lets us explain"how 50 points become 150 points" */
      base_points: hitPoints === null ? (point ? point.points : 0) : hitPoints,
      multiplier: mult.multiplier,
      multiplier_reasons: mult.reasons.length > 0 ? mult.reasons : undefined,
      points: Math.round((hitPoints === null ? (point ? point.points : 0) : hitPoints) * mult.multiplier),
      port: port,
      service: capService,
      /* G5 scale-check result (null for entries not scored under G5): lets the UI and the model see at a glance"whether the doubling is justified" */
      volume: mult.reasons.some((x) => x.indexOf('G5') === 0)
        ? (() => {
            const rows = parseRowCount(evidence)
            return { rows: rows, min_rows: SENSITIVE_DATA_MIN_ROWS, meets_threshold: rows === null ? null : rows >= SENSITIVE_DATA_MIN_ROWS }
          })()
        : null,
      self_created: selfCreated === 1,
      counted: selfCreated === 0 && !cappedByService,
      capped_by_service: cappedByService,
      capped_by: capBy,
      demoted_hits: demoted.map((h) => ({ id: h.id, evidence: h.evidence, points: h.points })),
      warning: warnings.length === 0 ? undefined : warnings.join('\n'),
      summary,
    }
  }

  /** Asset exploitability assessment: which results are expected and how high the priority is. */
  assessAsset(id, a = {}) {
    const db = this.db(id)
    let row
    if (a.asset_id !== undefined && a.asset_id !== null) row = db.prepare('SELECT * FROM asset WHERE id = ?').get(Number(a.asset_id))
    else if (a.ip) row = db.prepare('SELECT * FROM asset WHERE ip = ?').get(String(a.ip))
    if (row === undefined) throw new RedteamPublicError('asset not found (pass asset_id or ip)')
    const priority = ['high', 'medium', 'low'].includes(a.priority) ? a.priority : (row.priority || 'medium')
    const stamp = nowIso()
    db.prepare('UPDATE asset SET priority = ?, potential = ?, assess_reason = ?, assessed_at = ?, assessed_by = ? WHERE id = ?')
      .run(priority, a.potential ?? (row.potential || ''), a.reason ?? (row.assess_reason || ''), stamp, a.assessed_by ?? null, row.id)
    this.#observe(db, 'asset', row.id, 'assess', priority + ' ' + (a.potential || ''), 'active', a.assessed_by ?? null, null)
    return { asset_id: row.id, ip: row.ip, priority, potential: a.potential ?? (row.potential || ''), assessed_at: stamp }
  }

  /* ---------- Asset test status (which tests were run / what attack surface remains) ---------- */

  /**
   * Record the testing status of an asset.
   * @param id - engagement id.
   * @param t - `{ asset_id?, ip?, status?, test?, surface?, blocked?, updated_by? }`
   *   · test **appends** to the test records (with a timestamp);
   *   · surface covers the “remaining testable attack surface”;
   *   · blocked=true increments the block counter by 1.
   */
  updateAssetTest(id, t = {}) {
    const db = this.db(id)
    let row
    if (t.asset_id !== undefined && t.asset_id !== null) {
      row = db.prepare('SELECT * FROM asset WHERE id = ?').get(Number(t.asset_id))
    } else if (t.ip) {
      row = db.prepare('SELECT * FROM asset WHERE ip = ?').get(String(t.ip))
    }
    if (row === undefined) throw new RedteamPublicError('asset not found (pass asset_id or ip)')
    const status = ['untested', 'testing', 'tested', 'blocked', 'abandoned', 'no_surface'].includes(t.status)
      ? t.status
      : (row.test_status || 'untested')
    const stamp = nowIso()
    /* The prompts historically called this record notes and models often copy that parameter name; both spellings are accepted,
       all land in test_notes (append-only), to avoid"recorded one line of conclusion"in fact nothing was written at all. */
    const testText = [t.test, t.notes]
      .filter((x) => typeof x === 'string' && x.trim() !== '')
      .map((x) => x.trim())
      .join(';')
    let notes = row.test_notes || ''
    if (testText !== '') {
      notes = (notes === '' ? '' : notes.replace(/\n+$/, '') + '\n') + '[' + stamp + '] ' + testText
    }
    const surface = typeof t.surface === 'string' ? t.surface : (row.test_surface || '')
    const blockedCount = (row.blocked_count || 0) + (t.blocked === true ? 1 : 0)
    db.prepare(`UPDATE asset SET test_status = ?, test_notes = ?, test_surface = ?,
        test_updated_at = ?, test_updated_by = ?, blocked_count = ? WHERE id = ?`).run(
      status, notes, surface, stamp, t.updated_by ?? null, blockedCount, row.id,
    )
    if (testText !== '') {
      this.#observe(db, 'asset', row.id, 'test', testText, 'active', t.updated_by ?? null, null)
    }
    if (t.blocked === true) {
      this.#observe(db, 'asset', row.id, 'blocked', '第 ' + blockedCount + ' Banned several times', 'active', t.updated_by ?? null, null)
    }
    return {
      asset_id: row.id, ip: row.ip, status, blocked_count: blockedCount,
      test_notes: notes, tests: notes, surface, updated_at: stamp,
      hint: blockedCount >= 3
        ? 'Blocked cumulatively ' + blockedCount + ' Sub-caliber (>3): Please place the status in this call and write the rest of the attack and then change the target.'
        : undefined,
    }
  }

  /** Test status counts (for the overview and filters). */
  testStats(id) {
    const db = this.db(id)
    const rows = db.prepare("SELECT COALESCE(test_status, 'untested') AS s, COUNT(*) AS n FROM asset GROUP BY s").all()
    const out = { untested: 0, testing: 0, tested: 0, blocked: 0, abandoned: 0, no_surface: 0 }
    for (const r of rows) out[r.s] = r.n
    return out
  }

  /* ---------- Findings / credentials / access sessions ---------- */

  /** Record a finding; when a cve is given it is upserted idempotently by (asset_id, cve, target). */
  addVuln(id, v = {}) {
    const db = this.db(id)
    const severity = SEVERITIES.includes(v.severity) ? v.severity : 'info'
    const status = VULN_STATUSES.includes(v.status) ? v.status : 'candidate'
    const existing = v.cve
      ? db.prepare("SELECT id FROM vuln WHERE asset_id IS ? AND cve = ? AND COALESCE(target, '') = ?")
        .get(v.asset_id ?? null, v.cve, v.target ?? '')
      : db.prepare("SELECT id FROM vuln WHERE asset_id IS ? AND COALESCE(cve, '') = '' AND title = ? AND COALESCE(target, '') = ?")
        .get(v.asset_id ?? null, v.title ?? '', v.target ?? '')
    if (existing !== undefined) {
      db.prepare(`UPDATE vuln SET
          title = COALESCE(?, title), severity = ?, status = COALESCE(?, status),
          evidence = COALESCE(?, evidence), confidence = COALESCE(?, confidence),
          source = COALESCE(?, source), target = COALESCE(?, target),
          found_by_agent = COALESCE(?, found_by_agent), gained = COALESCE(?, gained),
          agent = COALESCE(?, agent)
        WHERE id = ?`).run(
        v.title ?? null, severity, v.status ?? null, v.evidence ?? null, v.confidence ?? null,
        v.source ?? null, v.target ?? null, v.found_by_agent ?? null, normGained(v.gained),
        v.agent ?? null, existing.id,
      )
      return { id: existing.id, updated: true }
    }
    const result = db.prepare(`INSERT INTO vuln(asset_id, port_id, cve, title, severity, source, confidence, status, evidence, target, gained, found_by_agent, found_at, agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      v.asset_id ?? null, v.port_id ?? null, v.cve ?? null, v.title ?? null, severity,
      v.source ?? null, v.confidence ?? null, status, v.evidence ?? null, v.target ?? null,
      normGained(v.gained), v.found_by_agent ?? null, nowIso(), v.agent ?? null,
    )
    const vulnId = Number(result.lastInsertRowid)
    if (v.asset_id !== undefined && v.asset_id !== null) {
      this.#observe(db, 'asset', v.asset_id, 'vuln', [v.cve, v.title].filter(Boolean).join(' '), 'active', v.source ?? null, null)
    }
    return { id: vulnId, updated: false }
  }

  listVulns(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.severity) { where.push('v.severity = ?'); args.push(f.severity) }
    if (f.status) { where.push('v.status = ?'); args.push(f.status) }
    if (f.cve) { where.push('v.cve LIKE ?'); args.push(`%${f.cve}%`) }
    if (f.asset_id !== undefined && f.asset_id !== null) { where.push('v.asset_id = ?'); args.push(Number(f.asset_id)) }
    if (f.cidr) { where.push('a.segment_cidr = ?'); args.push(f.cidr) }
    if (f.q) {
      where.push('(v.title LIKE ? OR v.cve LIKE ? OR v.target LIKE ? OR v.evidence LIKE ?)')
      const like = `%${f.q}%`
      args.push(like, like, like, like)
    }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    const total = db.prepare(`SELECT COUNT(*) AS n FROM vuln v LEFT JOIN asset a ON a.id = v.asset_id ${clause}`).get(...args).n
    const items = db.prepare(`SELECT v.*, a.ip AS asset_ip, a.segment_cidr
      FROM vuln v LEFT JOIN asset a ON a.id = v.asset_id ${clause}
      ORDER BY CASE v.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
               v.id DESC LIMIT ?`).all(...args, limit)
    /* The detail view must show the raw request/response directly, so both are carried here (request bodies can be huge, so length is capped) */
    const clipped = (t) => (t === null || t === undefined ? null : (String(t).length > 60000 ? String(t).slice(0, 60000) + '\n...(truncated)' : String(t)))
    const evidenceById = new Map(items.map(item => [item.id, []]))
    // Bound SQL variable counts across SQLite builds; avoid one query per row.
    for (let offset = 0; offset < items.length; offset += 200) {
      const ids = items.slice(offset, offset + 200).map(item => item.id)
      const evidence = db.prepare(`SELECT vuln_id, id, label, method, url, status, request, response, note, captured_by, captured_at
        FROM http_evidence WHERE vuln_id IN (${ids.map(() => '?').join(',')}) ORDER BY vuln_id, id`).all(...ids)
      for (const {vuln_id, ...entry} of evidence) evidenceById.get(vuln_id).push({
        ...entry, request: clipped(entry.request), response: clipped(entry.response),
      })
    }
    for (const item of items) item.http_evidence = evidenceById.get(item.id)
    return { total, items }
  }

  updateVuln(id, vulnId, patch = {}) {
    const db = this.db(id)
    const current = db.prepare('SELECT * FROM vuln WHERE id = ?').get(Number(vulnId))
    if (current === undefined) return { updated: false }
    db.prepare(`UPDATE vuln SET status = ?, severity = ?, evidence = COALESCE(?, evidence), confidence = COALESCE(?, confidence),
        gained = COALESCE(?, gained), title = COALESCE(?, title)
      WHERE id = ?`).run(
      VULN_STATUSES.includes(patch.status) ? patch.status : current.status,
      SEVERITIES.includes(patch.severity) ? patch.severity : current.severity,
      patch.evidence ?? null, patch.confidence ?? null, normGained(patch.gained), patch.title ?? null, Number(vulnId),
    )
    return { updated: true, id: Number(vulnId) }
  }

  vulnStats(id) {
    const db = this.db(id)
    const bySeverity = {}
    for (const row of db.prepare('SELECT severity, COUNT(*) AS n FROM vuln GROUP BY severity').all()) bySeverity[row.severity] = row.n
    const byStatus = {}
    for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM vuln GROUP BY status').all()) byStatus[row.status] = row.n
    /* Already states"what access was obtained"findings: use in the conclusion line */
    const withGained = db.prepare("SELECT COUNT(*) AS n FROM vuln WHERE COALESCE(gained,'') <> ''").get().n
    const withEvidence = db.prepare("SELECT COUNT(*) AS n FROM vuln WHERE COALESCE(evidence,'') <> '' OR id IN (SELECT vuln_id FROM http_evidence WHERE vuln_id IS NOT NULL)").get().n
    /* Number of groups needed for target aggregation (the default findings view): merge by site/service first, then count */
    const rawTargets = db.prepare(`SELECT target, (SELECT ip FROM asset WHERE id = vuln.asset_id) AS ip FROM vuln`).all()
    const targetGroups = new Set(rawTargets.map((r) => targetKey(r.target, r.ip))).size
    return {
      total: Object.values(bySeverity).reduce((a, b) => a + b, 0),
      bySeverity, byStatus, withGained, withEvidence, targetGroups,
    }
  }

  /** Credentials: write the plaintext into secret_value (the panel shows it directly) and keep secret_ref pointing at the evidence file. */
  addCredential(id, c = {}) {
    const db = this.db(id)
    if (!c.host) throw new RedteamPublicError('credential.host required')
    /* Plaintext credentials: secret_value is authoritative, with secret / password / value aliases accepted */
    const value = c.secret_value ?? c.secret ?? c.password ?? c.value ?? null
    db.prepare(`INSERT INTO credential(asset_id, host, username, secret_type, secret_value, secret_ref, privilege, source, tool, note, found_by_agent, found_at, agent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(host, username, secret_type) DO UPDATE SET
        secret_value = COALESCE(excluded.secret_value, credential.secret_value),
        secret_ref = COALESCE(excluded.secret_ref, credential.secret_ref),
        privilege = COALESCE(excluded.privilege, credential.privilege),
        note = COALESCE(excluded.note, credential.note),
        agent = COALESCE(excluded.agent, credential.agent),
        found_at = excluded.found_at`).run(
      c.asset_id ?? null, c.host, c.username ?? '', c.secret_type ?? 'password',
      value === null || value === undefined ? null : String(value),
      c.secret_ref ?? null, c.privilege ?? null, c.source ?? null, c.tool ?? null,
      c.note ?? null, c.found_by_agent ?? null, nowIso(), c.agent ?? null,
    )
    const row = db.prepare('SELECT id FROM credential WHERE host = ? AND username = ? AND secret_type = ?')
      .get(c.host, c.username ?? '', c.secret_type ?? 'password')
    return { id: row.id }
  }

  listCredentials(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.host) { where.push('host = ?'); args.push(f.host) }
    if (f.username) { where.push('username = ?'); args.push(f.username) }
    if (f.withValue === true) where.push("COALESCE(secret_value,'') <> ''")
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT * FROM credential ${clause} ORDER BY id DESC LIMIT ?`).all(...args, limit)
  }

  /** Access session: one controlled access (the starting point for lateral movement). */
  addAccess(id, a = {}) {
    const db = this.db(id)
    if (!a.host) throw new RedteamPublicError('access.host required')
    const result = db.prepare(`INSERT INTO access_session(asset_id, host, username, method, privilege, session_ref, note, found_by_agent, obtained_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      a.asset_id ?? null, a.host, a.username ?? null, a.method ?? null, a.privilege ?? null,
      a.session_ref ?? null, a.note ?? null, a.found_by_agent ?? null, nowIso(),
    )
    if (a.asset_id !== undefined && a.asset_id !== null) {
      this.#observe(db, 'asset', a.asset_id, 'access', [a.method, a.username, a.privilege].filter(Boolean).join(' '), 'active', 'exploit', null)
    }
    return { id: Number(result.lastInsertRowid) }
  }

  listAccess(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.host) { where.push('host = ?'); args.push(f.host) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT * FROM access_session ${clause} ORDER BY id DESC LIMIT ?`).all(...args, limit)
  }

  /* ---------- WebShells and tunnels: assets reusable at any point during the operation ---------- */

  /**
   * Register a deployed WebShell. The same url+pass_key counts as one entry; registering again refreshes it.
   * @param w - `{ url, shell_type, pass_key, secret_ref, privilege, status, note, asset_id, found_by_agent }`
   */
  addWebshell(id, w = {}) {
    const db = this.db(id)
    if (!w.url) throw new RedteamPublicError('webshell.url required')
    const ts = nowIso()
    const existing = db.prepare('SELECT id FROM webshell WHERE url = ? AND COALESCE(pass_key, \'\') = COALESCE(?, \'\')')
      .get(w.url, w.pass_key ?? null)
    if (existing !== undefined) {
      db.prepare(`UPDATE webshell SET shell_type = COALESCE(?, shell_type), secret_ref = COALESCE(?, secret_ref),
        privilege = COALESCE(?, privilege), status = COALESCE(?, status), note = COALESCE(?, note),
        asset_id = COALESCE(?, asset_id), agent = COALESCE(?, agent), updated_at = ? WHERE id = ?`)
        .run(normalizeShellType(w.shell_type), w.secret_ref ?? null, w.privilege ?? null, normalizeShellStatus(w.status),
          w.note ?? null, w.asset_id ?? null, w.agent ?? null, ts, existing.id)
      return { id: Number(existing.id), updated: true }
    }
    const result = db.prepare(`INSERT INTO webshell(asset_id, url, shell_type, pass_key, secret_ref, privilege,
      status, note, found_by_agent, created_at, updated_at, agent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(w.asset_id ?? null, w.url, normalizeShellType(w.shell_type), w.pass_key ?? null, w.secret_ref ?? null,
        w.privilege ?? null, normalizeShellStatus(w.status), w.note ?? null, w.found_by_agent ?? null, ts, ts, w.agent ?? null)
    if (w.asset_id !== undefined && w.asset_id !== null) {
      this.#observe(db, 'asset', w.asset_id, 'webshell', w.url, 'active', 'exploit', null)
    }
    return { id: Number(result.lastInsertRowid), updated: false }
  }

  listWebshells(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.status) { where.push('status = ?'); args.push(f.status) }
    if (f.asset_id) { where.push('asset_id = ?'); args.push(f.asset_id) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT w.*, a.ip AS asset_ip FROM webshell w
      LEFT JOIN asset a ON a.id = w.asset_id ${clause} ORDER BY w.id DESC LIMIT ?`).all(...args, limit)
  }

  updateWebshell(id, wsId, patch = {}) {
    const db = this.db(id)
    const fields = ['status', 'check_note', 'latency_ms', 'last_check', 'privilege', 'note', 'secret_ref', 'shell_type']
    const sets = []
    const args = []
    /* The update path now uses the same normalization as the create path: it used to accept any string,
       the panel’s"non-Behinder shell users cannot connect"the red flag silently stops working because of it. */
    for (const key of fields) {
      if (patch[key] === undefined) continue
      let value = patch[key]
      if (key === 'shell_type') value = normalizeShellType(value)
      if (key === 'status') value = normalizeShellStatus(value)
      sets.push(`${key} = ?`); args.push(value)
    }
    if (sets.length === 0) throw new RedteamPublicError('nothing to update')
    sets.push('updated_at = ?'); args.push(nowIso())
    const result = db.prepare(`UPDATE webshell SET ${sets.join(', ')} WHERE id = ?`).run(...args, wsId)
    if (result.changes === 0) throw new RedteamPublicError('webshell not found')
    return { updated: true }
  }

  /**
   * Register an internal tunnel (suo5 / socks5 / ssh -R / frp ...).
   *
   * **Rule**: only a channel that crosses the engagement boundary (one end on the target side) counts as breakthrough proof:
   *   · target-outbound the target connects outward (reverse shell landing on my server / frp client running on the target)
   *   · target-http     through the target WebShell/HTTP channel (suo5 / Neo-ReGeorg)
   *   · target-agent    forwarded through a process/session already controlled on the target (SSH -R initiated by the target)
   *   · self-only       a proxy or server opened only on your own VPS/self-hosted machine  -  **not a breach**
   * A socks5 listener on your own server alone is not access to the internal network; you must state clearly"what the far end on the target side is".
   */
  addTunnel(id, t = {}) {
    const db = this.db(id)
    const ts = nowIso()
    /* entry_kind is the **qualifying field for boundary-breakthrough scoring**: a wrong value must raise an error, never silently score zero.
       writing an unrecognized value as NULL makes legit=null and the UI shows"pending confirmation"  -  and"not filled in"cannot distinguish,
       while the model merely typed one extra space (`target-http `), and afterwards there is no way to tell why. */
    const rawEntryKind = t.entry_kind === undefined || t.entry_kind === null ? '' : String(t.entry_kind).trim()
    if (rawEntryKind !== '' && TUNNEL_ENTRY_KINDS[rawEntryKind] === undefined) {
      throw new RedteamPublicError('entry_kind invalid: ' + JSON.stringify(t.entry_kind) + 'I don’t know. Legitimate value only '
        + Object.keys(TUNNEL_ENTRY_KINDS).join(' / ') + '(' + Object.values(TUNNEL_ENTRY_KINDS).join(' / ') + ').'
        + 'The emptiness will be treated as ”pending confirmation” and will not be counted as a border breach.')
    }
    const result = db.prepare(`INSERT INTO tunnel(asset_id, webshell_id, kind, listen, entry, reach, entry_kind,
      status, pid, command, note, found_by_agent, created_at, updated_at, agent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(t.asset_id ?? null, t.webshell_id ?? null, t.kind ?? 'socks5', t.listen ?? null, t.entry ?? null,
        t.reach ?? null, rawEntryKind === '' ? null : rawEntryKind, t.status ?? 'active', t.pid ?? null, t.command ?? null, t.note ?? null,
        t.found_by_agent ?? null, ts, ts, t.agent ?? null)
    if (t.asset_id !== undefined && t.asset_id !== null) {
      this.#observe(db, 'asset', t.asset_id, 'tunnel', `${t.kind || 'socks5'} ${t.listen || ''}`.trim(), 'active', 'exploit', null)
    }
    const entryKind = rawEntryKind === '' ? null : rawEntryKind
    const legit = tunnelIsLegit(entryKind)
    return {
      id: Number(result.lastInsertRowid),
      entry_kind: entryKind,
      legit,
      warning: legit === false
        ? 'Registered, but entry_kind=self-only (a channel opened only on your own VPS/self-hosted server)  -  **this is not a tunnel and not a boundary/internal breach**. The channel must originate on the target side: a reverse shell from the target landing on my server, an frp client running on the target, or a suo5/HTTP tunnel built through the target WebShell.'
        : (legit === null
            ? 'It is suggested to supplement entry kind to indicate ”what’s the end of the side of the target” (target-outbound/target-http/target-agent); the non-declaration interface is shown by ”to be confirmed” and does not count in the breakout voucher.'
            : undefined),
    }
  }

  listTunnels(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.status) { where.push('t.status = ?'); args.push(f.status) }
    if (f.asset_id) { where.push('t.asset_id = ?'); args.push(f.asset_id) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 200, 1000)
    return db.prepare(`SELECT t.*, a.ip AS asset_ip, w.url AS webshell_url FROM tunnel t
      LEFT JOIN asset a ON a.id = t.asset_id
      LEFT JOIN webshell w ON w.id = t.webshell_id ${clause} ORDER BY t.id DESC LIMIT ?`).all(...args, limit)
      .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind), entry_kind_label: TUNNEL_ENTRY_KINDS[t.entry_kind] || null }))
  }

  updateTunnel(id, tId, patch = {}) {
    const db = this.db(id)
    const fields = ['status', 'check_note', 'latency_ms', 'last_check', 'listen', 'reach', 'entry', 'entry_kind', 'pid', 'command', 'note']
    const sets = []
    const args = []
    /* The update path previously **did not validate** entry_kind / status at all: inserts normalized them to NULL,
       but updating wrote any string straight into the database, bypassing the legit check entirely. This aligns it with the create path. */
    const TUNNEL_STATUSES = ['active', 'down', 'closed', 'unknown']
    for (const key of fields) {
      if (patch[key] === undefined) continue
      let value = patch[key]
      if (key === 'entry_kind') {
        const raw = value === null ? '' : String(value).trim()
        if (raw !== '' && TUNNEL_ENTRY_KINDS[raw] === undefined) {
          throw new RedteamPublicError('entry_kind invalid: ' + JSON.stringify(value) + 'I don’t know. Legitimate value only '
            + Object.keys(TUNNEL_ENTRY_KINDS).join(' / ') + '.')
        }
        value = raw === '' ? null : raw
      }
      if (key === 'status') {
        const raw = String(value).trim()
        if (!TUNNEL_STATUSES.includes(raw)) {
          throw new RedteamPublicError('tunnel status invalid: ' + JSON.stringify(value) + 'I don’t know. Legitimate value only ' + TUNNEL_STATUSES.join(' / ') + '.')
        }
        value = raw
      }
      sets.push(`${key} = ?`); args.push(value)
    }
    if (sets.length === 0) throw new RedteamPublicError('nothing to update')
    sets.push('updated_at = ?'); args.push(nowIso())
    const result = db.prepare(`UPDATE tunnel SET ${sets.join(', ')} WHERE id = ?`).run(...args, tId)
    if (result.changes === 0) throw new RedteamPublicError('tunnel not found')
    return { updated: true }
  }

  /**
   * Current testing panel: assets being tested plus recently touched assets (each with its confirmed finding/port/entry counts).
   * The “currently testing” block of the attack chain page uses it, and the client polls every few seconds for live updates.
   */
  activeTests(id, f = {}) {
    const db = this.db(id)
    const limit = Math.min(Number(f.limit) || 8, 50)
    const select = `SELECT a.id, a.ip, a.segment_cidr, COALESCE(a.scope, (${SCOPE_SQL})) AS scope, a.state,
        COALESCE(a.test_status, 'untested') AS test_status, a.test_notes, a.test_surface,
        a.test_updated_at, a.test_updated_by, COALESCE(a.blocked_count, 0) AS blocked_count,
        a.priority, a.potential,
        (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') AS open_ports,
        (SELECT COUNT(*) FROM vuln v WHERE v.asset_id = a.id AND v.status IN ('confirmed','exploited')) AS vulns,
        (SELECT COUNT(*) FROM webshell w WHERE w.asset_id = a.id) AS webshells,
        (SELECT COUNT(*) FROM tunnel t WHERE t.asset_id = a.id) AS tunnels`
    const testing = db.prepare(`${select} FROM asset a
      WHERE COALESCE(a.test_status, 'untested') = 'testing'
      ORDER BY a.test_updated_at DESC, a.id DESC LIMIT ?`).all(limit)
    /* Recently touched: excludes targets currently being tested, so the two blocks never overlap */
    const recent = db.prepare(`${select} FROM asset a
      WHERE a.test_updated_at IS NOT NULL AND COALESCE(a.test_status, 'untested') <> 'testing'
      ORDER BY a.test_updated_at DESC LIMIT ?`).all(limit)
    /* Test queue: untouched assets, ordered by exploitability + port count to decide which to hit first */
    const queue = db.prepare(`${select} FROM asset a
      WHERE COALESCE(a.test_status, 'untested') = 'untested'
      ORDER BY CASE COALESCE(a.priority, '') WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
        (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') DESC, a.ip_int
      LIMIT ?`).all(limit)
    const untested = db.prepare(`SELECT COUNT(*) AS n FROM asset a
      WHERE COALESCE(a.test_status, 'untested') = 'untested'`).get().n
    return { testing, recent, queue, stats: this.testStats(id), untested, at: nowIso() }
  }

  /**
   * a scored"how it came about": chain the action steps + the finding exploited + the credentials/entry obtained into one reproducible path.
   *
   * in the report"how the account and password were obtained, how the tunnel was set up"rests on this  -  missing steps, missing commands and missing evidence must all be flagged explicitly,
   * Let the user see at a glance which result cannot be reproduced, instead of handing over a report that looks good but cannot be delivered.
   * @param db - engagement database handle.
   * @param hit - a score_hit row (with asset_id / vuln_id / step_id / target / recorded_at / point_code).
   * @returns `{ steps, vuln, credentials, accesses, webshells, tunnels, how, complete, gaps }`
   */
  #hitTrace(db, hit, engagementId) {
    const evidenceDir = engagementId ? this.dirOf(engagementId) : null
    const steps = []
    const stepById = new Map()
    const pushStep = (row) => {
      if (row === undefined || row === null) return
      if (stepById.has(row.id)) {
        const existing = stepById.get(row.id)
        if (existing.inferred === true && row.inferred !== true) existing.inferred = false
        return
      }
      const step = {
        id: row.id, seq: row.seq, stage_code: row.stage_code, title: row.title || '',
        detail: row.detail || '', tool: row.tool || '', result: row.result || '',
        agent: row.agent || row.recorded_by || '', recorded_at: row.recorded_at || null,
        vuln_id: row.vuln_id ?? null, asset_id: row.asset_id ?? null, point_id: row.point_id ?? null,
        evidence_ref: row.evidence_ref || '', inferred: row.inferred === true,
      }
      stepById.set(step.id, step)
      steps.push(step)
    }
    const cols = 'id, seq, stage_code, title, detail, tool, agent, result, asset_id, vuln_id, access_id, point_id, evidence_ref, recorded_at'
    /* Attribution rules (precise first, then broad):
         ① explicitly linked steps (score_hit.step_id)
         ② steps for this finding (vuln_id)  - "points earned through this hole"you should see the action that exploited this hole
         ③ steps on the same asset + same score point (inferred)
       only when none of the above exist do you fall back to"all steps for the same asset"(so the report is not left blank), and flag it as inferred.
       step_source tells the caller honestly which tier was used, and the UI and report prompt accordingly"for reference only". */
    let stepSource = null
    try {
      if (hit.step_id !== null && hit.step_id !== undefined) {
        pushStep(db.prepare(`SELECT ${cols} FROM attack_step WHERE id = ?`).get(hit.step_id))
        if (steps.length > 0) stepSource = 'linked'
      }
      if (hit.vuln_id !== null && hit.vuln_id !== undefined) {
        for (const row of db.prepare(`SELECT ${cols} FROM attack_step WHERE vuln_id = ? ORDER BY seq, id`).all(hit.vuln_id)) pushStep(row)
        if (stepSource === null && steps.length > 0) stepSource = 'vuln'
      }
      if (hit.asset_id !== null && hit.asset_id !== undefined && hit.point_id !== null && hit.point_id !== undefined) {
        for (const row of db.prepare(`SELECT ${cols} FROM attack_step WHERE asset_id = ? AND point_id = ? ORDER BY seq, id`).all(hit.asset_id, hit.point_id)) {
          pushStep(Object.assign({}, row, { inferred: true }))
          if (stepSource === null) stepSource = 'point'
        }
      }
      if (steps.length === 0 && hit.asset_id !== null && hit.asset_id !== undefined) {
        for (const row of db.prepare(`SELECT ${cols} FROM attack_step WHERE asset_id = ? ORDER BY seq, id LIMIT 40`).all(hit.asset_id)) {
          pushStep(Object.assign({}, row, { inferred: true }))
        }
        if (steps.length > 0) stepSource = 'asset'
      }
    } catch { /* degrade to"no steps", and the report marks it as not reproducible */ }
    steps.sort((a, b) => (a.seq === b.seq ? a.id - b.id : (a.seq ?? 0) - (b.seq ?? 0)))

    /* The finding used by this score */
    let vuln = null
    if (hit.vuln_id !== null && hit.vuln_id !== undefined) {
      try {
        const v = db.prepare('SELECT id, cve, title, severity, status, target, evidence, gained, source, found_by_agent, found_at FROM vuln WHERE id = ?').get(hit.vuln_id)
        if (v !== undefined) vuln = v
      } catch { vuln = null }
    }
    /* ── credentials / sessions / implants / tunnels: must agree with"this score"only hang them when they are the same thing ──────────────
       The original implementation queried by asset_id alone, so **every** credential and session registered on an asset was attached to that asset
       on every score entry. Observed outcome: one “terminal access pc-001” entry had “MySQL root (config file leak)” hanging under it  - 
       has nothing to do with the terminals; four score entries on one asset each listing the same credential set makes the report long and fake.
       Rule: **when this entry carries a target**, the target host must match that asset (IP / preferred name);
       no target written (a purely asset-level result, such as"control one endpoint") it is reasonable to mount them per asset. */
    const targetHost = (() => {
      const t = String(hit.target || '').trim()
      if (t === '') return null
      const url = /^([a-z][a-z0-9+.-]*):\/\/(\[[^\]]+\]|[^/?#\s]+)/i.exec(t)
      let authority = url !== null ? url[2] : (/^([^\s/?#]+)/.exec(t) || [])[1]
      if (!authority) return null
      authority = authority.replace(/^\[|\]$/g, '').replace(/:\d{1,5}$/, '').toLowerCase()
      return authority === '' ? null : authority
    })()
    const asset = (hit.asset_id === null || hit.asset_id === undefined)
      ? undefined
      : (() => { try { return db.prepare('SELECT ip, primary_name, segment_cidr FROM asset WHERE id = ?').get(Number(hit.asset_id)) } catch { return undefined } })()
    const targetMatchesAsset = () => {
      if (targetHost === null) return true                 /* no target given: attach by asset */
      if (asset === undefined) return false                /* target supplied but no asset found: do not attach */
      const ip = String(asset.ip || '').toLowerCase()
      const name = String(asset.primary_name || '').toLowerCase()
      const cidr = String(asset.segment_cidr || '').toLowerCase()
      /* ① the target is this asset itself (IP or preferred hostname) */
      if (targetHost === ip || targetHost === name) return true
      /* ② Target"it does not look like a single host": a boundary breakthrough often writes target as a reachable subnet (10.20.30.0/24),
         terminal entries are written as device names (pc-001). Entries of this kind are essentially"asset-level result",
         the tunnel/implant/credential it uses hangs off this entry asset  -  leaving it off loses"how the channel was built".
         criteria: the target contains '/'(a subnet), or the resolved host is not in IP/domain form. */
      const raw = String(hit.target || '').trim()
      if (raw.includes('/')) return true
      if (cidr !== '' && (targetHost === cidr || cidr.startsWith(targetHost + '/'))) return true
      const looksLikeHost = /^[0-9a-f.:\[\]]+$/i.test(targetHost) || targetHost.includes('.')
      return !looksLikeHost
    }
    const sameAsset = targetMatchesAsset()

    const credentials = []
    const accesses = []
    const webshells = []
    const tunnels = []
    if (sameAsset) {
      try {
        if (hit.asset_id !== null && hit.asset_id !== undefined) {
          credentials.push(...db.prepare(`SELECT id, host, username, secret_value, secret_type, privilege, source, tool, agent, found_at
            FROM credential WHERE asset_id = ? ORDER BY id LIMIT 20`).all(hit.asset_id))
        } else if (targetHost !== null) {
          credentials.push(...db.prepare(`SELECT id, host, username, secret_value, secret_type, privilege, source, tool, agent, found_at
            FROM credential WHERE host LIKE ? ORDER BY id LIMIT 20`).all('%' + targetHost + '%'))
        }
      } catch { /* ignore */ }
      if (hit.asset_id !== null && hit.asset_id !== undefined) {
        try { accesses.push(...db.prepare('SELECT id, host, username, method, privilege, session_ref, obtained_at FROM access_session WHERE asset_id = ? ORDER BY id LIMIT 20').all(hit.asset_id)) } catch { /* ignored */ }
        try { webshells.push(...db.prepare('SELECT id, url, shell_type, pass_key, privilege, status, agent FROM webshell WHERE asset_id = ? ORDER BY id LIMIT 20').all(hit.asset_id)) } catch { /* ignored */ }
        try {
          tunnels.push(...db.prepare('SELECT id, kind, listen, entry, reach, entry_kind, status, command, agent FROM tunnel WHERE asset_id = ? ORDER BY id LIMIT 20').all(hit.asset_id)
            .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind) })))
        } catch { /* ignore */ }
      }
    }

    /* Reproduction completeness test: a score must at least"has steps + (has a command or a finding or a raw request)" */
    const hasCommand = steps.some((s) => String(s.tool || '').trim() !== '')
    const gaps = []
    if (steps.length === 0) gaps.push('There is no record of the attack.´redteam_chain_add´I don’t know how this moves.')
    else if (!hasCommand) gaps.push('´tool´ (Practical Command): Recurring without knowing what it was.')
    if (hit.vuln_id === null || hit.vuln_id === undefined) gaps.push('No connection ´vuln_id´: no corresponding original request for report')
    if (credentials.length === 0 && ['web-account-user', 'web-account-admin', 'db-access'].includes(hit.code)) {
      gaps.push('Account class score without a certificate of registration (´redteam_credential_add´): I don’t know where the account code came from.')
    }
    if (['boundary', 'internal-pivot'].includes(hit.code) && tunnels.length === 0) {
      gaps.push('Breaking the class score without registering the tunnel (´redteam_tunnel_add´): I don’t know how the tunnel works.')
    }

    /* how: one sentence stating"how it was obtained", preferring the most informative one */
    const primary = steps.find((s) => String(s.title || '').trim() !== '') || steps[0]
    let how = ''
    if (hit.vuln_id !== null && hit.vuln_id !== undefined && vuln !== null) {
      how = 'Use loopholes ' + (vuln.cve ? vuln.cve + ' ' : '') + (vuln.title || '') + '(' + (vuln.severity || 'unknown') + ')'
    } else if (primary !== undefined) {
      how = primary.title || ''
    }
    if (primary !== undefined && String(primary.tool || '').trim() !== '') {
      how = (how === '' ? '' : how + ';') + 'Command: ' + String(primary.tool).trim()
    }
    return {
      engagement_dir: evidenceDir,
      steps, vuln, credentials, accesses, webshells, tunnels,
      how,
      /* How a step is attributed to this score: linked (explicit) > vuln (same finding) > point (same asset, same scoring item) > asset (same-asset fallback) */
      step_source: stepSource,
      evidence_refs: steps.map((s) => s.evidence_ref).filter(Boolean),
      complete: gaps.length === 0,
      gaps,
    }
  }

  /**
   * Attack score chain reproduction report: includes only"earned points"results, flattened into a list.
   * Every entry should carry, wherever possible, a raw request that pastes straight into Yakit Repeater:
   *   ① the explicitly linked finding (score_hit.vuln_id) → that finding’s http_evidence (most accurate)
   *   ② fallback: same asset plus matching by target URL path (flagged as an automatic match)
   *   ③ neither → give the evidence text only and mark missing_evidence
   *
   * Each entry also carries **how it was obtained** (#hitTrace): the action steps (with the real commands and output) plus the finding exploited plus
   * Credentials / WebShells / tunnels obtained  -  answer"how the account and password were obtained, how the tunnel was built".
   * Entries missing steps or commands are marked incomplete and their gaps are listed in the report.
   */
  scoreReport(id, options = {}) {
    const db = this.db(id)
    const meta = readMeta(this.metaPathOf(id)) || {}
    const limit = Math.min(Number(options.limit) || 500, 2000)
    const rows = db.prepare(`SELECT h.*, p.code, p.name AS point_name, p.points AS point_default, p.category,
        p.enabled AS point_enabled, p.rule AS point_rule, p.tier AS point_tier, p.cap AS point_cap,
        p.dedup_scope AS point_dedup, p.src AS point_src, p.description AS point_desc,
        a.ip AS asset_ip, v.title AS vuln_title, v.cve AS vuln_cve, v.gained AS vuln_gained, v.severity AS vuln_severity
      FROM score_hit h
      LEFT JOIN score_point p ON p.id = h.point_id
      LEFT JOIN asset a ON a.id = h.asset_id
      LEFT JOIN vuln v ON v.id = h.vuln_id
      ORDER BY h.recorded_at, h.id LIMIT ?`).all(limit)

    /* Scoring basis: no cap within a class, every hit accumulates (self-created accounts were already filtered out above) */
    const perPoint = new Map()
    const eviByVuln = db.prepare(`SELECT id, label, method, url, status, request, response, note, captured_at
      FROM http_evidence WHERE vuln_id = ? ORDER BY id`)

    const clip = (t, n) => {
      const s = t === null || t === undefined ? '' : String(t)
      return s.length > n ? s.slice(0, n) + '\n...(truncated; see the evidence file for the full content)' : s
    }

    /* Which attack-chain stage each hit falls into (the same derivation rules as the attack chain page) */
    const scopeOf = new Map()
    if (rows.length > 0) {
      const ids = Array.from(new Set(rows.map((r) => r.asset_id).filter((v) => v !== null && v !== undefined)))
      if (ids.length > 0) {
        const ph = ids.map(() => '?').join(',')
        for (const a of db.prepare(`SELECT id, COALESCE(scope, (${SCOPE_SQL})) AS scope FROM asset WHERE id IN (${ph})`).all(...ids)) {
          scopeOf.set(a.id, a.scope)
        }
      }
    }
    /* Accounts we registered or created ourselves are not results: kept out of the report body and given as a footer number only */
    const selfCreatedRows = rows.filter((h) => Number(h.self_created) === 1)
    /* Disabled scoring items: the panel only accumulates enabled items (the listScorePoints basis), and the report must agree,
       otherwise one deliverable shows two different totals (e.g. the panel says 50 and the report 150 once web-app is disabled).
       These hits never enter the body or the total, but are still reported as a count only (the user turned them off themselves; they were not displaced by a rule).
       the decision function sits below together with reportRows so the two bases never drift apart. */
    /* Scoring basis and rule caps: **must use exactly the same set as listScorePoints** (applyScoreCaps + scoring-item metadata),
       otherwise the panel shows 6340 and the report says 7930, and the two never agree  -  a self-contradictory deliverable is worse than a number that is high or low.
       hits that were displaced or over the cap do not enter the body (they are not new results); only a footer count is reported. */
    /* Scoring evaluation goes through the shared implementation **with enabledOnly**: the panel sums enabled score points only,
       if the report ignores enabled, you get"50 points in the panel, 150 points in the report"such a self-contradictory deliverable. */
    const reportMeta = loadScoreMeta(db)
    const reportNames = loadAssetNames(db)
    /* When a hit carries its own points, the hit wins (a merged entry holds several tiers).
       the multiplier (G5/G6) is applied on top of the tier points  -  call the shared hitPointsOf so the panel, the report and the attack chain all agree. */
    const effPoints = (h) => hitPointsOf(
      { points: h.points, multiplier: h.multiplier, code: h.code },
      new Map([[String(h.code), {
        points: (h.point_default !== undefined && h.point_default !== null
          ? Number(h.point_default) || 0
          : (reportMeta.get(h.code) || {}).points || 0),
      }]]),
    )
    const reportEval = evaluateScoreBoard(db, rows.map((h) => Object.assign({}, h, { points: effPoints(h) })),
      { meta: reportMeta, names: reportNames, enabledOnly: true })
    const capFlagById = reportEval.byId
    const isCappedRow = (h) => {
      const flag = capFlagById.get(h.id)
      return flag !== undefined && flag.capped === true
    }
    const isDisabledRow = (h) => h.point_enabled !== null && h.point_enabled !== undefined
      && Number(h.point_enabled) !== 1
    const reportRows = rows.filter((h) => Number(h.self_created) !== 1 && !isCappedRow(h) && !isDisabledRow(h))
    const serviceCappedRows = rows.filter((h) => Number(h.self_created) !== 1 && isCappedRow(h))

    const items = reportRows.map((h, i) => {
      const seen = perPoint.get(h.point_id) || 0
      perPoint.set(h.point_id, seen + 1)
      const counted = true
      /* Effective score of the hit: the hit’s own value wins (one merged entry may hold several tiers), otherwise the score point default */
      const hitPoints = effPoints(h)

      /* "how it was obtained": action steps + finding + credential/entry (the core of the report; without it nothing can be delivered) */
      const trace = this.#hitTrace(db, { ...h, code: h.code }, id)

      /* raw request: start with the explicitly linkedvulnerability */
      let requests = h.vuln_id === null || h.vuln_id === undefined ? [] : eviByVuln.all(h.vuln_id).map((e) => ({
        label: e.label || (e.method || '') + ' ' + (e.url || ''), method: e.method, url: e.url, status: e.status,
        request: clip(e.request, 20000), response: clip(e.response, 8000), note: e.note, source: 'linked',
      }))
      /* Fallback: same asset plus progressively looser target-path matching (exact two-level path first, then one level, then the whole authority) */
      if (requests.length === 0 && h.target) {
        const full = String(h.target).trim()
        const um = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#\s]+)(\/[^?#\s]*)?/i.exec(full)
        const candidates = []
        if (um !== null) {
          const authority = um[2]
          const segs = (um[3] || '').split('/').filter(Boolean)
          if (segs.length >= 2) candidates.push('%' + authority + '/' + segs.slice(0, 2).join('/') + '%')
          if (segs.length >= 1) candidates.push('%' + authority + '/' + segs[0] + '%')
          candidates.push('%' + authority + '%')
          if (segs.length >= 2) candidates.push('%/' + segs.slice(0, 2).join('/') + '%')
        } else {
          const auth = full.split('/')[0].split('?')[0]
          if (auth !== '') candidates.push('%' + auth + '%')
        }
        const SQL = 'SELECT id, label, method, url, status, request, response, note FROM http_evidence WHERE url LIKE ? ORDER BY id LIMIT 3'
        const SQL_ASSET = 'SELECT id, label, method, url, status, request, response, note FROM http_evidence WHERE asset_id = ? AND url LIKE ? ORDER BY id LIMIT 3'
        let rows2 = []
        if (h.asset_id !== null && h.asset_id !== undefined) {
          for (const like of candidates) {
            rows2 = db.prepare(SQL_ASSET).all(h.asset_id, like)
            if (rows2.length > 0) break
          }
        }
        if (rows2.length === 0) {
          for (const like of candidates) {
            rows2 = db.prepare(SQL).all(like)
            if (rows2.length > 0) break
          }
        }
        requests = rows2.map((e) => ({
          label: e.label || (e.method || '') + ' ' + (e.url || ''), method: e.method, url: e.url, status: e.status,
          request: clip(e.request, 20000), response: clip(e.response, 8000), note: e.note, source: 'auto',
        }))
      }
      /* ── reproductionentry point:request / command / acceptance criteria ──────────────────────────────────
         user feedback"a score point in the report that does not explain how the score was earned and is hard to reproduce". the database actually has material: 
         The tool of an attack step is often that very curl, and target is the address of the request.
         organize it here into three things:
           · replay_cmd   -  a command you can paste straight into a terminal (real curls kept verbatim, the rest synthesized from the URL)
           · replay_http  -  a raw request that can be pasted into Yakit Repeater (use the real capture when there is one, otherwise synthesize)
           · confirm      -  why this counts as obtained, what material to attach, and where to reproduce it
         **anything synthesized is marked synthesized with its source stated**, so a reviewer never mistakes inference for proof. */
      const firstStepTool = (trace.steps.find((x) => String(x.tool || '').trim() !== '') || {}).tool || ''
      const parsedCurl = parseCurl(firstStepTool)
      const replayUrl = (() => {
        if (requests.length > 0 && requests[0].url) return requests[0].url
        if (parsedCurl !== null) return parsedCurl.url
        return h.target || null
      })()
      /* ── synthesis boundaries (important)──────────────────────────────────
         only"this score really was earned through HTTP interaction"is where the HTTP message/curl command gets synthesized.
         Without this check a service name gets treated as an HTTP service and produces useless output like this:
           · target 10.20.30.40:3306 → `curl -i -s 'http://10.20.30.40:3306/'`
           · target pc-001          → `curl -i -s 'http://pc-001/'`
         rather state explicitly"this is not an HTTP entry, reproduce it with the action template below". */
      const targetParsed = parseTarget(h.target || '')
      const schemeIsHttp = targetParsed !== null
        && (targetParsed.scheme === 'http' || targetParsed.scheme === 'https')
      /* Judge"this one is an HTTP interaction"of the three criteria; any one match is enough */
      const isHttpEntry = parsedCurl !== null
        || (requests.length > 0 && String(requests[0].request || '').trim() !== '')
        || schemeIsHttp
      const confirm = scoreConfirmOf(h.code)

      /* ── Reproduction commands: start with"which asset this score actually rests on", then pick a command ────────────────────
           · real         -  a curl actually typed during the operation that is exactly this HTTP interaction
           · synthesized  -  a curl synthesized from a **real captured request** or from the target URL (command-line equivalent)
           · template     -  the score point’s own action template (the asset already fills it into a runnable command)
           · from_step    -  the real command taken from the attack step (possibly not"this step"action, marked faithfully)
         ⚠️ The cost of wrong ordering (measured): a boundary-breakthrough entry holds up because of the **tunnel**, but the attack steps on the same asset
         remember"upload the Behinder shell"curl; if you first determine"if the step has curl, use it", and the report then treats the upload command
         as the reproduction command for a boundary breakthrough  -  a mismatch, and a user following it reproduces nothing"crossing into the internal network".
         so"whether the asset matches the reproduction method of that score point"must come before"whether the step contains a command"before. */
      const capturedRequest = requests.length > 0 ? String(requests[0].request || '').trim() : ''
      const capturedCurl = (() => {
        if (capturedRequest === '') return null
        const firstLine = capturedRequest.split(/\r?\n/)[0]
        const m = /^([A-Z]+)\s+(\S+)/.exec(firstLine)
        const hostLine = /^host:\s*(\S+)/im.exec(capturedRequest)
        if (m === null || hostLine === null) return null
        const scheme = /:443$/.test(hostLine[1]) ? 'https' : 'http'
        /* carry path out separately: parseTarget will '?' truncated there; giving only the url loses the query string
           (the live test `GET /_cat/indices?v` merged into `curl .../_cat/indices´).
           Auth and content-type headers must be sent as well (missing Basic means 401, missing it on a POST means 415). */
        const keep = []
        for (const line of capturedRequest.split(/\r?\n/).slice(1)) {
          if (/^(authorization|content-type|accept|x-requested-with|referer):/i.test(line.trim())) keep.push(line.trim())
        }
        return { url: scheme + '://' + hostLine[1] + m[2], method: m[1], path: m[2], headers: keep }
      })()

      const tunnel0 = trace.tunnels[0] || null
      const listenPort = tunnel0 === null || !tunnel0.listen
        ? null
        : (/:([0-9]{1,5})$/.exec(String(tunnel0.listen)) || [])[1] || null
      const reach = tunnel0 === null ? null : String(tunnel0.reach || '').trim()
      const t0 = parseTarget(h.target || '')
      const cred0 = (trace.credentials.find((c) => c.username) || trace.credentials[0]) || {}
      const templateValues = {
        host: (reach === null || reach === '' ? null : reach.replace(/\/[0-9]{1,3}$/, '')) || (t0 === null ? null : t0.host),
        port: listenPort || (t0 === null ? null : t0.port),
        user: cred0.username,
        pass: cred0.secret_value,
        url: h.target || null,
      }

      let replayCmd = null
      let replayCmdKind = null
      let replayCmdUnfilled = []
      const curlIsThisAction = commandKind(firstStepTool) === 'curl'
      /* The command recorded in the attack step this entry **explicitly links**: that is the"what was actually typed in this action".
         only explicit linkage (h.step_id) is accepted, never historical steps inferred from the same asset  -  the latter would drag in
         "upload the Behinder shell"curl attaches to"cross-boundary breakout"on an entry, and the report ends up attributing it to the wrong thing. */
      const linkedStep = (trace.steps || []).find((st) => st.id === h.step_id) || null
      const linkedTool = linkedStep === null ? '' : String(linkedStep.tool || '').trim()
      const looksLikeCommand = (t) => t.length >= 8 && /^[A-Za-z0-9_./~$-]+/.test(t) && /\s/.test(t)

      if (capturedRequest !== '' && capturedCurl !== null) {
        /* ① A genuinely captured message: the command-line equivalent maps strictly onto the message, so it misleads least.
           the request body is **taken from this message only**; the data of the curl in the attack steps cannot be borrowed  - 
           a live test would `GET /_cat/indices?v` merged into `curl -d @/tmp/.b.json .../_cat/indices`. */
        const sep = capturedRequest.search(/\r?\n\r?\n/)
        const body = sep === -1 ? '' : capturedRequest.slice(sep).replace(/^\r?\n\r?\n/, '').trim()
        replayCmd = buildCurlCommand({
          url: capturedCurl.url, path: capturedCurl.path, method: capturedCurl.method,
          headers: capturedCurl.headers,
          data: body === '' ? null : body,
          cookie: parsedCurl === null ? null : parsedCurl.cookie,
        })
        replayCmdKind = 'synthesized'
      } else if (linkedTool !== '' && looksLikeCommand(linkedTool)) {
        /* ①′ the real command for this action (including non-curl tools such as impacket / nxc / mysql / redis-cli).
            commands like this used to be dropped and fell back to the generic template (the template is"id; whoami; hostname"phrasing like this),
            a user following it could reproduce nothing  -  the most misleading spot in the report, now emitted verbatim instead. */
        replayCmd = linkedTool
        replayCmdKind = commandKind(linkedTool) === 'curl' ? 'real' : 'linked'
      } else if (curlIsThisAction && !(tunnel0 !== null && confirm !== null && confirm.script)) {
        /* ② a real curl, and this score is not"rests on the tunnel"(tunnel entries are in ③ below) */
        replayCmd = firstStepTool
        replayCmdKind = 'real'
      } else if (confirm !== null && confirm.script) {
        /* ③ The score point’s own action template: filled into a runnable command from the target/tunnel/credential recorded on this entry */
        replayCmdKind = 'template'
        const filled = fillTemplate(confirm.script, templateValues)
        replayCmd = filled.cmd
        replayCmdUnfilled = filled.remaining
      } else if (curlIsThisAction) {
        replayCmd = firstStepTool
        replayCmdKind = 'real'
      } else if (commandKind(firstStepTool) !== null) {
        /* ④ other real commands in the step: state honestly that it is not"this step"action */
        replayCmd = firstStepTool
        replayCmdKind = 'from_step'
      }

      if (replayCmd === null && confirm && confirm.script) {
        replayCmdKind = 'template'
        /* Fill the template from what this score already knows: host from target, account from the attached credential.
           placeholders that cannot be filled stay as they are and are listed  -  never guess and never pretend it runs as-is. */
        const cred0 = (trace.credentials.find((c) => c.username) || trace.credentials[0]) || {}
        const t0 = parseTarget(h.target || '')
        /* Tunnel entries: <port> means the tunnel listen port (127.0.0.1:1080), not the port inside target.
           the target of a boundary breach is"reachable segments"(10.20.30.0/24); resolving ports against it only yields null,
           leaving a placeholder that can never be filled  -  while the command that score actually needs is written in the tunnel record. */
        const tunnel0 = trace.tunnels[0] || null
        const listenPort = tunnel0 === null || !tunnel0.listen
          ? null
          : (/:([0-9]{1,5})$/.exec(String(tunnel0.listen)) || [])[1] || null
        const reachHost = (() => {
          const reach = tunnel0 === null ? null : String(tunnel0.reach || '').trim()
          if (reach === null || reach === '') return null
          return reach.replace(/\/[0-9]{1,3}$/, '')     /* 10.20.30.0/24 → 10.20.30.0 */
        })()
        const filled = fillTemplate(confirm.script, {
          host: reachHost || (t0 === null ? null : t0.host),
          port: listenPort || (t0 === null ? null : t0.port),
          user: cred0.username,
          pass: cred0.secret_value,
          url: h.target || null,
        })
        replayCmd = filled.cmd
        replayCmdUnfilled = filled.remaining
      }

      /* Raw request: prefer a real capture; otherwise synthesize from a real curl; and only synthesize at all when the target starts with http(s):// */
      let replayHttp = null
      let replayHttpSynthesized = false
      if (requests.length > 0 && String(requests[0].request || '').trim() !== '') {
        replayHttp = requests[0].request
      } else if (parsedCurl !== null) {
        replayHttp = buildHttpRequest({
          url: parsedCurl.url, method: parsedCurl.method, data: parsedCurl.data,
          headers: parsedCurl.headers, cookie: parsedCurl.cookie,
          insecure: parsedCurl.insecure, followRedirect: parsedCurl.followRedirect,
        })
        replayHttpSynthesized = replayHttp !== null
      } else if (schemeIsHttp) {
        replayHttp = buildHttpRequest({ url: h.target, method: 'GET' })
        replayHttpSynthesized = replayHttp !== null
      }
      return {
        seq: i + 1,
        id: h.id,
        point_id: h.point_id,
        /* Explicitly linked action step id: the report uses it to"the same bulk action"entries into one plus a ledger table.
           Explicit linkage is mandatory; steps inferred through trace cannot be used  -  inference would sweep in historical steps from the same asset
           would then be counted too, and entries from one batch action could no longer merge (measured: 1 of 64 terminals fell out because of it). */
        step_id: h.step_id === null || h.step_id === undefined ? null : h.step_id,
        /* Score point rule metadata (the partition table and the item detail both write"which rule / tier / cap") */
        point_rule: h.point_rule === null || h.point_rule === undefined ? null : h.point_rule,
        point_tier: h.point_tier || '',
        point_cap: Number(h.point_cap) || 0,
        point_dedup: h.point_dedup || '',
        /* Score point code: report entries and attack-chain entries **must carry the same code**  - 
           the UI reconciles the two sides from it (the report page stage-grouping fallback, and the tool-side result check by code),
           without it downstream can only fuzzy-match on point_name, and renaming breaks the link. */
        code: h.code || '',
        stage_code: scoreStageOf({ stage_code: h.stage_code, code: h.code, target: h.target },
          h.asset_id === null || h.asset_id === undefined ? undefined : scopeOf.get(h.asset_id)),
        point_name: h.point_name || '(deleted score point)',
        category: h.category || '',
        points: hitPoints,
        counted: counted,
        nth_of_point: seen + 1,
        target: h.target || '',
        asset_ip: h.asset_ip || '',
        gained: h.vuln_gained || '',
        vuln: h.vuln_id === null || h.vuln_id === undefined ? null : { id: h.vuln_id, title: h.vuln_title || '', cve: h.vuln_cve || null, severity: h.vuln_severity || null },
        evidence: h.evidence || '',
        note: h.note || '',
        recorded_by: h.recorded_by || '',
        recorded_at: h.recorded_at || '',
        requests: requests,
        missing_evidence: requests.length === 0,
        /* Reproduction entry (new): with these three the user can replay and verify it */
        replay_cmd: replayCmd,
        /* real / synthesized / template  -  the UI and the report pick their wording from this (a template must not be called"just copy it") */
        replay_cmd_kind: replayCmdKind,
        /* Placeholders still unfilled in the template (an empty array means everything is filled in and it runs as-is) */
        replay_cmd_unfilled: replayCmdKind === 'template' && replayCmdUnfilled.length > 0 ? replayCmdUnfilled : undefined,
        /* Evidence screenshots: the representative images for this item (or group), at most 3  -  see #representativeShots */
        shots: [],
        replay_http: replayHttp,
        replay_http_synthesized: replayHttpSynthesized,
        /* Whether this message is a genuine same-day capture or was rebuilt from same-day commands/output (follow the evidence note when it says which) */
        replay_http_rebuilt: requests.length > 0 && /rebuilt|rebuilt|by the day’s.*(command|output)|same-day.*(command|output)|no raw capture retained|no raw capture retained/.test(String(requests[0].note || '')),
        /* Whether this score is"relies on HTTP interaction"obtained. The report uses this to decide whether to include a paste-ready message:
           a hard-synthesized message for a non-HTTP target (SMB/database/tunnel) is worthless; give a command line plus an explanation instead. */
        http_entry: isHttpEntry,
        /* How this reproduction entry came about:
             linked        -  a genuine capture of an explicitly linked finding
             auto          -  a genuine capture matched by target path (needs verification)
             request       -  the command-line equivalent derived from a genuine capture
             step          -  the real command taken from the attack step (not necessarily this step’s action)
             synthesized   -  built purely from the target URL (needs verification)
             template      -  the score point’s own action template (filled from this entry) */
        replay_source: requests.length > 0
          ? (capturedRequest !== '' ? (requests[0].source === 'linked' ? 'linked' : 'auto')
            : (replayCmdKind === 'from_step' ? 'step' : 'request'))
          : (replayCmdKind === 'from_step' ? 'step'
            : (replayCmdKind === 'template' ? 'template' : (replayCmd !== null || replayHttp !== null ? 'synthesized' : null))),
        /* Acceptance criteria / self-verification material / reproduction entry (from SCORE_CONFIRM, looked up by code) */
        confirm: confirm,
        confirm_missing: confirm === null,
        /* How it was obtained: steps (with commands and output) + finding + credential/entry; incomplete means the report cannot reproduce this step */
        trace: trace,
        how: trace.how,
        steps: trace.steps,
        credentials: trace.credentials,
        accesses: trace.accesses,
        webshells: trace.webshells,
        tunnels: trace.tunnels,
        incomplete: trace.complete !== true,
        gaps: trace.gaps,
      }
    })

    const summary = {
      count: items.length,
      points: items.reduce((n, x) => n + (x.counted ? x.points : 0), 0),
      withRequests: items.filter((x) => x.requests.length > 0).length,
      autoMatched: items.filter((x) => x.requests.some((r) => r.source === 'auto')).length,
      missingRequests: items.filter((x) => x.missing_evidence).length,
      /* Reproduction completeness: entries with both steps and commands / entries missing steps or commands */
      withSteps: items.filter((x) => x.steps.length > 0).length,
      withCommands: items.filter((x) => x.steps.some((s) => String(s.tool || '').trim() !== '')).length,
      incomplete: items.filter((x) => x.incomplete).length,
      credentials: items.reduce((n, x) => n + x.credentials.length, 0),
      tunnels: items.reduce((n, x) => n + x.tunnels.length, 0),
      /* Hits from self-registered/self-created accounts: not results, never written into the report */
      selfCreatedExcluded: selfCreatedRows.length,
      /* Duplicate account/database access hits on the same asset and port: the service is already maxed out, so repeats are not new results */
      serviceCappedExcluded: serviceCappedRows.length,
      /* Hits whose score point the user disabled: excluded exactly as the panel does (otherwise the two totals diverge) */
      disabledExcluded: rows.filter((h) => Number(h.self_created) !== 1 && isDisabledRow(h)).length,
      serviceCapped: serviceCappedRows.map((h) => ({
        id: h.id, point_name: h.point_name || h.code, code: h.code,
        service: serviceLabel(h), evidence: h.evidence || '', target: h.target || '',
        points: h.points || 0, recorded_at: h.recorded_at || '',
      })),
    }
    /* ── Entry merging: entries sharing the same score point plus the same action (the same batch of steps) that differ only by target ──────
       Typical case: one batch action takes 60 terminals. One entry per host turns the report into a running ledger (measured at 64% of the whole text),
       the reader ends up unable to find"how this step was actually done". Merge them into one entry plus a target ledger table,
       write the reproduction entry once; stack the host counts in a table. */
    const GROUP_MIN = Math.max(2, Number(options.groupMin) || 5)
    const stepKeyOf = (x) => (x.step_id === null || x.step_id === undefined ? '' : String(x.step_id))
    const items2 = (() => {
      const buckets = new Map()
      for (const x of items) {
        const k = x.point_id + '|' + stepKeyOf(x)
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push(x)
      }
      const out = []
      const done = new Set()
      for (const x of items) {
        if (done.has(x.id)) continue
        const k = x.point_id + '|' + stepKeyOf(x)
        const members = buckets.get(k) || [x]
        done.add(x.id)
        if (members.length < GROUP_MIN || stepKeyOf(x) === '') { out.push(x); continue }
        for (const m of members) done.add(m.id)
        /* The representative entry is the one whose evidence text appears most often (the mode), not the earliest one:
           an individual target in one batch action may need a different approach (measured: the first of 64 terminals used a domain-admin account),
           using it as the group description turns a special case into the rule. */
        /* Evidence text differs per host (each states its own IP/hostname), so first do"number normalization"then take the mode: 
           the GPO play for 64 terminals normalizes to one sentence, while the first host entry"use a domain admin account"the exception is not  - 
           so the representative entry lands with the majority. */
        const freq = new Map()
        const norm = (t) => String(t || '').replace(/[0-9]/g, '#')
        for (const m of members) {
          const k = norm(m.evidence)
          freq.set(k, (freq.get(k) || 0) + 1)
        }
        const rep = members.slice().sort((a, b) => (freq.get(norm(b.evidence)) || 0) - (freq.get(norm(a.evidence)) || 0)
          || String(a.recorded_at || '').localeCompare(String(b.recorded_at || '')))[0] || x
        out.push(Object.assign({}, rep, {
          is_group: true,
          group_size: members.length,
          /* The position of a merged entry in the chain follows"the earliest one"counts: a batch action counts from the moment the first host succeeds,
             using the representative entry timestamp makes the whole group drift in the chain (measured: the terminal group jumped between #12 and #15) */
          order_at: members.map((m) => String(m.recorded_at || '')).sort()[0] || rep.recorded_at,
          points: members.reduce((n, m) => n + m.points, 0),
          group_targets: members.map((m) => ({
            id: m.id, target: m.target, points: m.points, evidence: m.evidence, recorded_at: m.recorded_at,
          })),
        }))
      }
      return out
    })()

    /* ── Evidence screenshots: by"score point"take representative images (3 at most); grouped entries claim with the hits of all members together ──
       at delivery the most convincing thing is the image from that moment; but a batch score point has dozens of hits,
       one image per entry would drown the body, so take a representative image per point. */
    /* ⚠️ Representative images are chosen per **score point**, not per entry: six domain controllers under one score point means six entries,
       picking 3 per entry makes the same 3 images reappear 6 times in the body (measured: 22 body entries produced 58 images).
       Rule: pick at most 3 images per score point overall; an entry only shows"belongs to this hit"those few cards,
       a point-level image (one with no hit attached) hangs off that score point’s first entry. */
    const pointHitIds = new Map()
    for (const x of items2) {
      if (!pointHitIds.has(Number(x.point_id))) pointHitIds.set(Number(x.point_id), [])
      const list = pointHitIds.get(Number(x.point_id))
      for (const hid of (x.is_group ? (x.group_targets || []).map((g) => g.id) : [x.id])) {
        if (list.indexOf(hid) === -1) list.push(hid)
      }
    }
    const shotPicks = this.#representativeShots(id, Array.from(pointHitIds.entries()).map(([pid, ids]) => ({
      point_id: pid, hit_ids: ids,
    })), 3)
    const shotBriefOf = (sh) => ({
      id: Number(sh.id), url: this.shotUrlOf(id, sh), label: sh.label || '', note: sh.note || '',
      kind: sh.kind || 'screenshot', mime: sh.mime || 'image/png', bytes: Number(sh.bytes) || 0,
      width: sh.width === null || sh.width === undefined ? null : Number(sh.width),
      height: sh.height === null || sh.height === undefined ? null : Number(sh.height),
      target: sh.target || '', captured_at: sh.captured_at || '', source_ref: sh.source_ref || '',
    })
    const shotTotalByPoint = new Map()
    try {
      for (const row of db.prepare('SELECT point_id, COUNT(*) AS n FROM shot GROUP BY point_id').all()) {
        if (row.point_id !== null && row.point_id !== undefined) shotTotalByPoint.set(Number(row.point_id), Number(row.n))
      }
    } catch { /* ignore when an older database has no shot table */ }
    const seenPoint = new Set()
    for (const x of items2) {
      const pid = Number(x.point_id)
      const list = shotPicks.get(pid) || []
      const mine = new Set(x.is_group ? (x.group_targets || []).map((g) => g.id) : [x.id])
      const own = list.filter((sh) => sh.hit_id !== null && sh.hit_id !== undefined && mine.has(Number(sh.hit_id)))
      const pointLevel = list.filter((sh) => sh.hit_id === null || sh.hit_id === undefined)
      const isFirst = !seenPoint.has(pid)
      seenPoint.add(pid)
      x.shots = own.concat(isFirst ? pointLevel : []).map(shotBriefOf)
      x.shot_total = shotTotalByPoint.get(pid) || x.shots.length
    }
    /* Image paths in the report: defaults to **absolute paths** (so they render wherever the file is downloaded);
       use options.shotRef= when delivering the whole package'relative' make markdown go through `shots/xxx.png`,
       along with shots/ in the engagement directory is all that needs copying. */
    const shotRefOf = (sh) => (options.shotRef === 'relative'
      ? sh.url
      : join(this.shotsDirOf(id), String(sh.url).replace(/^shots\//, '')))

    /* ── Chain ordering: stage order (recon → internet → boundary → internal → target) plus action order within a stage ──
       ⚠️ ordinal is the **real position in the chain**, not the"which entry after filtering":`listStages` state in the comment
       "the UI ①②③ rendering and the report ordering both use it; never number them separately", number the stages first and then filter out empty ones,
       will take the stage-3"boundary breach"marked as ②  -  the attack chain page, the report page and the exported markdown all go wrong together,
       and once the chain view and the report body disagree, the deliverable loses its credibility. */
    const stageRows = this.listStages(id)
    const stageOrder = new Map(stageRows.map((s, i) => [s.code, i]))
    const stageOfItem = (x) => (x.stage_code && stageOrder.has(x.stage_code) ? x.stage_code : 'internet')
    const stepSeqOf = (x) => {
      const seqs = (x.steps || []).map((s) => Number(s.seq)).filter((n) => Number.isFinite(n))
      return seqs.length > 0 ? Math.min.apply(null, seqs) : Number.MAX_SAFE_INTEGER
    }
    const ordered = items2.slice().sort((a, b) => {
      const sa = stageOrder.has(stageOfItem(a)) ? stageOrder.get(stageOfItem(a)) : 99
      const sb = stageOrder.has(stageOfItem(b)) ? stageOrder.get(stageOfItem(b)) : 99
      if (sa !== sb) return sa - sb
      const ra = String(a.order_at || a.recorded_at || '')
      const rb = String(b.order_at || b.recorded_at || '')
      if (ra !== rb) return ra.localeCompare(rb)
      return stepSeqOf(a) - stepSeqOf(b)
    })
    ordered.forEach((x, i) => { x.chain_no = i + 1 })

    /* ── Preconditions: which finding this result was built on ──────────────────────────────
       Derive it from **text already in the database only**: this entry steps (commands/notes/output), credentials (source/how obtained/remarks)
       are concatenated with the evidence text into one corpus and checked for the target IP of another scored result  -  if it appears, that means
       "this one was built on that one’s shoulders"(e.g. the domain-controller credential came from an ES chat log → the domain-controller entry prerequisite is the ES entry).
       if it cannot be derived, write nothing; never invent dependencies. */
    const ipOfTarget = (t) => {
      const m = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/.exec(String(t || ''))
      return m === null || m[1] === '127.0.0.1' ? null : m[1]
    }
    const ipsIn = (t) => {
      const out = []
      const re = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/g
      let m
      while ((m = re.exec(String(t || ''))) !== null) if (m[1] !== '127.0.0.1') out.push(m[1])
      return out
    }
    /* Credentials used by this entry: use"passwords/accounts/hosts that appear in the evidence"to claim the record in the credential store. */
    const credsAllForDeps = this.listCredentials(id)
    const ownsCred = (x, c) => {
      /* ⚠️ Judging may only use"whatever this piece of evidence itself states", and credentials attached only by a trace **must not** be counted:
         trace is"same asset / same host"loose matching (a target of 10.1.2.142 would attach every credential whose host contains that address),
         using it as evidence would produce"the MySQL entry depends on the domain controller"conclusions like this. */
      const text = [x.evidence, x.note, x.gained, x.target].join('\n')
      const sv = String(c.secret_value || '').trim()
      if (sv.length >= 6 && text.indexOf(sv) !== -1) return true
      const un = String(c.username || '').trim()
      /* The account must"like an account"counts as a signature: a plain English word collides  -  measured: boundary entry evidence contained
         `default via 10.1.2.1`, so a Redis credential whose username is default was taken as the source for this entry,
         yield"the cross-boundary breakout depends on Redis". Only ones with digits/slashes/@ (employee IDs, domain accounts) are accepted. */
      const accountLike = (v) => /[\d\\@]/.test(v) || v.length >= 10
      if (un.length >= 6 && accountLike(un) && text.indexOf(un) !== -1) {
        /* Accounts are shared (one domain-admin account appears in dozens of evidence records), so the host must match too:
           the credential host is this entry target, or the credential host appears in this entry evidence. */
        const cip = ipOfTarget(c.host)
        if (cip === null) return true
        return cip === ipOfTarget(x.target) || text.indexOf(cip) !== -1
      }
      /* Do not use"the credential host appears in the evidence"to claim: the evidence for target 10.1.2.142 naturally mentions it,
         that would count every config-leak credential on the host as used by this entry (measured: it produced
         "the MySQL entry depends on the domain controller"). Only **signature strings** such as passwords or accounts are accepted. */
      return false
    }
    /* Precondition candidates = addresses mentioned directly in this entry evidence plus **the source pointer of the claimed credential**.
       in the credential’s tool/note"the first IP"is usually where this password/privilege came from
       (e.g. "pulled a password from the ES instance at 10.1.2.163:9200" → it came from that ES host;
        "smbclient //10.1.2.5/SYSVOL to pull startup scripts" → it came from the domain controller).
       Taking only the first IP is about precision: the tool field usually mentions other assets afterwards,
       taking everything would"the RabbitMQ password came from the application config"misjudged as"this depends on RabbitMQ". */
    for (const x of ordered) {
      /* Strong lead: where the credential used by this entry came from (the first IP in the credential tool/note).
         Weak lead: an address mentioned in passing in this entry evidence (a boundary entry writes the whole subnet list into evidence,
                 using it as dependency evidence would yield"the cross-boundary breakout depends on Redis"noise like this).
         consume strong leads first, and top up with weak leads only while under 3. */
      const strong = new Set()
      for (const c of credsAllForDeps.filter((v) => ownsCred(x, v))) {
        const a = ipOfTarget(c.tool)
        const b = ipOfTarget(c.note)
        if (a !== null) strong.add(a)
        if (b !== null) strong.add(b)
      }
      const weakText = [x.evidence, x.note, x.target].join('\n')
      const weak = new Map()
      for (const ip of ipsIn(weakText)) weak.set(ip, (weak.get(ip) || 0) + 1)
      /* Weak clues by"the number of times it is mentioned in this evidence"take the most-mentioned first: the host named most often is usually the key target of this result
         (the evidence of a boundary entry lists the whole subnet, so taking entries in document order hits an unrelated one first). */
      const pick = (get, size) => {
        const out = []
        for (const y of ordered) {
          if (y === x || y.point_id === x.point_id) continue
          const ip = ipOfTarget(y.target)
          if (ip === null || get(ip) === undefined) continue
          out.push({ y: y, w: size(ip) })
        }
        out.sort((a, b) => b.w - a.w)
        return out.slice(0, 3).map((v) => v.y)
      }
      const deps = pick((ip) => (strong.has(ip) ? 1 : undefined), () => 1)
      if (deps.length < 3) {
        for (const y of pick((ip) => weak.get(ip), (ip) => weak.get(ip) || 0)) {
          if (deps.length >= 3) break
          if (deps.indexOf(y) === -1) deps.push(y)
        }
      }
      x.deps = deps.map((y) => ({ no: y.chain_no, name: y.code, short: y.code, target: y.target }))
        .sort((a, b) => a.no - b.no)
      x._depIds = deps.map((y) => y.id)
    /* Environment prerequisite: every result outside the internet side is built on"channel"(tunnel / controlled entry), flag it in a separate sentence */
      x.needs_channel = stageOfItem(x) !== 'internet' && (x.tunnels || []).length > 0
    }
    /* Two entries that are each other prerequisites are withdrawn together (e.g. domain controller 445 and domain controller 389 on the same IP would each name the other):
       a report should rather omit a prerequisite than list"A depends on B, B depends on A"such a self-contradictory chain. */
    for (const x of ordered) {
      const kept = (x.deps || []).filter((d) => {
        const y = ordered.find((v) => v.chain_no === d.no)
        return y === undefined || (y._depIds || []).indexOf(x.id) === -1
      })
      x.deps = kept
    }
    for (const x of ordered) delete x._depIds

    /* ── reproduction entry classification: decides what the report gives"paste-ready packets"or"command line", and how the index table marks it ────
       · http     -  a real capture exists, or it was judged an HTTP entry and the request can be rebuilt → Burp / Yakit can replay it directly
       · cli      -  the real command (the one actually typed that day) → runnable in a terminal (non-HTTP protocols, where Burp/Yakit don’t apply)
       · method   -  only the standard reproduction action for that score point (no command retained) → describe the action honestly and never invent a command */
    const looksLikeHttpTarget = (t) => /^https?:\/\//i.test(String(t || '').trim())
    for (const x of ordered) {
      const captured = x.requests.length > 0 && String(x.requests[0].request || '').trim() !== ''
      /* ⚠️ Only"the target is itself an http(s) address""a real capture exists"before handing over packets.
 otherwise an unrelated curl on the same asset from a tunnel or database entry gets synthesized into the message (this really happened:
 `POST / HTTP/1. 1` + body `-` a fake message like this reproduces nothing when pasted into Yakit). */
      const httpOk = (captured
        || (looksLikeHttpTarget(x.target) && x.replay_http !== null && x.replay_http !== undefined))
      /* Command: a real command wins; a template command only counts once every placeholder is filled"a runnable command"use */
      const unfilled = x.replay_cmd_unfilled || []
      const cmdOk = x.replay_cmd !== null && x.replay_cmd !== undefined && String(x.replay_cmd).trim() !== ''
        && (x.replay_cmd_kind !== 'template' || unfilled.length === 0)
      x.repro_kind = httpOk ? 'http' : (cmdOk ? 'cli' : 'method')
      x.repro_http_captured = captured
      /* Reproduction notes for non-HTTP protocols (Burp/Yakit cannot send SMB/database/NFS; say why) */
      const cmd = String(x.replay_cmd || '')
      x.repro_nonhttp = x.repro_kind === 'cli'
        && /atexec|nxc |smbclient|impacket|secretsdump|mysql|redis-cli|showmount|mount |winrm|proxychains/.test(cmd)
    }

    /* Stage bucketing (shared by UI and body): buckets hold **merged** entries and their scores are merged totals */
    let cumulative = 0
    const stages = stageRows.map((st) => {
      const sItems = ordered.filter((x) => stageOfItem(x) === st.code)
      const pts = sItems.reduce((n, x) => n + (x.counted ? x.points : 0), 0)
      cumulative += pts
      return { code: st.code, name: st.name, color: st.color, goal: st.goal, transition: st.transition,
        ordinal: st.ordinal, points: pts, cumulative: cumulative, items: sItems }
    }).filter((st) => st.items.length > 0)

    /* ── markdown: for copy/download, and handy for agents to deliver directly ─
       structure by"the user wants to reproduce it"sorted by, not by"how completely we recorded it"sorted: 
         ⓪ Summary and reconciliation + reproduction index (the reviewer reads this first)
         ① Reproduction prerequisites (channel / credentials / tool access / tool capability limits)
         ② Attack chain (in dependency order, prerequisites marked)
         ③ Item-by-item detail (reproduction entry first, then the target ledger and the evidence index)
         ④ Score point notes (state the decision criteria and material requirements once, never per entry)
         ⑤ Appendix (asset, record and scoring reconciliation)
       ⚠️ Two length rules: keep the request body intact (Yakit must be able to replay it directly; truncation ruins it);
       the response body is for verification only: truncate to 1000 characters and state the length. */
    const md = []
    const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳']
    const AGENT_LABEL = (a) => ROLE_TITLES[a] || a || 'role not marked'
    const oneLine = (t, n) => String(t === null || t === undefined ? '' : t).replace(/\s*\n+\s*/g, ' ').trim().slice(0, n || 300)
    const shortName = (x) => POINT_SHORT_NAME[x.code] || x.point_name || x.code
    /* In early records `->` was written as `-&gt;`(leftover form escaping); restore it in the report, otherwise the target column is unreadable */
    /* Merged entries only show in the table"first host + host count", otherwise a 64-host list blows the index table apart */
    const targetBrief = (x) => (x.is_group
      ? String(x.target || '') + ' 等 ' + x.group_size + ' Objectives'
      : unesc(x.target))
    const unesc = (t) => String(t === null || t === undefined ? '' : t)
      .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    const block = (lang, text) => { md.push('```' + lang, String(text).replace(/\r/g, '').trim(), '```', '') }
    /* Truncation lands on a sentence/clause boundary: a raw slice would cut out"...the backend is 3 load balancers in rotation ("these half-sentences */
    const clipText = (t, n) => {
      const s0 = oneLine(t, n)
      if (s0.length < n) return s0
      for (const sep of ['.', ';', ')', ')', ',']) {
        const i = s0.lastIndexOf(sep)
        if (i > n * 0.5) return s0.slice(0, i + 1)
      }
      return s0
    }
    const targetName = (meta && meta.target_name) || id
    const httpCount = ordered.filter((x) => x.repro_kind === 'http').length
    const cliCount = ordered.filter((x) => x.repro_kind === 'cli').length
    const methodCount = ordered.filter((x) => x.repro_kind === 'method').length

    md.push('# ' + targetName + ' :: Report on the recovery of Red team results', '')
    md.push('> This report includes **scored results** only: each one gives a reproduction entry (a raw message that drops straight into Burp / Yakit,'
      + 'or command lines run through the tunnel), success criteria and the evidence index, ordered by attack-chain **dependency** with prerequisites marked.', '')

    /* ── ⓪ summary and reconciliation ──────────────────────────────────── */
    md.push('## 0. Summary and reconciliation', '')
    const shotItems = ordered.filter((x) => (x.shots || []).length > 0)
    const shotTotal = ordered.reduce((n, x) => n + (x.shots || []).length, 0)
    const shotReal = ordered.reduce((n, x) => n + (x.shots || []).filter((v) => v.kind !== 'card').length, 0)
    md.push('| Total score | Scored items | Replayable in Burp/Yakit | Command-line reproduction | Other methods | Evidence screenshots |', '| --- | --- | --- | --- | --- | --- |')
    md.push('| **' + summary.points + ' min** ' + ordered.length + ' Item ' + httpCount
      + ' Item ' + cliCount + ' Item ' + methodCount + ' Item ' + shotTotal + ' Chang/ ' + shotItems.length
      + ' Text' + (shotReal < shotTotal ? 'On site. ' + shotReal + ' Chang, the rest are extracts of evidence generated by the records)' : '') + ' |', '')
    md.push('### 0.1 Score point usage', '')
    md.push('| Score point | Hits | Points this run | Per-entry cap |', '| --- | --- | --- | --- |')
    const byPoint = new Map()
    for (const x of ordered) {
      const k = x.code
      if (!byPoint.has(k)) byPoint.set(k, { code: k, name: shortName(x), hits: 0, points: 0, cap: x.point_cap })
      const rec = byPoint.get(k)
      rec.hits += x.is_group ? x.group_size : 1
      rec.points += x.points
    }
    for (const rec of Array.from(byPoint.values()).sort((a, b) => b.points - a.points)) {
      md.push('| ' + rec.name + '´' + rec.code + '´) | ' + rec.hits + ' | +' + rec.points + ' Points '
        + (Number(rec.cap) > 0 ? Number(rec.cap) + ' points' + (rec.points >= Number(rec.cap) ? '(full)' : '') : ' - ') + ' |')
    }
    md.push('')
    md.push('### 0.2 Record and score reconciliation', '')
    md.push('- the score records in the database **' + rows.length + ' Rule**' + summary.count + ' Article**'
      + ' ** Merge with action entry text**' + ordered.length + ' Article** (one batch action + target account)'
      + '; plus **' + (summary.selfCreatedExcluded + summary.serviceCappedExcluded + summary.disabledExcluded)
      + ' Article ** Not counted (see below).')
    if (summary.serviceCappedExcluded > 0) {
      md.push('- Reason for exclusion: duplicated account/database privileges with the same port of the asset ' + summary.serviceCappedExcluded
        + ' Article (the maximum authority for the same service is counted and the repetition is no longer cumulative, see appendix 5.2).')
    }
    if (summary.selfCreatedExcluded > 0) md.push('- Reason for exclusion: self-registered/self-established account number ' + summary.selfCreatedExcluded + ' Article (the score is for the right of another person to exercise his or her rights).')
    if (summary.disabledExcluded > 0) md.push('- Reason for exclusion: the score point has been disabled ' + summary.disabledExcluded + ' Article.')
    const corrected = reportRows.filter((h) => /corrected|corrected/.test(String(h.note || '')))
    if (corrected.length > 0) {
      md.push('')
      md.push('> ** set correction**: ' + corrected.length + ' On the other hand, it is not possible to find out what happened to him.'
        + 'Scores below are the **corrected** values (the panel raw record said 16180, corrected to 16090):', '')
      for (const h of corrected) {
        md.push('- `' + (h.target || '') + '` ' + (h.point_name || h.code) + ' → **' + (h.points || 0) + ' Minutes** '
          + oneLine(h.note, 200))
      }
    }
    md.push('')
    md.push('### 0.3 Reproduction index', '')
    md.push('| # | Score point | Value | Target | Prerequisite | Reproduction entry |', '| --- | --- | --- | --- | --- | --- |')
    for (const x of ordered) {
      const dep = (x.deps || []).map((d) => '#' + d.no).join(',')
      const entry = x.repro_kind === 'http' ? 'Burp / Yakit message (§3.' + x.chain_no + ')'
        : (x.repro_kind === 'cli' ? 'command line (§3.' + x.chain_no + ')' : 'reproduction method (§3.' + x.chain_no + ')')
      md.push('| ' + x.chain_no + ' | ' + shortName(x) + ' | +' + x.points + ' | `' + oneLine(targetBrief(x), 60) + '` | '
        + (dep === '' ? (x.needs_channel ? 'channel (§1.1)' : ' - ') : dep) + ' | ' + entry + ' |')
    }
    md.push('')

    /* ── ① reproduction prerequisites ──────────────────────────────────── */
    const tunnelsAll = this.listTunnels(id)
    const shellsAll = this.listWebshells(id)
    const credsAll = credsAllForDeps
    /* "credentials used by this entry"then the credentials ownCred accepts (the evidence names a password/account) whose host falls on a scored target.
       skip the batch attached through trace: that is a loose same-asset match and would put interface tokens unrelated to this entry into the precondition table. */
    const scoredHosts = new Set(ordered.map((x) => ipOfTarget(x.target)).filter((v) => v !== null))
    const referencedCred = new Set()
    for (const x of ordered) for (const c of credsAll.filter((v) => ownsCred(x, v))) referencedCred.add(String(c.id))
    for (const c of credsAll) {
      const ip = ipOfTarget(c.host)
      if (ip !== null && scoredHosts.has(ip)) referencedCred.add(String(c.id))
    }
    const credRank = (c) => {
      const p = String(c.privilege || '')
      if (/domain-admin/.test(p)) return 0
      if (/local-admin|domain-admin|admin/.test(p)) return 1
      if (/db-|redis|mysql|system/.test(p)) return 2
      if (/sso|sharekey|api/.test(p)) return 3
      return 9
    }
    /* Exclude what the record already states"not verified / archive only"candidates  -  they are not reproducible entries, and listing them only misleads */
    const usablePool = credsAll.filter((c) => !/failed|unverified|archive only|not a valid credential|unknown|failed|unverified|archive-only|not usable as a valid credential/.test(String(c.note || '') + String(c.privilege || '')))
    const usefulCreds = usablePool
      .filter((c) => referencedCred.has(String(c.id)))
      .slice()
      .sort((a, b) => (referencedCred.has(String(b.id)) ? 1 : 0) - (referencedCred.has(String(a.id)) ? 1 : 0)
        || credRank(a) - credRank(b))
      .slice(0, 12)
    md.push('---', '')
    md.push('## 1. Reproduction prerequisites', '')
    md.push('> Build this section first; only then does the reproduction entry of each later item actually work.', '')
    md.push('### 1.1 Channel', '')
    if (tunnelsAll.length === 0) {
      md.push('no tunnel is registered for this engagement; internal entries need their own channel to the target.', '')
    } else {
      for (const t of tunnelsAll) {
        md.push('- **' + (t.kind || 'tunnel') + '**: Listening' + (t.listen || '') + '` entry point `' + (t.entry || '') + '`'
          + (t.entry_kind ? '(entry_kind=' + t.entry_kind + ')' : '')
          + (t.reach ? ' Katar ' + t.reach : '')
          + (String(t.status || '') !== '' ? ' Status ' + t.status : ''))
        if (t.command) md.push('  - Start order:')
        if (t.command) block('bash', t.command)
        if (t.note) md.push('  Note:' + clipText(t.note, 320))
      }
    }
    if (shellsAll.length > 0) {
      md.push('')
      md.push('**WebShell / session entries**', '')
      for (const w of shellsAll) {
        md.push('- `' + (w.url || '') + '` ' + (w.shell_type || '') + (w.pass_key ? ' Connect password ’' + w.pass_key + '`' : '')
          + (String(w.status || '') !== '' ? ' Status ' + w.status : '') + (w.note ? ' ' + clipText(w.note, 200) : ''))
      }
      md.push('')
    }
    md.push('### 1.2 Credentials', '')
    if (usefulCreds.length === 0) {
      md.push('no credentials are registered for this engagement.', '')
    } else {
      md.push('| Target | Account | Access | Source | How obtained |', '| --- | --- | --- | --- | --- |')
      for (const c of usefulCreds) {
        md.push('| `' + oneLine(c.host, 40) + '` | `' + oneLine(c.username, 40) + '` | ' + oneLine(c.privilege || ' - ', 30)
          + ' | ' + oneLine(c.source || ' - ', 40) + ' | `' + oneLine(c.tool || ' - ', 120) + '` |')
      }
      md.push('')
    }
    md.push('### 1.3 Tool integration', '')
    md.push('- **Burp Suite**: Settings **Networks  **SOCKS process ´127.0.0.1:<tunnel port>´I don’t know.'
      + 'And tick ”Use SONKS programme for DNS looksups”; it is sufficient to paste the entire report.', '')
    md.push('- **Yakit**: configure the same SOCKS5 (with auth) under downstream proxy / chained proxy,'
      + '“Repeater → paste the raw request” to send.', '')
    md.push('-** Command line**: ´proxychains4 -q -f <proxychains config>´ prefix to prefix to impacket / nxc / smbclient / mysql / redis-cli;'
      + 'HTTP surfaces are also available for ´curl --socks5-hostname <user>:<password>@127.0.0.1:<port>´.', '')
    md.push('### 1.4 Tool capability boundaries', '')
    md.push('| Target type | Protocol | Recommended tools |', '| --- | --- | --- |')
    md.push('| Web apps, admin panels, REST APIs (internal included) | HTTP / HTTPS | Burp Suite, Yakit (via a SOCKS upstream) |')
    md.push('| WebShell / tunnel | HTTP / WebSocket | Behinder, Godzilla, suo5 (see §1.1) |')
    md.push('|Windows Host, Domain Control, Shared |SMB / RPC / WinRM |´impacket-atexec´, ´nxc´, ´smbclient´, ´evil-winrm´, pywinrm (through proxychains)|')
    md.push('| MySQL / Redis / PostgreSQL | ´mysql´, ´redis-cli´, ´psql´ (through proxychains)')
    md.push('|NFS |´showmount´, ´mount -t nfs4´ (through proxychains or alleged host)')
    md.push('')
    md.push('> Burp / Yakit can only replay HTTP(S) and WebSocket. Protocols such as SMB, WinRM, databases and NFS'
      + 'reproduce with the command line as the table above describes  -  the matching report entry gives a command you can run directly.', '')

    /* ── ② attack chain (in dependency order) ──────────────────────────── */
    md.push('---', '')
    md.push('## 2. Attack chain (in dependency order)', '')
    md.push('> Serial number is the order of the document (by the time of acquisition during the attack chain phase 1 → 5, phase). ´prerequisite´ column, ”The results to be achieved before this step”'
      + 'Stage buckets sort by score-point type, so a prerequisite number **may be larger than this entry** (e.g. a cross-boundary breakthrough depends on taking the domain controller first, #16),'
      + 'just jump to it by number.', '')
    md.push('| # | Score point | Value | Target | Prerequisite |', '| --- | --- | --- | --- | --- |')
    for (const x of ordered) {
      const dep = (x.deps || []).map((d) => '#' + d.no + ' ' + (POINT_SHORT_NAME[d.name] || d.name)).join(',')
      md.push('| ' + x.chain_no + ' | ' + shortName(x) + ' | +' + x.points + ' | `' + oneLine(targetBrief(x), 60) + '` | '
        + (dep === '' ? (x.needs_channel ? 'channel (§1.1)' : ' - ') : dep) + ' |')
    }
    md.push('')
    for (const st of stages) {
      md.push('- ' + st.name + ':' + st.items.length + ' Item +' + st.points + ' min (cumulative +' + st.cumulative + ' Minutes)')
    }
    md.push('')

    /* ── ③ itemized detail ─────────────────────────────────────────────── */
    md.push('---', '')
    md.push('## 3. Entry-by-entry detail', '')
    md.push('> Ordered by attack-chain stage ① → ⑤ (the stage number is the real position in the chain); within a stage, by action order,'
      + 'Serial number ´3.N´ corresponds to the previous duplicate index one.', '')
    let lastStage = null
    for (const x of ordered) {
      const st = stageOfItem(x)
      if (st !== lastStage) {
        lastStage = st
        const sr = stages.find((v) => v.code === st)
        if (sr !== undefined) {
          const circled = (CIRCLED[sr.ordinal - 1] || '')
          md.push('## ' + circled + ' ' + sr.name + '(' + sr.items.length + ' Item +' + sr.points + ' Minutes)', '')
        }
      }
      const depTxt = (x.deps || []).map((d) => '#' + d.no + ' ' + (POINT_SHORT_NAME[d.name] || d.name)
        + '´' + oneLine(d.target, 40) + '´)').join(',')
      md.push('### 3.' + x.chain_no + ' ' + shortName(x) + ' · `' + oneLine(targetBrief(x), 80) + '´**+' + x.points + ' Minutes**', '')
      md.push('- **Score point**: ' + (x.point_name || '') + ' `' + x.code + '`'
        + (x.point_rule ? ' Rule ' + x.point_rule : '')
        + (x.point_tier ? ' Slot ' + oneLine(x.point_tier, 40) : '')
        + (Number(x.point_cap) > 0 ? ' Single cap ' + x.point_cap + ' points' : ''))
      if (x.is_group) md.push('- ** This entry contains ' + x.group_size + ' Targets** (same action mass hits, list by table and below)')
      if (x.gained) md.push('- **Obtained**: ' + oneLine(x.gained, 120))
      if (x.is_group) {
        const list = (x.group_targets || []).map((g) => '`' + g.target + '`')
        md.push('** Result**: Same action in ' + x.group_size + ' The same results were achieved for each of the objectives (see para.'
          + list[0] + ' ... ' + list[list.length - 1] + '), see the table and evidence index below for per-host output')
      } else if (x.evidence) {
        md.push('- **Result**: ' + oneLine(x.evidence, 400))
      }
      if (x.confirm && x.confirm.need) md.push('- **Criteria**: ' + oneLine(x.confirm.need, 160))
      md.push('- **Prerequisites**: ' + (depTxt !== '' ? depTxt : (x.needs_channel ? 'channel (see §1.1)' : 'none (chain start)')))
      md.push('')

      /* Reproduction entry: ① HTTP message (ready to replay) ② command line ③ reproduction notes */
      md.push('#### Reproduction', '')
      if (x.repro_kind === 'http') {
        const lead = (x.repro_http_captured && x.replay_http_rebuilt !== true)
          ? '**Original request** (the real capture from that day  -  copy it whole → Burp Repeater / Yakit Paste raw request → send)'
          : (x.repro_http_captured
              ? '**rebuilt message** (the same-day request was not kept byte for byte; this one is rebuilt from same-day commands and output, with fields filled from the target and credentials)'
              : '**equivalent message** (rebuilt from the actual same-day commands; no raw capture was retained, and fields are filled from the target and credentials)')
        md.push(lead + ':', '')
        block('http', x.replay_http)
        if (x.requests.length > 0 && x.requests[0].response) {
          const full = String(x.requests[0].response)
          md.push('**server response** (' + (x.requests[0].status === null || x.requests[0].status === undefined
            ? 'status not recorded' : 'HTTP ' + x.requests[0].status) + '):', '')
          md.push('```http', full.replace(/\r/g, '').trim().slice(0, 1000)
            + (full.length > 1000 ? '\n... ' + full.length + ' Character, full content in the evidence repository)' : ''), '```', '')
        }
        if (x.requests.length > 1) md.push('> Other ' + (x.requests.length - 1) + ' The evidence is available in the evidence bank.', '')
        /* The curl equivalent of the same action is given too: some people run commands directly, others live in Repeater */
        if (x.replay_cmd !== null && x.replay_cmd !== undefined && String(x.replay_cmd).trim() !== '') {
          md.push('**Command-line equivalent** (matches the message above):', '')
          block('bash', x.replay_cmd)
        }
      }
      if (x.repro_kind === 'cli') {
        const lead = (x.replay_cmd_kind === 'real' || x.replay_cmd_kind === 'linked')
          ? '**Command line** (the command actually run for this action that day; re-runnable as-is)'
          : (x.replay_cmd_kind === 'synthesized' ? '**Command-line equivalent** (derived from the message above; address and method match the message)'
            : '**Command line** (taken from that day’s attack step)')
        md.push(lead + ':', '')
        block('bash', x.replay_cmd)
        if (x.repro_nonhttp) {
          md.push('> This action runs over SMB / RPC / database / file-share protocols, which Burp and Yakit cannot replay directly;'
            + 'follow §1.3: run it through proxychains on the tunnel.', '')
        }
      }
      if (x.repro_kind === 'method') {
        md.push('**Reproduction method**: ' + ((x.confirm && x.confirm.replay)
          ? oneLine(x.confirm.replay, 200)
          : 'reproduce the same action on the target per that score point’s criteria and keep the output.'), '')
        if ((x.steps || []).length > 0) {
          md.push('> See “how it was done” below for the same-day action highlights; no command was kept separately, so replay the action against the target.', '')
        }
      }

      /* Evidence screenshots: an image beats ten lines of prose; kind=card ones must state"generated", and must not pass as a live screenshot */
      if ((x.shots || []).length > 0) {
        const shotNote = []
        if (x.shot_total > x.shots.length) shotNote.push('It’s time to score. ' + x.shot_total + ' Zhang, take this to represent ' + x.shots.length + ' 张')
        if (x.is_group) shotNote.push('Group ' + x.group_size + ' Objectives')
        md.push('**Evidence screenshots**' + (shotNote.length > 0 ? '(' + shotNote.join(';') + ')' : '') + ':', '')
        for (const sh of x.shots) {
          const alt = String(sh.label || ('Evidence ' + sh.id)).replace(/[\[\]]/g, '')
          md.push('![' + alt + '](' + shotRefOf(sh) + ')', '')
          const cap = []
          if (sh.label) cap.push(sh.label)
          else if (sh.target) cap.push('`' + sh.target + '`')
          if (sh.kind === 'card') cap.push('**Evidence excerpt generated from that day’s records (not a live screenshot)**')
          if (sh.captured_at) cap.push(String(sh.captured_at).replace('T', ' ').slice(0, 16))
          if (sh.source_ref) cap.push('Original file ´' + oneLine(sh.source_ref, 120) + '`')
          if (sh.note) cap.push(oneLine(sh.note, 160))
          if (cap.length > 0) md.push('> ' + cap.join(' · '), '')
        }
        md.push('')
      } else if (Number(x.shot_total) > 0) {
        /* This entry got no representative image (the images for its score point already appeared in an earlier entry)  -  point to where they are so nobody thinks they were missed */
        md.push('> For a cross-reference to this article, see the representative of the score point (same score point) ' + x.shot_total + ' Zhang, each score point of the report is displayed at a maximum of 3.', '')
        md.push('')
      }

      /* Target ledger (merged entries): one line per host, with per-host evidence */
      if (x.is_group) {
        md.push('**Target ledger (' + x.group_size + ' * Reissued for technical reasons.', '')
        md.push('| # | Target | Result | Scored |', '| --- | --- | --- | --- |')
        const brief = (ev) => {
          const m = /\uff08([^\uff09]{1,60})\uff09/.exec(String(ev || ''))
          if (m !== null) return oneLine(m[1], 60)
          return oneLine(ev, 80)
        }
        ;(x.group_targets || []).forEach((g, gi) => {
          md.push('| ' + (gi + 1) + ' | `' + g.target + '` | ' + brief(g.evidence) + ' | +' + g.points + ' |')
        })
        const extra = summary.serviceCapped.filter((c) => c.code === x.code)
        if (extra.length > 0) {
          md.push('')
          md.push('> Other ' + extra.length + ' The station received the same privileges but did not score (striped):'
            + extra.map((c) => '`' + c.target + '`').join(',') + ', see appendix 5.2.', '')
        }
        md.push('')
      }

      /* How it was done: the action steps (with the real command and its output) */
      const evFiles = Array.from(new Set((x.steps || []).map((s) => String(s.evidence_ref || '').trim()).filter((v) => v !== '')))
      if ((x.steps || []).length > 0 || x.how || x.vuln || evFiles.length > 0) {
        md.push('#### Action log', '')
        if (x.how) md.push('> ' + oneLine(x.how, 240), '')
        ;(x.steps || []).forEach((s, si) => {
          md.push('**' + (si + 1) + '. ' + oneLine(s.title || '(unnamed action)', 80) + '**'
            + (s.agent ? '  -  ' + AGENT_LABEL(s.agent) : '')
            + (s.inferred ? ' :: (based on the same assets)' : ''))
          if (s.detail) md.push('- ' + oneLine(s.detail, 400))
          if (s.result) md.push('- Output: ' + oneLine(s.result, 300))
          if (s.tool && String(s.tool).trim() !== String(x.replay_cmd || '').trim()) {
            md.push('- Command: ')
            md.push('  ```bash', '  ' + String(s.tool).replace(/\r/g, '').trim().slice(0, 1500), '  ```')
          }
          if (s.evidence_ref) md.push('- Evidence: ´' + oneLine(s.evidence_ref, 200) + '`')
        })
        md.push('')
      }
      /* Per-entry credentials keep only"only the ones this entry actually used": a trace attaches every credential on the same asset,
         that is a loose view meant for the UI; hanging a string of unrelated endpoint tokens on the report only makes its authenticity doubtful. */
      const itemCreds = credsAll.filter((c) => ownsCred(x, c)
        || (ipOfTarget(c.host) !== null && ipOfTarget(c.host) === ipOfTarget(x.target)))
      if (itemCreds.length > 0) {
        md.push('**Credentials**: ' + itemCreds.map((c) => '`' + (c.host || '') + '` ' + (c.username || ' - ')
          + (c.privilege ? '(' + c.privilege + ')' : '') + ' Source:' + (c.source || 'unmarked')).join('<br>'), '')
      }
      if ((x.webshells || []).length > 0) {
        md.push('**WebShell**: ' + x.webshells.map((w) => '`' + (w.url || '') + '` ' + (w.shell_type || '')
          + (w.pass_key ? ' Key ´' + w.pass_key + '`' : '')).join('<br>'), '')
      }
      if ((x.tunnels || []).length > 0) {
        md.push('**Channel**: ' + x.tunnels.map((t) => '`' + (t.kind || '') + '` listen `' + (t.listen || '')
          + '`').join('<br>'), '')
      }
      const meta2 = []
      if (x.vuln) meta2.push('Hole ' + (x.vuln.cve ? x.vuln.cve + ' ' : '') + oneLine(x.vuln.title, 80))
      if (x.recorded_at) meta2.push('Access ' + String(x.recorded_at).replace('T', ' ').slice(0, 16)
        + (x.recorded_by ? '(' + AGENT_LABEL(x.recorded_by) + ')' : ''))
      if (Number(x.point_cap) > 0) {
        const used = byPoint.get(x.code) ? byPoint.get(x.code).points : x.points
        meta2.push('The points are in use. ' + used + '/' + x.point_cap + ' points')
      }
      if (meta2.length > 0) md.push('> ' + meta2.join(' · '), '')
      md.push('')
    }

    /* ── ④ Score point notes (acceptance criteria and material requirements are stated only once) ──────────────────────── */
    md.push('---', '')
    md.push('## 4. Score point notes', '')
    md.push('> The body no longer repeats these rules for every entry. General rules: access counts once at the highest level (G1), data results score separately (G2),'
      + 'caps apply per single defending unit (G3), terminals and devices score per host (G4), and proof material follows G7.', '')
    md.push('| Score point | Rule / tier | Acceptance criteria | Required material | Standard reproduction action |', '| --- | --- | --- | --- | --- |')
    for (const rec of Array.from(byPoint.values()).sort((a, b) => b.points - a.points)) {
      const c = scoreConfirmOf(rec.code) || {}
      const sample = ordered.find((x) => x.code === rec.code) || {}
      md.push('| ' + rec.name + '´' + rec.code + '´) | '
        + (sample.point_rule ? 'Rule ' + sample.point_rule + ' ' : '') + oneLine(sample.point_tier || ' - ', 50) + ' | '
        + oneLine(c.need || ' - ', 160) + ' | ' + oneLine(c.proof || ' - ', 160) + ' | '
        + '`' + oneLine(c.replay || ' - ', 140) + '` |')
    }
    md.push('')

    /* ── ⑤ appendix ────────────────────────────────────────────────────── */
    /* Asset list used for reconciliation: assets explicitly attached by hits/steps ∪ **the asset matching the score target IP**.
       the latter is essential  -  most hits record"target address"without attaching an asset_id,
       collecting by asset_id alone leaves only a handful of hosts in the appendix, and the numbers fail to reconcile at review. */
    const assetsTouched = new Set(
      ordered.flatMap((x) => [x.asset_id, ...(x.steps || []).map((s) => s.asset_id)])
        .filter((v) => v !== null && v !== undefined),
    )
    const targetIps = Array.from(new Set(ordered.map((x) => ipOfTarget(x.target)).filter((v) => v !== null)))
    if (targetIps.length > 0) {
      const phIp = targetIps.map(() => '?').join(',')
      for (const a of db.prepare('SELECT id FROM asset WHERE ip IN (' + phIp + ')').all(...targetIps)) assetsTouched.add(a.id)
    }
    const assetsTouchedList = Array.from(assetsTouched)
    if (assetsTouchedList.length > 0) {
      const ph = assetsTouchedList.map(() => '?').join(',')
      const rowsA = db.prepare(`SELECT a.id, a.ip, a.primary_name, a.discovered_at, a.first_seen, a.last_seen,
          a.test_status, a.priority, COALESCE(a.scope, (${SCOPE_SQL})) AS scope
        FROM asset a WHERE a.id IN (${ph}) ORDER BY a.discovered_at, a.id`).all(...assetsTouchedList)
      md.push('---', '')
      md.push('## 5. Appendix', '')
      md.push('### 5.1 Assets covered by this report (with discovery time)', '')
      md.push('| Asset | Name | Internal/External | Discovered | Last collected |')
      md.push('| --- | --- | --- | --- | --- |')
      for (const a of rowsA) {
        md.push('| `' + (a.ip || '') + '` | ' + (a.primary_name || ' - ')
          + ' | ' + (a.scope === 'internal' ? 'internal network' : 'external network')
          + ' | ' + (a.discovered_at ? String(a.discovered_at).replace('T', ' ').slice(0, 19) : ' - ')
          + ' | ' + (a.last_seen ? String(a.last_seen).replace('T', ' ').slice(0, 19) : ' - ') + ' |')
      }
      md.push('')
    }
    if (summary.serviceCapped.length > 0) {
      md.push('### 5.2 Duplicate records that scored nothing (service already at cap)', '')
      md.push('| Target | Score point | Recorded value | Recorded at |', '| --- | --- | --- | --- |')
      for (const c of summary.serviceCapped) {
        md.push('| `' + (c.target || c.service || '') + '` | ' + (c.point_name || c.code) + ' | '
          + (c.points || 0) + ' | ' + String(c.recorded_at || '').replace('T', ' ').slice(0, 16) + ' |')
      }
      md.push('')
    }
    return { items: items2, stages, summary, markdown: md.join('\n'), target: targetName }
  }

  /**
   * Score chain: flatten score_hit into one chain by time, containing only"score"related items, with no recon log mixed in.
   * The score chain view on the attack chain page uses it.
   */
  scoreChain(id, f = {}) {
    const db = this.db(id)
    const limit = Math.min(Number(f.limit) || 500, 2000)
    const items = db.prepare(`SELECT h.id, h.point_id, h.asset_id, h.vuln_id, h.step_id, h.target,
        h.evidence, h.note, h.self_created, h.port, h.recorded_by, h.recorded_at,
        p.code, p.name AS point_name, p.category, p.points AS point_default, p.points, p.enabled, h.points AS hit_points, h.multiplier, h.stage_code,
        a.ip AS asset_ip, v.title AS vuln_title, v.cve AS vuln_cve
      FROM score_hit h
      LEFT JOIN score_point p ON p.id = h.point_id
      LEFT JOIN asset a ON a.id = h.asset_id
      LEFT JOIN vuln v ON v.id = h.vuln_id
      ORDER BY h.recorded_at, h.id LIMIT ?`).all(limit)
    /* Every step"which action it came from": ① explicitly linked steps ② the most recent step on the same asset (flagged as inferred) */
    const stepById = new Map(db.prepare('SELECT id, seq, stage, title, detail, asset_id, point_id, recorded_at FROM attack_step').all().map((x) => [x.id, x]))
    const stepsByAsset = new Map()
    for (const st of stepById.values()) {
      if (st.asset_id === null || st.asset_id === undefined) continue
      if (!stepsByAsset.has(st.asset_id)) stepsByAsset.set(st.asset_id, [])
      stepsByAsset.get(st.asset_id).push(st)
    }
    for (const list of stepsByAsset.values()) list.sort((a, b) => String(a.recorded_at).localeCompare(String(b.recorded_at)))
    for (const it of items) {
      let step = it.step_id !== null && it.step_id !== undefined ? stepById.get(it.step_id) : undefined
      let inferred = false
      if (step === undefined) {
        step = Array.from(stepById.values()).find((x) => x.point_id === it.point_id && x.asset_id === it.asset_id)
      }
      if (step === undefined && it.asset_id !== null && it.asset_id !== undefined) {
        const cands = (stepsByAsset.get(it.asset_id) || []).filter((x) => String(x.recorded_at) <= String(it.recorded_at))
        if (cands.length > 0) { step = cands[cands.length - 1]; inferred = true }
      }
      it.action = step === undefined ? null : { id: step.id, seq: step.seq, stage: step.stage, title: step.title, detail: step.detail }
      it.action_inferred = inferred
    }
    /* Scoring basis (identical to listScorePoints so report and panel scores never diverge):
       ① self-registered/self-created accounts score nothing (kept only as a process trace);
       ② dedupe by the score point dedup_scope (same target/same system/same service keeps only the highest entry, or accumulates per host);
       ③ Apply rule caps by rule + cap; anything beyond scores nothing. */
    const chainMeta = loadScoreMeta(db)
    const chainNames = loadAssetNames(db)
    /* Effective score of this hit: **the tier carried by the hit wins** (a single merged entry may hold several tiers, e.g. admin 50 / normal 10).
       scoreChain SQL uses the two aliases hit_points / point_default to select the two columns separately: taking h.points directly would be
       shadowed by a same-named p.points, the tier decision on the attack chain page comes out exactly inverted. */
    const chainPointsOf = (it) => hitPointsOf({
      points: Number(it.hit_points) || Number(it.point_default) || 0,
      multiplier: it.multiplier,
      code: it.code,
    })
    const chainEval = evaluateScoreBoard(db, items.map((it) => Object.assign({}, it, { points: chainPointsOf(it) })),
      { meta: chainMeta, names: chainNames, enabledOnly: true })
    const cappedChain = { items: chainEval.items }
    const capFlagById = chainEval.byId
    const seenOf = new Map()
    for (const it of items) {
      it.self_created = Number(it.self_created) === 1
      const flag = capFlagById.get(it.id)
      it.capped = flag !== undefined && flag.capped === true
      it.port = normalizePort(it.port) ?? parseTargetPort(it.target)
      const meta = chainMeta.get(String(it.code)) || {}
      it.service = meta.dedup_scope === 'none' ? null : serviceLabel(it)
      it.capped_reason_kind = flag === undefined ? null : flag.capped_reason_kind
      it.rule = meta.rule ?? null
      it.rule_cap = meta.cap || 0
      /* The score this hit exposes = its own tier score, falling back to the score point default when absent */
      it.point_default = Number(it.point_default) || 0
      it.points = chainPointsOf(it)
      it.capped_reason = it.capped
        ? scoreCapReasonText(Object.assign({}, it, { rule_cap: meta.cap || 0 }), flag.capped_by_points)
        : null
      const seen = seenOf.get(it.point_id) || 0
      if (!it.self_created && !it.capped) seenOf.set(it.point_id, seen + 1)
      it.nth_of_point = seen + 1
      /* Hits on disabled score points do not score (consistent with panel and report: enabledOnly) */
      it.counted = it.self_created !== true && it.capped !== true && !chainEval.disabledIds.has(it.id)
    }
    /* Aggregate by score point to produce"which are not taken yet", so gaps are visible at a glance */
    const points = db.prepare('SELECT id, code, name, category, points, enabled FROM score_point ORDER BY sort_order, id').all()
    const hitPointIds = new Set(items.map((x) => x.point_id))
    const achieved = points.filter((p) => hitPointIds.has(p.id) && p.enabled === 1)
    const missing = points.filter((p) => !hitPointIds.has(p.id) && p.enabled === 1)
    /* ── Attack chain: chain the scores into five stages by attack-surface location and report cumulative scores ────────────── */
    const assetIds = Array.from(new Set(items.map((x) => x.asset_id).filter((v) => v !== null && v !== undefined)))
    const assetInfo = new Map()
    if (assetIds.length > 0) {
      const ph = assetIds.map(() => '?').join(',')
      const rows = db.prepare(`SELECT a.id, a.ip, a.segment_cidr, COALESCE(a.scope, (${SCOPE_SQL})) AS scope, a.state, a.priority,
          (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') AS open_ports,
          (SELECT COUNT(*) FROM vuln v WHERE v.asset_id = a.id AND v.status IN ('confirmed','exploited')) AS vulns
        FROM asset a WHERE a.id IN (${ph})`).all(...assetIds)
      for (const row of rows) assetInfo.set(row.id, row)
    }
    /* Which stage each score falls into: derived automatically (explicit stage_code > type override > asset internal/external > target address) */
    for (const it of items) {
      const info = it.asset_id !== null && it.asset_id !== undefined ? assetInfo.get(it.asset_id) : undefined
      it.stage_code = scoreStageOf(
        { stage_code: it.stage_code, code: it.code, target: it.target },
        info ? info.scope : undefined,
      )
    }
    const assetChip = (id) => {
      const a = assetInfo.get(id)
      if (a === undefined) return null
      return {
        id: a.id, ip: a.ip, segment_cidr: a.segment_cidr, scope: a.scope, state: a.state,
        priority: a.priority, open_ports: a.open_ports, vulns: a.vulns,
      }
    }
    /* Attack steps counted per stage (the attack chain only looks at"how many actions per stage", without expanding the details) */
    const stepsByStage = new Map()
    try {
      for (const row of db.prepare('SELECT stage, stage_code FROM attack_step LIMIT 5000').all()) {
        const code = row.stage_code || LEGACY_STAGE_MAP[row.stage] || 'recon'
        stepsByStage.set(code, (stepsByStage.get(code) || 0) + 1)
      }
    } catch { /* ignore */ }
    /* Real tunnels from the session tunnel table: hard evidence for the boundary breakthrough stage */
    let tunnels = []
    try {
      tunnels = db.prepare('SELECT id, kind, listen, entry, reach, entry_kind, status, note FROM tunnel ORDER BY id DESC LIMIT 50').all()
        .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind), entry_kind_label: TUNNEL_ENTRY_KINDS[t.entry_kind] || null }))
    } catch { tunnels = [] }
    /* Only a tunnel that truly crosses the engagement boundary counts"boundary breach"as hard evidence; one opened on your own VPS or self-built server does not count */
    const legitTunnels = tunnels.filter((t) => t.legit === true)
    const selfOnlyTunnels = tunnels.filter((t) => t.legit === false)

    const stageDefs = this.listStages(id)
    let cumulative = 0
    const stages = stageDefs.map((st, si) => {
      const sItems = items.filter((x) => x.stage_code === st.code)
      const pts = sItems.reduce((n, x) => n + (x.counted ? (x.points || 0) : 0), 0)
      cumulative += pts
      /* Assets involved in this stage (deduplicated). The recon stage gives"every asset that earned points", and the remaining stages give their own */
      const ids = st.code === 'recon'
        ? Array.from(new Set(items.map((x) => x.asset_id).filter((v) => v !== null && v !== undefined)))
        : Array.from(new Set(sItems.map((x) => x.asset_id).filter((v) => v !== null && v !== undefined)))
      const assets = ids.map(assetChip).filter(Boolean).map((a) => {
        const mine = items.filter((x) => x.asset_id === a.id)
        return Object.assign({}, a, {
          points: mine.reduce((n, x) => n + (x.counted ? (x.points || 0) : 0), 0),
          hits: mine.length,
          /* Which stage this asset scores in (one asset can be hit from both the internal and the external side) */
          stage_code: mine.length > 0 ? mine[0].stage_code : st.code,
        })
      }).sort((a, b) => b.points - a.points || b.hits - a.hits)
      return Object.assign({}, st, {
        ordinal: si + 1,
        items: sItems,
        hits: sItems.length,
        counted: sItems.filter((x) => x.counted).length,
        points: pts,
        cumulative: cumulative,
        assets: assets,
        assetCount: assets.length,
        tunnels: st.code === 'boundary' ? legitTunnels : [],
        tunnels_self_only: st.code === 'boundary' ? selfOnlyTunnels : [],
        steps: stepsByStage.get(st.code) || 0,
      })
    })

    const scores = this.listScorePoints(id)
    return {
      items,
      stages,
      achieved,
      missing,
      summary: {
        hits: items.length,
        /* Scoring basis matches the score panel: no cap within a class, accumulating per hit */
        points: scores.summary.achievedPoints,
        totalPoints: scores.summary.totalPoints,
        countedHits: scores.summary.countedHits,
        achievedCount: achieved.length,
        missingCount: missing.length,
        missingPoints: missing.reduce((n, p) => n + (p.potential || p.points || 0), 0),
        selfCreatedHits: scores.summary.selfCreatedHits || 0,
        /* Count of duplicate hits on the same asset and port that were capped per service and did not score (account / database access) */
        serviceCappedHits: scores.summary.serviceCappedHits || 0,
        tunnelsLegit: legitTunnels.length,
        tunnelsSelfOnly: selfOnlyTunnels.length,
      },
    }
  }

  /** Session overview: a one-screen summary for the UI and the prompts (with online/offline counts). */
  sessionSummary(id) {
    const db = this.db(id)
    const shells = db.prepare(`SELECT w.*, a.ip AS asset_ip FROM webshell w
      LEFT JOIN asset a ON a.id = w.asset_id ORDER BY w.id DESC`).all()
    const tunnels = db.prepare(`SELECT t.*, a.ip AS asset_ip, w.url AS webshell_url FROM tunnel t
      LEFT JOIN asset a ON a.id = t.asset_id LEFT JOIN webshell w ON w.id = t.webshell_id ORDER BY t.id DESC`).all()
      .map((t) => Object.assign({}, t, { legit: tunnelIsLegit(t.entry_kind), entry_kind_label: TUNNEL_ENTRY_KINDS[t.entry_kind] || null }))
    const creds = db.prepare('SELECT COUNT(*) AS n FROM credential').get()
    const access = db.prepare('SELECT COUNT(*) AS n FROM access_session').get()
    return {
      webshells: shells, tunnels,
      totals: {
        webshells: shells.length,
        webshellsOnline: shells.filter((s) => s.status === 'online').length,
        tunnels: tunnels.length,
        tunnelsActive: tunnels.filter((s) => s.status === 'active').length,
        /* Only a channel that crosses the engagement boundary counts as breakthrough proof (one opened on your own VPS/self-hosted server does not) */
        tunnelsLegit: tunnels.filter((s) => s.legit === true).length,
        tunnelsSelfOnly: tunnels.filter((s) => s.legit === false).length,
        credentials: creds ? creds.n : 0,
        access: access ? access.n : 0,
      },
    }
  }

  /**
   * Live connectivity testing (host-plane only: agents run in a sandbox, so only this side can open connections directly).
   * One parameterless GET to the WebShell; one TCP connection through the tunnel.
   * Results are written back to status / last_check / latency_ms / check_note.
   */
  async probeSessions(id, options = {}) {
    const timeout = Math.min(Math.max(Number(options.timeoutMs) || 6000, 1000), 20000)
    const out = { webshells: [], tunnels: [], checkedAt: nowIso() }

    for (const s of this.listWebshells(id, { limit: 500 })) {
      const started = Date.now()
      let status = 'offline'
      let note = ''
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeout)
        const res = await fetch(s.url, { method: 'GET', redirect: 'manual', signal: controller.signal })
        clearTimeout(timer)
        status = res.status < 500 ? 'online' : 'offline'
        note = `HTTP ${res.status}`
      } catch (error) { note = probeFailureNote(error, timeout) }
      const latency = Date.now() - started
      try {
        this.updateWebshell(id, s.id, { status, last_check: nowIso(), latency_ms: latency, check_note: note })
      } catch { /* ignore */ }
      out.webshells.push({ id: s.id, url: s.url, status, note, latency_ms: latency })
    }

    for (const t of this.listTunnels(id, { limit: 500 })) {
      const target = String(t.listen || '').replace(/^socks5:\/\//, '').replace(/^https?:\/\//, '')
      const started = Date.now()
      let status = 'down'
      let note = ''
      if (target === '') {
        note = 'missing listen address, cannot probe'
      } else {
        const idx = target.lastIndexOf(':')
        const host = idx > 0 ? target.slice(0, idx) : '127.0.0.1'
        const port = Number(idx > 0 ? target.slice(idx + 1) : target)
        if (!Number.isFinite(port) || port <= 0) {
          note = `cannot parse port: ${t.listen}`
        } else {
          note = await new Promise((resolve) => {
            let done = false
            const socket = tcpConnect({ host, port })
            const finish = (ok, text) => {
              if (done) return
              done = true
              try { socket.destroy() } catch { /* ignore */ }
              resolve(ok ? '' : text)
            }
            socket.setTimeout(timeout)
            socket.on('connect', () => { status = 'active'; finish(true, '') })
            socket.on('timeout', () => { finish(false, `timeout >${timeout}ms`) })
            socket.on('error', (error) => { finish(false, probeFailureNote(error, timeout)) })
          })
        }
      }
      const latency = Date.now() - started
      try {
        this.updateTunnel(id, t.id, { status, last_check: nowIso(), latency_ms: latency, check_note: note })
      } catch { /* ignore */ }
      out.tunnels.push({ id: t.id, kind: t.kind, listen: t.listen, status, note, latency_ms: latency })
    }
    return out
  }

  /**
   * Attack graph: overlays findings and controlled assets onto the asset topology.
   * Node kind: segment / asset (meta.vulns counted by severity, meta.owned) / vuln (confirmed).
   * edge relation: contains / exposes / resolves / has_vuln.
   */
  attackGraph(id, f = {}) {
    const base = this.graph(id, f)
    const db = this.db(id)
    const nodes = base.nodes.slice()
    const edges = base.edges.slice()
    const byId = new Map(nodes.map((n) => [n.id, n]))

    const vulnRows = db.prepare(`SELECT asset_id, severity, COUNT(*) AS n FROM vuln
      WHERE asset_id IS NOT NULL GROUP BY asset_id, severity`).all()
    for (const row of vulnRows) {
      const node = byId.get(`asset:${row.asset_id}`)
      if (node === undefined) continue
      node.meta = node.meta || {}
      node.meta.vulns = node.meta.vulns || {}
      node.meta.vulns[row.severity] = row.n
    }
    const owned = db.prepare('SELECT DISTINCT asset_id FROM access_session WHERE asset_id IS NOT NULL').all()
    for (const row of owned) {
      const node = byId.get(`asset:${row.asset_id}`)
      if (node !== undefined) { node.meta = node.meta || {}; node.meta.owned = true }
    }
    const confirmed = db.prepare(`SELECT v.id, v.asset_id, v.cve, v.title, v.severity, v.status
      FROM vuln v WHERE v.status IN ('confirmed','exploited') AND v.asset_id IS NOT NULL
      ORDER BY CASE v.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 200`).all()
    for (const v of confirmed) {
      const nodeId = `vuln:${v.id}`
      nodes.push({ id: nodeId, kind: 'vuln', label: v.cve || (v.title || '').slice(0, 18), meta: { severity: v.severity, status: v.status, title: v.title } })
      edges.push({ source: `asset:${v.asset_id}`, target: nodeId, relation: 'has_vuln' })
    }
    return { nodes, edges, summary: this.vulnStats(id) }
  }

  /* ---------- Domain dimension / web assets ---------- */

  /**
   * Aggregate assets by domain: domain → the asset list under that domain (assets with no domain go into “(no domain)”).
   * @param f - `{ cidr? }` look at one C subnet only (consistent with the C-subnet picker on the left, so dimensions never cross).
   */
  domainIndex(id, f = {}) {
    const db = this.db(id)
    const assets = (f.cidr
      ? db.prepare('SELECT id, ip, segment_cidr, state, primary_name FROM asset WHERE segment_cidr = ? ORDER BY ip_int').all(f.cidr)
      : db.prepare('SELECT id, ip, segment_cidr, state, primary_name FROM asset ORDER BY ip_int').all())
    const names = db.prepare('SELECT asset_id, name, kind, provenance FROM asset_name').all()
    const byAsset = new Map()
    for (const n of names) {
      if (!byAsset.has(n.asset_id)) byAsset.set(n.asset_id, [])
      byAsset.get(n.asset_id).push(n)
    }
    const groups = new Map()
    for (const a of assets) {
      const domains = new Set()
      if (a.primary_name) domains.add(a.primary_name)
      for (const n of byAsset.get(a.id) || []) domains.add(n.name)
      if (domains.size === 0) domains.add('(no domain linked)')
      for (const domain of domains) {
        if (!groups.has(domain)) groups.set(domain, [])
        groups.get(domain).push({ id: a.id, ip: a.ip, segment: a.segment_cidr, state: a.state, names: (byAsset.get(a.id) || []).map((n) => n.name) })
      }
    }
    return Array.from(groups.entries())
      .map(([domain, list]) => ({ domain, count: list.length, assets: list }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
  }

  /** Web asset list: assets with a URL/title or a common web port. */
  listWeb(id, f = {}) {
    const db = this.db(id)
    const rows = db.prepare(`SELECT p.id AS port_id, p.port, p.proto, p.url, p.title, p.banner, p.provenance, p.tool,
        a.id AS asset_id, a.ip, a.segment_cidr, a.primary_name, a.state,
        s.name AS service, s.product, s.version
      FROM port p JOIN asset a ON a.id = p.asset_id
      LEFT JOIN service s ON s.port_id = p.id
      WHERE p.state = 'open' AND (
        p.url IS NOT NULL OR p.title IS NOT NULL
        OR s.name IN ('http', 'https', 'http-proxy', 'ssl/http')
        OR p.port IN (80, 81, 443, 8000, 8001, 8080, 8081, 8082, 8443, 8888, 9090, 7001, 9000, 9443)
      )
      ORDER BY a.ip_int, p.port`).all()
    const filtered = f.cidr ? rows.filter((r) => r.segment_cidr === f.cidr) : rows
    const limited = f.limit ? filtered.slice(0, Number(f.limit)) : filtered
    return { total: filtered.length, items: limited }
  }

  /* ---------- HTTP evidence (reproducible in Burp / Yakit) ---------- */

  addHttpEvidence(id, e = {}) {
    const db = this.db(id)
    const result = db.prepare(`INSERT INTO http_evidence(vuln_id, asset_id, label, method, url, status, request, response, note, captured_by, captured_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      e.vuln_id ?? null, e.asset_id ?? null, e.label ?? null, e.method ?? 'GET', e.url ?? null,
      e.status ?? null, e.request ?? null, e.response ?? null, e.note ?? null,
      e.captured_by ?? null, nowIso(),
    )
    return { id: Number(result.lastInsertRowid) }
  }

  listHttpEvidence(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.vuln_id !== undefined && f.vuln_id !== null) { where.push('vuln_id = ?'); args.push(Number(f.vuln_id)) }
    if (f.asset_id !== undefined && f.asset_id !== null) { where.push('asset_id = ?'); args.push(Number(f.asset_id)) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Number(f.limit) || 100, 500)
    return db.prepare(`SELECT * FROM http_evidence ${clause} ORDER BY id DESC LIMIT ?`).all(...args, limit)
  }

  /* ---------- Attack chain ---------- */

  /**
   * record one attack-chain step. If the step scored, just include point_code (or point_id):
   * The server records a score_hit automatically and links the two to each other, avoiding"steps written but no score recorded / a score recorded with no account of how it was earned".
   */
  addChainStep(id, s = {}) {
    const db = this.db(id)
    const next = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM attack_step').get() || { n: 1 }).n
    let pointId = s.point_id !== undefined && s.point_id !== null ? Number(s.point_id) : null
    if (pointId === null && s.point_code) {
      const row = db.prepare('SELECT id FROM score_point WHERE code = ?').get(String(s.point_code))
      if (row !== undefined) pointId = row.id
    }
    const seq = s.seq ?? next
    const legacyStage = s.stage ?? 'other'
    /* Only these 5 stage codes are bucketed by the attack-chain page; any other value (including the deprecated external/foothold/tunnel/privilege)
       writing one means the step lands in no stage, so it falls back to the old stage and raises an explicit warning. */
    let stageWarning = null
    let stageCode
    if (typeof s.stage_code === 'string' && s.stage_code.trim() !== '') {
      const wanted = s.stage_code.trim()
      if (VALID_STAGE_CODES.includes(wanted)) {
        stageCode = wanted
      } else {
        stageCode = LEGACY_STAGE_MAP[legacyStage] ?? 'recon'
        stageWarning = 'Invalid status code=' + wanted + '” (neglected): Accept only ' + VALID_STAGE_CODES.join('/')
          + ';stepping step down to ' + stageCode + '.'
      }
    } else {
      stageCode = LEGACY_STAGE_MAP[legacyStage] ?? 'recon'
    }
    const result = db.prepare(`INSERT INTO attack_step(seq, stage, stage_code, title, detail, asset_id, vuln_id, access_id, point_id, evidence_ref, tool, agent, result, recorded_by, recorded_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      seq, legacyStage, stageCode, s.title ?? '', s.detail ?? null,
      s.asset_id ?? null, s.vuln_id ?? null, s.access_id ?? null, pointId, s.evidence_ref ?? null,
      s.tool ?? null, s.agent ?? null, s.result ?? null,
      s.recorded_by ?? null, nowIso(),
    )
    const stepId = Number(result.lastInsertRowid)
    let hit = null
    let scoreHint = null
    /* With point_code and evidence supplied → score in passing (completed in the same call"action + score") */
    if (pointId !== null && typeof s.evidence === 'string' && s.evidence.trim() !== '') {
      try {
        hit = this.addScoreHit(id, {
          point_id: pointId, asset_id: s.asset_id ?? null, vuln_id: s.vuln_id ?? null, step_id: stepId,
          target: s.target ?? null, evidence: s.evidence, note: s.note ?? null, recorded_by: s.recorded_by ?? null,
          /* Self-registered/self-created accounts score nothing (kept only as a process trace) */
          self_created: s.self_created,
        })
        /* Per-service cap (account / database access): the step is still recorded, but this score no longer accumulates,
           the reason must go back to the model  -  otherwise it assumes"one more account farmed = one more score". */
        if (hit && hit.warning) scoreHint = hit.warning
      } catch (error) {
        /* the step is ingested as usual, but the reason goes back to the model  -  swallowing it silently would"scored"is in fact empty */
        scoreHint = 'the step is stored, but scoring failed: '
          + redteamPublicMessage(error, 'the score could not be recorded; check the score point and evidence.')
      }
    } else if (pointId !== null) {
      scoreHint = 'point_code was supplied without evidence, so **nothing was scored** this time (the step was stored): to score it, send another redteam_score_hit; in evidence write only the result (target asset + account/privilege/data volume).'
    }
    return { id: stepId, seq: seq, stage_code: stageCode, point_id: pointId, hit: hit, score_hint: scoreHint, stage_hint: stageWarning }
  }

  listChain(id) {
    return this.db(id).prepare(`SELECT s.*, a.ip AS asset_ip, v.title AS vuln_title, v.severity AS vuln_severity, v.cve AS vuln_cve
      FROM attack_step s
      LEFT JOIN asset a ON a.id = s.asset_id
      LEFT JOIN vuln v ON v.id = s.vuln_id
      ORDER BY s.seq, s.id`).all()
  }

  /* ---------- Attack files (only scripts/POC/EXP that actually worked) ---------- */

  /* ------------------------------------------------------------------ evidence screenshots */
  /** Screenshot output directory: `<engagement directory>/shots`. Sits alongside attack-files so the whole package copies out for delivery. */
  shotsDirOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'shots')) }

  /**
   * Register one evidence screenshot (copy the image into the engagement directory; the database stores only the file name and metadata).
   *
   * Why kind must be distinguished explicitly:
   *   · `screenshot`  -  a live screenshot, usable directly as review material;
   *   · `card`        -  generated from that day’s records"evidence excerpt card", **not a live screenshot**.
   *   mixing the two lets a reviewer take a generated card for live evidence  -  the worst thing that can happen,
   *   so the database stores kind, and the panel and the report use it for different colors and wording.
   *
   * @param id - engagement id.
   * @param shot - `{ path | data_base64, label, note, kind, point_code, hit_id, asset_id, target, source_ref, captured_at, agent }`
   */
  addShot(id, shot = {}) {
    const db = this.db(id)
    const dir = this.shotsDirOf(id)
    const kind = shot.kind === 'card' ? 'card' : 'screenshot'
    if (shot.file !== undefined && shot.file !== null && typeof shot.file !== 'string') {
      throw new RedteamPublicError('shot file name must be a string')
    }
    /* File name: use the supplied one when given (path separators stripped), otherwise generate time-scorepoint-index */
    const ext = (() => {
      const src = String(shot.path || '')
      const m = /\.([A-Za-z0-9]{2,5})$/.exec(src)
      return m === null ? 'png' : m[1].toLowerCase()
    })()
    /* Timestamp metadata is caller input: keep only a bounded filename-safe token. ISO timestamps retain their usual digits. */
    const stamp = String(shot.captured_at || new Date().toISOString()).replace(/T/g, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 14) || 'captured'
    const slug = String(shot.point_code || 'shot').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'shot'
    const requested = (shot.file || '').trim().replace(/[/\\]/g, '-')
    if (requested !== '') pathComponent(requested)
    let buf = null
    if (typeof shot.data_base64 === 'string' && shot.data_base64.trim() !== '') {
      buf = Buffer.from(shot.data_base64.replace(/^data:[^,]+,/, ''), 'base64')
    } else if (typeof shot.path === 'string' && shot.path.trim() !== '') {
      const root = this.dirOf(id)
      const src = assertSourcePath(root, shot.path)
      if (!existsSync(src)) throw new RedteamPublicError('shot source not found: ' + shot.path)
      try { assertNoLinkedDescendants(root, src) } catch { throw new RedteamPublicError('shot source must be a regular file without linked path components') }
      const srcInfo = lstatSync(src)
      if (!srcInfo.isFile()) throw new RedteamPublicError('shot source must be a regular file without linked path components')
      if (srcInfo.size > MAX_ATTACHMENT_BYTES) throw new RedteamPublicError('attachment exceeds the 8 MiB limit')
      buf = readFileSync(src)
    } else {
      throw new RedteamPublicError('shot path or data_base64 required')
    }
    if (buf.length === 0) throw new RedteamPublicError('shot file is empty')
    if (buf.length > MAX_ATTACHMENT_BYTES) throw new RedteamPublicError('attachment exceeds the 8 MiB limit')
    const mime = /^\x89PNG/.test(buf.slice(0, 4).toString('latin1')) ? 'image/png'
      : (buf.slice(0, 2).toString('latin1') === '\xff\xd8' ? 'image/jpeg'
        : (buf.slice(0, 4).toString('latin1') === 'RIFF' ? 'image/webp' : 'application/octet-stream'))
    const dim = pngSize(buf)
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const pointId = (() => {
      const code = String(shot.point_code || '').trim()
      if (code === '') return shot.point_id === undefined || shot.point_id === null ? null : Number(shot.point_id)
      const row = db.prepare('SELECT id FROM score_point WHERE code = ?').get(code)
      return row === undefined ? null : Number(row.id)
    })()
    const now = nowIso()
    mkdirSync(dir, { recursive: true })
    /* Create a brand-new file only. wx refuses existing files, directories and links (including case aliases on Windows),
       so a second shot can never overwrite the bytes described by an earlier row. Auto names race safely by retrying EEXIST. */
    let file = requested
    let dest = null
    let fd = null
    if (file !== '') {
      dest = join(dir, file)
      try { fd = openSync(dest, 'wx') } catch (error) {
        if (error?.code === 'EEXIST' || error?.code === 'EISDIR') throw new RedteamPublicError('shot file already exists: ' + file)
        throw error
      }
    } else {
      for (let n = 1; fd === null; n += 1) {
        if (n > 100000) throw new Error('could not allocate a screenshot filename')
        const candidate = stamp + '-' + slug + '-' + String(n).padStart(2, '0') + '.' + ext
        const target = join(dir, candidate)
        try { fd = openSync(target, 'wx'); file = candidate; dest = target } catch (error) {
          if (error?.code !== 'EEXIST' && error?.code !== 'EISDIR') throw error
        }
      }
    }
    try {
      writeFileSync(fd, buf)
      closeSync(fd)
      fd = null
    } catch (error) {
      const recoveryErrors = []
      if (fd !== null) { try { closeSync(fd) } catch (closeError) { recoveryErrors.push(closeError) } }
      try { unlinkSync(dest) } catch (cleanupError) { recoveryErrors.push(cleanupError) }
      attachRecoveryErrors(error, recoveryErrors)
      throw error
    }
    let cur
    try {
      cur = db.prepare(`INSERT INTO shot (point_id, hit_id, asset_id, vuln_id, target, label, note,
          file, kind, mime, bytes, width, height, sha256, source_ref, captured_at, found_by_agent, agent, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        pointId,
        shot.hit_id === undefined || shot.hit_id === null ? null : Number(shot.hit_id),
        shot.asset_id === undefined || shot.asset_id === null ? null : Number(shot.asset_id),
        shot.vuln_id === undefined || shot.vuln_id === null ? null : Number(shot.vuln_id),
        String(shot.target || '').trim() || null,
        String(shot.label || '').trim() || null,
        String(shot.note || '').trim() || null,
        file, kind, mime, buf.length, dim.width, dim.height,
        sha256,
        String(shot.source_ref || shot.path || '').trim() || null,
        String(shot.captured_at || now).trim(),
        String(shot.agent || '').trim() || null,
        String(shot.agent || '').trim() || null,
        now,
      )
    } catch (error) {
      const recoveryErrors = []
      /* dest was opened exclusively by this call; never remove an earlier screenshot on a failed INSERT. */
      try { unlinkSync(dest) } catch (cleanupError) { recoveryErrors.push(cleanupError) }
      attachRecoveryErrors(error, recoveryErrors)
      throw error
    }
    return { ok: true, id: Number(cur.lastInsertRowid), file: file, kind: kind, bytes: buf.length, sha256: sha256 }
  }

  /** Evidence screenshot list (filterable by score point / hit / asset). */
  listShots(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.point_code !== undefined && f.point_code !== null && String(f.point_code) !== '') {
      where.push('s.point_id = (SELECT id FROM score_point WHERE code = ?)')
      args.push(String(f.point_code))
    }
    for (const [col, key] of [['hit_id', 'hit_id'], ['asset_id', 'asset_id'], ['vuln_id', 'vuln_id']]) {
      if (f[key] !== undefined && f[key] !== null && String(f[key]) !== '') {
        where.push('s.' + col + ' = ?')
        args.push(Number(f[key]))
      }
    }
    const sql = `SELECT s.*, p.code AS point_code, p.name AS point_name
      FROM shot s LEFT JOIN score_point p ON p.id = s.point_id
      ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.captured_at, s.id LIMIT ?`
    const items = db.prepare(sql).all(...args, Math.min(Number(f.limit) || 500, 2000))
    return { ok: true, items: items.map((x) => Object.assign({}, x, { url: this.shotUrlOf(id, x) })), total: items.length }
  }

  /** Addressable reference to a screenshot: exactly what the panel and the report embed (relative to the engagement directory). */
  shotUrlOf(id, shot) { return 'shots/' + shot.file }

  /** Delete one screenshot (along with the file on disk). */
  deleteShot(id, shotId) {
    const db = this.db(id)
    const row = db.prepare('SELECT * FROM shot WHERE id = ?').get(Number(shotId))
    if (row === undefined) throw new RedteamPublicError('shot not found: ' + shotId)
    const dir = this.shotsDirOf(id)
    const p = assertNoLinkedDescendants(dir, join(dir, pathComponent(row.file)))
    /* Commit the metadata removal first. A rejected DELETE must never erase evidence still described by that row. */
    db.prepare('DELETE FROM shot WHERE id = ?').run(Number(shotId))
    let filesRemoved = false
    let sharedFile = false
    let cleanupFailed = false
    try {
      /* Legacy databases may contain two rows describing one physical file. Keep it until its last reference goes. */
      sharedFile = db.prepare('SELECT file FROM shot').all().some((other) => {
        try { return sameFilesystemPath(join(dir, pathComponent(other.file)), p) } catch { return other.file === row.file }
      })
      if (!sharedFile) {
        try { unlinkSync(p); filesRemoved = true } catch (error) { if (error?.code !== 'ENOENT') cleanupFailed = true }
      }
    } catch { cleanupFailed = true }
    /* The row is already committed as deleted. Report a cleanup problem instead of pretending the whole operation rolled back. */
    return { ok: true, id: Number(shotId), files_removed: filesRemoved, shared_file: sharedFile, cleanup_failed: cleanupFailed }
  }

  /**
   * Read the bytes of a screenshot (the panel uses `<img src="data:...">` shown).
   * base64 instead of a new static route: this HTTP bridge already enforces a same-origin check,
   * Adding a static route that reads any path by file name would be equivalent to reading the engagement directory with validation bypassed.
   */
  readShot(id, shotId) {
    const db = this.db(id)
    const row = db.prepare('SELECT * FROM shot WHERE id = ?').get(Number(shotId))
    if (row === undefined) throw new RedteamPublicError('shot not found: ' + shotId)
    try {
      const dir = this.shotsDirOf(id)
      const p = assertNoLinkedDescendants(dir, join(dir, pathComponent(row.file)))
      if (!existsSync(p)) throw new RedteamPublicError('shot file missing on disk: ' + row.file)
      if (!lstatSync(p).isFile()) throw new Error('not a regular shot file')
      const buf = readFileSync(p)
      return { ok: true, id: Number(row.id), mime: row.mime || 'image/png', bytes: buf.length, base64: buf.toString('base64') }
    } catch (error) {
      if (isPublicRedteamError(error)) throw error
      throw new RedteamPublicError('shot file is unavailable or is not a regular file')
    }
  }

  /**
   * attach to a batch of score entries"representative screenshot", **at most 3 per score point** (a batch score point such as terminal access can carry dozens of hits,
   * an image per entry carries no information and blows up the page and the report).
   *
   * Selection priority: hit level > score point plus target level > score point level; within one priority a live screenshot beats a generated evidence card.
   *
   * @param id - engagement id.
   * @param groups - `[{ point_id, point_code, hit_ids: number[], asset_id, target }]`
   * @param limit - max images per score point (default 3).
   */
  #representativeShots(id, groups, limit = 3) {
    const db = this.db(id)
    let all = []
    try { all = db.prepare('SELECT * FROM shot ORDER BY captured_at, id').all() } catch { all = [] }
    if (all.length === 0) return new Map()
    const byHit = new Map()
    const byPoint = new Map()
    for (const sh of all) {
      if (sh.hit_id !== null && sh.hit_id !== undefined) {
        if (!byHit.has(Number(sh.hit_id))) byHit.set(Number(sh.hit_id), [])
        byHit.get(Number(sh.hit_id)).push(sh)
      }
      if (sh.point_id !== null && sh.point_id !== undefined) {
        if (!byPoint.has(Number(sh.point_id))) byPoint.set(Number(sh.point_id), [])
        byPoint.get(Number(sh.point_id)).push(sh)
      }
    }
    const rank = (sh) => (sh.kind === 'card' ? 1 : 0)
    const out = new Map()
    for (const g of groups) {
      /* The candidate pool by"link strength"Layered: hit level → target/asset level → score point level.
         Within one level **a live screenshot beats a generated evidence card**, then time  -  otherwise, among batch score points,
         cards added later push the real screenshots out of the top 3 (measured: 60 terminals yielded only 3 cards). */
      const pool = []
      for (const hid of (g.hit_ids || [])) pool.push(...(byHit.get(Number(hid)) || []))
      const pointShots = byPoint.get(Number(g.point_id)) || []
      for (const sh of pointShots) {
        if (g.target && sh.target && String(sh.target) === String(g.target)) pool.push(sh)
        else if (g.asset_id !== null && g.asset_id !== undefined && sh.asset_id === g.asset_id) pool.push(sh)
      }
      for (const sh of pointShots) pool.push(sh)
      const picked = []
      const seen = new Set()
      const ordered = pool.slice().sort((a, b) => rank(a) - rank(b)
        || String(a.captured_at || '').localeCompare(String(b.captured_at || ''))
        || Number(a.id) - Number(b.id))
      for (const sh of ordered) {
        if (sh === undefined || sh === null || seen.has(sh.id)) continue
        seen.add(sh.id)
        picked.push(sh)
        if (picked.length >= limit) break
      }
      out.set(Number(g.point_id), picked)
    }
    return out
  }

  /** Attack file root: <engagement>/attack-files/<target>/... */
  attackFilesDirOf(id) { return assertNoLinkedDescendants(this.dirOf(id), join(this.dirOf(id), 'attack-files')) }

  /**
   * Save an attack file into the “target folder” and register it. evidence is required  -  only record what actually worked.
   * @param id - engagement id.
   * @param f - `{ target, name, kind, content|path, description, evidence, asset_id?, vuln_id?, created_by? }`
   */
  addAttackFile(id, f = {}) {
    const db = this.db(id)
    const target = typeof f.target === 'string' ? f.target.trim() : ''
    if (target === '') throw new RedteamPublicError('attack file target required (IP / URL / C-block)')
    if (f.name !== undefined && f.name !== null && typeof f.name !== 'string') throw new RedteamPublicError('attack file name must be a string')
    const name = (f.name || '').trim().replace(/[/\\]/g, '-')
    if (name === '') throw new RedteamPublicError('attack file name required')
    const evidence = String(f.evidence || '').trim()
    if (evidence === '') throw new RedteamPublicError('attack file evidence required: only record scripts/POC/EXP that actually worked; state the verified effect')
    const slug = slugTarget(target)
    const root = this.attackFilesDirOf(id)
    const dir = join(root, pathComponent(slug))
    /* target is `..`/`.` slugTarget returns the value as-is and joining it escapes into attack-files/.
       write paths also pass the root-directory check, guaranteeing files land inside this engagement directory. */
    let filePath
    try { filePath = assertNoLinkedDescendants(root, join(dir, pathComponent(name))) }
    catch { throw new RedteamPublicError('attack file destination is not a regular file') }
    let buf
    if (typeof f.content === 'string' && f.content.length > 0) {
      buf = Buffer.from(f.content, 'utf8')
    } else if (typeof f.path === 'string' && f.path.length > 0) {
      const engagementDir = this.dirOf(id)
      const src = assertSourcePath(engagementDir, f.path)
      if (!existsSync(src)) throw new RedteamPublicError('source path not found: ' + f.path)
      try { assertNoLinkedDescendants(engagementDir, src) } catch { throw new RedteamPublicError('attack file source must be a regular file without linked path components') }
      const srcInfo = lstatSync(src)
      if (!srcInfo.isFile()) throw new RedteamPublicError('attack file source must be a regular file without linked path components')
      if (srcInfo.size > MAX_ATTACHMENT_BYTES) throw new RedteamPublicError('attachment exceeds the 8 MiB limit')
      buf = readFileSync(src)
    } else {
      throw new RedteamPublicError('attack file content or path required')
    }
    if (buf.length > MAX_ATTACHMENT_BYTES) throw new RedteamPublicError('attachment exceeds the 8 MiB limit')
    const kind = ['poc', 'exp', 'script', 'wordlist', 'other'].includes(f.kind) ? f.kind : 'script'
    /* Bytes are read before staging. The transaction helper writes an exclusive sibling, moves it into place, and restores
       an existing regular file if the SQL statement or COMMIT raises a handled error. */
    this.#mutateFileWithDb(db, () => {
      /* UNIQUE(target,name) does not protect the on-disk name when different raw targets reduce to the same slug. Check again
         after BEGIN IMMEDIATE so two writers cannot both pass a pre-lock check and overwrite each other's archived bytes. */
      const current = db.prepare('SELECT id FROM attack_file WHERE target = ? AND name = ?').get(target, name)
      const collision = db.prepare('SELECT id, path FROM attack_file').all().some((row) =>
        typeof row.path === 'string' && row.path !== ''
        && (current === undefined || row.id !== current.id) && sameFilesystemPath(row.path, filePath))
      if (collision) throw new RedteamPublicError('attack file path is already used by another archived file; choose another name')
      return db.prepare(`INSERT INTO attack_file(target, target_kind, name, kind, path, description, evidence, asset_id, vuln_id, created_by, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(target, name) DO UPDATE SET
          kind = excluded.kind, path = excluded.path, description = excluded.description,
          evidence = excluded.evidence, created_at = excluded.created_at`).run(
        target, f.target_kind ?? null, name, kind, filePath,
        f.description ?? null, evidence, f.asset_id ?? null, f.vuln_id ?? null,
        f.created_by ?? null, nowIso(),
      )
    }, filePath, buf, { label: 'attack file', tempPrefix: '.dsh-attack-', recoveryKey: 'attachmentRecoveryErrors' })
    return { target, name, kind, path: filePath }
  }

  listAttackFiles(id, f = {}) {
    const db = this.db(id)
    const where = []
    const args = []
    if (f.target) { where.push('target = ?'); args.push(f.target) }
    if (f.kind) { where.push('kind = ?'); args.push(f.kind) }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    return db.prepare(`SELECT * FROM attack_file ${clause} ORDER BY target, name`).all(...args)
  }

  /** Attack files grouped by target (one folder per IP / URL / C-block). */
  attackFileTree(id) {
    const groups = new Map()
    for (const row of this.listAttackFiles(id, {})) {
      if (!groups.has(row.target)) groups.set(row.target, { target: row.target, folder: slugTarget(row.target), count: 0, files: [] })
      const g = groups.get(row.target)
      g.files.push(row)
      g.count++
    }
    return Array.from(groups.values()).sort((a, b) => b.count - a.count || a.target.localeCompare(b.target))
  }

  readAttackFile(id, fileId) {
    const row = this.db(id).prepare('SELECT * FROM attack_file WHERE id = ?').get(Number(fileId))
    if (row === undefined) return undefined
    let content = ''
    try {
      /* The stored path is untrusted. Confine reads to this engagement's attack-files tree and refuse any internal/external link or directory. */
      const safe = assertNoLinkedDescendants(this.attackFilesDirOf(id), row.path)
      if (!lstatSync(safe).isFile()) throw new Error('not a regular attack file')
      content = readFileSync(safe, 'utf8')
    } catch { content = '(denied or read failed)' }
    return { ...row, content }
  }

  /* ---------- knowledge base: generic POC / EXP (globally shared, reused across targets) ---------- */

  knowledgePath() { return join(this.root, 'knowledge.db') }

  /** Locate the local nuclei template directory (present only when templates are installed; returns undefined when not found). */
  nucleiTemplatesDir() {
    /* A path entered manually or assigned automatically by the environment adapter wins (Windows depends on this rule especially) */
    try {
      const configured = nucleiTemplatesDirOf(loadPlatformConfig(this.root), this.root)
      if (configured) return configured
    } catch { /* ignore config read failures and continue with default probing */ }
    const candidates = [
      join(this.root, 'toolkit', 'nuclei-templates'),
      join(homedir(), '.local', 'nuclei-templates'),
      join(homedir(), 'nuclei-templates'),
      '/usr/share/nuclei-templates',
      '/opt/nuclei-templates',
    ]
    return candidates.find((p) => existsSync(p))
  }

  #nucleiIndexPath() { return join(this.pocsDirOf(), '.nuclei-index.json') }

  /**
   * Template index (built on demand and cached on disk): parsing 13k yamls one by one is too slow, so only
   * The path / name / severity / tags search fields are built once and then reused.
   */
  #nucleiIndex(force) {
    const dir = this.nucleiTemplatesDir()
    if (dir === undefined) return { dir: null, items: [] }
    const cachePath = this.#nucleiIndexPath()
    if (force !== true) {
      try {
        assertNoLinkedDescendants(this.pocsDirOf(), cachePath)
        if (lstatSync(cachePath, { throwIfNoEntry: false })?.isFile()) {
          const cached = JSON.parse(readFileSync(cachePath, 'utf8'))
          /* Reuse the cache directly when the directory is unchanged and it is at most 7 days old */
          const fresh = cached && cached.dir === dir && Array.isArray(cached.items)
            && (Date.now() - Number(cached.built_at || 0) < 7 * 24 * 3600 * 1000)
          if (fresh) return { dir, items: cached.items, cached: true }
        }
      } catch { /* a broken cache is simply rebuilt */ }
    }
    const items = []
    const walk = (base, rel) => {
      let entries = []
      try { entries = readdirSync(join(base, rel), { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        const next = rel === '' ? e.name : rel + '/' + e.name
        if (e.isDirectory()) { walk(base, next); continue }
        if (!e.isFile() || !/\.ya?ml$/i.test(e.name)) continue
        let head = ''
        try { head = readFileSync(join(base, next), 'utf8').slice(0, 2000) } catch { continue }
        const pick = (re) => { const m = re.exec(head); return m === null ? '' : String(m[1]).trim().replace(/^["']|["']$/g, '') }
        items.push([
          next,
          pick(/^\s*name:\s*(.+)$/m),
          pick(/^\s*severity:\s*(.+)$/m),
          pick(/^\s*tags:\s*(.+)$/m),
        ])
      }
    }
    walk(dir, '')
    try {
      const pocsDir = this.pocsDirOf()
      assertNoLinkedDescendants(pocsDir, cachePath)
      mkdirSync(pocsDir, { recursive: true })
      assertNoLinkedDescendants(pocsDir, cachePath)
      atomicWriteFileSync(cachePath, JSON.stringify({ built_at: Date.now(), dir, items }))
    } catch { /* a failed cache write does not affect retrieval */ }
    return { dir, items, cached: false }
  }

  /** Template library overview (the UI and the agents"check what already exists first"both work). */
  templateStats() {
    const { dir, items } = this.#nucleiIndex()
    const cve = items.filter((x) => /cve-\d{4}-\d+/i.test(x[0])).length
    return { dir: dir || null, total: items.length, cve }
  }

  /**
   * Search the local nuclei template library: a CVE number matches by filename, and components/keywords then match name and tags.
   * This is"not in the knowledge base, but a ready POC actually exists locally"at that layer; checking it first saves a round of internet searching.
   */
  searchTemplates(q, limit = 40) {
    const { dir, items } = this.#nucleiIndex()
    if (dir === null) return { dir: null, total: 0, items: [] }
    const raw = String(q || '').trim()
    if (raw === '') return { dir, total: items.length, items: [] }
    const needle = raw.toLowerCase()
    const out = []
    for (const [path, name, severity, tags] of items) {
      const hay = (path + ' ' + name + ' ' + tags).toLowerCase()
      if (hay.includes(needle)) out.push({ path, name, severity, tags })
      if (out.length >= limit) break
    }
    return { dir, total: items.length, items: out }
  }


  pocsDirOf() { return join(this.root, 'pocs') }

  /** Open (creating it if needed) the global knowledge base. Separate from engagement databases and shared across them. */
  kb() {
    if (this.kbHandle) return this.kbHandle
    mkdirSync(this.root, { recursive: true })
    mkdirSync(this.pocsDirOf(), { recursive: true })
    const handle = new DatabaseSync(this.knowledgePath())
    /* As above: without FTS5 there is no poc_fts and POC search degrades to LIKE (see searchPocs) */
    try {
      assertKnowledgeSchemaCanOpen(handle)
      handle.exec(HAS_FTS5 ? KNOWLEDGE_DDL + POC_FTS_DDL : KNOWLEDGE_DDL)
      migrateKnowledge(handle)
    } catch (error) {
      /* A failed schema initialization must not leak an open native file handle. */
      try { handle.close() } catch { /* keep the original initialization failure */ }
      throw error
    }
    this.kbHandle = handle
    return handle
  }

  #hasPocFts(db) {
    if (!HAS_FTS5) return false
    return db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'poc_fts'").get() !== undefined
  }

  #reindexPoc(db, pocId) {
    /* FTS5 is optional, and a legacy database may have lost its index table.
       POC search always merges LIKE results, so a missing index degrades to
       substring search instead of rejecting or partially saving a POC. */
    if (!this.#hasPocFts(db)) return
    db.prepare('DELETE FROM poc_fts WHERE poc_id = ?').run(String(pocId))
    const p = db.prepare('SELECT * FROM poc WHERE id = ?').get(pocId)
    if (!p) return
    db.prepare('INSERT INTO poc_fts(poc_id, title, cve, component, versions, tags, description, content) VALUES(?,?,?,?,?,?,?,?)')
      .run(String(p.id), p.title, p.cve || '', p.component || '', p.versions || '', p.tags || '', p.description || '', p.content || '')
  }

  /**
   * Commit one POC row/index or attack-file mutation together with its optional body file.
   * The new body is staged beside the destination. SQL runs first inside a
   * write transaction; the live file is then swapped before COMMIT so a SQL
   * abort leaves both stores untouched. A failed swap or COMMIT attempts to
   * roll back SQLite and restore the prior file. Cleanup failures after a
   * successful commit can leave a hidden sibling file, never a truncated body.
   *
   * This is rollback for handled failures in one process, not a two-phase
   * commit across SQLite and the filesystem and not crash/power-loss atomicity.
   */
  #mutateFileWithDb(db, mutate, filePath = null, content = '', options = {}) {
    const { label = 'poc body', tempPrefix = '.dsh-poc-', recoveryKey = 'pocRecoveryErrors' } = options
    let stagedPath = null
    let stagePresent = false
    let backupPath = null
    let installed = false
    let transactionStarted = false
    try {
      if (filePath !== null) {
        const directory = dirname(filePath)
        mkdirSync(directory, { recursive: true })
        let targetExists = false
        try {
          const targetInfo = lstatSync(filePath)
          if (!targetInfo.isFile()) throw new RedteamPublicError(label + ' destination is not a regular file')
          targetExists = true
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        for (let attempt = 0; attempt < 8 && !stagePresent; attempt += 1) {
          const candidate = join(directory, `${tempPrefix}${process.pid}-${randomBytes(8).toString('hex')}.tmp`)
          try {
            writeFileSync(candidate, content, typeof content === 'string' ? { encoding: 'utf8', flag: 'wx' } : { flag: 'wx' })
            stagedPath = candidate
            stagePresent = true
          } catch (error) {
            if (error?.code !== 'EEXIST' || attempt === 7) throw error
          }
        }
        if (!stagePresent) throw new Error('could not stage ' + label)
        db.exec('BEGIN IMMEDIATE')
        transactionStarted = true
        const result = mutate()
        if (targetExists) {
          const backupCandidate = stagedPath + '.bak'
          renameSync(filePath, backupCandidate)
          backupPath = backupCandidate
        }
        renameSync(stagedPath, filePath)
        installed = true
        stagePresent = false
        db.exec('COMMIT')
        transactionStarted = false
        if (backupPath !== null) {
          try { unlinkSync(backupPath) } catch { /* a stale hidden backup does not invalidate the committed pair */ }
          backupPath = null
        }
        return result
      }
      db.exec('BEGIN IMMEDIATE')
      transactionStarted = true
      const result = mutate()
      db.exec('COMMIT')
      transactionStarted = false
      return result
    } catch (error) {
      const recoveryErrors = []
      if (transactionStarted) {
        try { db.exec('ROLLBACK') } catch (rollbackError) { recoveryErrors.push(rollbackError) }
      }
      if (backupPath !== null) {
        if (installed && stagePresent === false) {
          try { renameSync(filePath, stagedPath); stagePresent = true } catch (restoreError) { recoveryErrors.push(restoreError) }
        }
        try { renameSync(backupPath, filePath); backupPath = null } catch (restoreError) { recoveryErrors.push(restoreError) }
        if (backupPath === null && stagePresent) {
          try { unlinkSync(stagedPath); stagePresent = false } catch (cleanupError) { recoveryErrors.push(cleanupError) }
        }
      } else if (installed) {
        try { unlinkSync(filePath); installed = false } catch (cleanupError) { recoveryErrors.push(cleanupError) }
      } else if (stagePresent) {
        try { unlinkSync(stagedPath); stagePresent = false } catch (cleanupError) { recoveryErrors.push(cleanupError) }
      }
      if (recoveryErrors.length > 0) {
        try { Object.defineProperty(error, recoveryKey, { value: recoveryErrors, enumerable: false, configurable: true }) } catch { /* preserve the original failure */ }
      }
      throw error
    }
  }

  /**
   * storing a generic POC/EXP. The same name (code) merges and refreshes, so"a newer-version POC of the same finding"overrides the old version.
   * @param p - `{ title, kind, cve, component, versions, severity, language, source, source_url,
   *               description, usage, content|path, verified, verified_note, tags, created_by }`
   */
  savePoc(p = {}) {
    const db = this.kb()
    const title = String(p.title || '').trim()
    if (title === '') throw new RedteamPublicError('poc.title required (state which finding or component the POC is for)')
    const kind = POC_KINDS.includes(p.kind) ? p.kind : (String(p.kind || '').toLowerCase() === 'exp' ? 'exp' : 'poc')
    const source = POC_SOURCES.includes(p.source) ? p.source : 'self'
    /* code becomes a directory name: it must be sanitized.`code='../../escaped-poc'` could once write bodies outside the data root
       (deletePoc already had a startsWith guard, but the write path was missed). Here everything goes through slugPoc’s sanitization rules. */
    const rawCode = String(p.code || '').trim()
    const code = rawCode === '' ? slugPoc(title, p.cve) : rawCode.replace(/[^\w.\u4e00-\u9fa5-]+/g, '-').replace(/^[.-]+/, '')
    if (code === '') throw new RedteamPublicError('poc.code invalid (empty after sanitizing; use letters/digits/Chinese characters/hyphens)')
    const pocsDir = this.pocsDirOf()
    const dir = assertNoLinkedDescendants(
      pocsDir, assertPathWithin(join(pocsDir, code), [pocsDir]),
    )

    /* Body: use the supplied content first, then read from path; when neither exists only metadata is registered */
    let content = typeof p.content === 'string' ? p.content : ''
    if (content === '' && typeof p.path === 'string' && p.path.length > 0) {
      /* A POC source is an import inside the knowledge-base directory, not
         an arbitrary host-file reader. Resolve links before checking it. */
      const sourceRoot = this.pocsDirOf()
      const src = assertNoLinkedDescendants(
        sourceRoot,
        assertPathWithin(isAbsolute(p.path) ? p.path : join(sourceRoot, p.path), [sourceRoot]),
      )
      if (!existsSync(src)) throw new RedteamPublicError('poc content or existing path required: ' + p.path)
      content = readFileSync(src, 'utf8')
    }
    let filePath = null
    if (content !== '') {
      /* A filename is one portable component, not a path or a device/stream
         alias. Refuse invalid input before creating a directory or staging. */
      const requested = String(p.filename || '').trim()
      const filename = assertPortablePocFilename(requested === '' ? defaultPocFilename(title, kind, p.language) : requested)
      filePath = assertNoLinkedDescendants(pocsDir, assertPathWithin(join(dir, filename), [pocsDir]))
    }
    let savedRow
    let created = false
    this.#mutateFileWithDb(db, () => {
      const existing = db.prepare('SELECT * FROM poc WHERE code = ?').get(code)
      created = existing === undefined
      const verified = p.verified === undefined || p.verified === null
        ? (existing ? existing.verified : 0)
        : (p.verified ? 1 : 0)
      const now = nowIso()
      /* Classification: custom values are allowed, but anything outside the builtin codes maps to other, so the panel never fills with spelling variants */
      const rawCategory = String(p.category || (existing ? existing.category : '') || '').trim()
      const category = rawCategory === ''
        ? 'other'
        : (POC_CATEGORIES.some((c) => c.code === rawCategory) ? rawCategory : 'other')
      db.prepare(`INSERT INTO poc(code, title, kind, category, cve, component, versions, severity, language, source, source_url,
        description, usage, content, path, verified, verified_note, hit_count, used_on, tags,
        engagement_id, engagement_name, asset_target, found_by_agent, created_by, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(code) DO UPDATE SET
        title = excluded.title, kind = excluded.kind, category = excluded.category,
        cve = COALESCE(excluded.cve, poc.cve),
        component = COALESCE(excluded.component, poc.component), versions = COALESCE(excluded.versions, poc.versions),
        severity = COALESCE(excluded.severity, poc.severity), language = COALESCE(excluded.language, poc.language),
        source = excluded.source, source_url = COALESCE(excluded.source_url, poc.source_url),
        description = COALESCE(excluded.description, poc.description), usage = COALESCE(excluded.usage, poc.usage),
        content = CASE WHEN excluded.content <> '' THEN excluded.content ELSE poc.content END,
        path = COALESCE(excluded.path, poc.path),
        verified = excluded.verified, verified_note = COALESCE(excluded.verified_note, poc.verified_note),
        engagement_id = COALESCE(excluded.engagement_id, poc.engagement_id),
        engagement_name = COALESCE(excluded.engagement_name, poc.engagement_name),
        asset_target = COALESCE(excluded.asset_target, poc.asset_target),
        found_by_agent = COALESCE(excluded.found_by_agent, poc.found_by_agent),
        tags = COALESCE(excluded.tags, poc.tags), updated_at = excluded.updated_at`).run(
        code, title, kind, category, p.cve ?? null, p.component ?? null, p.versions ?? null, p.severity ?? null,
        p.language ?? null, source, p.source_url ?? null, p.description ?? null, p.usage ?? null,
        content, filePath, verified, p.verified_note ?? null,
        existing ? existing.hit_count : 0, existing ? existing.used_on : null, p.tags ?? null,
        p.engagement_id ?? null, p.engagement_name ?? null, p.asset_target ?? null, p.found_by_agent ?? null,
        p.created_by ?? null, existing ? existing.created_at : now, now,
      )
      savedRow = db.prepare('SELECT * FROM poc WHERE code = ?').get(code)
      this.#reindexPoc(db, savedRow.id)
    }, filePath, content)
    return { poc: savedRow, created, path: filePath }
  }

  /**
   * Search the knowledge base: the first step before touching any Nday/1day.
   * @param f - `{ q, cve, component, kind, language, source, verified, tag, limit }`
   */
  searchPocs(f = {}) {
    const db = this.kb()
    const where = []
    const args = []
    const q = String(f.q || f.query || '').trim()
    if (q !== '') {
      /* Full-text and substring matches are merged. FTS can rank better, but
         an incomplete/stale index or an FTS tokenization difference must not
         hide a row that LIKE can find. Dedupe because both queries can return
         the same primary key; the final ORDER BY/LIMIT below still decides. */
      const match = q.split(/\s+/).filter(Boolean).map((t) => '"' + t.replace(/"/g, '') + '"').join(' AND ')
      const ids = new Set()
      if (HAS_FTS5) {
        try {
          for (const row of db.prepare('SELECT poc_id FROM poc_fts WHERE poc_fts MATCH ? LIMIT 200').all(match)) {
            const id = Number(row.poc_id)
            if (Number.isSafeInteger(id)) ids.add(id)
          }
        } catch { /* absent, damaged or unsupported tokenization: LIKE still runs */ }
      }
      const like = '%' + q + '%'
      for (const row of db.prepare(`SELECT id FROM poc WHERE title LIKE ? OR cve LIKE ? OR component LIKE ?
        OR versions LIKE ? OR tags LIKE ? OR description LIKE ? OR content LIKE ? LIMIT 200`)
        .all(like, like, like, like, like, like, like)) ids.add(Number(row.id))
      if (ids.size === 0) return []
      const candidates = [...ids]
      where.push(`id IN (${candidates.map(() => '?').join(',')})`)
      args.push(...candidates)
    }
    if (f.cve) { where.push('cve LIKE ?'); args.push('%' + String(f.cve) + '%') }
    if (f.component) { where.push('component LIKE ?'); args.push('%' + String(f.component) + '%') }
    if (f.kind) { where.push('kind = ?'); args.push(String(f.kind)) }
    /* Class filter: several values may be given at once (category=rce,tunnel) */
    if (f.category) {
      const list = String(f.category).split(',').map((x) => x.trim()).filter(Boolean)
      if (list.length > 1) { where.push(`COALESCE(NULLIF(category, ''), 'other') IN (${list.map(() => '?').join(',')})`); args.push(...list) }
      else if (list.length === 1) { where.push("COALESCE(NULLIF(category, ''), 'other') = ?"); args.push(list[0]) }
    }
    /* Source-tracing filter: which engagement and which asset this knowledge item was discovered and verified on */
    if (f.engagement) {
      where.push('(engagement_id = ? OR engagement_name LIKE ?)')
      args.push(String(f.engagement), '%' + String(f.engagement) + '%')
    }
    if (f.asset_target) { where.push('asset_target LIKE ?'); args.push('%' + String(f.asset_target) + '%') }
    if (f.language) { where.push('language = ?'); args.push(String(f.language)) }
    if (f.source) { where.push('source = ?'); args.push(String(f.source)) }
    if (f.tag) { where.push('tags LIKE ?'); args.push('%' + String(f.tag) + '%') }
    if (f.verified === true || f.verified === 1) where.push('verified = 1')
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const limit = Math.min(Math.max(Math.floor(Number(f.limit)) || (Number(f.limit) > 0 ? 1 : 200), 1), 1000)
    return db.prepare(`SELECT id, code, title, kind, category, cve, component, versions, severity, language, source, source_url,
        description, usage, path, verified, verified_note, hit_count, used_on, tags,
        engagement_id, engagement_name, asset_target, found_by_agent, created_by, created_at, updated_at,
        LENGTH(COALESCE(content, '')) AS content_bytes,
        CASE WHEN COALESCE(content, '') = '' THEN 0 ELSE 1 END AS has_content
      FROM poc ${clause} ORDER BY verified DESC, hit_count DESC, updated_at DESC, id DESC LIMIT ?`).all(...args, limit)
  }

  /** Fetch the full content of one POC (agents use it directly, so the body comes along). */
  getPoc(key) {
    const db = this.kb()
    const raw = String(key === undefined || key === null ? '' : key).trim()
    if (raw === '') return undefined
    const numeric = Number(raw)
    const row = Number.isFinite(numeric) && String(numeric) === raw
      ? db.prepare('SELECT * FROM poc WHERE id = ?').get(numeric)
      : db.prepare('SELECT * FROM poc WHERE code = ?').get(raw)
    if (row === undefined) return undefined
    let content = row.content || ''
    if (content === '' && row.path) {
      try {
        /* Same as readAttackFile: path is a database column, so confine it to pocs/ before reading */
        content = readFileSync(assertPathWithin(row.path, [this.pocsDirOf()]), 'utf8')
      } catch { content = '' }
    }
    return { ...row, content }
  }

  /** Mark a POC as used (later sorted by reuse count, most used first). */
  markPocUsed(key, usedOn) {
    const db = this.kb()
    const row = this.getPoc(key)
    if (row === undefined) return { ok: false, error: 'poc not found: ' + key }
    db.prepare('UPDATE poc SET hit_count = COALESCE(hit_count, 0) + 1, used_on = ?, updated_at = ? WHERE id = ?')
      .run(usedOn ?? null, nowIso(), row.id)
    return { ok: true, id: row.id, code: row.code, hit_count: (row.hit_count || 0) + 1 }
  }

  /** Record the verification conclusion: only a verified POC counts"usable as is", and the UI marks it. */
  updatePoc(key, patch = {}) {
    const db = this.kb()
    const row = this.getPoc(key)
    if (row === undefined) throw new RedteamPublicError('poc not found: ' + key)
    const next = {
      title: patch.title ?? row.title,
      kind: patch.kind ?? row.kind,
      category: patch.category ?? row.category,
      cve: patch.cve ?? row.cve,
      component: patch.component ?? row.component,
      versions: patch.versions ?? row.versions,
      severity: patch.severity ?? row.severity,
      language: patch.language ?? row.language,
      source: patch.source ?? row.source,
      source_url: patch.source_url ?? row.source_url,
      description: patch.description ?? row.description,
      usage: patch.usage ?? row.usage,
      verified: patch.verified === undefined || patch.verified === null ? row.verified : (patch.verified ? 1 : 0),
      verified_note: patch.verified_note ?? row.verified_note,
      tags: patch.tags ?? row.tags,
      engagement_id: patch.engagement_id ?? row.engagement_id,
      engagement_name: patch.engagement_name ?? row.engagement_name,
      asset_target: patch.asset_target ?? row.asset_target,
      found_by_agent: patch.found_by_agent ?? row.found_by_agent,
      content: typeof patch.content === 'string' && patch.content !== '' ? patch.content : row.content,
      path: row.path,
    }
    let filePath = null
    if (next.content !== row.content) {
      /* An inherited row may carry an unsafe path component. Updating it must
         not turn that legacy value into a native write error or ADS write. */
      const filename = assertPortablePocFilename(row.path ? basename(row.path) : 'poc.txt')
      const pocsDir = this.pocsDirOf()
      const dir = assertNoLinkedDescendants(
        pocsDir, assertPathWithin(join(pocsDir, row.code), [pocsDir]),
      )
      next.path = assertNoLinkedDescendants(
        pocsDir, assertPathWithin(join(dir, filename), [pocsDir]),
      )
      filePath = next.path
    }
    this.#mutateFileWithDb(db, () => {
      db.prepare(`UPDATE poc SET title = ?, kind = ?, category = ?, cve = ?, component = ?, versions = ?, severity = ?, language = ?,
        source = ?, source_url = ?, description = ?, usage = ?, verified = ?, verified_note = ?, tags = ?,
        engagement_id = ?, engagement_name = ?, asset_target = ?, found_by_agent = ?, content = ?, path = ?, updated_at = ?
        WHERE id = ?`).run(
        next.title, next.kind, next.category, next.cve, next.component, next.versions, next.severity, next.language,
        next.source, next.source_url, next.description, next.usage, next.verified, next.verified_note,
        next.tags, next.engagement_id, next.engagement_name, next.asset_target, next.found_by_agent,
        next.content, next.path, nowIso(), row.id,
      )
      this.#reindexPoc(db, row.id)
    }, filePath, next.content)
    return this.getPoc(row.id)
  }

  deletePoc(key) {
    const db = this.kb()
    const row = this.getPoc(key)
    if (row === undefined) return { ok: false, error: 'poc not found: ' + key }
    this.#mutateFileWithDb(db, () => {
      db.prepare('DELETE FROM poc WHERE id = ?').run(row.id)
      /* sqlite_master is checked, rather than catching every FTS error: a
         missing optional index can be skipped, but a real DELETE failure in
         an existing index must abort the row deletion and be reported. */
      if (this.#hasPocFts(db)) db.prepare('DELETE FROM poc_fts WHERE poc_id = ?').run(String(row.id))
    })
    /* Delete the on-disk directory too (exact deletion by code inside pocs/ only; a failed delete does not affect data consistency) */
    let removedFiles = 0
    try {
      const pocsDir = this.pocsDirOf()
      const dir = assertNoLinkedDescendants(
        pocsDir, assertPathWithin(join(pocsDir, row.code), [pocsDir]),
      )
      // A directly tampered row may name the pocs root itself as its code.
      if (resolve(dir) !== resolve(pocsDir) && existsSync(dir)) {
        removedFiles = readdirSync(dir).length
        removeTreeNoFollowSync(dir)
      }
    } catch { /* ignore */ }
    return { ok: true, id: row.id, code: row.code, deleted: true, removed_files: removedFiles }
  }

  /** Knowledge base overview: the top tabs in the UI and the agent"query the database first"the one-screen summary at that point. */
  pocStats() {
    const db = this.kb()
    const one = (sql, ...args) => Object.values(db.prepare(sql).get(...args) || {})[0] ?? 0
    const byKind = db.prepare('SELECT COALESCE(kind, ?) AS kind, COUNT(*) AS n FROM poc GROUP BY kind ORDER BY n DESC').all('poc')
    const bySource = db.prepare('SELECT COALESCE(source, ?) AS source, COUNT(*) AS n FROM poc GROUP BY source ORDER BY n DESC').all('self')
    const topComponents = db.prepare(`SELECT component, COUNT(*) AS n FROM poc WHERE component IS NOT NULL AND component <> ''
      GROUP BY component ORDER BY n DESC, component LIMIT 12`).all()
    /* Classification: the panel groups by it, and agents also know"how much of each weapon type has been accumulated".
       the order follows the builtin classification table (not the count), so panel grouping stays stable instead of jumping around. */
    const catRows = db.prepare("SELECT COALESCE(NULLIF(category, ''), 'other') AS category, COUNT(*) AS n, SUM(verified) AS verified FROM poc GROUP BY 1").all()
    const catMap = new Map(catRows.map((r) => [r.category, r]))
    const byCategory = POC_CATEGORIES.map((c) => {
      const row = catMap.get(c.code)
      return { code: c.code, name: c.name, hint: c.hint, n: row ? row.n : 0, verified: row ? (row.verified || 0) : 0 }
    })
    /* Classifications outside the builtin table (user-defined) are listed too, so they never vanish */
    for (const [code, row] of catMap) {
      if (POC_CATEGORIES.some((c) => c.code === code)) continue
      byCategory.push({ code, name: pocCategoryName(code), hint: '', n: row.n, verified: row.verified || 0 })
    }
    /* Source engagement: which engagement each knowledge item was found or verified on (per-engagement count plus most recent creation time) */
    const byEngagement = db.prepare(`SELECT COALESCE(NULLIF(engagement_name, ''), NULLIF(engagement_id, ''), '(unmarked source target)') AS engagement,
      COUNT(*) AS n, MAX(created_at) AS last FROM poc GROUP BY 1 ORDER BY n DESC, last DESC LIMIT 30`).all()
    /* Discovered assets: top assets (one lesson usually lands on a whole batch of assets) */
    const topAssets = db.prepare(`SELECT asset_target, COUNT(*) AS n FROM poc WHERE COALESCE(asset_target, '') <> ''
      GROUP BY asset_target ORDER BY n DESC, asset_target LIMIT 15`).all()
    return {
      total: one('SELECT COUNT(*) FROM poc'),
      verified: one('SELECT COUNT(*) FROM poc WHERE verified = 1'),
      withContent: one("SELECT COUNT(*) FROM poc WHERE COALESCE(content, '') <> ''"),
      reused: one('SELECT COALESCE(SUM(hit_count), 0) FROM poc'),
      /* Number of entries without a classification: the panel flags"N entries still unclassified" */
      uncategorized: one("SELECT COUNT(*) FROM poc WHERE COALESCE(NULLIF(category, ''), 'other') = 'other'"),
      earliest: one('SELECT MIN(created_at) FROM poc'),
      latest: one('SELECT MAX(created_at) FROM poc'),
      byKind, bySource, byCategory, byEngagement, topAssets, topComponents,
      categories: POC_CATEGORIES,
      dbPath: this.knowledgePath(),
    }
  }

  /**
   * Results report grouped by target: one per IP / URL / C-block, which the UI expands and collapses.
   * Inclusion basis matches report() (verified or exploited, medium severity and above).
   */
  reportTargets(id, options = {}) {
    const meta = readMeta(this.metaPathOf(id)) || {}
    const includeAll = options.all === true
    const allVulns = this.listVulns(id, { limit: 2000 }).items
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
    const isResult = (v) => v.status === 'confirmed' || v.status === 'exploited'
    const isReal = (v) => v.severity === 'critical' || v.severity === 'high' || v.severity === 'medium'
    const vulns = (includeAll ? allVulns : allVulns.filter((v) => isResult(v) && isReal(v)))
      .slice().sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9))
    const chain = this.listChain(id)
    const creds = this.listCredentials(id, {})
    const access = this.listAccess(id, {})
    const files = this.listAttackFiles(id, {})

    const targets = new Map()
    const ensure = (key) => {
      if (!targets.has(key)) {
        targets.set(key, { key, label: key, kind: /^\d{1,3}(\.\d{1,3}){3}$/.test(key) ? 'ip' : 'host', segment: '', vulns: [], chain: [], access: [], creds: [], files: [] })
      }
      return targets.get(key)
    }
    const assetIpOf = (assetId) => {
      if (assetId === null || assetId === undefined) return undefined
      const asset = this.getAsset(id, assetId)
      return asset === undefined ? undefined : asset.ip
    }
    for (const v of vulns) {
      const key = v.asset_ip || (v.target ? slugTarget(v.target) : 'no engagement assigned')
      const g = ensure(key)
      g.vulns.push(v)
      if (g.segment === '' && v.segment_cidr) g.segment = v.segment_cidr
    }
    for (const a of access) {
      const key = assetIpOf(a.asset_id) || slugTarget(a.host)
      const g = ensure(key)
      g.access.push(a)
      if (g.segment === '') { const asset = a.asset_id === null || a.asset_id === undefined ? undefined : this.getAsset(id, a.asset_id); if (asset && asset.segment_cidr) g.segment = asset.segment_cidr }
    }
    for (const c of creds) ensure(assetIpOf(c.asset_id) || slugTarget(c.host)).creds.push(c)
    for (const f of files) ensure(assetIpOf(f.asset_id) || slugTarget(f.target)).files.push(f)
    for (const st of chain) if (st.asset_ip) ensure(st.asset_ip).chain.push(st)

    const renderVuln = (v) => {
      const out = []
      out.push(`#### [${(v.severity || 'info').toUpperCase()}] ${v.cve ? v.cve + '  -  ' : ''}${v.title || ''}`, '')
      out.push(`- Target: ${v.target || ' - '}`)
      out.push(`- Status: ${v.status === 'exploited' ? 'successfully exploited' : 'verified'} · confidence: ${v.confidence === null || v.confidence === undefined ? ' - ' : v.confidence} · Discovery method: ${v.source || ' - '}`)
      out.push(`- Impact and evidence: ${v.evidence || ' - '}`)
      const evidence = this.listHttpEvidence(id, { vuln_id: v.id })
      if (evidence.length) {
        out.push('', '**Reproduction request (paste straight into Burp Suite / Yakit)**:', '')
        for (const e of evidence) {
          out.push(`*${e.label || e.method + ' ' + (e.url || '')}*`, '')
          if (e.request) out.push('```http', e.request.replace(/\r/g, '').trim(), '```', '')
          if (e.response) out.push('Response summary: ', '```http', String(e.response).replace(/\r/g, '').trim().slice(0, 2000), '```', '')
        }
      }
      out.push('')
      return out
    }

    const groups = new Map()
    const list = []
    for (const g of targets.values()) {
      const lines = []
      lines.push(`## ${g.label}${g.segment ? '(' + g.segment + ')' : ''}`, '')
      const bySeverity = { critical: 0, high: 0, medium: 0 }
      for (const v of g.vulns) bySeverity[v.severity] = (bySeverity[v.severity] || 0) + 1
      lines.push(`- Results: ${g.vulns.length} findings (critical ${bySeverity.critical} · high ${bySeverity.high} · medium ${bySeverity.medium}) · controlled ${g.access.length} · credentials ${g.creds.length} · attack files ${g.files.length}`, '')
      if (g.vulns.length) { lines.push('### Resulting findings', ''); for (const v of g.vulns) lines.push(...renderVuln(v)) }
      if (g.access.length) {
        lines.push('### Access obtained', '')
        for (const a of g.access) lines.push(`- ${a.host} · ${a.username || ' - '} · ${a.method || ' - '} · ${a.privilege || ' - '} · ${a.session_ref || ''}`)
        lines.push('')
      }
      if (g.creds.length) {
        lines.push('### Credentials', '')
        for (const c of g.creds) lines.push(`- ${c.host} · ${c.username || ' - '} · ${c.secret_type || ' - '} · ${c.privilege || ' - '} · ${c.secret_ref || ''}`)
        lines.push('')
      }
      if (g.files.length) {
        lines.push('### Attack files', '')
        for (const f of g.files) lines.push(`- \`${f.name}\`(${f.kind}): ${f.description || ' - '}｜effect: ${f.evidence}｜path: ${f.path}`)
        lines.push('')
      }
      if (g.chain.length) {
        lines.push('### Attack chain', '')
        for (const st of g.chain) lines.push(`${st.seq}. [${st.stage}] ${st.title}${st.detail ? '  -  ' + st.detail : ''}`)
        lines.push('')
      }
      const entry = {
        key: g.key, label: g.label, kind: g.kind, segment: g.segment || 'unassigned',
        stats: { vulns: g.vulns.length, bySeverity, accesses: g.access.length, credentials: g.creds.length, files: g.files.length, chainSteps: g.chain.length },
        markdown: lines.join('\n'),
      }
      list.push(entry)
      const cidr = entry.segment
      if (!groups.has(cidr)) groups.set(cidr, { cidr, targets: [] })
      groups.get(cidr).targets.push(entry)
    }
    const grouped = Array.from(groups.values())
      .map((g) => ({ cidr: g.cidr, targets: g.targets.slice().sort((a, b) => b.stats.vulns - a.stats.vulns || a.label.localeCompare(b.label)) }))
      .sort((a, b) => a.cidr.localeCompare(b.cidr))
    return {
      generated_at: nowIso(),
      engagement: { id, name: meta.target_name || id, scope: meta.scope_cidrs || [] },
      groups: grouped,
      targets: list,
      totals: {
        targets: list.length,
        vulns: vulns.length,
        accesses: access.length,
        credentials: creds.length,
        files: files.length,
        filteredOut: allVulns.length - vulns.length,
      },
    }
  }

  /* ---------- Reports ---------- */

  /**
   * Generate the Markdown results report.
   *
   * Deliver only scoring findings: status confirmed / exploited, and severity critical / high / medium.
   * Pending (candidate), false-positive, and low/info severity findings never enter the report  - 
   * they are process noise (a watering hole). The recon asset inventory does not go into the report either (see the asset mapping page).
   * The report keeps: scored findings (with raw requests that paste into Burp/Yakit), the attack chain (internal breakthrough results),
   * Access and credentials obtained, plus remediation advice.
   *
   * @param id - engagement id.
   * @param options - `{ all: true }` outputs every finding (for self-check, not as a deliverable).
   */
  report(id, options = {}) {
    const meta = readMeta(this.metaPathOf(id)) || {}
    const includeAll = options.all === true
    const chain = this.listChain(id)
    const creds = this.listCredentials(id, {})
    const access = this.listAccess(id, {})
    const allVulns = this.listVulns(id, { limit: 2000 }).items
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
    const isResult = (v) => v.status === 'confirmed' || v.status === 'exploited'
    const isReal = (v) => v.severity === 'critical' || v.severity === 'high' || v.severity === 'medium'
    const vulns = (includeAll ? allVulns : allVulns.filter((v) => isResult(v) && isReal(v)))
      .slice()
      .sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9))
    const filteredOut = allVulns.length - vulns.length

    const lines = []
    const push = (...xs) => lines.push(...xs)
    const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
    for (const v of vulns) bySeverity[v.severity] = (bySeverity[v.severity] || 0) + 1
    const exploited = vulns.filter((v) => v.status === 'exploited').length

    push(`# Exercise Results Report  -  ${meta.target_name || id}`, '')
    push(`- Generated at: ${nowIso()}`)
    push(`- Authorized scope: ${(meta.scope_cidrs || []).join(', ') || '(not recorded)'}`)
    push(`- Results overview: ${vulns.length} scoring findings (critical ${bySeverity.critical} · high ${bySeverity.high} · medium ${bySeverity.medium}) · ${exploited} successfully exploited · ${access.length} assets controlled · ${creds.length} credentials obtained`)
    push('')

    push('## 1. Resulting findings', '')
    if (!vulns.length) {
      push('No deliverable scored findings for this exercise (only verified or exploited findings of medium severity and above are included).', '')
    } else {
      for (const v of vulns) {
        push(`### [${(v.severity || 'info').toUpperCase()}] ${v.cve ? v.cve + '  -  ' : ''}${v.title || ''}`, '')
        push(`- Target: ${v.target || ' - '}`)
        push(`- Asset: ${v.asset_ip || ' - '}(${v.segment_cidr || ' - '})`)
        push(`- Status: ${v.status === 'exploited' ? 'successfully exploited' : 'verified'} · confidence: ${v.confidence === null || v.confidence === undefined ? ' - ' : v.confidence} · Discovery method: ${v.source || ' - '}`)
        push(`- Impact and evidence: ${v.evidence || ' - '}`)
        const evidence = this.listHttpEvidence(id, { vuln_id: v.id })
        if (evidence.length) {
          push('', '**Reproduction request (paste straight into Burp Suite / Yakit)**:', '')
          for (const e of evidence) {
            push(`*${e.label || e.method + ' ' + (e.url || '')}*`, '')
            if (e.request) push('```http', e.request.replace(/\r/g, '').trim(), '```', '')
            if (e.response) push('Response summary: ', '```http', String(e.response).replace(/\r/g, '').trim().slice(0, 2000), '```', '')
          }
        }
        push('')
      }
    }

    push('## 2. Attack chain', '')
    if (chain.length) {
      for (const s of chain) {
        push(`${s.seq}. **[${s.stage}] ${s.title}**`)
        if (s.asset_ip) push(`   - Asset: ${s.asset_ip}`)
        if (s.vuln_title || s.vuln_cve) push(`   - Finding: ${s.vuln_cve ? s.vuln_cve + ' ' : ''}${s.vuln_title || ''}`)
        if (s.detail) push(`   - Notes: ${s.detail}`)
        if (s.evidence_ref) push(`   - Evidence: ${s.evidence_ref}`)
      }
    } else push('(attack chain steps not recorded)')
    push('')

    push('## 3. Access and credentials obtained', '')
    if (access.length) {
      push('| Host | Account | Method | Access | Evidence |', '| --- | --- | --- | --- | --- |')
      for (const a of access) push(`| ${a.host} | ${a.username || ' - '} | ${a.method || ' - '} | ${a.privilege || ' - '} | ${a.session_ref || ' - '} |`)
    } else push('(no usable access obtained)')
    push('')
    if (creds.length) {
      push('| Host | Account | Type | Access | Reference |', '| --- | --- | --- | --- | --- |')
      for (const c of creds) push(`| ${c.host} | ${c.username || ' - '} | ${c.secret_type || ' - '} | ${c.privilege || ' - '} | ${c.secret_ref || ' - '} |`)
    } else push('(no credentials obtained)')
    push('')

    push('## 4. Remediation advice', '')
    const advice = []
    if (vulns.some((v) => v.cve)) advice.push('1. Patch the affected components first, by the CVE IDs above, establish a component version baseline and bring it under patch management.')
    if (access.some((a) => a.method === 'webshell' || a.method === 'rce' || a.method === 'upload')) advice.push('2. Tighten the file-upload and command-execution surface: no execution in upload directories, allowlist validation, run web processes with least privilege.')
    if (access.some((a) => a.method === 'vnc' || a.method === 'rdp' || a.method === 'ssh')) advice.push('3. Shrink the remote-management exposure (no VNC/RDP/SSH reachable from the internet) and enforce strong passwords and multi-factor authentication.')
    if (creds.some((c) => c.secret_type === 'connection-string')) advice.push('4. Stop leaking database connection strings through endpoints or configuration; move secrets into centralized secret management and require authentication on the endpoints.')
    advice.push(`${advice.length + 1}. Add consistent authentication and broken-access-control checks to the interfaces involved here, and build an interface inventory with automated regression tests.`)
    push(...advice, '')

    if (filteredOut > 0 && !includeAll) {
      push(`> This report includes only verified/exploited scoring findings rated medium or above; a further ${filteredOut} pending, false-positive, or low/info records are excluded (view them on the Finding Results page).`)
      push('')
    }

    return {
      markdown: lines.join('\n'),
      generated_at: nowIso(),
      stats: {
        results: vulns.length,
        bySeverity,
        exploited,
        filteredOut,
        accesses: access.length,
        credentials: creds.length,
        chainSteps: chain.length,
      },
    }
  }

  /* ---------- Write primitives ---------- */
  #upsertSegment(db, seg) {
    db.prepare(`INSERT INTO segment(cidr, ip_start, ip_end, org, asn, country, city, source, first_seen, last_seen)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(cidr) DO UPDATE SET
        org = COALESCE(excluded.org, segment.org),
        asn = COALESCE(excluded.asn, segment.asn),
        country = COALESCE(excluded.country, segment.country),
        city = COALESCE(excluded.city, segment.city),
        last_seen = excluded.last_seen`).run(
      seg.cidr, seg.ip_start ?? null, seg.ip_end ?? null, seg.org ?? null, seg.asn ?? null,
      seg.country ?? null, seg.city ?? null, seg.source ?? null, seg.first_seen ?? nowIso(), nowIso(),
    )
  }

  #upsertAsset(db, a) {
    const cidr = a.segment_cidr || cidrOf(a.ip)
    this.#upsertSegment(db, { cidr, source: a.provenance, first_seen: a.first_seen })
    const t = nowIso()
    /* discovered_at = when this database first saw the asset; repeated collection only refreshes last_seen,
       leaves discovered_at alone (otherwise"discovery time"becomes"the last collection time", which counts as not recorded at all). */
    db.prepare(`INSERT INTO asset(segment_cidr, ip, ip_int, state, primary_name, confidence, first_seen, last_seen, discovered_at, scope)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(segment_cidr, ip) DO UPDATE SET
        state = COALESCE(excluded.state, asset.state),
        primary_name = COALESCE(excluded.primary_name, asset.primary_name),
        scope = COALESCE(NULLIF(asset.scope, ''), excluded.scope),
        discovered_at = COALESCE(NULLIF(asset.discovered_at, ''), excluded.discovered_at),
        last_seen = excluded.last_seen`).run(
      cidr, a.ip, ipToInt(a.ip), a.state ?? 'unknown', a.primary_name ?? null, a.confidence ?? null,
      a.first_seen ?? t, t, a.discovered_at ?? t, a.scope || scopeOfIp(a.ip),
    )
    return db.prepare('SELECT id FROM asset WHERE segment_cidr = ? AND ip = ?').get(cidr, a.ip).id
  }

  #observe(db, entityKind, entityId, attr, value, provenance, tool, rawRef) {
    db.prepare(`INSERT INTO observation(entity_kind, entity_id, attr, value, provenance, tool, collected_at, raw_ref)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      entityKind, entityId, attr ?? null, value == null ? null : String(value),
      provenance ?? 'unknown', tool ?? null, nowIso(), rawRef ?? null,
    )
  }

  #edge(db, srcKind, srcId, dstKind, dstId, relation, confidence) {
    db.prepare(`INSERT INTO edge(src_kind, src_id, dst_kind, dst_id, relation, confidence, first_seen, last_seen)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(src_kind, src_id, dst_kind, dst_id, relation) DO UPDATE SET last_seen = excluded.last_seen`).run(
      srcKind, String(srcId), dstKind, String(dstId), relation, confidence ?? null, nowIso(), nowIso(),
    )
  }

  /** Rebuild the full-text index row of one asset (list, graph and later agents share one index). */
  #reindex(db, assetId) {
    const a = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId)
    if (!a) return
    /* Without FTS5 no index table is created, so skip this block  -  search falls back to the LIKE branch in listAssets,
       so those lookups above are not wasted either. */
    if (!HAS_FTS5) return
    const names = db.prepare('SELECT name FROM asset_name WHERE asset_id = ?').all(assetId).map((r) => r.name).join(' ')
    const banners = db.prepare('SELECT banner FROM port WHERE asset_id = ? AND banner IS NOT NULL').all(assetId).map((r) => r.banner).join(' ')
    const titles = db.prepare('SELECT title FROM port WHERE asset_id = ? AND title IS NOT NULL').all(assetId).map((r) => r.title).join(' ')
      + ' ' + db.prepare('SELECT url FROM port WHERE asset_id = ? AND url IS NOT NULL').all(assetId).map((r) => r.url).join(' ')
      + ' ' + db.prepare(`SELECT s.product, s.name, s.version FROM service s JOIN port p ON p.id = s.port_id WHERE p.asset_id = ?`)
        .all(assetId).map((r) => [r.name, r.product, r.version].filter(Boolean).join(' ')).join(' ')
    const fps = db.prepare('SELECT vendor, product, version, category FROM fingerprint WHERE asset_id = ?')
      .all(assetId).map((r) => [r.category, r.vendor, r.product, r.version].filter(Boolean).join(' ')).join(' ')
    db.prepare('DELETE FROM asset_fts WHERE asset_id = ?').run(String(assetId))
    db.prepare('INSERT INTO asset_fts(asset_id, ip, names, banners, titles, fingerprints) VALUES(?,?,?,?,?,?)')
      .run(String(assetId), a.ip, names, banners, titles, fps)
  }

  /**
   * Taking collection results into the database (the unified ingest format for recon agents and external tools).
   * bundle = { scan:{tool,argv,agent_session_id}, segments:[], assets:[], edges:[] }
   * asset  = { ip, state, primary_name, provenance, tool, names:[{name,kind}],
   *            ports:[{port,proto,service,product,version,banner,provenance,tool,
   *                    fingerprints:[{category,vendor,product,version,evidence}]}] }
   */
  importBundle(id, bundle = {}) {
    const db = this.db(id)
    const counts = { segments: 0, assets: 0, ports: 0, services: 0, fingerprints: 0, names: 0, edges: 0 }
    let runId = null
    db.exec('BEGIN IMMEDIATE')
    try {
      if (bundle.scan) {
        const r = db.prepare(`INSERT INTO scan_run(agent_session_id, tool, argv, started_at, status)
          VALUES(?,?,?,?,'completed')`).run(
          bundle.scan.agent_session_id ?? null, bundle.scan.tool ?? null,
          bundle.scan.argv ? JSON.stringify(bundle.scan.argv) : null, nowIso(),
        )
        runId = Number(r.lastInsertRowid)
      }
      for (const seg of bundle.segments || []) { this.#upsertSegment(db, seg); counts.segments++ }
      for (const a of bundle.assets || []) {
        const provenance = a.provenance || 'active'
        const tool = a.tool || (bundle.scan && bundle.scan.tool) || null
        const assetId = this.#upsertAsset(db, Object.assign({}, a, { provenance }))
        counts.assets++
        for (const n of a.names || []) {
          db.prepare(`INSERT INTO asset_name(asset_id, name, kind, provenance, tool, first_seen, last_seen)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(asset_id, name, kind) DO UPDATE SET last_seen = excluded.last_seen`)
            .run(assetId, n.name, n.kind ?? 'domain', n.provenance ?? provenance, tool, nowIso(), nowIso())
          counts.names++
          this.#observe(db, 'asset', assetId, 'name', n.name, n.provenance ?? provenance, tool, runId)
          this.#edge(db, 'domain', n.name, 'asset', assetId, 'resolves')
        }
        if (a.primary_name) this.#observe(db, 'asset', assetId, 'primary_name', a.primary_name, provenance, tool, runId)
        for (const p of a.ports || []) {
          const pProv = p.provenance || provenance
          db.prepare(`INSERT INTO port(asset_id, proto, port, state, provenance, tool, banner, url, title, first_seen, last_seen)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(asset_id, proto, port) DO UPDATE SET
              state = excluded.state,
              banner = COALESCE(excluded.banner, port.banner),
              url = COALESCE(excluded.url, port.url),
              title = COALESCE(excluded.title, port.title),
              last_seen = excluded.last_seen`)
            .run(assetId, p.proto ?? 'tcp', Number(p.port), p.state ?? 'open', pProv, p.tool ?? tool,
              p.banner ?? null, p.url ?? null, p.title ?? null, nowIso(), nowIso())
          const portId = db.prepare('SELECT id FROM port WHERE asset_id = ? AND proto = ? AND port = ?')
            .get(assetId, p.proto ?? 'tcp', Number(p.port)).id
          counts.ports++
          this.#observe(db, 'port', portId, 'open', `${p.port}/${p.proto ?? 'tcp'}`, pProv, p.tool ?? tool, runId)
          if (p.service || p.product || p.version) {
            db.prepare(`INSERT INTO service(port_id, name, product, version, cpe, provenance, tool, first_seen, last_seen)
              VALUES(?,?,?,?,?,?,?,?,?)`).run(
              portId, p.service ?? null, p.product ?? null, p.version ?? null, p.cpe ?? null,
              pProv, p.tool ?? tool, nowIso(), nowIso(),
            )
            counts.services++
            this.#observe(db, 'port', portId, 'service', [p.service, p.product, p.version].filter(Boolean).join(' '), pProv, p.tool ?? tool, runId)
          }
          for (const fp of p.fingerprints || []) {
            db.prepare(`INSERT INTO fingerprint(asset_id, port_id, category, vendor, product, version, evidence, confidence, provenance, tool, first_seen, last_seen)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
              assetId, portId, fp.category ?? null, fp.vendor ?? null, fp.product ?? null, fp.version ?? null,
              fp.evidence ?? null, fp.confidence ?? null, fp.provenance ?? pProv, fp.tool ?? tool, nowIso(), nowIso(),
            )
            counts.fingerprints++
            this.#observe(db, 'asset', assetId, 'fingerprint',
              [fp.category, fp.vendor, fp.product, fp.version].filter(Boolean).join(' '),
              fp.provenance ?? pProv, fp.tool ?? tool, runId)
          }
        }
        this.#reindex(db, assetId)
      }
      for (const e of bundle.edges || []) {
        this.#edge(db, e.src_kind, e.src_id, e.dst_kind, e.dst_id, e.relation, e.confidence)
        counts.edges++
      }
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* preserve the original SQLite failure */ }
      throw error
    }
    return { scan_run_id: runId, counts, stats: this.stats(id) }
  }

  /* ---------- Prompts ---------- */

  /**
   * Role files and the default-fingerprint manifest share one flat directory.
   * Validate the leaf without following it, before any read, backup or write.
   * A dangling link is an existing non-regular entry, not a missing file.
   */
  #promptFilePathOf(id, name) {
    const dir = this.promptsDirOf(id)
    const path = join(dir, name)
    let info
    try {
      info = lstatSync(path)
    } catch (error) {
      if (error?.code === 'ENOENT') return { path, exists: false }
      throw error
    }
    if (info.isSymbolicLink() || !info.isFile()) throw new RedteamPublicError(PROMPT_STORAGE_UNSAFE)
    return { path, exists: true }
  }

  /** List of default prompt fingerprints (records the content fingerprint from the last time this engagement was written with defaults). */
  promptManifestPathOf(id) { return this.#promptFilePathOf(id, '.defaults.json').path }

  readPromptManifest(id) {
    const target = this.#promptFilePathOf(id, '.defaults.json')
    if (!target.exists) return {}
    const raw = readFileSync(target.path, 'utf8')
    try { return normalizePromptManifest(JSON.parse(raw)) } catch { return {} }
  }

  writePromptManifest(id, manifest) {
    mkdirSync(this.promptsDirOf(id), { recursive: true })
    const target = this.#promptFilePathOf(id, '.defaults.json')
    writeFileSync(target.path, JSON.stringify(normalizePromptManifest(manifest), null, 2),
      target.exists ? 'utf8' : { encoding: 'utf8', flag: 'wx' })
  }

  /**
   * Take"still an old built-in default"have their role prompts swapped for the current version; anything the user edited stays as it is.
   *
   * How it is decided: the content fingerprint equals ① the fingerprint recorded when this engagement last wrote the defaults (manifest), or
   * ② the default fingerprint of any historical version (LEGACY_PROMPT_HASHES). Neither matching = the user wrote it themselves.
   * It runs on every prompt read (each time the panel opens), so older engagements pick up the new version automatically.
   *
   * @param id - engagement id.
   * @param options - `{ force?: boolean }`: when force is set, connect to"user-authored"also covered (used for bulk script upgrades).
   * @returns `{ changed, kept, created }`  -  kept means it was judged"user-authored, retained"role.
   */
  refreshDefaultPrompts(id, options = {}) {
    const manifest = this.readPromptManifest(id)
    /* Validate every role before changing any of them, so a poisoned sibling
       cannot leave an otherwise healthy profile partially refreshed. */
    const entries = Object.keys(ROLE_TITLES).map((role) => ({
      role, next: DEFAULT_PROMPTS[role] || '', ...this.#promptFilePathOf(id, `${role}.md`),
    }))
    let changed = 0
    let created = 0
    const kept = []
    for (const { role, next, path: p, exists } of entries) {
      /* Newly added roles (e.g. the v0.9.0 asset inventory assess / main session plan): older engagements lack the file,
         create one from the current defaults directly, with no manual filling in by the user */
      if (!exists) {
        if (next !== '') {
          mkdirSync(this.promptsDirOf(id), { recursive: true })
          this.#promptFilePathOf(id, `${role}.md`)
          writeFileSync(p, next, { encoding: 'utf8', flag: 'wx' })
          manifest[role] = promptHash(next)
          created += 1
        }
        continue
      }
      const cur = readFileSync(p, 'utf8')
      const h = promptHash(cur)
      const hNext = promptHash(next)
      if (h === hNext) { manifest[role] = hNext; continue }
      const wasDefault = options.force === true || manifest[role] === h || (LEGACY_PROMPT_HASHES[role] || []).includes(h)
      if (!wasDefault) { kept.push(role); continue }
      /* keep a .bak before overwriting, so a wrong call can still be recovered */
      try {
        copyFileSync(p, `${p}.bak-${Date.now()}-${randomBytes(6).toString('hex')}`, fsConstants.COPYFILE_EXCL)
      } catch { /* a backup is best-effort; an existing backup is never overwritten */ }
      writeFileSync(p, next, 'utf8')
      manifest[role] = hNext
      changed += 1
    }
    this.writePromptManifest(id, manifest)
    return { changed, kept, created }
  }

  listPrompts(id) {
    mkdirSync(this.promptsDirOf(id), { recursive: true })
    this.refreshDefaultPrompts(id)
    return Object.entries(ROLE_TITLES).map(([role, title]) => {
      const { path: p, exists } = this.#promptFilePathOf(id, `${role}.md`)
      return {
        role, title,
        /* The main session (plan) is never dispatched and serves only as a persona reference  -  label it in the panel so nobody thinks it has to be dispatched */
        planner: role === PLANNER_ROLE,
        dispatcher: role !== PLANNER_ROLE,
        content: exists ? readFileSync(p, 'utf8') : '',
        updated_at: exists ? statSync(p).mtime.toISOString() : null,
      }
    })
  }

  /** Restore a role prompt to the builtin default (for when a user edited it into breakage, or an older engagement needs the new prompts). */
  resetPrompts(id, role) {
    if (role !== undefined && role !== null) {
      assertPromptRole(role)
      this.savePrompt(id, role, Object.hasOwn(DEFAULT_PROMPTS, role) ? DEFAULT_PROMPTS[role] : '')
      return { reset: [role] }
    }
    const done = []
    for (const r of Object.keys(ROLE_TITLES)) this.#promptFilePathOf(id, `${r}.md`)
    this.#promptFilePathOf(id, '.defaults.json')
    for (const r of Object.keys(ROLE_TITLES)) { this.savePrompt(id, r, DEFAULT_PROMPTS[r] || ''); done.push(r) }
    return { reset: done }
  }

  savePrompt(id, role, content) {
    assertPromptRole(role)
    if (content !== undefined && content !== null && typeof content !== 'string') {
      throw new RedteamPublicError('prompt content must be a string')
    }
    const text = content ?? ''
    const fallback = Object.hasOwn(DEFAULT_PROMPTS, role) ? DEFAULT_PROMPTS[role] : ''
    const manifest = this.readPromptManifest(id)
    mkdirSync(this.promptsDirOf(id), { recursive: true })
    const target = this.#promptFilePathOf(id, `${role}.md`)
    writeFileSync(target.path, text, target.exists ? 'utf8' : { encoding: 'utf8', flag: 'wx' })
    /* Note whether this is"current built-in default": if so it upgrades automatically with new versions; otherwise it counts as user-authored and is never overwritten */
    if (promptHash(text) === promptHash(fallback)) manifest[role] = promptHash(text)
    else delete manifest[role]
    this.writePromptManifest(id, manifest)
    return { role, bytes: Buffer.byteLength(text) }
  }

}
