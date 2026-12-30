import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

import { EvidenceLedger } from '../lib/redteam/evidence-ledger.mjs'

function ledgerFor(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, ledger: new EvidenceLedger(db) }
}

test('evidence recording hashes and stores the same JSON-safe snapshot', (t) => {
  const { db, ledger } = ledgerFor(t)
  const sparse = [undefined]
  sparse.length = 2
  const sparseLimitations = ['retained', undefined, 'tail']
  delete sparseLimitations[1]
  const input = {
    operation: 'nmap_scan',
    parameters: {
      host: '10.0.0.1',
      port: undefined,
      callback() {},
      tag: Symbol('scope'),
      big: 12345678901234567890n,
      nested: { missing: undefined, fn: () => {}, arr: [undefined, () => {}, Symbol('item'), 42n] },
      nan: NaN,
      infinity: Infinity,
      negativeInfinity: -Infinity,
      negativeZero: -0,
      sparse,
      date: new Date('2026-01-02T03:04:05.000Z'),
    },
    result: { ok: true, count: 10n, optional: undefined },
    confidence: 'inferred',
    authority: 'tool-output',
    limitations: [undefined, 'limited', () => {}, Symbol('limit'), 9n, [undefined, 2n], sparseLimitations],
    supporting_ev_ids: ['ev_z', 'ev_a'],
    source_agent: ' scout ',
    engagement_id: 'eng-roundtrip',
  }
  const first = ledger.record(input)
  assert.equal(first.ok, true)
  assert.equal(first.duplicate, false)
  assert.match(first.ev_id, /^ev_[0-9a-f]{64}$/)

  const stored = ledger.get(first.ev_id)
  assert.deepEqual(stored.parameters, {
    host: '10.0.0.1',
    port: null,
    callback: '[function]',
    tag: '[symbol]',
    big: '12345678901234567890',
    nested: { missing: null, fn: '[function]', arr: [null, '[function]', '[symbol]', '42'] },
    nan: null,
    infinity: null,
    negativeInfinity: null,
    negativeZero: 0,
    sparse: [null, null],
    date: {},
  })
  assert.deepEqual(stored.result, { ok: true, count: '10', optional: null })
  assert.deepEqual(stored.limitations, [null, 'limited', '[function]', '[symbol]', '9', [null, '2'], ['retained', null, 'tail']])
  assert.deepEqual(stored.supporting_ev_ids, ['ev_z', 'ev_a'])
  assert.equal(stored.source_agent, ' scout ')
  assert.deepEqual(ledger.list({ engagement_id: 'eng-roundtrip' }), [stored])
  assert.equal(ledger.countUnverified('eng-roundtrip'), 1)
  assert.equal(ledger.countUnresolvedClaims('eng-roundtrip'), 1)

  // Verification accepts both the original in-memory input and the values read back.
  assert.equal(ledger.verify(input).matched, true)
  assert.equal(ledger.verify(stored).matched, true)

  // Supporting-ID order does not change identity, and the stored order remains stable.
  const duplicate = ledger.record({ ...input, supporting_ev_ids: ['ev_a', 'ev_z'] })
  assert.deepEqual(duplicate, { ok: true, ev_id: first.ev_id, duplicate: true })
  assert.deepEqual(ledger.get(first.ev_id).supporting_ev_ids, ['ev_z', 'ev_a'])
  assert.equal(db.prepare('SELECT count(*) AS n FROM evidence').get().n, 1)
})

test('ordinary evidence identifiers remain compatible with existing rows', (t) => {
  const { ledger } = ledgerFor(t)
  const input = {
    operation: 'nmap_scan',
    parameters: { host: '10.0.0.1', ports: [22, 80] },
    result: { open: [22, 80], banner: 'SSH-2.0-OpenSSH' },
    confidence: 'observed',
    authority: 'tool-output',
    limitations: ['laboratory target'],
    supporting_ev_ids: ['ev_z', 'ev_a'],
    engagement_id: 'legacy',
  }
  const recorded = ledger.record(input)
  // Digest produced by the previous implementation before normalization was added.
  assert.equal(recorded.ev_id, 'ev_2770a723362af6d9fe16104f934809d69098270b638655d48be463fc86ea2ccf')
  assert.equal(ledger.get(recorded.ev_id).operation, 'nmap_scan')
  assert.equal(ledger.verify(input).matched, true)
})

