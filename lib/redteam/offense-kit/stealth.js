/**
 * Stealth profiles and HTTP probing, executed inside WSL2 Kali.
 *
 * The profile builder is pure data. Local source discovery and every HTTP(S)
 * request run in Kali, so DNS, TLS, sockets, jitter and source binding all use
 * Kali's network namespace and assigned addresses.
 */
import { EXECUTION_BACKEND, WSL_DISTRO, randomId } from './common.js'
import { kaliSourceIps, runKaliBackend } from './kali.js'

export const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1.1 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
]

export const TIMING_TEMPLATES = {
  T0: { name: 'paranoid', delay_ms: 5000, jitter_ms: 1000, max_rate: 1, concurrency: 1 },
  T1: { name: 'sneaky', delay_ms: 1000, jitter_ms: 500, max_rate: 5, concurrency: 1 },
  T2: { name: 'polite', delay_ms: 250, jitter_ms: 250, max_rate: 20, concurrency: 4 },
  T3: { name: 'normal', delay_ms: 20, jitter_ms: 80, max_rate: 200, concurrency: 32 },
  T4: { name: 'aggressive', delay_ms: 0, jitter_ms: 20, max_rate: 2000, concurrency: 512 },
  T5: { name: 'insane', delay_ms: 0, jitter_ms: 0, max_rate: 0, concurrency: 2048 },
}

export function randomUserAgent() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]
}

/** Locally assigned, routable candidate bind addresses as seen by Kali. */
export async function localSourceIps() {
  return kaliSourceIps()
}

/**
 * Build a profile without touching Windows networking. Pass the output of
 * localSourceIps() as available_source_ips when automatic source rotation is
 * wanted. Explicit source_ips remain caller responsibility.
 */
export function buildStealthProfile(options = {}) {
  const templateKey = String(options.timing_template || options.template || 'T4').toUpperCase()
  const template = TIMING_TEMPLATES[templateKey] || TIMING_TEMPLATES.T4
  const enabled = options.enabled !== false
  const available = Array.isArray(options.available_source_ips) ? options.available_source_ips.map(String) : []
  const explicit = Array.isArray(options.source_ips) && options.source_ips.length > 0
  const sourceIps = explicit
    ? options.source_ips.map(String)
    : (options.rotate_local_sources === false ? [] : available)
  const decoys = Array.isArray(options.decoys) ? options.decoys.map(String).filter(Boolean) : []
  const uaMode = options.user_agent === undefined ? 'random' : String(options.user_agent)
  const userAgents = uaMode === 'random' || uaMode === 'rotate'
    ? (Array.isArray(options.user_agents) && options.user_agents.length ? options.user_agents.map(String) : USER_AGENTS.slice())
    : [uaMode]
  return {
    ok: true,
    profile_id: randomId('stealth'),
    enabled,
    timing_template: TIMING_TEMPLATES[templateKey] ? templateKey : 'T4',
    timing: {
      name: template.name,
      delay_ms: options.delay_ms !== undefined ? Number(options.delay_ms) : (enabled ? template.delay_ms : 0),
      jitter_ms: options.jitter_ms !== undefined ? Number(options.jitter_ms) : (enabled ? template.jitter_ms : 0),
      max_rate: options.max_rate !== undefined ? Number(options.max_rate) : (enabled ? template.max_rate : 0),
      concurrency: options.concurrency !== undefined ? Number(options.concurrency) : (enabled ? template.concurrency : 2048),
    },
    user_agents: userAgents,
    source_ips: sourceIps,
    rotate_source: options.rotate_source !== false && sourceIps.length > 1,
    execution_backend: EXECUTION_BACKEND,
    decoys,
    nmap: {
      timing_template: TIMING_TEMPLATES[templateKey] ? templateKey : 'T4',
      max_rate: options.max_rate !== undefined ? Number(options.max_rate) : undefined,
      scan_delay_ms: options.scan_delay_ms !== undefined ? Number(options.scan_delay_ms) : undefined,
      max_retries: options.max_retries !== undefined ? Number(options.max_retries) : undefined,
      fragment: Boolean(options.fragment),
      mtu: options.mtu !== undefined ? Number(options.mtu) : undefined,
      data_length: options.data_length !== undefined ? Number(options.data_length) : undefined,
      randomize_hosts: options.randomize_hosts !== false,
      spoof_mac: options.spoof_mac ? String(options.spoof_mac) : undefined,
      decoys,
    },
  }
}

