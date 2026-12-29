/**
 * IP / text normalization helpers (pure functions, zero dependencies).
 *
 * One of the first modules pulled out of core.js: these functions never touch the database and do not depend on a Store instance,
 * yet were scattered across a 5000-line core.js, so unit tests could only load them together with SQLite.
 * Once extracted they can be tested and read on their own, which also lets core.js focus on "fact store semantics".
 *
 * The export surface is exactly as before (core.js re-exports it unchanged), so callers need no changes.
 */

/**
 * IPv4 → a 32-bit integer (used for natural ORDER BY ordering).
 * IPv6 cannot take this path (a string split('.') would yield a single segment), so return null  - 
 * keep ip_int as NULL and fall back to ordering by the ip text, instead of fabricating a 0 or mangling the address.
 */
export const ipToInt = (ip) => {
  const text = String(ip || '').trim()
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return null
  return text.split('.').reduce((n, o) => (n * 256 + Number(o)) >>> 0, 0)
}

/** Whether this is an IPv6 literal (including :: abbreviation and the IPv4-mapped form). */
export function isIpv6(ip) {
  const text = String(ip || '').trim()
  if (!text.includes(':')) return false
  return /^[0-9a-fA-F:]+(:\d{1,3}(\.\d{1,3}){3})?$/.test(text) && text.split(':').length <= 9
}

/** Expand an IPv6 address into 8 hex groups (used only to take the first 4 groups for a /64, with no claim to full rigor). */
export function expandIpv6(ip) {
  const text = String(ip || '').trim().replace(/^\[|\]$/g, '')
  const [head, tail] = text.split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  const missing = 8 - left.length - right.length
  const groups = left.concat(new Array(Math.max(missing, 0)).fill('0')).concat(right)
  return groups.map((g) => (g === '' ? '0' : g.toLowerCase()))
}

/**
 * Which "" (asset inventory groups by C block on the left).
 * · IPv4 → first three octets +. 0/24 (preserves the previous behavior);
 * · IPv6 → first four groups +: : /64 (an IPv6 "single network" block is just /64, matching /24 in IPv4);
 * · Unrecognized → return the input verbatim; never assemble something like `2001: db8: : 1. 0/24` (a CIDR chimera).
 * you must not always split('. ') and append ". 0/24": IPv6 assets would get a dirty CIDR,
 * the panel then shows a phantom network block and assets are attributed to the wrong one.
 */
export const cidrOf = (ip) => {
  const text = String(ip || '').trim()
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return text.split('.').slice(0, 3).join('.') + '.0/24'
  if (isIpv6(text)) {
    const groups = expandIpv6(text)
    return groups.slice(0, 4).join(':') + '::/64'
  }
  return text
}

/**
 * Decide whether an IP is internal or external (the panel groups by it as internal C block / external C block).
 *   · IPv4: 10/8, 192.168/16, 127/8, 169.254/16, 172.16-31/12, 100.64-127/10 (CGNAT);
 *   · IPv6: ULA (fc00::/7) and link-local (fe80::/10) count as internal;
 *   · An IPv4-mapped ::ffff:a.b.c.d is unwrapped and judged as IPv4.
 * @param ip - address to classify.
 * @returns 'internal' | 'external'
 */
export function scopeOfIp(ip) {
  const s = String(ip || '')
  /* IPv6: ULA (fc00::/7) and link-local (fe80::/10) are internal; an IPv4-mapped ::ffff:a.b.c.d is unwrapped and judged as IPv4 */
  const mapped = /^::ffff:(\d{1,3}(\.\d{1,3}){3})$/i.exec(s)
  if (mapped !== null) return scopeOfIp(mapped[1])
  if (/^f[cd][0-9a-f]{2}:/i.test(s) || /^fe[89ab][0-9a-f]:/i.test(s)) return 'internal'
  if (/^(10\.|192\.168\.|127\.|169\.254\.)/.test(s)) return 'internal'
  const m = /^172\.(\d{1,3})\./.exec(s)
  if (m !== null) {
    const n = Number(m[1])
    if (n >= 16 && n <= 31) return 'internal'
  }
  const c = /^100\.(\d{1,3})\./.exec(s)
  if (c !== null) {
    const n = Number(c[1])
    if (n >= 64 && n <= 127) return 'internal'
  }
  return 'external'
}

/** Normalize any name into a slug (all lowercase, non-alphanumerics become hyphens). */
export function slugify(name) {
  const s = String(name || '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return s === '' ? 'engagement-' + Date.now() : s
}

/**
 * Normalize a target (IP / URL / C block) into an engagement file directory name.
 *  · IP or ip:port → take the IP only (several ports of one IP share a single folder)
 *  · URL → take the host only (drop scheme, port, path)
 *  · C block 10.0.0.0/24 → 10.0.0.0_24
 */
export function slugTarget(target) {
  const raw = String(target || '').trim()
  if (raw === '') return 'unknown'
  const ipMatch = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(raw)
  if (ipMatch !== null) return ipMatch[1]
  const urlMatch = /^https?:\/\/([^/?#]+)/i.exec(raw)
  const hostPort = urlMatch !== null ? urlMatch[1] : raw
  const host = hostPort.replace(/:(\d+)$/, '')
  return host.replace(/[^\w.\-]/g, '_').replace(/_+$/, '') || 'unknown'
}

/** Build a stable id for a knowledge base entry: component + number/title, so an agent can cite it directly. */
export function slugPoc(title, cve) {
  const t = String(title || '').trim()
  const c = String(cve || '').trim()
  /* The title often already carries the CVE, so do not concatenate it again (otherwise code becomes xxx-cve-2023-21839-cve-2023-21839) */
  const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '')
  const base = (c !== '' && !flat(t).includes(flat(c))) ? c + ' ' + t : t
  const slug = base.toLowerCase()
    .replace(/cve[-_ ]?(\d{4})[-_ ]?(\d+)/g, 'cve-$1-$2')
    .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '')
  return slug === '' ? 'poc-' + Date.now() : slug
}

/** Give the body a suitable filename by language (an agent can run it as is). */
export function defaultPocFilename(title, kind, language) {
  const ext = {
    python: 'py', py: 'py', go: 'go', java: 'java', bash: 'sh', sh: 'sh', shell: 'sh',
    js: 'js', node: 'js', php: 'php', ruby: 'rb', powershell: 'ps1', http: 'http', nuclei: 'yaml', yaml: 'yaml',
  }[String(language || '').toLowerCase()]
  if (ext) return 'poc.' + ext
  if (kind === 'template') return 'poc.yaml'
  return 'poc.txt'
}

/** ISO timestamp (single exit point, injectable in tests). */
export const nowIso = () => new Date().toISOString()
