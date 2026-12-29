/**
 * External framework integration: Nmap and Metasploit Framework.
 *
 * Processes are spawned without a shell. Nmap XML is stored on disk and
 * reduced to structured host/port/service rows. Metasploit is driven through
 * generated resource scripts. Both tools execute exclusively inside WSL2 Kali.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EXECUTION_BACKEND, WSL_DISTRO, ensureArray, kitSubdir, normalizeTargets, randomId,
  runWsl, stamp, stripAnsi, toWslPath, truncateText,
} from './common.js'
import { kaliStatus } from './kali.js'
import { nmapStealthFlags } from './stealth.js'

function decodeXml(text) {
  return String(text ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
}

function xmlAttr(block, name) {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(block)
  return m ? decodeXml(m[1]) : undefined
}

export function parseNmapXml(xml) {
  const hosts = []
  const hostPattern = /<host\b[^>]*>([\s\S]*?)<\/host>/g
  for (const match of String(xml).matchAll(hostPattern)) {
    const block = match[1]
    const statusMatch = /<status\b([^>]*)\/?>/.exec(block)
    const addresses = []
    for (const a of block.matchAll(/<address\b([^>]*)\/?>/g)) {
      addresses.push({ address: xmlAttr(a[1], 'addr'), type: xmlAttr(a[1], 'addrtype'), vendor: xmlAttr(a[1], 'vendor') })
    }
    const hostnames = []
    for (const h of block.matchAll(/<hostname\b([^>]*)\/?>/g)) hostnames.push(xmlAttr(h[1], 'name'))
    const ports = []
    for (const p of block.matchAll(/<port\b([^>]*)>([\s\S]*?)<\/port>/g)) {
      const attrs = p[1]
      const inner = p[2]
      const stateMatch = /<state\b([^>]*)\/?>/.exec(inner)
      const serviceMatch = /<service\b([^>]*)\/?>/.exec(inner)
      const serviceBlock = serviceMatch ? serviceMatch[1] : ''
      const cpes = [...inner.matchAll(/<cpe>([\s\S]*?)<\/cpe>/g)].map(x => decodeXml(x[1]))
      const scripts = [...inner.matchAll(/<script\b([^>]*?)(?:\/>|>([\s\S]*?)<\/script>)/g)].map(x => ({
        id: xmlAttr(x[1], 'id'), output: decodeXml(x[2] || ''),
      }))
      ports.push({
        protocol: xmlAttr(attrs, 'protocol'),
        port: Number(xmlAttr(attrs, 'portid')),
        state: stateMatch ? xmlAttr(stateMatch[1], 'state') : undefined,
        reason: stateMatch ? xmlAttr(stateMatch[1], 'reason') : undefined,
        service: serviceMatch ? {
          name: xmlAttr(serviceBlock, 'name'),
          product: xmlAttr(serviceBlock, 'product'),
          version: xmlAttr(serviceBlock, 'version'),
          extrainfo: xmlAttr(serviceBlock, 'extrainfo'),
          tunnel: xmlAttr(serviceBlock, 'tunnel'),
          method: xmlAttr(serviceBlock, 'method'),
          confidence: xmlAttr(serviceBlock, 'conf'),
          cpes,
        } : null,
        scripts,
      })
    }
    const hostScripts = []
    const hs = /<hostscript>([\s\S]*?)<\/hostscript>/.exec(block)
    if (hs) {
      for (const s of hs[1].matchAll(/<script\b([^>]*?)(?:\/>|>([\s\S]*?)<\/script>)/g)) {
        hostScripts.push({ id: xmlAttr(s[1], 'id'), output: decodeXml(s[2] || '') })
      }
    }
    const osMatches = [...block.matchAll(/<osmatch\b([^>]*)\/?>/g)].map(x => ({ name: xmlAttr(x[1], 'name'), accuracy: Number(xmlAttr(x[1], 'accuracy')) }))
    hosts.push({
      status: statusMatch ? xmlAttr(statusMatch[1], 'state') : undefined,
      addresses,
      hostnames: hostnames.filter(Boolean),
      ports,
      host_scripts: hostScripts,
      os_matches: osMatches,
    })
  }
  return hosts
}

export async function nmapScan(options = {}) {
  const targets = normalizeTargets(options.targets ?? options.target)
  if (targets.length === 0) throw new Error('At least one target is required')
  const ports = String(options.ports ?? '1-65535')
  const scanType = String(options.scan_type || 'connect').toLowerCase()
  const args = []
  if (options.host_discovery === true) args.push('-sn')
  else args.push('-Pn')
  if (options.host_discovery !== true) {
    if (scanType === 'syn') args.push('-sS')
    else if (scanType === 'udp') args.push('-sU')
    else if (scanType === 'ack') args.push('-sA')
    else if (scanType === 'fin') args.push('-sF')
    else if (scanType === 'null') args.push('-sN')
    else if (scanType === 'xmas') args.push('-sX')
    else args.push('-sT')
    args.push('-p', ports)
    if (options.service_detection !== false && scanType !== 'udp') {
      args.push('-sV')
      if (options.version_intensity !== undefined) args.push('--version-intensity', String(options.version_intensity))
    }
    if (options.os_detection === true) args.push('-O')
  }
  if (options.dns_resolution !== true) args.push('-n')
  if (options.scripts) {
    const list = Array.isArray(options.scripts) ? options.scripts : String(options.scripts).split(',')
    if (list.length) args.push('--script', list.join(','))
  }
  if (options.script_args) args.push('--script-args', String(options.script_args))
  if (options.stealth && typeof options.stealth === 'object') args.push(...nmapStealthFlags(options.stealth))
  else if (options.timing_template || options.timing) args.push(`-${String(options.timing_template || options.timing).toUpperCase()}`)
  if (Array.isArray(options.extra_args)) args.push(...options.extra_args.map(String))
  const outDir = kitSubdir('scans')
  const scanId = randomId('nmap')
  const xmlPath = options.xml_file ? String(options.xml_file) : join(outDir, `${stamp()}-${scanId}.xml`)
  const logPath = join(outDir, `${stamp()}-${scanId}.nmap.log`)
  args.push('-oX', toWslPath(xmlPath), '--', ...targets)
  const started = Date.now()
  const executable = `${EXECUTION_BACKEND}:nmap`
  const result = await runWsl(['nmap', ...args], {
    timeoutMs: Math.max(1000, Number(options.timeout_ms) || 1800000),
    maxCaptureBytes: 16 * 1024 * 1024,
  })
  const durationMs = Date.now() - started
  writeFileSync(logPath, `$ ${executable} ${args.join(' ')}\n\n--- STDOUT ---\n${result.stdout}\n\n--- STDERR ---\n${result.stderr}\n`, 'utf8')
  let hosts = []
  let xmlError = null
  if (existsSync(xmlPath)) {
    try { hosts = parseNmapXml(readFileSync(xmlPath, 'utf8')) } catch (error) { xmlError = String(error && error.message || error) }
  }
  const maxHosts = Math.max(1, Number(options.max_hosts) || 500)
  const openPorts = hosts.reduce((sum, h) => sum + h.ports.filter(p => p.state === 'open').length, 0)
  return {
    ok: result.ok,
    scan_id: scanId,
    executable,
    execution_backend: EXECUTION_BACKEND,
    execution: { backend: 'wsl2', distro: WSL_DISTRO, windows_execution: false },
    arguments: ['nmap', ...args],
    exit_code: result.code,
    timed_out: result.timedOut,
    duration_ms: durationMs,
    xml_file: xmlPath,
    log_file: logPath,
    hosts_found: hosts.length,
    open_ports: openPorts,
    hosts: hosts.slice(0, maxHosts),
    hosts_truncated: hosts.length > maxHosts,
    xml_error: xmlError,
    stdout_tail: truncateText(result.stdout.slice(-12000), 12000).text,
    stderr_tail: truncateText(result.stderr.slice(-4000), 4000).text,
    error: result.error,
  }
}

export async function runMsfRc(rcText, options = {}) {
  const dir = kitSubdir('msf')
  const id = randomId('msf')
  const rcPath = join(dir, `${stamp()}-${id}.rc`)
  const logPath = join(dir, `${stamp()}-${id}.log`)
  const script = String(rcText || '').replace(/\r\n/g, '\n')
  const withExit = /(^|\n)\s*exit(?:\s|$)/i.test(script) ? script : `${script.replace(/\s*$/, '')}\nexit -y\n`
  writeFileSync(rcPath, withExit, 'utf8')
  const started = Date.now()
  const result = await runWsl(['env', 'MSF_NO_BANNER=1', 'msfconsole', '-q', '-r', toWslPath(rcPath)], {
    timeoutMs: Math.max(1000, Number(options.timeout_ms) || 600000),
    maxCaptureBytes: 32 * 1024 * 1024,
  })
  const clean = stripAnsi(result.stdout)
  writeFileSync(logPath, `--- RESOURCE SCRIPT ---\n${withExit}\n--- STDOUT ---\n${clean}\n--- STDERR ---\n${stripAnsi(result.stderr)}\n--- EXIT ${result.code} ---\n`, 'utf8')
  return {
    ok: result.ok,
    run_id: id,
    execution_backend: EXECUTION_BACKEND,
    execution: { backend: 'wsl2', distro: WSL_DISTRO, windows_execution: false },
    exit_code: result.code,
    timed_out: result.timedOut,
    duration_ms: Date.now() - started,
    rc_file: rcPath,
    log_file: logPath,
    output: clean,
    stderr: stripAnsi(result.stderr),
    error: result.error,
  }
}

export function parseMsfSearch(output) {
  const rows = []
  for (const raw of String(output || '').split('\n')) {
    const line = raw.replace(/\s+$/, '')
    const m = /^\s*(\d+)\s+((?:exploit|auxiliary|post|payload|encoder|nop|evasion)\/[^\s]+)\s*(.*)$/i.exec(line)
    if (!m) continue
    rows.push({ index: Number(m[1]), module: m[2], rest: m[3].trim() })
  }
  return rows
}

export async function msfSearch(query, options = {}) {
  const safeQuery = String(query ?? '').replace(/[\r\n]+/g, ' ').trim()
  const rc = `search ${safeQuery}\n`
  const result = await runMsfRc(rc, { timeout_ms: options.timeout_ms || 180000 })
  const rows = parseMsfSearch(result.output)
  const max = Math.max(1, Number(options.limit) || 100)
  return {
    ok: result.ok,
    execution_backend: result.execution_backend,
    query: safeQuery,
    matches: rows.slice(0, max).map(row => ({ index: row.index, module: row.module, details: row.rest })),
    total_matches: rows.length,
    truncated: rows.length > max,
    rc_file: result.rc_file,
    log_file: result.log_file,
    duration_ms: result.duration_ms,
    exit_code: result.exit_code,
    timed_out: result.timed_out,
    output_tail: truncateText(result.output.slice(-12000), 12000).text,
  }
}

function quoteRcValue(value) {
  const s = String(value)
  if (/[\r\n]/.test(s)) throw new Error('Metasploit option values may not contain newlines')
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export async function msfModule(options = {}) {
  const moduleName = String(options.module || '').trim()
  if (!/^[A-Za-z0-9_/-]+$/.test(moduleName)) throw new Error('Invalid Metasploit module path')
  const action = String(options.action || 'check').toLowerCase()
  const allowed = new Set(['check', 'run', 'exploit', 'info', 'options', 'show_options'])
  if (!allowed.has(action)) throw new Error('action must be check, run, exploit, info, options, or show_options')
  const lines = [`use ${moduleName}`]
  if (options.payload) lines.push(`set PAYLOAD ${quoteRcValue(options.payload)}`)
  for (const [key, raw] of Object.entries(options.options || {})) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error(`Invalid Metasploit option name: ${key}`)
    const value = Array.isArray(raw) ? raw.join(',') : raw
    lines.push(`set ${key} ${quoteRcValue(value)}`)
  }
  if (options.extra_commands) {
    for (const cmd of ensureArray(options.extra_commands)) lines.push(String(cmd).replace(/[\r\n]+/g, ' '))
  }
  if (action === 'check') lines.push('check')
  else if (action === 'run') lines.push('run')
  else if (action === 'exploit') lines.push('exploit -z')
  else if (action === 'info') lines.push('info')
  else lines.push('show options')
  const result = await runMsfRc(lines.join('\n') + '\n', { timeout_ms: options.timeout_ms || 600000 })
  return {
    ok: result.ok,
    execution_backend: result.execution_backend,
    module: moduleName,
    action,
    exit_code: result.exit_code,
    timed_out: result.timed_out,
    duration_ms: result.duration_ms,
    rc_file: result.rc_file,
    log_file: result.log_file,
    output: truncateText(result.output, 60000).text,
    output_truncated: result.output.length > 60000,
    stderr: truncateText(result.stderr, 8000).text,
  }
}

export async function msfRawScript(script, options = {}) {
  const result = await runMsfRc(script, { timeout_ms: options.timeout_ms || 600000 })
  return {
    ok: result.ok,
    execution_backend: result.execution_backend,
    exit_code: result.exit_code,
    timed_out: result.timed_out,
    duration_ms: result.duration_ms,
    rc_file: result.rc_file,
    log_file: result.log_file,
    output: truncateText(result.output, 80000).text,
    output_truncated: result.output.length > 80000,
    stderr: truncateText(result.stderr, 8000).text,
  }
}

export async function toolchainStatus() {
  const status = await kaliStatus()
  return {
    ok: Boolean(status.ok),
    platform: 'wsl2',
    execution_backend: EXECUTION_BACKEND,
    distro: status.distro || WSL_DISTRO,
    kernel: status.kernel,
    tools: status.tools || [],
    error: status.error || status.stderr_tail,
  }
}
