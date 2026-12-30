import test from 'node:test'
import assert from 'node:assert/strict'
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  deletePayload, getPayload, listPayloads, loadStore, savePayload,
} from '../lib/redteam/offense-kit/payloads.js'
import { registerOffenseTools } from '../lib/redteam/offense-kit/index.js'

const INVALID = 'Payload library is corrupt or unavailable; refusing to use or overwrite it.'
const UNSUPPORTED_LINK = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'])

function disposableHome(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-purge-payloads-'))
  const home = join(root, 'home')
  const payloadDir = join(home, 'redteam', 'offense-kit', 'payloads')
  const library = join(payloadDir, 'library.json')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(root, { recursive: true, force: true })
  })
  return { root, home, payloadDir, library }
}

function note(id = 'operator-note', name = 'Operator note') {
  return {
    id, name, category: 'custom', description: 'harmless test entry',
    template: 'note {{value}}', variables: ['value'], defaults: { value: 'one' }, tags: ['saved'],
  }
}

function assertInvalidWithoutChanges(library, before, entries) {
  assert.throws(() => loadStore(), { message: INVALID })
  assert.throws(() => listPayloads(), { message: INVALID })
  assert.throws(() => savePayload(note('new-custom', 'New custom')), { message: INVALID })
  assert.throws(() => deletePayload('sqli-boolean-true'), { message: INVALID })
  assert.deepEqual(readFileSync(library), before)
  assert.deepEqual(readdirSync(join(library, '..')).sort(), entries)
}

test('an absent library initializes and valid edits round-trip without background repairs', (t) => {
  const { home, library } = disposableHome(t)
  assert.equal(lstatSync(library, { throwIfNoEntry: false }), undefined)
  assert.deepEqual(loadStore(), { overrides: {}, custom: [], hidden: [] })
  assert.equal(getPayload('sqli-boolean-true').builtin, true)

  const saved = savePayload(note())
  assert.equal(saved.id, 'operator-note')
  assert.equal(saved.name, 'Operator note')
  assert.equal(saved.template, 'note {{value}}')
  assert.deepEqual(saved.defaults, { value: 'one' })
  assert.deepEqual(saved.tags, ['saved'])
  assert.equal(saved.builtin, false)
  assert.equal(typeof saved.created_at, 'string')
  assert.equal(typeof saved.updated_at, 'string')
  assert.deepEqual(listPayloads({ category: 'custom' }).map(row => row.id), ['operator-note'])

  const builtinId = 'sqli-boolean-false'
  const override = savePayload({ id: builtinId, name: 'Local display override' })
  assert.equal(override.id, builtinId)
  assert.equal(override.name, 'Local display override')
  assert.equal(override.builtin, true)
  assert.equal(getPayload(builtinId).name, 'Local display override')

  assert.deepEqual(deletePayload(builtinId), { ok: true, id: builtinId, hidden: true })
  assert.equal(listPayloads().some(row => row.id === builtinId), false)
  assert.equal(listPayloads({ include_hidden: true }).some(row => row.id === builtinId), true)
  assert.equal(getPayload(builtinId).id, builtinId)

  const persisted = JSON.parse(readFileSync(library, 'utf8'))
  assert.equal(Object.hasOwn(persisted.overrides, builtinId), false)
  assert.deepEqual(persisted.hidden, [builtinId])
  assert.equal(persisted.custom[0].id, 'operator-note')
  assert.equal(persisted.custom[0].defaults.value, 'one')

  assert.deepEqual(deletePayload('operator-note'), { ok: true, id: 'operator-note', hidden: true })
  assert.equal(listPayloads({ include_hidden: true }).some(row => row.id === 'operator-note'), false)
  assert.equal(JSON.stringify(JSON.parse(readFileSync(library, 'utf8'))).includes('operator-note'), false)
  assert.equal(home, process.env.DSH_HOME)
})

