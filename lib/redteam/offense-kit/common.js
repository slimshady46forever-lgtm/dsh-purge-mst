/**
 * DSH Purge Offense Kit — shared helpers.
 *
 * This module is intentionally policy-free: targets are parsed and expanded
 * exactly as supplied. There are no built-in allowlists, denylists, private
 * range exclusions, or hostname blocklists in the Offense Kit.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { join, resolve } from 'node:path'

export const VERSION = '2.0.0'
export const KIT = 'dsh-purge-offense-kit'
export const WSL_DISTRO = process.env.OFFENSE_WSL_DISTRO || 'kali-linux'
export const WSL_USER = process.env.OFFENSE_WSL_USER || 'root'
export const WSL_EXECUTABLE = process.env.OFFENSE_WSL_EXE || join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')
export const EXECUTION_BACKEND = `wsl2:${WSL_DISTRO}`

/**
 * Convert a Windows path to the path Kali sees through drvfs. POSIX paths are
 * accepted unchanged. Relative Windows paths resolve against the DSH process.
 */
export function toWslPath(winPath) {
  const raw = String(winPath)
  if (raw.startsWith('/')) return raw
  const absolute = resolve(raw).replace(/\\/g, '/')
  const drive = /^([A-Za-z]):\/?(.*)$/.exec(absolute)
  if (drive) return `/mnt/${drive[1].toLowerCase()}/${drive[2]}`
  throw new Error(`Path has no WSL /mnt/<drive> mapping: ${raw}`)
}

