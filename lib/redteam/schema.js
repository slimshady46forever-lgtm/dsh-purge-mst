import { DatabaseSync } from 'node:sqlite'
/* The single implementation of the scoring / decision rules lives in score-rules.js; this file keeps only DDL and migrations.
   parseTargetPort used inside migrate() is taken from there as well; no duplicate is kept. */
import { parseTargetPort } from './score-rules.js'

/**
 * Fact database schema and incremental migrations (zero dependencies).
 *
 * A module extracted from core.js: **the DDL and the migrations are"the shape of the data"’s single source of truth**,
 * Once separated from"how to use this data"(the RedteamStore methods),
 * reading the schema no longer means scrolling past 500 lines of scoring logic, and changing the schema never touches business code.
 *
 * Both migrations follow one discipline: **check PRAGMA before ADD COLUMN**, so they are repeatable and old databases need no rebuild.
 * A schema that cannot be read is always treated as"”this column does not exist”"and handled that way (returns false), leaving ensure to try ALTER;
 * Treating it instead as"”the column already exists”"makes the migration silently skip, and the failure point moves from"”a migration failure”"to the remote SQL execution site.
 */

/* ------------------------------------------------------------------ FTS5 capability detection */

/**
 * whether this machine’s `node:sqlite` comes with FTS5.
 *
 * **Detection is mandatory**: FTS5 is a compile-time option, so Node builds differ --
 * Node 22.14’s `node:sqlite` does not have (`no such module: fts5`), 22.23 has it.
 * so its presence must not be assumed: when CI and the local Node versions differ, the whole DDL cannot be built.
 * Semantics: fall back to LIKE search only when FTS5 is absent -- machines that have FTS5 keep exactly the same behavior.
 *
 * `REDTEAM_NO_FTS5=1` can force the fallback path: once CI moves to a Node build with FTS5,
 * the fallback branch would never run again, so it needs a switch that can trigger it on demand (see test/fts-fallback.test.mjs).
 */
export const HAS_FTS5 = (() => {
  if (process.env.REDTEAM_NO_FTS5 === '1') return false
  try {
    const probe = new DatabaseSync(':memory:')
    try {
      probe.exec('CREATE VIRTUAL TABLE __fts5_probe USING fts5(x)')
      return true
    } finally {
      probe.close()
    }
  } catch {
    return false
  }
})()

/* ------------------------------------------------------------------ FTS virtual table DDL */

/**
 * Two full-text search virtual tables. **Exported separately** because they depend on FTS5:
 * on a build without FTS5, creating the tables throws `no such module: fts5`and takes the entire DDL down with it.
 * the caller uses `HAS_FTS5` decides whether they are spliced into the DDL (see db() / kb() in core.js).
 */
export const ASSET_FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS asset_fts USING fts5(
  asset_id UNINDEXED, ip, names, banners, titles, fingerprints
);
`

export const POC_FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS poc_fts USING fts5(
  poc_id UNINDEXED, title, cve, component, versions, tags, description, content
);
`

/* ------------------------------------------------------------------ target database schema */

export const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS scan_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_session_id TEXT, tool TEXT, argv TEXT,
  started_at TEXT, finished_at TEXT, status TEXT DEFAULT 'running'
);

CREATE TABLE IF NOT EXISTS segment (
  cidr TEXT PRIMARY KEY, ip_start TEXT, ip_end TEXT,
  org TEXT, asn TEXT, country TEXT, city TEXT,
  source TEXT, first_seen TEXT, last_seen TEXT
);

CREATE TABLE IF NOT EXISTS asset (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  segment_cidr TEXT NOT NULL, ip TEXT NOT NULL, ip_int INTEGER,
  state TEXT DEFAULT 'unknown', primary_name TEXT, confidence REAL,
  first_seen TEXT, last_seen TEXT, discovered_at TEXT,
  test_status TEXT DEFAULT 'untested', test_notes TEXT, test_surface TEXT,
  test_updated_at TEXT, test_updated_by TEXT, blocked_count INTEGER DEFAULT 0,
  priority TEXT, potential TEXT, assess_reason TEXT, assessed_at TEXT, assessed_by TEXT,
  UNIQUE(segment_cidr, ip)
);

CREATE TABLE IF NOT EXISTS asset_name (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT,
  provenance TEXT, tool TEXT, first_seen TEXT, last_seen TEXT,
  UNIQUE(asset_id, name, kind)
);

CREATE TABLE IF NOT EXISTS port (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, proto TEXT DEFAULT 'tcp', port INTEGER NOT NULL,
  state TEXT DEFAULT 'open', provenance TEXT, tool TEXT, banner TEXT,
  url TEXT, title TEXT,
  first_seen TEXT, last_seen TEXT,
  UNIQUE(asset_id, proto, port)
);