test('corrupt JSON and malformed library shapes fail closed without rewriting bytes', async (t) => {
  const invalidDocuments = [
    '{corrupt-json',
    'null',
    '[]',
    '"text"',
    '123',
    '{"overrides":[],"custom":[],"hidden":[]}',
    '{"overrides":null}',
    '{"overrides":{"sqli-boolean-true":"not an object"}}',
    '{"overrides":{"__proto__":{"template":"reserved"}}}',
    '{"overrides":{"constructor":{"template":"reserved"}}}',
    '{"custom":"bad"}',
    '{"custom":[null]}',
    '{"custom":[{"id":" "}]}',
    '{"hidden":{}}',
    '{"hidden":[7]}',
    '{"hidden":[""]}',
  ]
  for (const [index, document] of invalidDocuments.entries()) {
    await t.test(`invalid document ${index + 1}`, t => {
      const { payloadDir, library } = disposableHome(t)
      mkdirSync(payloadDir, { recursive: true })
      writeFileSync(library, document, 'utf8')
      writeFileSync(join(payloadDir, 'unrelated.txt'), 'keep me', 'utf8')
      const before = readFileSync(library)
      assertInvalidWithoutChanges(library, before, ['library.json', 'unrelated.txt'])
      assert.equal(readFileSync(join(payloadDir, 'unrelated.txt'), 'utf8'), 'keep me')
    })
  }

  await t.test('directory at the library path', t => {
    const { payloadDir, library } = disposableHome(t)
    mkdirSync(library, { recursive: true })
    assert.throws(() => loadStore(), error => error.message === INVALID && !error.message.includes(payloadDir))
    assert.throws(() => listPayloads(), { message: INVALID })
    assert.throws(() => savePayload(note('new-custom', 'New custom')), error => {
      return error.message === INVALID && !error.message.includes(payloadDir)
    })
    assert.throws(() => deletePayload('sqli-boolean-true'), { message: INVALID })
    assert.deepEqual(readdirSync(payloadDir), ['library.json'])
    assert.equal(lstatSync(library).isDirectory(), true)
  })
})

test('valid legacy fields default safely and explicit library edits remain valid on reload', (t) => {
  const { payloadDir, library } = disposableHome(t)
  mkdirSync(payloadDir, { recursive: true })
  const custom = {
    id: 'kept-entry', name: 'Kept entry', category: 'custom', description: '',
    template: 'plain text', variables: ['unused'], defaults: { kept: true }, tags: ['legacy'],
    created_at: '2026-01-02T03:04:05.000Z', updated_at: '2026-01-02T03:04:05.000Z',
  }
  writeFileSync(library, JSON.stringify({
    custom: [custom], note: 'unknown top-level fields are ignored, not returned',
  }), 'utf8')
  assert.deepEqual(loadStore(), { overrides: {}, custom: [custom], hidden: [] })
  assert.equal(getPayload('kept-entry').name, 'Kept entry')

  assert.deepEqual(deletePayload('missing-id'), { ok: true, id: 'missing-id', hidden: true })
  const afterDelete = loadStore()
  assert.deepEqual(afterDelete.custom, [custom])
  assert.deepEqual(afterDelete.hidden, [])

  savePayload({ ...note('kept-entry', 'Updated entry'), defaults: { value: 'two' } })
  const updated = getPayload('kept-entry')
  assert.equal(updated.name, 'Updated entry')
  assert.equal(updated.created_at, custom.created_at)
  assert.deepEqual(updated.defaults, { value: 'two' })
  assert.equal(new Set(readdirSync(payloadDir)).size, 1)
  assert.equal(readdirSync(payloadDir)[0], 'library.json')
})

function createLinkOrSkip(t, target, at, type) {
  try {
    symlinkSync(target, at, type)
    return true
  } catch (error) {
    if (UNSUPPORTED_LINK.has(error.code)) {
      t.diagnostic(`file-system link unavailable on this host: ${error.code}`)
      return false
    }
    throw error
  }
}