test('evidence upgrades normalize verified results and roll back rejected writes', (t) => {
  const { db, ledger } = ledgerFor(t)
  const claimed = ledger.record({
    operation: 'suo5_tunnel_established',
    parameters: { host: '10.0.0.1', port: undefined },
    result: { url: 'http://10.0.0.1/tunnel', note: undefined },
    confidence: 'claimed',
    authority: 'subagent-report',
    source_agent: 'recon-scout',
    engagement_id: 'eng-upgrade',
  })
  assert.equal(claimed.ok, true)
  assert.equal(claimed.duplicate, false)
  assert.equal(ledger.get(claimed.ev_id).parameters.port, null)
  assert.equal(ledger.countUnresolvedClaims('eng-upgrade'), 1)

  const circular = {}
  circular.self = circular
  const counts = () => ({
    evidence: db.prepare('SELECT count(*) AS n FROM evidence').get().n,
    links: db.prepare('SELECT count(*) AS n FROM evidence_verification').get().n,
  })
  const before = counts()
  assert.throws(
    () => ledger.upgrade({
      claimed_ev_id: claimed.ev_id,
      verified_by: 'lead',
      verified_result: { confirmed: true, evidence: circular },
    }),
    /circular values cannot be recorded as evidence/,
  )
  assert.deepEqual(counts(), before)
  assert.equal(ledger.countUnresolvedClaims('eng-upgrade'), 1)

  const upgraded = ledger.upgrade({
    claimed_ev_id: claimed.ev_id,
    verified_by: 'lead',
    verified_result: {
      confirmed: true,
      optional: undefined,
      callback: () => {},
      nested: { big: 7n, list: [undefined, Symbol('verified')] },
    },
  })
  assert.equal(upgraded.ok, true)
  assert.equal(upgraded.duplicate, false)
  assert.notEqual(upgraded.ev_id, claimed.ev_id)
  const observation = ledger.get(upgraded.ev_id)
  assert.equal(observation.confidence, 'observed')
  assert.equal(observation.authority, 'tool-output')
  assert.equal(observation.recorded_by, 'lead')
  assert.equal(observation.source_agent, 'recon-scout')
  assert.deepEqual(observation.supporting_ev_ids, [claimed.ev_id])
  assert.equal(observation.parameters.port, null)
  assert.deepEqual(observation.result, {
    confirmed: true,
    optional: null,
    callback: '[function]',
    nested: { big: '7', list: [null, '[symbol]'] },
  })
  assert.equal(ledger.countUnresolvedClaims('eng-upgrade'), 0)
  assert.equal(ledger.verify({ ...observation, operation: observation.operation }).matched, true)
})

test('invalid metadata and cycle shapes return expected errors without writing rows', (t) => {
  const { db, ledger } = ledgerFor(t)
  const parameters = { host: '10.0.0.1' }
  parameters.self = parameters
  const result = { ok: true }
  result.self = result
  const limitations = []
  limitations.push(limitations)
  const getterFails = {}
  Object.defineProperty(getterFails, 'host', {
    enumerable: true,
    get() { throw new Error('parameters getter failed') },
  })
  const base = { operation: 'nmap_scan', result: { ok: true }, engagement_id: 'eng-invalid' }
  const sparseSupporting = ['ev_valid']
  sparseSupporting.length = 2
  const cases = [
    [null, 'evidence input must be an object'],
    [[], 'evidence input must be an object'],
    [{ ...base, parameters }, 'circular values cannot be recorded as evidence'],
    [{ ...base, result }, 'circular values cannot be recorded as evidence'],
    [{ ...base, parameters: {}, limitations }, 'circular values cannot be recorded as evidence'],
    [{ ...base, parameters: getterFails }, 'parameters getter failed'],
    [{ ...base, parameters: {}, confidence: 'claimed', source_agent: 7 }, 'source_agent must be a string'],
    [{ ...base, parameters: {}, confidence: 'inferred', authority: 'subagent-report', source_agent: 9n }, 'source_agent must be a string'],
    [{ ...base, parameters: {}, supporting_ev_ids: ['ev_valid', undefined] }, 'supporting_ev_ids must contain only strings'],
    [{ ...base, parameters: {}, supporting_ev_ids: ['ev_valid', 42n] }, 'supporting_ev_ids must contain only strings'],
    [{ ...base, parameters: {}, supporting_ev_ids: sparseSupporting }, 'supporting_ev_ids must contain only strings'],
  ]
  for (const [input, error] of cases) {
    assert.deepEqual(ledger.record(input), { ok: false, error })
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM evidence').get().n, 0)

  // Repeated references are not cycles: each branch is independently serializable.
  const shared = { value: undefined }
  const accepted = ledger.record({
    ...base,
    parameters: { left: shared, right: shared },
    result: { first: shared, second: shared },
    confidence: 'observed',
    authority: 'tool-output',
  })
  assert.equal(accepted.ok, true)
  assert.deepEqual(ledger.get(accepted.ev_id).parameters, { left: { value: null }, right: { value: null } })
  assert.deepEqual(ledger.get(accepted.ev_id).result, { first: { value: null }, second: { value: null } })
})

test('tampered normalized evidence is still rejected by reads and verification', (t) => {
  const { db, ledger } = ledgerFor(t)
  const input = {
    operation: 'nmap_scan',
    parameters: { host: '10.0.0.1', port: undefined },
    result: { open: [22, 80] },
    confidence: 'observed',
    authority: 'tool-output',
    limitations: ['laboratory target'],
    supporting_ev_ids: [],
    engagement_id: 'eng-tamper',
  }
  const recorded = ledger.record(input)
  assert.equal(recorded.ok, true)
  assert.deepEqual(ledger.get(recorded.ev_id).result, { open: [22, 80] })

  db.prepare('UPDATE evidence SET result = ? WHERE ev_id = ?')
    .run(JSON.stringify({ open: [22, 443] }), recorded.ev_id)
  assert.throws(() => ledger.get(recorded.ev_id), /evidence integrity mismatch/)
  assert.throws(() => ledger.list({ engagement_id: 'eng-tamper' }), /evidence integrity mismatch/)
  assert.throws(() => ledger.verify(input), /evidence integrity mismatch/)
})