CREATE TABLE IF NOT EXISTS service (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  port_id INTEGER NOT NULL, name TEXT, product TEXT, version TEXT, cpe TEXT,
  provenance TEXT, tool TEXT, first_seen TEXT, last_seen TEXT
);

CREATE TABLE IF NOT EXISTS fingerprint (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, port_id INTEGER,
  category TEXT, vendor TEXT, product TEXT, version TEXT,
  evidence TEXT, confidence REAL, provenance TEXT, tool TEXT,
  first_seen TEXT, last_seen TEXT
);

CREATE TABLE IF NOT EXISTS observation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_kind TEXT NOT NULL, entity_id INTEGER NOT NULL,
  attr TEXT, value TEXT, provenance TEXT, tool TEXT,
  scan_run_id INTEGER, collected_at TEXT, raw_ref TEXT
);

CREATE TABLE IF NOT EXISTS edge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  src_kind TEXT NOT NULL, src_id TEXT NOT NULL,
  dst_kind TEXT NOT NULL, dst_id TEXT NOT NULL,
  relation TEXT NOT NULL, confidence REAL, scan_run_id INTEGER,
  first_seen TEXT, last_seen TEXT,
  UNIQUE(src_kind, src_id, dst_kind, dst_id, relation)
);

CREATE TABLE IF NOT EXISTS tag (
  entity_kind TEXT NOT NULL, entity_id INTEGER NOT NULL, tag TEXT NOT NULL,
  note TEXT, created_by TEXT, created_at TEXT,
  PRIMARY KEY (entity_kind, entity_id, tag)
);

CREATE TABLE IF NOT EXISTS vuln (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, port_id INTEGER, cve TEXT, title TEXT, severity TEXT,
  source TEXT, confidence REAL, status TEXT, evidence TEXT, target TEXT,
  found_by_agent TEXT, found_at TEXT, gained TEXT, agent TEXT
);

/* Score points: derived from the attack-and-defense drill scoring rules; users can edit value, enablement and category */
CREATE TABLE IF NOT EXISTS score_point (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  category TEXT,
  points INTEGER DEFAULT 0,
  max_hits INTEGER DEFAULT 1,
  description TEXT,
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT, updated_at TEXT,
  /* -- Decision fields added by the Intrusion Break-in Scoring Rules (v0.11.0) --------------------
     rule: rule number (RULE 1...25); **score points of the same rule share that rule’s score cap**
     tier: the tier within one rule (ordinary permission / admin permission / bonus points...), used by the console and the report to group rows
     cap: the accumulated score cap of this rule (0 = no cap)
     dedup_scope: scoring scope service (same asset and port counts only the highest row) / system (same system counts the highest permission once)
                  / target (the whole target counts once) / none (accumulated per node or card)
     legacy: 1 = old-edition score point (kept after migration but disabled; historical reference only, not scored under the new rules) */
  /* src: the original item number in the Intrusion Break-in Scoring Rules (Merged Edition) (a merged row carries the first original number); used only to reconcile with the original table */
  src INTEGER,
  rule INTEGER,
  tier TEXT,
  cap INTEGER DEFAULT 0,
  dedup_scope TEXT DEFAULT 'service',
  legacy INTEGER DEFAULT 0,
  /* builtin: 1 = built-in score point shipped with the Intrusion Break-in Scoring Rules (value / cap / scope locked by the rule,
     users can only toggle enable/disable); 0 = user-created point (freely editable and never removed by the seeding logic).
     Deciding whether a point is built-in **must use this flag**, never a code list: once a user-created score point is judged legacy residue,
     it is deleted together with its hits the next time the score console is read, while the write side still reports success. */
  builtin INTEGER DEFAULT 0
);

/* Score hits: a score point was achieved on a target */
/* Combat stages: the five stages of the full attack path graph (content is editable) */
CREATE TABLE IF NOT EXISTS stage (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subtitle TEXT,
  color TEXT,
  goal TEXT,
  sections TEXT,
  tools TEXT,
  transition TEXT,
  sort_order INTEGER DEFAULT 0,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS score_hit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  point_id INTEGER NOT NULL,
  asset_id INTEGER, vuln_id INTEGER, step_id INTEGER, target TEXT,
  evidence TEXT, note TEXT,
  self_created INTEGER DEFAULT 0,
  port INTEGER,
  recorded_by TEXT, recorded_at TEXT,
  /* The actual points of this hit (NULL = use the score point’s default points).
     the Merged Edition folds several tiers of one item into a single row (for example server host permission"”ordinary 10 / admin 50”",
     domain control permission"”top-level 50 / second-level 20”"), **tier differences can only live on each individual hit**,
     otherwise"the highest permission counts once"cannot be expressed. */
  points INTEGER,
  /* Multiplier: G5 data volume doubling (×2) / G6 IPv6 results ×3. **Applies to the permission points**,
     it multiplies with points and only then counts toward the cap. It is stored so the console and the report can explain"”why this hit is worth 200 points”",
     rather than let the reader think the value was computed wrong. */
  multiplier REAL DEFAULT 1
);