test('a linked library file is refused without reading or changing its external target', (t) => {
  const { root, payloadDir, library } = disposableHome(t)
  mkdirSync(payloadDir, { recursive: true })
  const outside = join(root, 'outside-library.json')
  const external = JSON.stringify({
    overrides: {},
    custom: [{ ...note('external-secret', 'OUTSIDE_MARKER'), template: 'OUTSIDE_MARKER' }],
    hidden: [],
  })
  writeFileSync(outside, external, 'utf8')
  if (!createLinkOrSkip(t, outside, library, 'file')) return
  assert.equal(lstatSync(library).isSymbolicLink(), true)
  assert.throws(() => loadStore(), error => error.message === INVALID && !error.message.includes(root))
  assert.throws(() => listPayloads({ include_hidden: true }), { message: INVALID })
  assert.throws(() => savePayload(note('new-custom', 'New custom')), { message: INVALID })
  assert.throws(() => deletePayload('sqli-boolean-true'), { message: INVALID })
  assert.equal(readFileSync(outside, 'utf8'), external)
  assert.equal(lstatSync(library).isSymbolicLink(), true)
  assert.deepEqual(readdirSync(payloadDir), ['library.json'])
})

test('a linked payload directory is refused before staging a replacement', (t) => {
  const { root, home, payloadDir } = disposableHome(t)
  const outside = join(root, 'outside-payloads')
  mkdirSync(outside, { recursive: true })
  mkdirSync(join(home, 'redteam', 'offense-kit'), { recursive: true })
  const external = '{"overrides":{"sqli-boolean-true":{"name":"OUTSIDE_DIRECTORY_MARKER"}}}'
  writeFileSync(join(outside, 'library.json'), external, 'utf8')
  if (!createLinkOrSkip(t, outside, payloadDir, process.platform === 'win32' ? 'junction' : 'dir')) return
  try {
    assert.throws(() => loadStore(), error => error.message === INVALID && !error.message.includes(root))
    assert.throws(() => listPayloads({ include_hidden: true }), { message: INVALID })
    assert.throws(() => savePayload(note('new-custom', 'New custom')), { message: INVALID })
    assert.throws(() => deletePayload('sqli-boolean-true'), { message: INVALID })
    assert.equal(readFileSync(join(outside, 'library.json'), 'utf8'), external)
    assert.deepEqual(readdirSync(outside), ['library.json'])
    assert.equal(lstatSync(payloadDir).isSymbolicLink(), true)
  } finally {
    try { unlinkSync(payloadDir) } catch { /* cleanup is best-effort for junction/symlink */ }
  }
})

test('offense tool wrappers return fixed errors, omit paths, and recover after operator repair', async (t) => {
  const { payloadDir, library } = disposableHome(t)
  mkdirSync(payloadDir, { recursive: true })
  const corrupt = '{"custom":['
  writeFileSync(library, corrupt, 'utf8')
  const tools = new Map()
  registerOffenseTools({ tools: { register(definition) { tools.set(definition.name, definition) } } }, value => value)
  const call = async (name, args = {}) => JSON.parse(await tools.get(name).execute(args))

  for (const [name, args] of [
    ['offense_payload_list', {}],
    ['offense_payload_get', { id: 'sqli-boolean-true' }],
    ['offense_payload_save', note('new-custom', 'New custom')],
    ['offense_payload_delete', { id: 'sqli-boolean-true' }],
  ]) {
    const result = await call(name, args)
    assert.equal(result.ok, false)
    assert.equal(result.error, INVALID)
    assert.equal(result.error_kind, 'failed')
    assert.equal(JSON.stringify(result).includes(payloadDir), false)
    assert.equal(readFileSync(library, 'utf8'), corrupt)
  }
  assert.deepEqual(readdirSync(payloadDir), ['library.json'])

  writeFileSync(library, '{"overrides":{},"custom":[],"hidden":[]}\n', 'utf8')
  const saved = await call('offense_payload_save', note('new-custom', 'New custom'))
  assert.equal(saved.ok, true)
  assert.equal(saved.payload.id, 'new-custom')
  assert.ok(Array.isArray(saved.transforms) && saved.transforms.length > 0)
  const listed = await call('offense_payload_list', { category: 'custom' })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.payloads.map(row => row.id), ['new-custom'])
  assert.deepEqual(readdirSync(payloadDir), ['library.json'])
})
