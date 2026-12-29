/**
 * All-port TCP connect and UDP probe scanner.
 *
 * The Node side only validates arguments and chooses an output path. Target
 * expansion, DNS, socket creation, timing and source binding all run in the
 * asyncio backend inside WSL2 Kali. No Windows sockets are created here.
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  EXECUTION_BACKEND, WSL_DISTRO, WSL_USER, kitSubdir, normalizeTargets,
  parsePorts, randomId, stamp,
} from './common.js'
import { runKaliBackend } from './kali.js'

const STATUS_OPEN_FILTERED = 'open|filtered'

function clampInt(value, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(n, min), max)
}

function normalizeProtocols(value) {
  const raw = Array.isArray(value) ? value : String(value || 'tcp').split(',')
  const out = new Set()
  for (const item of raw) {
    const v = String(item).trim().toLowerCase()
    if (!v) continue
    if (v === 'both' || v === 'all') { out.add('tcp'); out.add('udp'); continue }
    if (v === 'tcp' || v === 'udp') out.add(v)
    else throw new Error(`Unsupported protocol: ${item} (use tcp, udp, or both)`)
  }
  if (out.size === 0) out.add('tcp')
  return [...out]
}

export async function scanPorts(options = {}) {
  const targets = normalizeTargets(options.targets ?? options.target)
  if (targets.length === 0) throw new Error('At least one target is required')
  const ports = parsePorts(options.ports ?? '1-65535')
  const protocols = normalizeProtocols(options.protocols ?? 'tcp')
  const totalTasksHint = ports.length * protocols.length
  const concurrency = clampInt(options.concurrency, Math.min(2048, Math.max(1, totalTasksHint)), 1, 65535)
  const timeoutMs = clampInt(options.timeout_ms, 800, 1, 3600000)
  const delayMs = clampInt(options.delay_ms, 0, 0, 3600000)
  const jitterMs = clampInt(options.jitter_ms, 0, 0, 3600000)
  const maxRate = Number(options.max_rate) > 0 ? Number(options.max_rate) : 0
  const retries = clampInt(options.retries, 0, 0, 20)
  const maxResults = clampInt(options.max_results, 2000, 1, 2000000)
  const sourceIps = Array.isArray(options.source_ips) ? options.source_ips.filter(Boolean).map(String) : []
  const rotateSource = options.rotate_source !== false && sourceIps.length > 1
  const workDir = kitSubdir('scans')
  const scanId = randomId('portscan')
  const resultsFile = options.output_file
    ? String(options.output_file)
    : join(workDir, `${stamp()}-${scanId}.jsonl`)
  mkdirSync(dirname(resultsFile), { recursive: true })

  const result = await runKaliBackend('scan', {
    scan_id: scanId,
    targets,
    ports: ports.length === 65535 ? '1-65535' : ports,
    protocols,
    timeout_ms: timeoutMs,
    concurrency,
    delay_ms: delayMs,
    jitter_ms: jitterMs,
    max_rate: maxRate,
    retries,
    max_results: maxResults,
    record_all: Boolean(options.record_all),
    source_ips: sourceIps,
    rotate_source: rotateSource,
    udp_payload: options.udp_payload ?? options.udp_probe ?? '',
    output_file: resultsFile,
  }, { timeoutMs: Number(options.worker_timeout_ms) || 24 * 60 * 60 * 1000 })
  if (!result.ok) {
    const error = new Error(`Kali portscan failed: ${result.error || result.stderr_tail || `exit ${result.exit_code}`}`)
    error.details = result
    throw error
  }
  return {
    ...result,
    execution: {
      backend: 'wsl2', distro: WSL_DISTRO, user: WSL_USER, runtime: 'kali-asyncio',
      network_namespace: 'Kali Linux WSL2', windows_socket_fallback: false,
      backend_id: EXECUTION_BACKEND,
    },
    results_file: resultsFile,
    note: result.note,
  }
}

export { normalizeProtocols }
export const SCANNER_STATUS = { OPEN: 'open', OPEN_FILTERED: STATUS_OPEN_FILTERED }
