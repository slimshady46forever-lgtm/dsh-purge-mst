/**
 * Node wrapper for the bundled Scapy helper. The helper, capture stack, raw
 * sockets and packet files are all handled by Python inside WSL2 Kali.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EXECUTION_BACKEND, WSL_DISTRO, fromWslPath, kitSubdir, randomId, runWsl, stamp, toWslPath,
} from './common.js'

const HELPER = fileURLToPath(new URL('./packet_helper.py', import.meta.url))

async function runHelper(spec, options = {}) {
  if (!existsSync(HELPER)) throw new Error(`Packet helper missing: ${HELPER}`)
  const dir = kitSubdir('tmp')
  const id = randomId('pkt')
  const specPath = join(dir, `${stamp()}-${id}.json`)
  const forKali = { ...spec }
  for (const key of ['input', 'out', 'output_file', 'output_pcap']) {
    if (typeof forKali[key] === 'string' && forKali[key]) forKali[key] = toWslPath(forKali[key])
  }
  writeFileSync(specPath, JSON.stringify(forKali, null, 2), 'utf8')
  const timeout = options.timeoutMs || 180000
  const result = await runWsl(['python3', toWslPath(HELPER), toWslPath(specPath)], {
    timeoutMs: timeout, maxCaptureBytes: 32 * 1024 * 1024,
  })
  const text = result.stdout.trim()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    const start = text.lastIndexOf('\n{')
    if (start >= 0) {
      try { parsed = JSON.parse(text.slice(start + 1)) } catch { /* fall through */ }
    }
  }
  if (!parsed) {
    return {
      ok: false, error: 'Scapy helper returned non-JSON output',
      exit_code: result.code, timed_out: result.timedOut,
      stdout_tail: text.slice(-4000), stderr_tail: result.stderr.slice(-4000),
      spec_file: specPath,
    }
  }
  if (!parsed.ok) {
    parsed.exit_code = result.code
    parsed.stderr_tail = result.stderr.slice(-4000)
    parsed.spec_file = specPath
  }
  parsed.execution_backend = EXECUTION_BACKEND
  parsed.execution = {
    backend: 'wsl2', distro: WSL_DISTRO, runtime: 'kali-scapy',
    windows_packet_fallback: false,
  }
  for (const key of ['input_file', 'output_file', 'output_pcap']) {
    if (typeof parsed[key] === 'string') parsed[key] = fromWslPath(parsed[key])
  }
  if (parsed.ok && options.keep_spec !== true) {
    // Keep the request file only for failures so the tmp directory does not grow on routine calls.
    try { const { unlinkSync } = await import('node:fs'); unlinkSync(specPath) } catch { /* best effort */ }
  }
  return parsed
}

export async function packetInterfaces() {
  return runHelper({ mode: 'interfaces' }, { timeoutMs: 30000 })
}

export async function packetCapture(options = {}) {
  const outDir = kitSubdir('captures')
  const out = options.output_file || join(outDir, `${stamp()}-${randomId('capture')}.jsonl`)
  const spec = {
    mode: 'capture',
    iface: options.interface || options.iface || undefined,
    filter: options.filter || options.bpf || undefined,
    count: Number(options.count ?? 50),
    timeout_sec: Number(options.timeout_sec ?? 10),
    max_payload: Number(options.max_payload ?? 4096),
    rules: options.rules || [],
    out,
  }
  const timeoutSec = Math.max(5, Number(spec.timeout_sec) || 10)
  return runHelper(spec, { timeoutMs: (timeoutSec + 60) * 1000 })
}

export async function packetAnalyze(options = {}) {
  if (!options.input) throw new Error('input capture path is required')
  const outDir = kitSubdir('captures')
  const out = options.output_file || join(outDir, `${stamp()}-${randomId('dpi')}.decoded.jsonl`)
  const spec = {
    mode: 'read',
    input: String(options.input),
    out,
    rules: options.rules || [],
    sample: Number(options.sample ?? 8),
    max_payload: Number(options.max_payload ?? 4096),
  }
  return runHelper(spec, { timeoutMs: Math.max(60000, Number(options.timeout_sec || 120) * 1000) })
}

export async function packetForge(options = {}) {
  const spec = {
    mode: 'forge',
    template: options.template || undefined,
    fields: options.fields || {},
    layers: options.layers || undefined,
    send_mode: options.send_mode || 'l3',
    iface: options.interface || options.iface || undefined,
    count: Number(options.count ?? 1),
    inter_ms: Number(options.inter_ms ?? 0),
    timeout_sec: Number(options.timeout_sec ?? 2),
    output_pcap: options.output_pcap || undefined,
    timestamp: options.timestamp,
  }
  if (!spec.template && !spec.layers) throw new Error('Provide template or layers for the forged packet')
  return runHelper(spec, { timeoutMs: Math.max(30000, (Number(spec.timeout_sec) + 30) * 1000) })
}

export async function packetRewrite(options = {}) {
  if (!options.input) throw new Error('input capture path is required')
  if (!Array.isArray(options.rules) || options.rules.length === 0) throw new Error('rules array is required')
  const out = options.output_file || join(kitSubdir('captures'), `${stamp()}-${randomId('rewrite')}.pcap`)
  const spec = {
    mode: 'rewrite',
    input: String(options.input),
    output_file: String(out),
    rules: options.rules,
    resend: Boolean(options.resend),
    only_modified: options.only_modified !== false,
    iface: options.interface || options.iface || undefined,
    send_mode: options.send_mode || undefined,
  }
  return runHelper(spec, { timeoutMs: Math.max(60000, Number(options.timeout_sec || 120) * 1000) })
}