/* Credentials: secret_value holds the plaintext password/key (shown directly in the console so it can be reused at any time), secret_ref points at the evidence file under runs/.
   Note: this database is local only; never commit the database file or any export to any repository. */
CREATE TABLE IF NOT EXISTS credential (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, host TEXT, username TEXT, secret_type TEXT,
  secret_value TEXT, secret_ref TEXT,
  privilege TEXT, source TEXT, tool TEXT, note TEXT,
  found_by_agent TEXT, found_at TEXT, agent TEXT,
  UNIQUE(host, username, secret_type)
);

/* Access session: one controllable access record after an entry was obtained (the starting point of lateral movement) */
CREATE TABLE IF NOT EXISTS access_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, host TEXT, username TEXT, method TEXT, privilege TEXT,
  session_ref TEXT, note TEXT, found_by_agent TEXT, obtained_at TEXT
);

/* WebShell: a controllable entry already landed. The agent can reuse it at any time, avoiding"forgetting a webshell exists by the end of the run" */
CREATE TABLE IF NOT EXISTS webshell (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, url TEXT NOT NULL, shell_type TEXT, pass_key TEXT,
  secret_ref TEXT, privilege TEXT,
  status TEXT DEFAULT 'unknown', last_check TEXT, check_note TEXT, latency_ms INTEGER,
  note TEXT, found_by_agent TEXT, created_at TEXT, updated_at TEXT, agent TEXT,
  UNIQUE(url, pass_key)
);

/* Internal tunnel: suo5 / socks5 / ssh -R / frp etc. Records the entry, the listen address and the reachable segments */
CREATE TABLE IF NOT EXISTS tunnel (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER, webshell_id INTEGER, kind TEXT, listen TEXT,
  entry TEXT, reach TEXT,
  entry_kind TEXT,
  status TEXT DEFAULT 'unknown', last_check TEXT, check_note TEXT, latency_ms INTEGER,
  pid TEXT, command TEXT, note TEXT, found_by_agent TEXT, created_at TEXT, updated_at TEXT, agent TEXT
);

/* HTTP evidence: raw request/response, pastable straight into Burp Suite / Yakit for reproduction */
CREATE TABLE IF NOT EXISTS http_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vuln_id INTEGER, asset_id INTEGER, label TEXT,
  method TEXT, url TEXT, status INTEGER,
  request TEXT, response TEXT, note TEXT,
  captured_by TEXT, captured_at TEXT
);

/* Attack files: scripts/POCs/EXPs that actually worked against a target (only verified ones are collected) */
CREATE TABLE IF NOT EXISTS attack_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target TEXT NOT NULL, target_kind TEXT, name TEXT NOT NULL, kind TEXT,
  path TEXT NOT NULL, description TEXT, evidence TEXT,
  asset_id INTEGER, vuln_id INTEGER, created_by TEXT, created_at TEXT,
  UNIQUE(target, name)
);

/* Attack chain steps: chain nodes recorded by a human or the agent, used by the attack chain page and the report.
   the tool/agent/result columns are"”how this step was done”"’s evidence: the report must state how the account password was obtained and
   how the tunnel was built rests on the tool and command text recorded on the step. */
CREATE TABLE IF NOT EXISTS attack_step (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seq INTEGER, stage TEXT, title TEXT, detail TEXT,
  asset_id INTEGER, vuln_id INTEGER, access_id INTEGER, point_id INTEGER,
  evidence_ref TEXT, tool TEXT, agent TEXT, result TEXT,
  recorded_by TEXT, recorded_at TEXT
);

/* Evidence screenshots: the"”visible”"piece of material for a scoring result.
   On-disk location: <target dir>/shots/; the database stores only the file name and metadata -- images never go into SQLite.
   kind: screenshot is a live screenshot; card is an evidence excerpt card generated from records; the report labels the two separately. */
CREATE TABLE IF NOT EXISTS shot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  point_id INTEGER, hit_id INTEGER, asset_id INTEGER, vuln_id INTEGER,
  target TEXT, label TEXT, note TEXT,
  file TEXT NOT NULL,
  kind TEXT DEFAULT 'screenshot',
  mime TEXT, bytes INTEGER, width INTEGER, height INTEGER, sha256 TEXT,
  source_ref TEXT, captured_at TEXT, found_by_agent TEXT, agent TEXT, created_at TEXT,
  UNIQUE(file)
);


