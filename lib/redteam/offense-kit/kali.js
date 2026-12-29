/**
 * JSON bridge from DSH on Windows to the Python backend running inside WSL2
 * Kali. There is no native Windows execution path for network operations.
 */
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EXECUTION_BACKEND, WSL_DISTRO, WSL_USER, fromWslPath, kitSubdir, randomId,
  runWsl, stamp, toWslPath,
} from './common.js'

const BACKEND = fileURLToPath(new URL('./kali_backend.py', import.meta.url))

function parseBackendOutput(result) {
  const text = String(result.stdout || '').trim()
  try {
    return JSON.parse(text)
  } catch {
    for (const line of text.split(/\r?\n/).reverse()) {
      if (line.startsWith('{')) {
        try { return JSON.parse(line) } catch { /* keep looking */ }
      }
    }
    return null
  }
}

/**
 * Run a backend mode. For scan/http, a Windows-side JSON request is translated
 * to /mnt/c paths before Kali reads it. Returned filesystem paths are translated
 * back for the DSH caller.
 */
export async function runKaliBackend(mode, input = {}, options = {}) {
  const usesSpec = mode === 'scan' || mode === 'http'
  const dir = kitSubdir('tmp')
  const id = randomId(`kali-${mode}`)
  const winSpec = join(dir, `${stamp()}-${id}.json`)
  const spec = { ...input }
  delete spec.execution_backend
  if (typeof spec.output_file === 'string') spec.output_file = toWslPath(spec.output_file)
  if (usesSpec) writeFileSync(winSpec, JSON.stringify(spec), 'utf8')
  const args = ['python3', toWslPath(BACKEND), mode]
  if (usesSpec) args.push(toWslPath(winSpec))
  const timeoutMs = options.timeoutMs || (mode === 'scan'
    ? 24 * 60 * 60 * 1000
    : mode === 'http'
      ? Math.max(30000, (Number(input.timeout_ms) || 20000) * (Math.max(0, Number(input.max_redirects ?? 5)) + 2) + 15000)
      : mode === 'status' ? 120000 : 30000)
  const result = await runWsl(args, { timeoutMs, maxCaptureBytes: 64 * 1024 * 1024 })
  const parsed = parseBackendOutput(result)
  if (!parsed) {
    return {
      ok: false,
      execution_backend: EXECUTION_BACKEND,
      error: result.error || `WSL2 Kali backend returned non-JSON output (${mode})`,
      exit_code: result.code,
      timed_out: result.timedOut,
      stdout_tail: String(result.stdout || '').slice(-4000),
      stderr_tail: String(result.stderr || '').slice(-4000),
    }
  }
  parsed.execution_backend = EXECUTION_BACKEND
  if (typeof parsed.results_file === 'string') parsed.results_file = fromWslPath(parsed.results_file)
  if (typeof parsed.output_file === 'string') parsed.output_file = fromWslPath(parsed.output_file)
  if (!parsed.ok) {
    parsed.exit_code = result.code
    parsed.timed_out = result.timedOut
    parsed.stderr_tail = String(result.stderr || '').slice(-4000)
    if (parsed.traceback_tail) {
      parsed.stderr_tail = `${parsed.stderr_tail}\n${parsed.traceback_tail}`.slice(-6000)
      delete parsed.traceback_tail
    }
  } else if (usesSpec) {
    try { unlinkSync(winSpec) } catch { /* best effort */ }
  }
  return parsed
}

export async function kaliStatus() {
  return runKaliBackend('status')
}

export async function kaliNetworkInfo() {
  const result = await runKaliBackend('network')
  if (!result.ok) throw new Error(result.error || `Unable to inspect the ${EXECUTION_BACKEND} network`)
  return {
    ...result,
    execution_backend: EXECUTION_BACKEND,
    distro: WSL_DISTRO,
    user: WSL_USER,
  }
}

export async function kaliSourceIps() {
  const info = await kaliNetworkInfo()
  return info.source_ips
}