export function nmapStealthFlags(profile = {}) {
  const flags = []
  const n = profile.nmap || profile
  if (n.timing_template) flags.push(`-${String(n.timing_template).startsWith('T') ? String(n.timing_template) : 'T4'}`)
  if (Number(n.max_rate) > 0) flags.push('--max-rate', String(Math.floor(Number(n.max_rate))))
  if (Number(n.scan_delay_ms) > 0) flags.push('--scan-delay', `${Math.floor(Number(n.scan_delay_ms))}ms`)
  if (Number(n.max_retries) >= 0 && n.max_retries !== undefined && n.max_retries !== null) flags.push('--max-retries', String(Math.floor(Number(n.max_retries))))
  if (n.randomize_hosts) flags.push('--randomize-hosts')
  if (n.fragment) flags.push('-f')
  if (Number(n.mtu) >= 8) flags.push('--mtu', String(Math.floor(Number(n.mtu))))
  if (Number(n.data_length) >= 0 && n.data_length !== undefined && n.data_length !== null) flags.push('--data-length', String(Math.floor(Number(n.data_length))))
  if (n.spoof_mac) flags.push('--spoof-mac', String(n.spoof_mac))
  if (Array.isArray(n.decoys) && n.decoys.length) flags.push('-D', n.decoys.join(','))
  return flags
}

export async function httpProbe(url, options = {}) {
  if (!url) throw new Error('url is required')
  const explicit = Array.isArray(options.source_ips) && options.source_ips.length > 0
  const autoWanted = !explicit && options.stealth !== false && options.rotate_local_sources !== false
  let available = []
  if (autoWanted) available = await kaliSourceIps()
  const profile = buildStealthProfile({
    enabled: options.stealth !== false,
    timing_template: options.timing_template,
    source_ips: options.source_ips,
    available_source_ips: available,
    rotate_local_sources: options.rotate_local_sources,
    user_agent: options.user_agent,
    user_agents: options.user_agents,
  })
  let targetHost = ''
  try { targetHost = new URL(url).hostname.replace(/^\[|\]$/g, '') } catch { /* backend reports invalid URLs */ }
  const loopbackTarget = targetHost === 'localhost' || targetHost === '::1' || /^127\./.test(targetHost)
  const autoSources = profile.source_ips.filter(ip => ip.includes(':') === targetHost.includes(':'))
  const sourceList = explicit
    ? options.source_ips.map(String)
    : (autoWanted && !loopbackTarget ? autoSources : [])
  const spec = {
    url: String(url),
    method: options.method || 'GET',
    headers: options.headers || {},
    body: options.body,
    timeout_ms: options.timeout_ms,
    max_body_bytes: options.max_body_bytes,
    preview_bytes: options.preview_bytes,
    follow_redirects: options.follow_redirects !== false,
    max_redirects: options.max_redirects ?? 5,
    stealth: options.stealth !== false,
    user_agent: options.user_agent,
    user_agents: profile.user_agents,
    randomize_headers: options.randomize_headers !== false,
    local_address: options.local_address || undefined,
    source_pool: sourceList,
    jitter_ms: profile.enabled ? profile.timing.jitter_ms : 0,
    timing_template: profile.timing_template,
    reject_unauthorized: options.reject_unauthorized !== false,
    accept_language: options.accept_language,
  }
  const result = await runKaliBackend('http', spec)
  if (!result.ok) {
    return {
      ok: false, execution_backend: EXECUTION_BACKEND, requested_url: String(url), current_url: result.current_url || String(url),
      hops: result.hops || [], chosen_user_agent: result.chosen_user_agent || null,
      chosen_local_address: result.chosen_local_address || null,
      error: result.error || result.stderr_tail || `Kali HTTP backend failed (exit ${result.exit_code})`,
      error_code: result.error_code || null,
    }
  }
  return result
}

export { WSL_DISTRO }
