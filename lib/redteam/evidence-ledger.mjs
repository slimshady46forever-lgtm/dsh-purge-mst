/**
 * Red-team evidence ledger (a working adaptation of REA’s Evidence idea, not a copy)
 *
 * REA’s Evidence content-addresses "static-analysis conclusions" - observed/derived/inferred
 * three confidence levels, and every conclusion carries a SHA-256 semantic hash.
 *
 * Here it is re-pointed at red-team semantics:
 * · `claimed`   = a subagent’s spoken "I got it" - a red word the commander must never take on trust
 * · `observed`  = actually confirmed by tool output / database records - the commander checks, then believes it
 * · `derived`   = reasoned out of observed evidence
 * · `inferred`  = a guess by a subagent or the commander, and it must be labelled
 *
 * Every evidence row has `ev_id = "ev_" + sha256(canonical semantics)` - identical content always hashes the same,
 * change one character and the hash changes, so at write time you can verify "whether the subagent’s A is really the A in the ledger".
 *
 * ResidualUnknown came from rea but with changed semantics: rea used it for "unknowns outside analysis coverage",
 * here it records "red-team questions still **unfinished, short of evidence**" - for example "the intranet host whose
 * port 22 is probably SSH but no credential has been tried yet".
 *
 * No dependencies beyond Node’s built-in crypto/sqlite. It needs no Cordis service.
 */

import { createHash } from 'node:crypto'

/* ── Confidence and authority enums ────────────────────────────────────── */

export const EVIDENCE_CONFIDENCE = ['claimed', 'observed', 'derived', 'inferred']

export const EVIDENCE_AUTHORITY = [
  'tool-output',      // raw tool output (nmap/fscan/curl exit output)
  'database-record',  // a row already in the database (from a SELECT)
  'screenshot',       // a live screenshot
  'request-replay',   // a raw HTTP request replayed successfully
  'subagent-report',  // subagent report (= claimed, must be verified)
  'operator-input',   // supplied by the user/operator
]

/** A subagent report has to be verified before it can go from claimed to observed */
export const CONFIDENCE_REQUIRES_VERIFICATION = new Set(['claimed', 'inferred'])

/* ── Hash helpers ──────────────────────────────────────────────────────── */

/** Canonical JSON: keys sorted by code point so equal semantics always hash equal */
const canonicalize = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`
}

/** Compute the semantic hash of one evidence row and return a hex digest with the "ev_" prefix */
export const evidenceId = (semantic) => {
  const canonical = canonicalize(semantic)
  return 'ev_' + createHash('sha256').update(canonical, 'utf8').digest('hex')
}

/* ── Evidence DDL (its own table; the existing schema is left alone) ────── */

export const EVIDENCE_LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS evidence (
  ev_id TEXT PRIMARY KEY,
  confidence TEXT NOT NULL CHECK(confidence IN ('claimed','observed','derived','inferred')),
  authority TEXT NOT NULL,
  operation TEXT NOT NULL,
  parameters TEXT NOT NULL DEFAULT '{}',
  result TEXT NOT NULL,
  raw_ref TEXT,
  limitations TEXT NOT NULL DEFAULT '[]',
  supporting_ev_ids TEXT NOT NULL DEFAULT '[]',
  recorded_by TEXT,
  recorded_at TEXT,
  source_agent TEXT,
  engagement_id TEXT
);
CREATE INDEX IF NOT EXISTS ix_evidence_operation ON evidence(operation);
CREATE INDEX IF NOT EXISTS ix_evidence_confidence ON evidence(confidence);
CREATE INDEX IF NOT EXISTS ix_evidence_engagement ON evidence(engagement_id);

CREATE TABLE IF NOT EXISTS evidence_verification (
  claim_id TEXT PRIMARY KEY REFERENCES evidence(ev_id),
  observation_id TEXT NOT NULL REFERENCES evidence(ev_id)
);

CREATE TABLE IF NOT EXISTS residual_unknown (
  unk_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK(status IN ('open','investigating','blocked','contradicted','resolved','withdrawn')),
  severity TEXT NOT NULL DEFAULT 'medium'
    CHECK(severity IN ('low','medium','high','critical')),
  domain TEXT NOT NULL DEFAULT 'general',
  scope_digest TEXT,
  supporting_ev_ids TEXT NOT NULL DEFAULT '[]',
  contradicting_ev_ids TEXT NOT NULL DEFAULT '[]',
  required_authority TEXT,
  required_confidence TEXT,
  recommended_probe TEXT,
  resolution TEXT,
  recorded_by TEXT,
  recorded_at TEXT,
  resolved_at TEXT,
  engagement_id TEXT
);
CREATE INDEX IF NOT EXISTS ix_unknown_status ON residual_unknown(status);
CREATE INDEX IF NOT EXISTS ix_unknown_engagement ON residual_unknown(engagement_id);
`