CREATE INDEX IF NOT EXISTS ix_asset_segment ON asset(segment_cidr);
CREATE INDEX IF NOT EXISTS ix_asset_ip_int ON asset(ip_int);
CREATE INDEX IF NOT EXISTS ix_port_asset ON port(asset_id);
CREATE INDEX IF NOT EXISTS ix_port_port ON port(port);
CREATE INDEX IF NOT EXISTS ix_service_port ON service(port_id);
CREATE INDEX IF NOT EXISTS ix_service_name ON service(name, product, version);
CREATE INDEX IF NOT EXISTS ix_fp_asset ON fingerprint(asset_id);
CREATE INDEX IF NOT EXISTS ix_fp_product ON fingerprint(product, version);
CREATE INDEX IF NOT EXISTS ix_edge_src ON edge(src_kind, src_id);
CREATE INDEX IF NOT EXISTS ix_edge_dst ON edge(dst_kind, dst_id);
CREATE INDEX IF NOT EXISTS ix_obs_entity ON observation(entity_kind, entity_id);
CREATE INDEX IF NOT EXISTS ix_vuln_asset ON vuln(asset_id);
CREATE INDEX IF NOT EXISTS ix_vuln_sev ON vuln(severity, status);
CREATE INDEX IF NOT EXISTS ix_vuln_cve ON vuln(cve);
CREATE INDEX IF NOT EXISTS ix_cred_host ON credential(host);
CREATE INDEX IF NOT EXISTS ix_access_host ON access_session(host);
CREATE INDEX IF NOT EXISTS ix_webshell_status ON webshell(status);
CREATE INDEX IF NOT EXISTS ix_tunnel_status ON tunnel(status);
CREATE INDEX IF NOT EXISTS ix_shot_point ON shot(point_id);
CREATE INDEX IF NOT EXISTS ix_shot_hit ON shot(hit_id);
CREATE INDEX IF NOT EXISTS ix_shot_asset ON shot(asset_id);
CREATE INDEX IF NOT EXISTS ix_http_vuln ON http_evidence(vuln_id);
CREATE INDEX IF NOT EXISTS ix_http_asset ON http_evidence(asset_id);
CREATE INDEX IF NOT EXISTS ix_step_seq ON attack_step(seq, id);
CREATE INDEX IF NOT EXISTS ix_attack_target ON attack_file(target);
CREATE INDEX IF NOT EXISTS ix_score_hit_point ON score_hit(point_id);
/* the report / attack chain read hits ordered by time (scoreReport’s ORDER BY h.recorded_at, h.id) */
CREATE INDEX IF NOT EXISTS ix_score_hit_time ON score_hit(recorded_at, id);
/* the report’s"”which attack steps this step links to”"is looked up by asset_id / vuln_id / step_id
CREATE INDEX IF NOT EXISTS ix_score_hit_vuln ON score_hit(vuln_id);
CREATE INDEX IF NOT EXISTS ix_score_hit_step ON score_hit(step_id);
/* Attack steps are looked up by asset/vulnerability (report provenance and the #hitTrace fallback attribution both go through here) */
CREATE INDEX IF NOT EXISTS ix_step_asset ON attack_step(asset_id);
CREATE INDEX IF NOT EXISTS ix_step_vuln ON attack_step(vuln_id);
CREATE INDEX IF NOT EXISTS ix_step_recorded ON attack_step(recorded_at);
/* Assets are filtered by C block + state (clicking a C block on the left of the asset map runs this) */
CREATE INDEX IF NOT EXISTS ix_asset_segment_state ON asset(segment_cidr, state);
/* HTTP evidence falls back to a LIKE match on the target URL (used when scoreReport finds no explicit link) */
CREATE INDEX IF NOT EXISTS ix_http_url ON http_evidence(url);
/* Tunnels/shells are looked up by asset and status (needed by both the sessions page and the attack chain) */
CREATE INDEX IF NOT EXISTS ix_tunnel_asset ON tunnel(asset_id);
CREATE INDEX IF NOT EXISTS ix_webshell_asset ON webshell(asset_id);
CREATE INDEX IF NOT EXISTS ix_credential_asset ON credential(asset_id);
CREATE INDEX IF NOT EXISTS ix_access_asset ON access_session(asset_id);
CREATE INDEX IF NOT EXISTS ix_score_hit_asset ON score_hit(asset_id);

CREATE VIEW IF NOT EXISTS v_asset_summary AS
SELECT a.id, a.ip, a.segment_cidr, a.state, a.primary_name, a.first_seen, a.last_seen,
  (SELECT COUNT(*) FROM port p WHERE p.asset_id = a.id AND p.state = 'open') AS open_ports,
  (SELECT COUNT(*) FROM observation o WHERE o.entity_kind = 'asset' AND o.entity_id = a.id AND o.provenance = 'passive') AS passive_signals,
  (SELECT COUNT(*) FROM observation o WHERE o.entity_kind = 'asset' AND o.entity_id = a.id AND o.provenance = 'active') AS active_signals