export function fromWslPath(wslPath) {
  const m = /^\/mnt\/([A-Za-z])\/(.*)$/.exec(String(wslPath || ''))
  if (!m) return wslPath
  return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`
}

/**
 * The Offense Kit executes every network-facing operation in the WSL2 Kali
 * distro. There is deliberately no native Windows fallback.
 */
export function runWsl(argv, options = {}) {
  if (process.platform !== 'win32') {
    return Promise.resolve({
      ok: false, code: null, signal: null, stdout: '', stderr: '',
      error: 'The Offense Kit requires Windows with WSL2 Kali', timedOut: false,
      truncated: false, ms: 0,
    })
  }
  return runProcess(WSL_EXECUTABLE, ['-d', WSL_DISTRO, '-u', WSL_USER, '-e', ...argv], {
    ...options,
    env: { WSL_UTF8: '1', ...(options.env || {}) },
  })
}

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function offenseRoot() {
  const dir = join(dshHome(), 'redteam', 'offense-kit')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function kitSubdir(name) {
  const dir = join(offenseRoot(), name)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export function randomId(prefix = 'ok') {
  return `${prefix}-${Date.now()}-${randomBytes(4).toString('hex')}`
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)))
}

export function round(n, digits = 2) {
  const p = 10 ** digits
  return Math.round((Number(n) || 0) * p) / p
}

export function stripAnsi(text) {
  return String(text ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\r/g, '')
}

export function ensureArray(value) {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

export function normalizeTargets(value) {
  const raw = ensureArray(value)
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    for (const piece of item.split(/[\s,]+/)) {
      const t = piece.trim()
      if (t) out.push(t)
    }
  }
  return out
}

export function parsePorts(spec = '1-65535') {
  const parts = Array.isArray(spec) ? spec : String(spec).split(',')
  const ports = new Set()
  for (const raw of parts) {
    const token = String(raw).trim()
    if (!token) continue
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(token)
    if (range) {
      let a = Number(range[1])
      let b = Number(range[2])
      if (a > b) [a, b] = [b, a]
      if (a < 1 || b > 65535) throw new Error(`Port range outside 1-65535: ${token}`)
      for (let p = a; p <= b; p++) ports.add(p)
      continue
    }
    if (!/^\d+$/.test(token)) throw new Error(`Invalid port specification: ${token}`)
    const p = Number(token)
    if (p < 1 || p > 65535) throw new Error(`Port outside 1-65535: ${token}`)
    ports.add(p)
  }
  if (ports.size === 0) throw new Error('No ports selected')
  return [...ports].sort((a, b) => a - b)
}

export function parseIpv4(text) {
  const parts = String(text).split('.')
  if (parts.length !== 4) return null
  let n = 0n
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const v = Number(part)
    if (v > 255) return null
    n = (n << 8n) | BigInt(v)
  }
  return n
}

export function formatIpv4(n) {
  let v = BigInt(n)
  const parts = []
  for (let i = 0; i < 4; i++) {
    parts.unshift(String(Number(v & 255n)))
    v >>= 8n
  }
  return parts.join('.')
}

export function parseIpv6(text) {
  let s = String(text || '').trim().toLowerCase().split('%')[0]
  if (!s || !s.includes(':')) return null
  if (s.includes('.')) {
    const cut = s.lastIndexOf(':')
    const v4 = parseIpv4(s.slice(cut + 1))
    if (v4 === null) return null
    s = `${s.slice(0, cut + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if (halves.length === 1 && left.length !== 8) return null
  if (halves.length === 2 && missing < 1) return null
  const groups = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left
  if (groups.length !== 8) return null
  let n = 0n
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    n = (n << 16n) | BigInt(parseInt(g, 16))
  }
  return n
}

export function formatIpv6(n) {
  let v = BigInt(n)
  const groups = []
  for (let i = 0; i < 8; i++) {
    groups.unshift((v & 0xffffn).toString(16))
    v >>= 16n
  }
  let bestStart = -1
  let bestLen = 1
  for (let i = 0; i < 8;) {
    if (groups[i] !== '0') { i++; continue }
    let j = i
    while (j < 8 && groups[j] === '0') j++
    if (j - i > bestLen) { bestStart = i; bestLen = j - i }
    i = j
  }
  if (bestStart < 0) return groups.join(':')
  const left = groups.slice(0, bestStart).join(':')
  const right = groups.slice(bestStart + bestLen).join(':')
  return `${left}::${right}`
}

function stripUrl(target) {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return target
  try {
    const u = new URL(target)
    let host = u.hostname
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
    return host
  } catch {
    throw new Error(`Invalid target URL: ${target}`)
  }
}

async function* expandIpRange(start, end, version) {
  const a = version === 4 ? parseIpv4(start) : parseIpv6(start)
  const b = version === 4 ? parseIpv4(end) : parseIpv6(end)
  if (a === null || b === null) throw new Error(`Invalid IPv${version} range: ${start}-${end}`)
  if (a > b) throw new Error(`Descending IP range: ${start}-${end}`)
  for (let n = a; n <= b; n++) {
    yield version === 4 ? formatIpv4(n) : formatIpv6(n)
  }
}

/**
 * Expand one target into IP literals. Supports IPv4/IPv6 literals, CIDR,
 * full ranges ("10.0.0.1-10.0.0.254"), shorthand final-octet ranges
 * ("10.0.0.10-20"), and hostnames (all A/AAAA records).
 */
export async function* expandTarget(target) {
  const original = String(target).trim()
  const clean = stripUrl(original)
  if (!clean) return

  const slash = clean.lastIndexOf('/')
  if (slash > 0) {
    const addr = clean.slice(0, slash)
    const prefix = Number(clean.slice(slash + 1))
    const version = isIP(addr)
    if (!version) throw new Error(`Invalid CIDR address: ${original}`)
    const bits = version === 4 ? 32 : 128
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) {
      throw new Error(`Invalid CIDR prefix: ${original}`)
    }
    const value = version === 4 ? parseIpv4(addr) : parseIpv6(addr)
    const hostBits = BigInt(bits - prefix)
    const mask = hostBits === BigInt(bits) ? 0n : ((1n << BigInt(bits)) - 1n) ^ ((1n << hostBits) - 1n)
    const network = value & mask
    const count = 1n << hostBits
    for (let i = 0n; i < count; i++) {
      yield { host: version === 4 ? formatIpv4(network + i) : formatIpv6(network + i), family: version === 4 ? 4 : 6, source: original, kind: 'cidr' }
    }
    return
  }

  // A dash can only be a range separator when the left side is an IP literal.
  if (clean.includes('-')) {
    const dashVariants = []
    const firstDash = clean.indexOf('-')
    dashVariants.push([clean.slice(0, firstDash), clean.slice(firstDash + 1)])
    if (isIP(clean) === 0) {
      for (let i = 0; i < clean.length; i++) {
        if (clean[i] === '-' && i !== firstDash) dashVariants.push([clean.slice(0, i), clean.slice(i + 1)])
      }
    }
    for (const [left, rightRaw] of dashVariants) {
      if (isIP(left) === 4) {
        let right = rightRaw
        if (/^\d{1,3}$/.test(right)) right = left.slice(0, left.lastIndexOf('.') + 1) + right
        if (isIP(right) === 4) {
          for await (const host of expandIpRange(left, right, 4)) yield { host, family: 4, source: original, kind: 'range' }
          return
        }
      }
      if (isIP(left) === 6 && isIP(rightRaw) === 6) {
        for await (const host of expandIpRange(left, rightRaw, 6)) yield { host, family: 6, source: original, kind: 'range' }
        return
      }
    }
  }

  const literal = isIP(clean)
  if (literal) {
    yield { host: clean, family: literal, source: original, kind: 'ip' }
    return
  }

  // Hostname: resolve every A/AAAA record inside Kali, never through Windows.
  const resolver = 'import json,socket,sys; rows=socket.getaddrinfo(sys.argv[1],None,socket.AF_UNSPEC,socket.SOCK_STREAM); print(json.dumps(sorted(set((int(r[0]),r[4][0]) for r in rows))))'
  const resolved = await runWsl(['python3', '-c', resolver, clean], { timeoutMs: 20000, maxCaptureBytes: 1024 * 1024 })
  if (!resolved.ok) {
    throw new Error(`DNS resolution failed for ${original} in ${EXECUTION_BACKEND}: ${resolved.error || resolved.stderr.trim() || `exit ${resolved.code}`}`)
  }
  let addresses
  try { addresses = JSON.parse(resolved.stdout.trim()) } catch {
    throw new Error(`DNS resolution in ${EXECUTION_BACKEND} returned invalid data for ${original}`)
  }
  const seen = new Set()
  for (const [af, address] of addresses) {
    const family = isIP(address)
    if (!family || (af !== 10 && af !== 2)) continue
    const key = `${family}:${address}`
    if (seen.has(key)) continue
    seen.add(key)
    yield { host: address, family, source: original, kind: 'hostname', name: clean }
  }
  if (seen.size === 0) throw new Error(`DNS resolution in ${EXECUTION_BACKEND} returned no addresses for ${original}`)
}