/* ── EvidenceLedger class ──────────────────────────────────────────────── */

/**
 * An evidence ledger attached to one target’s SQLite handle.
 *
 * Usage:
 *   import { EvidenceLedger, EVIDENCE_LEDGER_DDL } from './evidence-ledger.mjs'
 *   const ledger = new EvidenceLedger(db)   // db is the target database’s DatabaseSync handle
 *   ledger.record({ operation: 'nmap_scan', result: {...}, ... })
 *
 * It never opens/closes the database itself, to avoid double ownership; the handle managed by RedteamStore.db() is passed in.
 */
export class EvidenceLedger {
  /** @param db DatabaseSync handle (already open and migrated) */
  constructor(db) {
    this.db = db
    initializeLedger(db)
  }

  /**
   * Record one evidence row.
   *
   * @param {object} input
   * @param {string} input.operation       operation name (such as "nmap_scan", "suo5_tunnel_established")
   * @param {object} input.parameters      call parameters (canonicalized, then hashed)
   * @param {object} input.result          canonicalized result (hashed)
   * @param {string} [input.confidence]    defaults to 'inferred'
   * @param {string} [input.authority]     defaults to 'tool-output'
   * @param {string[]} [input.limitations] default []
   * @param {string[]} [input.supporting_ev_ids] default []
   * @param {string} [input.recorded_by]   who recorded it (commander / sub-role name)
   * @param {string} [input.source_agent]  which subagent produced it
   * @param {string} [input.engagement_id] target id
   *
   * @returns {{ok:true, ev_id:string, duplicate:boolean}|{ok:false, error:string}}
   */
  record(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: 'evidence input must be an object' }
    }
    const {
      operation,
      parameters = {},
      result,
      confidence = 'inferred',
      authority = 'tool-output',
      limitations = [],
      supporting_ev_ids = [],
      recorded_by,
      source_agent,
      engagement_id,
      raw_ref,
    } = input

    if (!operation || typeof operation !== 'string') {
      return { ok: false, error: 'operation is required and must be a string' }
    }
    if (result === undefined || result === null) {
      return { ok: false, error: 'result is required' }
    }
    if (!EVIDENCE_CONFIDENCE.includes(confidence)) {
      return { ok: false, error: `confidence must be one of ${EVIDENCE_CONFIDENCE.join(',')}` }
    }
    if (!EVIDENCE_AUTHORITY.includes(authority)) {
      return { ok: false, error: `authority must be one of ${EVIDENCE_AUTHORITY.join(',')}` }
    }

    if (!Array.isArray(supporting_ev_ids) || !Array.isArray(limitations)) {
      return { ok: false, error: 'supporting_ev_ids and limitations must be arrays' }
    }
    for (let index = 0; index < supporting_ev_ids.length; index += 1) {
      if (typeof supporting_ev_ids[index] !== 'string') {
        return { ok: false, error: 'supporting_ev_ids must contain only strings' }
      }
    }
    if (source_agent !== undefined && source_agent !== null && typeof source_agent !== 'string') {
      return { ok: false, error: 'source_agent must be a string' }
    }
    if ((confidence === 'claimed' || authority === 'subagent-report') && !source_agent?.trim()) {
      return { ok: false, error: 'source_agent required for claims and subagent reports' }
    }
    if (confidence === 'observed' && authority === 'subagent-report') {
      return { ok: false, error: 'subagent-report requires verification' }
    }
    let ev_id
    let stored
    try {
      // Hash and persist one JSON-safe snapshot. Re-sanitizing raw input on read would
      // change the canonical payload for values such as undefined and BigInt.
      const parametersForStorage = sanitizeForHash(parameters)
      const resultForStorage = sanitizeForHash(result)
      const limitationsForStorage = sanitizeForHash(limitations)
      ev_id = semanticId({operation, parameters: parametersForStorage, result: resultForStorage, confidence, authority,
        limitations: limitationsForStorage, supporting_ev_ids})
      stored = {
        parameters: JSON.stringify(parametersForStorage),
        result: JSON.stringify(resultForStorage),
        limitations: JSON.stringify(limitationsForStorage),
        supporting_ev_ids: JSON.stringify(supporting_ev_ids),
      }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }

    try {
      const existing = this.get(ev_id)
      if (existing) return { ok: true, ev_id, duplicate: true }

      this.db
        .prepare(
          `INSERT INTO evidence
           (ev_id, confidence, authority, operation, parameters, result,
            raw_ref, limitations, supporting_ev_ids,
            recorded_by, recorded_at, source_agent, engagement_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          ev_id,
          confidence,
          authority,
          operation,
          stored.parameters,
          stored.result,
          raw_ref ?? null,
          stored.limitations,
          stored.supporting_ev_ids,
          recorded_by ?? null,
          new Date().toISOString(),
          source_agent ?? null,
          engagement_id ?? null,
        )
      return { ok: true, ev_id, duplicate: false }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }
  }

  /** Fetch one evidence row by ev_id (JSON fields already parsed) */
  get(ev_id) {
    const row = this.db.prepare('SELECT * FROM evidence WHERE ev_id = ?').get(ev_id)
    return row && parseEvidenceRow(row)
  }

  /**
   * Cross-check: when a subagent says "I did X and got Y", the commander verifies it with this.
   * Returns { matched: true } or { matched: false, expected_ev_id, actual_ev_id }
   */
  verify(input) {
    const expected_ev_id = semanticId(input)
    const found = this.get(expected_ev_id)
    return found
      ? { matched: true, ev_id: expected_ev_id, confidence: found.confidence }
      : { matched: false, expected_ev_id, actual_ev_id: null, note: 'no matching evidence in ledger' }
  }

  /**
   * Upgrade claimed / inferred to observed.
   * Red-team case: a subagent reports the webshell is up (claimed); the commander curls it, then upgrades the row.
   *
   * @returns {{ok:true, ev_id:string}|{ok:false, error:string}}
   */
  upgrade(input) {
    const { claimed_ev_id, verified_by, verified_result } = input
    const existing = this.get(claimed_ev_id)
    if (!existing) return { ok: false, error: `evidence not found: ${claimed_ev_id}` }
    if (existing.confidence === 'observed') return { ok: true, ev_id: claimed_ev_id }
    if (!CONFIDENCE_REQUIRES_VERIFICATION.has(existing.confidence)) {
      return { ok: false, error: `confidence '${existing.confidence}' does not require upgrade` }
    }

    if (!verified_result || typeof verified_result !== 'object' || Array.isArray(verified_result) || !Object.keys(verified_result).length) {
      return { ok: false, error: 'non-empty verified_result required' }
    }

    // existing is already a row processed by parseEvidenceRow: JSON fields are objects, do not parse twice.
    this.db.exec('SAVEPOINT record_verification')
    try {
      const observation = this.record({
        operation: existing.operation,
        parameters: existing.parameters,
        result: verified_result,
        confidence: 'observed',
        authority: existing.authority === 'subagent-report' ? 'tool-output' : existing.authority,
        limitations: existing.limitations,
        supporting_ev_ids: [claimed_ev_id],
        recorded_by: verified_by ?? 'coordinator',
        source_agent: existing.source_agent,
        engagement_id: existing.engagement_id,
      })
      if (!observation.ok) throw new Error(observation.error)
      this.db.prepare('INSERT OR REPLACE INTO evidence_verification(claim_id, observation_id) VALUES (?, ?)').run(claimed_ev_id, observation.ev_id)
      this.db.exec('RELEASE record_verification')
      return observation
    } catch (error) {
      this.db.exec('ROLLBACK TO record_verification; RELEASE record_verification')
      throw error
    }
  }

  /** List evidence rows matching the filter (paged) */
  list(filter = {}) {
    const { operation, confidence, engagement_id, limit = 50, offset = 0 } = filter
    const conditions = []
    const params = []
    if (operation) { conditions.push('operation = ?'); params.push(operation) }
    if (confidence) { conditions.push('confidence = ?'); params.push(confidence) }
    if (engagement_id) { conditions.push('engagement_id = ?'); params.push(engagement_id) }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM evidence ${where} ORDER BY recorded_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
    return rows.map(parseEvidenceRow)
  }

  /**
   * The **total count** of claimed / inferred rows in the ledger (verified and closed ones included).
   * For audits and debugging; to learn "how many are still unverified" use countUnresolvedClaims.
   */
  countUnverified(engagement_id) {
    return this.db.prepare("SELECT count(*) AS n FROM evidence WHERE engagement_id = ? AND confidence IN ('claimed','inferred')").get(engagement_id).n
  }

  /** Generic citations and legacy upgrades are retained, but only explicit verifications close claims. */
  countUnresolvedClaims(engagement_id) {
    let pending = 0
    const observations = new Map()
    const links = []
    const rows = this.db.prepare(`
      SELECT e.*, v.claim_id, v.observation_id FROM evidence e
      LEFT JOIN evidence_verification v ON e.ev_id = v.claim_id
      UNION ALL
      SELECT e.*, v.claim_id, v.observation_id FROM evidence_verification v
      LEFT JOIN evidence e ON e.ev_id = v.claim_id WHERE e.ev_id IS NULL
    `)
    for (const row of rows.iterate()) {
      if (!row.ev_id) throw new Error('missing verified claim: ' + row.claim_id)
      const record = parseEvidenceRow(row)
      if (record.engagement_id !== engagement_id) throw new Error('evidence engagement mismatch: ' + record.ev_id)
      if (record.confidence === 'observed') observations.set(record.ev_id, record.supporting_ev_ids)
      if (CONFIDENCE_REQUIRES_VERIFICATION.has(record.confidence)) {
        if (row.claim_id) links.push([row.claim_id, row.observation_id])
        else pending++
      } else if (row.claim_id) throw new Error('invalid verified claim: ' + row.claim_id)
    }
    for (const [claim, observation] of links) {
      if (!observations.get(observation)?.includes(claim)) throw new Error('invalid evidence verification: ' + claim)
    }
    return pending
  }
}

/* ── ResidualUnknown (red-team semantics: an unsolved question short of evidence) ── */

export class UnknownRegistry {
  constructor(db) {
    this.db = db
    initializeLedger(db)
    migrateUnknownStatus(db)
  }

  /**
   * Record one "unsolved" operational question.
   *
   * Example:
   *   unk.record({
   *     question: 'what is the SSH credential for 10.0.3.7:22?',
   *     severity: 'high',
   *     domain: 'internal-recon',
   *     recommended_probe: 'hydra -l root -P /wordlists/ssh.txt 10.0.3.7 ssh',
   *   })
   */
  record(input) {
    const {
      question,
      severity = 'medium',
      domain = 'general',
      recommended_probe,
      supporting_ev_ids = [],
      engagement_id,
      recorded_by = 'coordinator',
    } = input

    if (!question || typeof question !== 'string') {
      return { ok: false, error: 'question is required' }
    }
    if (!['low', 'medium', 'high', 'critical'].includes(severity)) {
      return { ok: false, error: `severity must be low|medium|high|critical` }
    }

    const unk_id = 'unk_' + createHash('sha256')
      .update(canonicalize({ question: question.replace(/\s+/gu, ' ').trim(), domain }))
      .digest('hex')

    try {
      const existing = this.db
        .prepare('SELECT unk_id FROM residual_unknown WHERE unk_id = ?')
        .get(unk_id)
      if (existing) return { ok: true, unk_id, duplicate: true }

      this.db
        .prepare(
          `INSERT INTO residual_unknown
           (unk_id, revision, question, status, severity, domain,
            supporting_ev_ids, recommended_probe, recorded_by, recorded_at, engagement_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          unk_id,
          1,
          question.trim(),
          'open',
          severity,
          domain,
          JSON.stringify(supporting_ev_ids),
          recommended_probe ?? null,
          recorded_by,
          new Date().toISOString(),
          engagement_id ?? null,
        )
      return { ok: true, unk_id, duplicate: false }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }
  }

  /** Mark it resolved (enough evidence) or contradicted (found to be wrong) */
  resolve(unk_id, disposition, resolution, resolved_by = 'coordinator') {
    if (!['resolved', 'contradicted', 'withdrawn'].includes(disposition)) {
      return { ok: false, error: 'disposition must be resolved|contradicted|withdrawn' }
    }
    try {
      const update = this.db
        .prepare(
          `UPDATE residual_unknown
           SET status = ?, resolution = ?, resolved_at = ?
           WHERE unk_id = ?`,
        )
        .run(disposition, resolution ?? null, new Date().toISOString(), unk_id)
      if (!update.changes) return { ok: false, error: `unknown not found: ${unk_id}` }
      return { ok: true, unk_id }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }
  }

  /** List the currently unsolved unknowns (the commander uses this to decide whom to dispatch next) */
  list(filter = {}) {
    const { status, severity, engagement_id, limit = 50, offset = 0 } = filter
    const conditions = []
    const params = []
    if (status) { conditions.push('status = ?'); params.push(status) }
    if (severity) { conditions.push('severity = ?'); params.push(severity) }
    if (engagement_id) { conditions.push('engagement_id = ?'); params.push(engagement_id) }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    return this.db
      .prepare(`SELECT * FROM residual_unknown ${where} ORDER BY recorded_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
      .map(parseUnknownRow)
  }
}

/* ── Internal helpers ──────────────────────────────────────────────────── */

function initializeLedger(db) {
  const existing = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('evidence','residual_unknown','evidence_verification')").all()
  const names = new Set(existing.map(row => row.name))
  if (names.size && (!names.has('evidence') || !names.has('residual_unknown'))) {
    throw new Error('incomplete evidence ledger schema')
  }
  if (names.size < 3) db.exec(EVIDENCE_LEDGER_DDL)
}

function migrateUnknownStatus(db) {
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='residual_unknown'")
  if (schema.get().sql.includes("'withdrawn'")) return
  db.exec('BEGIN IMMEDIATE')
  try {
    const sql = schema.get().sql
    if (!sql.includes("'withdrawn'")) {
      const oldCheck = "status IN ('open','investigating','blocked','contradicted','resolved')"
      if (!sql.includes(oldCheck)) throw new Error('unrecognized residual_unknown status constraint')
      const dependents = db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='residual_unknown' AND type IN ('index','trigger') AND sql IS NOT NULL").all()
      const replacement = sql.replace(oldCheck, oldCheck.slice(0, -1) + ",'withdrawn')").replace(/CREATE TABLE "?residual_unknown"?/i, 'CREATE TABLE residual_unknown_migration')
      db.exec(replacement)
      db.exec('INSERT INTO residual_unknown_migration SELECT * FROM residual_unknown; DROP TABLE residual_unknown; ALTER TABLE residual_unknown_migration RENAME TO residual_unknown')
      for (const item of dependents) db.exec(item.sql)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function semanticId({operation, parameters = {}, result, confidence = 'inferred', authority = 'tool-output', limitations = [], supporting_ev_ids = []}) {
  return evidenceId({operation, parameters: sanitizeForHash(parameters), result: sanitizeForHash(result),
    confidence, authority, limitations: sanitizeForHash(limitations),
    supporting_ev_ids: [...supporting_ev_ids].sort()})
}

function parseEvidenceRow(row) {
  const record = { ...row, parameters: JSON.parse(row.parameters), result: JSON.parse(row.result),
    limitations: JSON.parse(row.limitations), supporting_ev_ids: JSON.parse(row.supporting_ev_ids) }
  if ((record.confidence === 'observed' && record.authority === 'subagent-report') ||
      !Array.isArray(record.supporting_ev_ids) || !Array.isArray(record.limitations) || semanticId(record) !== row.ev_id) {
    throw new Error('evidence integrity mismatch: ' + row.ev_id)
  }
  return record
}

function parseUnknownRow(row) {
  return {
    ...row,
    supporting_ev_ids: safeJsonParse(row.supporting_ev_ids, []),
    contradicting_ev_ids: safeJsonParse(row.contradicting_ev_ids, []),
  }
}

function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

/** Build the JSON-safe representation used for both evidence hashing and storage. */
function sanitizeForHash(value, ancestors = new WeakSet()) {
  if (value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function') return '[function]'
  if (typeof value === 'symbol') return '[symbol]'
  if (value === null || typeof value !== 'object') return value
  if (ancestors.has(value)) throw new Error('circular values cannot be recorded as evidence')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return Array.from(value, item => sanitizeForHash(item, ancestors))
    const out = Object.create(null)
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeForHash(v, ancestors)
    return out
  } finally {
    ancestors.delete(value)
  }
}