FROM asset a;

CREATE VIEW IF NOT EXISTS v_asset_service AS
SELECT p.asset_id, p.port, p.proto, p.provenance AS port_provenance,
       s.name AS service, s.product, s.version, s.provenance AS service_provenance
FROM port p LEFT JOIN service s ON s.port_id = p.id;
`

/* ------------------------------------------------------------------ knowledge base schema */

export const KNOWLEDGE_DDL = `
CREATE TABLE IF NOT EXISTS poc (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  kind TEXT DEFAULT 'poc',
  category TEXT,
  cve TEXT,
  component TEXT,
  versions TEXT,
  severity TEXT,
  language TEXT,
  source TEXT DEFAULT 'self',
  source_url TEXT,
  description TEXT,
  usage TEXT,
  content TEXT,
  path TEXT,
  verified INTEGER DEFAULT 0,
  verified_note TEXT,
  hit_count INTEGER DEFAULT 0,
  used_on TEXT,
  engagement_id TEXT,
  engagement_name TEXT,
  asset_target TEXT,
  found_by_agent TEXT,
  tags TEXT,
  created_by TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_poc_cve ON poc(cve);
CREATE INDEX IF NOT EXISTS ix_poc_component ON poc(component);
CREATE INDEX IF NOT EXISTS ix_poc_kind ON poc(kind, verified);
`

/* ------------------------------------------------------------------ knowledge base classification */



/**
 * Knowledge base classification (aligned with the score point / attack surface scopes): the agent must pick one when backfilling,
 * the console groups by it so the user can"”go through them category by category”"instead of hundreds of flat rows.
 */
const POC_CATEGORIES = [
  { code: 'rce', name: 'remote command execution', hint: 'framework/middleware/component RCE, expression injection, template injection' },
  { code: 'deserialization', name: 'deserialization', hint: 'Java/PHP/.NET deserialization chains, fastjson/jackson, etc.' },
  { code: 'file-upload', name: 'file upload getshell', hint: 'upload bypass, parser flaws, second-pass rendering, race conditions' },
  { code: 'sqli', name: 'SQL injection', hint: 'injection point verification, database dump, file write, privilege escalation' },
  { code: 'unauthorized', name: 'unauthorized access', hint: 'unauthenticated endpoints/services (Redis, Docker, Actuator, Swagger calls)' },
  { code: 'auth-bypass', name: 'authentication bypass / unauthorized access', hint: 'login bypass, JWT flaws, unauthorized read/write, logic flaws' },
  { code: 'weak-password', name: 'weak password / password brute force', hint: 'weak admin console passwords, weak database passwords, default passwords' },
  { code: 'ssrf', name: 'SSRF', hint: 'server-side request forgery, cloud metadata, intranet probing pivot' },
  { code: 'xxe', name: 'XXE', hint: 'XML external entity read and SSRF' },
  { code: 'path-traversal', name: 'directory traversal / arbitrary file read', hint: 'path traversal, arbitrary file read, source/config read' },
  { code: 'info-leak', name: 'information disclosure', hint: 'config/credential/source/backup leaks (the ones that can be upgraded to a score)' },
  { code: 'privesc', name: 'privilege escalation / lateral movement', hint: 'local privilege escalation, credential reuse, Pass-the-Hash, lateral-movement tools' },
  { code: 'tunnel', name: 'tunnel / proxy', hint: 'suo5, frp, chisel, Neo-ReGeorg, intranet proxy' },
  { code: 'other', name: 'Other', hint: 'none of the above (state the purpose)' },
]
export { POC_CATEGORIES }

/** Category code -> display name (unknown values are returned as-is; user-defined names are allowed). */
export function pocCategoryName(code) {
  const hit = POC_CATEGORIES.find((c) => c.code === String(code || ''))
  return hit ? hit.name : (code ? String(code) : 'Uncategorized')
}

/**
 * Category inference for old entries (marks entries with an empty category during migration).
 * Based on keywords in code/title/component -- the first match decides the category, and only when nothing matches does it fall back to `other`.
 * Order is priority: the more specific first (for example"arbitrary file upload"must outrank the generic"upload").
 * For newly written entries, the `redteam_poc_add` `category` argument decides; this path is not used.
 */
export function guessPocCategory(text) {
  const t = String(text || '').toLowerCase()
  const has = (...words) => words.some((w) => t.includes(w))
  if (has('deserialization', 'deserial', 'shiro', 'fastjson', 'weblogic', 'log4j', 'jackson')) return 'deserialization'
  if (has('file upload', 'file-upload', 'fileupload', 'upload', 'getshell', 'webshell', 'shell drop')) return 'file-upload'
  if (has('sql injection', 'sqli', 'sql injection', 'injection database dump', 'union select')) return 'sqli'
  if (has('weak password', 'brute force', 'brute', 'default password', 'default credentials', 'hydra')) return 'weak-password'
  if (has('tunnel', 'socks', 'suo5', 'frp', 'chisel', 'regeorg', 'proxy')) return 'tunnel'
  if (has('unauthorized', 'unauth', 'no auth', 'no authorization', 'unauthenticated', 'no authorization')) return 'unauthorized'
  if (has('unauthorized access', 'authentication bypass', 'authorization bypass', 'jwt', 'logic flaws', 'captcha bypass', 'auth-bypass')) return 'auth-bypass'
  if (has('rce', 'command execution', 'code execution', 'expression injection', 'template injection', 'ssti', 'command injection', 'remote execution')) return 'rce'
  if (has('ssrf', 'server-side request forgery')) return 'ssrf'
  if (has('xxe', 'external entity')) return 'xxe'
  if (has('arbitrary file read', 'file read', 'directory traversal', 'path traversal', 'path traversal', 'lfi', 'arbitrary file download')) return 'path-traversal'
  if (has('privilege escalation', 'lateral movement', 'pass-the-hash', 'mimikatz', 'impacket', 'credential reuse')) return 'privesc'
  if (has('information disclosure', 'config leak', 'sensitive information', 'source code leak', 'leak', 'leak')) return 'info-leak'
  return 'other'
}

/* ------------------------------------------------------------------ target database migration */

/**
 * Lightweight migration: add columns to an existing database. Check PRAGMA before ADD COLUMN; repeats are safe.
 * they run only when a column is added, so old target databases need no rebuild.
 */
export function migrate(db) {
  const has = (table, column) => {
    try {
      return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)
    } catch {
      /* Failing to read the schema must return false (= "”this column does not exist”"), leaving ensure to try ALTER.
         Returning true silently skips the migration, then the code writes SQL against the new column and the failure surfaces as a remote SQL error
         rather than a migration failure. */
      return false
    }
  }
  const ensure = (table, column, ddl) => {
    if (has(table, column)) return false
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`) } catch { /* ignore during concurrent migration */ }
    return true
  }
  ensure('vuln', 'target', 'TEXT')
  ensure('vuln', 'found_by_agent', 'TEXT')
  ensure('vuln', 'found_at', 'TEXT')
  ensure('port', 'url', 'TEXT')
  ensure('port', 'title', 'TEXT')
  ensure('asset', 'test_status', "TEXT DEFAULT 'untested'")
  ensure('asset', 'test_notes', 'TEXT')
  ensure('asset', 'test_surface', 'TEXT')
  ensure('asset', 'test_updated_at', 'TEXT')
  ensure('asset', 'test_updated_by', 'TEXT')
  ensure('asset', 'blocked_count', 'INTEGER DEFAULT 0')
  ensure('asset', 'priority', 'TEXT')
  ensure('asset', 'potential', 'TEXT')
  ensure('asset', 'assess_reason', 'TEXT')
  ensure('asset', 'assessed_at', 'TEXT')
  ensure('asset', 'assessed_by', 'TEXT')
  /* Discovery time: the moment this asset **first entered this database** (not refreshed by repeated collection, so that"when this was discovered").
     which is not the same as first_seen (the first-seen time reported by the data source/tool); both are kept. */
  ensure('asset', 'discovered_at', 'TEXT')
  /* the agent role that produced this record (recon/assess/vuln-scan/exploit/internal),
     the report must state clearly"”who found it and how it was obtained”" */
  ensure('vuln', 'agent', 'TEXT')
  ensure('credential', 'agent', 'TEXT')
  ensure('webshell', 'agent', 'TEXT')
  ensure('tunnel', 'agent', 'TEXT')
  /* Attack steps: which tool/command was used and who recorded it. In the report"”how the tunnel was built and how the shell was dropped”"are explained by these three columns */
  ensure('attack_step', 'tool', 'TEXT')
  ensure('attack_step', 'agent', 'TEXT')
  ensure('attack_step', 'result', 'TEXT')
  /* Internet/intranet dimension: internal (intranet/private address) | external (internet-reachable). A manual value wins over inference */
  ensure('asset', 'scope', 'TEXT')
  /* What this vulnerability yielded: account permission / server permission / internal tunnel / score point, etc. */
  ensure('vuln', 'gained', 'TEXT')
  /* Plaintext credentials: the console displays the password itself, not just a reference (the database is local only; exporting/committing it is forbidden) */
  ensure('credential', 'secret_value', 'TEXT')
  /* Score points rebuilt after the Intrusion Break-in Scoring Rules (v0.11.0):
     rule/tier/cap/dedup_scope carry"rule number + tier + that rule’s cap + scoring scope".
     after old databases are patched, seedScorePoints() runs a one-shot migration (old default points become legacy and disabled, the score points of the 25 new rules are added),
     user-created score points and all historical hits are always kept. */
  ensure('score_point', 'rule', 'INTEGER')
  ensure('score_point', 'tier', 'TEXT')
  ensure('score_point', 'cap', 'INTEGER DEFAULT 0')
  ensure('score_point', 'dedup_scope', "TEXT DEFAULT 'service'")
  ensure('score_point', 'legacy', 'INTEGER DEFAULT 0')
  /* builtin: distinguishes built-in points from user-created ones (see the schema comment).
     old databases get the column with a default of 0, then seedScorePoints backfills it from the DEFAULT_SCORE_POINTS code list. */
  ensure('score_point', 'builtin', 'INTEGER DEFAULT 0')
  ensure('score_point', 'src', 'INTEGER')
  /* G5 / G6 multiplier (column added to old databases; default 1 = no amplification) */
  ensure('score_hit', 'multiplier', 'REAL DEFAULT 1')
  /* Each hit carries its own points (required once the merged edition folds tiers into one row; see the score_hit table comment) */
  ensure('score_hit', 'points', 'INTEGER')
  /* Score categories have no hit-count cap (the max_hits column is kept only for old-schema compatibility and is no longer used in scoring) */
  /* Score <-> vulnerability/step links: used by the report to fetch raw requests and to draw the flow chart */
  ensure('score_hit', 'vuln_id', 'INTEGER')
  ensure('score_hit', 'step_id', 'INTEGER')
  ensure('attack_step', 'point_id', 'INTEGER')
  /* The attack chain has been rebuilt: the old five-stage rows are void as a whole and the attck column is removed */
  if (has('stage', 'code')) {
    /* Note: 'target' has the same name in both the new and old versions, so it must be distinguished by name.
       These are stored legacy row values, not UI labels: keep the original and localized legacy titles verbatim.
       Do not hide SQL errors here; an earlier corrupt statement silently skipped the residue cleanup below. */
    db.prepare("DELETE FROM stage WHERE code IN ('external','foothold','tunnel','privilege')").run()
    const dropLegacyTarget = db.prepare("DELETE FROM stage WHERE code = 'target' AND name = ?")
    dropLegacyTarget.run('靶标系统权限')
    dropLegacyTarget.run('target system privileges')
    db.prepare("DELETE FROM stage WHERE code NOT IN ('recon','internet','boundary','internal','target')").run()
  }
  if (has('stage', 'attck')) {
    try { db.exec('ALTER TABLE stage DROP COLUMN attck') } catch { /* keep it when the old SQLite does not support this */ }
  }
  /* Stage on attack steps: old values are stage codes from the previous edition, cleared so they are remapped to legacy stages.
     Note: 'target' is still a valid stage in the new edition (5 target access), so it must not be cleared too -- otherwise every open
     the target resets steps and scores that explicitly name 5 back to automatic derivation. */
  try {
    db.prepare("UPDATE attack_step SET stage_code = NULL WHERE stage_code IN ('external','foothold','tunnel','privilege')").run()
    db.prepare("UPDATE score_hit SET stage_code = NULL WHERE stage_code IN ('external','foothold','tunnel','privilege')").run()
  } catch { /* ignore */ }
  /* Stage attribution is now derived automatically from each score; stage_code on a score point is deprecated */
  if (has('score_point', 'stage_code')) {
    try { db.exec('ALTER TABLE score_point DROP COLUMN stage_code') } catch { /* ignore */ }
  }
  /* The blue-team view has been removed from combat stages: old databases drop this column (failures are ignored and harmless) */
  if (has('stage', 'blue_team')) {
    try { db.exec('ALTER TABLE stage DROP COLUMN blue_team') } catch { /* keep it when the old SQLite does not support this */ }
  }
  /* Stage attribution: a score hit may override it explicitly (derived automatically by default); attack steps record their stage */
  ensure('score_hit', 'stage_code', 'TEXT')
  /* Self-created account flag: self-registered/self-created accounts do not count as scored permission, only as a process record (old data defaults to 0) */
  ensure('score_hit', 'self_created', 'INTEGER DEFAULT 0')
  /* Which ”service” a score lands on: account scores are capped per (asset, port); one service counts its highest permission once.
     the port is resolved on write (the port passed by the tool -> the port inside target -> the only port registered for that asset); old data is backfilled once from target when a target is opened. */
  ensure('score_hit', 'port', 'INTEGER')
  try {
    const p = db.prepare("SELECT COUNT(*) AS n FROM score_hit WHERE port IS NULL AND target IS NOT NULL AND target <> ''").get().n
    if (p > 0) {
      const upd = db.prepare('UPDATE score_hit SET port = ? WHERE id = ?')
      for (const row of db.prepare("SELECT id, target FROM score_hit WHERE port IS NULL AND target IS NOT NULL AND target <> ''").all()) {
        const port = parseTargetPort(row.target)
        if (port !== null) upd.run(port, row.id)
      }
    }
  } catch { /* the table does not exist yet; ignore */ }
  /* Tunnel entry ownership: decides whether the channel really crosses the target boundary (self-only does not count as a breach) */
  ensure('tunnel', 'entry_kind', 'TEXT')
  if (ensure('attack_step', 'stage_code', 'TEXT')) {
    try {
      const stmt = db.prepare('UPDATE attack_step SET stage_code = ? WHERE stage = ?')
      for (const [legacy, code] of Object.entries(LEGACY_STAGE_MAP)) stmt.run(code, legacy)
    } catch { /* ignore */ }
  }
  /* Backfill on old databases: derive internet/intranet from IP ownership automatically */
  try {
    db.exec(`UPDATE asset SET scope = (${SCOPE_SQL}) WHERE scope IS NULL OR scope = ''`)
  } catch { /* the table is empty on first creation; ignore */ }
  /* Backfill discovery time on old databases: rows without discovered_at use first_seen (better than blank) */
  try {
    db.exec("UPDATE asset SET discovered_at = COALESCE(first_seen, last_seen) WHERE discovered_at IS NULL OR discovered_at = ''")
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ knowledge base migration */

const KNOWLEDGE_REQUIRED_COLUMNS = [
  'id', 'code', 'title', 'kind', 'category', 'cve', 'component', 'versions', 'severity', 'language',
  'source', 'source_url', 'description', 'usage', 'content', 'path', 'verified', 'verified_note',
  'hit_count', 'used_on', 'engagement_id', 'engagement_name', 'asset_target', 'found_by_agent',
  'tags', 'created_by', 'created_at', 'updated_at',
]
const KNOWLEDGE_LATE_COLUMNS = new Set(['category', 'engagement_id', 'engagement_name', 'asset_target', 'found_by_agent'])

/** Refuse a structurally incompatible existing table before any schema statement changes it. */
export function assertKnowledgeSchemaCanOpen(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'poc'").get()
  if (!table) return
  const present = new Set(db.prepare('PRAGMA table_info(poc)').all().map((row) => row.name))
  const missing = KNOWLEDGE_REQUIRED_COLUMNS.filter((column) => !present.has(column) && !KNOWLEDGE_LATE_COLUMNS.has(column))
  if (missing.length > 0) {
    throw new Error('knowledge base schema is incompatible; missing columns: ' + missing.join(', '))
  }
}

/**
 * Knowledge base lightweight migration: add columns to an existing knowledge.db (category / provenance).
 * Like the target database migration, check PRAGMA before ADD COLUMN; repeats are safe and old databases need no rebuild.
 */
export function migrateKnowledge(db) {
  assertKnowledgeSchemaCanOpen(db)
  const has = (column) => {
    try {
      return db.prepare('PRAGMA table_info(poc)').all().some((row) => row.name === column)
    } catch { return false }
  }
  const ensure = (column, ddl) => {
    if (has(column)) return
    try { db.exec(`ALTER TABLE poc ADD COLUMN ${column} ${ddl}`) } catch { /* ignore during concurrent migration */ }
  }
  ensure('category', 'TEXT')
  ensure('engagement_id', 'TEXT')
  ensure('engagement_name', 'TEXT')
  ensure('asset_target', 'TEXT')
  ensure('found_by_agent', 'TEXT')
  /* These indexes depend on the late-added columns, so they run after the ALTERs. */
  db.exec('CREATE INDEX IF NOT EXISTS ix_poc_category ON poc(category)')
  db.exec('CREATE INDEX IF NOT EXISTS ix_poc_engagement ON poc(engagement_id)')
  /* CREATE TABLE IF NOT EXISTS does not upgrade an incompatible legacy table.
     Refuse to run against it rather than repairing it destructively behind the operator's back. */
  const present = new Set(db.prepare('PRAGMA table_info(poc)').all().map((row) => row.name))
  const missing = KNOWLEDGE_REQUIRED_COLUMNS.filter((column) => !present.has(column))
  if (missing.length > 0) {
    throw new Error('knowledge base schema is incompatible; missing columns: ' + missing.join(', '))
  }
  /* Old entries carry no category: infer one from keywords in code/title/component (the inference logic exists once, see guessPocCategory) */
  try {
    const rows = db.prepare("SELECT id, code, title, component FROM poc WHERE COALESCE(category, '') = ''").all()
    const upd = db.prepare('UPDATE poc SET category = ? WHERE id = ?')
    for (const row of rows) {
      upd.run(guessPocCategory([row.code, row.title, row.component].filter(Boolean).join(' ')), row.id)
    }
  } catch { /* ignore */ }
}