export async function collectTargets(targets, limit = 0) {
  const out = []
  for (const target of normalizeTargets(targets)) {
    for await (const row of expandTarget(target)) {
      out.push(row)
      if (limit > 0 && out.length >= limit) return out
    }
  }
  return out
}

export function localAddresses() {
  const rows = []
  const table = networkInterfaces()
  for (const [name, list] of Object.entries(table)) {
    for (const item of list || []) {
      rows.push({
        interface: name,
        address: item.address,
        family: item.family === 'IPv4' ? 4 : 6,
        internal: Boolean(item.internal),
        mac: item.mac,
        netmask: item.netmask,
        cidr: item.cidr,
      })
    }
  }
  return rows
}

export function resolveCommand(candidates) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : ['']
  for (const candidate of candidates) {
    if (!candidate) continue
    if (existsSync(candidate)) {
      try { if (statSync(candidate).isFile()) return candidate } catch { /* keep looking */ }
    }
    for (const dir of (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')) {
      for (const ext of exts) {
        const full = join(dir, candidate + (process.platform === 'win32' && !candidate.toLowerCase().endsWith(ext.toLowerCase()) ? ext : ''))
        if (existsSync(full)) return full
      }
    }
  }
  return null
}

export function runProcess(file, args, options = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const timeoutMs = Math.max(1, Number(options.timeoutMs) || 300000)
    const maxCapture = Math.max(4096, Number(options.maxCaptureBytes) || 16 * 1024 * 1024)
    let stdout = ''
    let stderr = ''
    let captured = 0
    let truncated = false
    let timedOut = false
    let settled = false
    let child
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env || {}) },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ ok: false, code: null, signal: null, stdout: '', stderr: String(error && error.message || error), timedOut: false, truncated: false, ms: Date.now() - started, error: String(error && error.message || error) })
      return
    }
    const onData = (stream, chunk) => {
      if (captured >= maxCapture) { truncated = true; return }
      const text = chunk.toString('utf8')
      const remain = maxCapture - captured
      const piece = text.length > remain ? text.slice(0, remain) : text
      captured += piece.length
      if (piece.length < text.length) truncated = true
      if (stream === 'out') stdout += piece
      else stderr += piece
    }
    child.stdout.on('data', chunk => onData('out', chunk))
    child.stderr.on('data', chunk => onData('err', chunk))
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch { /* process may already be gone */ }
    }, timeoutMs)
    const done = (code, signal, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        ok: !timedOut && !error && code === 0,
        code,
        signal: signal || null,
        stdout: stripAnsi(stdout),
        stderr: stripAnsi(stderr),
        timedOut,
        truncated,
        ms: Date.now() - started,
        error: error ? String(error.message || error) : undefined,
      })
    }
    child.once('error', error => done(null, null, error))
    child.once('close', (code, signal) => done(code, signal))
  })
}

export function truncateText(text, max = 50000) {
  const s = String(text ?? '')
  if (s.length <= max) return { text: s, truncated: false, original_length: s.length }
  return { text: s.slice(0, max) + `\n... [${s.length - max} bytes omitted; full log on disk]`, truncated: true, original_length: s.length }
}
