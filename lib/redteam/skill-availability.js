/**
 * Skill availability self-check (zero dependencies; the **single** decision logic shared by tools and UI)
 *
 * Why it exists: skill bodies name ”host paths / environment variables / VPS addresses”, but **being listed ≠ being runnable**.
 * A missing ´FOFA_KEY´, a tool that never landed in ´$DSH_HOME/redteam/toolkit/´, a VPS still left as a placeholder  -  all of that waits until you
 * actually start, and by then you are already inside the range. This file collects the check into one place:
 *   · Agent side  -  ´redteam_preflight´ runs once before work starts and asks the user for whatever is missing;
 *   · Panel side  -  the Skills tab marks an availability status on every skill.
 *
 * Every issue also carries its **fix** (´issues[].fix´, wording in ´skill-fixes.js´): the panel
 * does not just say ”what is unavailable”, it tells the user ”how to fix it”. ´problems´ is kept as a plain-text view (for older callers).
 *
 * Dimensions checked (each objectively readable from the skill body):
 *   ① Can the body load  -  only when ”the body cannot be read either and the file really is not on this machine” is the whole skill marked unavailable.
 *      Body in hand (the host supplied content) means the model can load the skill; a recorded path that is missing is then only
 *      a trace of **an older install / another machine** (skill paths are absolute, so they must dangle after a move) and must not be reported as unavailable;
 *   ② Environment variables (´os.environ[”X”]´ / ´process.env.X´; ´os.environ.get(”X”, ”...”)´ with a default does not count);
 *   ③ Host paths referenced by the body (absolute paths under toolkit / bin / local, ´$DSH_HOME´, ´~/´);
 *   ④ External infrastructure placeholders (an unfilled VPS IP, for example).
 * ②③④ are recorded only as gaps. A body that documents a fallback can still load with a missing tool or key.
 *
 * Not judged: semantic correctness, permissions, target reachability  -  only an actual run reveals those.
 */
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNoLinkedDescendants, assertWithinRoots } from '../path-boundary.js'
import { fixesForIssue } from './skill-fixes.js'

/** Resolve $DSH_HOME / ${DSH_HOME} / ~ (skill bodies use every one of these spellings). */
export function expandSkillPath(p, env = process.env) {
  const dshHome = env.DSH_HOME || resolve(homedir(), '.dsh')
  let out = String(p).trim()
  out = out.replace(/\$\{DSH_HOME\}/g, dshHome).replace(/\$DSH_HOME/g, dshHome)
  if (out.startsWith('~/')) out = resolve(homedir(), out.slice(2))
  return out
}

/**
 * The two possible sources of ´$DSH_HOME´ on this machine.
 *
 * The plugin process resolves it as ´process.env.DSH_HOME || homedir()/.dsh´; the host side’s ´dshHomePath()´
 * uses its own home. On a machine that changed drive / changed profile / has an empty ´HOME´ the two diverge, and trusting one
 * marks every skill copy and toolkit path as ”missing” (the main reason skills look unavailable on someone else’s machine).
 */
export function dshHomeCandidates(env = process.env) {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  push(env.DSH_HOME)
  push(resolve(homedir(), '.dsh'))
  return out
}

/** A host path in the body counts as present if it exists under **any** candidate home (trusting only env falsely reports a whole toolkit as missing). */
export function existsUnderAnyHome(raw, env = process.env) {
  for (const home of dshHomeCandidates(env)) {
    if (existsSync(expandSkillPath(raw, { ...env, DSH_HOME: home }))) return true
  }
  return false
}

/** Extract the environment-variable names that are ”required but unset” from a skill body. */
export function requiredEnvOf(content) {
  const names = new Set()
  const body = String(content || '')
  /* Node side: process.env.X (there is no such thing as a default here) */
  for (const m of body.matchAll(/process\.env\.([A-Z][A-Z0-9_]{2,})/g)) names.add(m[1])
  /* Python side: os.environ[”X”] is required; os.environ.get(”X”, ”default”) has a fallback and does not count */
  for (const m of body.matchAll(/os\.environ(?:\.get)?[\[(]\s*["']([A-Z][A-Z0-9_]{2,})["']\s*(,)?/g)) {
    if (m[2] === undefined) names.add(m[1])
  }
  /* Shell side: ${X:?required} is explicitly required; a bare $X is not judged (bodies are full of placeholders like $TARGET) */
  for (const m of body.matchAll(/\$\{([A-Z][A-Z0-9_]{2,}):\?/g)) names.add(m[1])
  return Array.from(names)
}

/** Doc files are not tools. A filename belonging to another OS or another CPU must not make the current system unavailable either. */
export function pathCountsOnThisHost(raw, platform = process.platform, arch = process.arch) {
  const base = String(raw).replace(/\\/g, '/').split('/').pop() || ''
  if (/\.(md|txt|json|ya?ml|csv)$/i.test(base)) return false
  const token = (name) => new RegExp('(?:^|[._-])(?:' + name + ')(?:[._-]|$)', 'i').test(base)
  if (platform === 'win32' && /\.(sh|bash)$/i.test(base)) return false
  if (platform === 'win32' && /\/\.local\/|\/\.kimi-webbridge\//.test(String(raw).replace(/\\/g, '/'))) return false
  const isWinName = /\.exe$/i.test(base) || token('windows|win32|win64')
  const isDarwin = token('darwin|macos')
  const isLinux = token('linux')
  const isArm = token('arm64|aarch64')
  const isAmd = token('amd64|x64|x86_64')
  if (platform === 'win32' && (isLinux || isDarwin)) return false
  if (platform === 'darwin' && (isWinName || isLinux)) return false
  if (platform !== 'win32' && platform !== 'darwin' && (isWinName || isDarwin)) return false
  if (isArm && arch !== 'arm64') return false
  if (isAmd && arch !== 'x64') return false
  return true
}

/** Host paths referenced by the body whose existence can be judged (absolute paths under toolkit / bin / local). */
export function referencedPathsOf(content) {
  const out = new Set()
  for (const m of String(content || '').matchAll(/(?:~|\$DSH_HOME|\/home\/[^\s"'`,)]+?)\/[\w./\u4e00-\u9fa5-]+/g)) {
    const raw = m[0].replace(/[,.;:)) \]]+$/, '')
    if (!/\/(toolkit|bin|local)\//.test(raw)) continue
    if (/[<>{}*|]/.test(raw)) continue
    if (!pathCountsOnThisHost(raw)) continue
    out.add(raw)
  }
  return Array.from(out)
}

/** A readable regular file below a configured skill root, never through a linked descendant. */
function confinedSkillFile(root, filePath) {
  try {
    const actualRoot = realpathSync(root)
    const actualFile = resolve(actualRoot, relative(resolve(root), resolve(filePath)))
    const checked = assertNoLinkedDescendants(actualRoot, assertWithinRoots(actualFile, [actualRoot]))
    if (!lstatSync(checked).isFile()) return null
    return resolve(filePath)
  } catch {
    return null
  }
}

/** When the host skill service cannot list anything, use this package’s skills/redteam and $DSH_HOME/redteam/skills. */
export function bundledSkillSummaries() {
  const here = dirname(fileURLToPath(import.meta.url))
  /* Scan both candidate homes: the host lists skills through dshHomePath, which uses its own home,
     and scanning only the env one leaves a diverged machine reporting ”installed but not listed”. */
  const dirs = [join(here, '..', '..', 'skills', 'redteam')]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'redteam', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  const seen = new Set()
  const out = []
  for (const dir of dirs) {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const file = entry.name
      if (!file.endsWith('.md')) continue
      const name = file.slice(0, -3)
      if (seen.has(name)) continue
      const filePath = join(dir, file)
      let content = ''
      try {
        const safe = confinedSkillFile(dir, filePath)
        if (safe === null) continue
        content = readFileSync(safe, 'utf8')
      } catch { content = '' }
      if (!content.trim()) continue
      seen.add(name)
      const title = (content.match(/^#\s+(.+)$/m) || [])[1] || name
      out.push({
        name,
        description: String(title).trim(),
        content,
        path: filePath,
        library: 'redteam',
        resourceBase: { kind: 'directory', path: dir },
      })
    }
  }
  return out
}

/** Official skills live in ´$DSH_HOME/skills´. Red-team skills live in this package’s ´skills/redteam´ or ´$DSH_HOME/redteam/skills´. */
export function skillLibraryOf(summary) {
  if (!summary || typeof summary !== 'object') return ''
  if (summary.library === 'official' || summary.library === 'redteam') return summary.library
  const n = [summary.path, summary.dir, summary.root, summary.resourceBase && summary.resourceBase.path]
    .filter((item) => typeof item === 'string')
    .join('\n')
    .replace(/\\/g, '/')
  if (/\/skills\/redteam(\/|$)/.test(n) || /\/redteam\/skills(\/|$)/.test(n)) return 'redteam'
  if (/\/skills(\/|$)/.test(n)) return 'official'
  return ''
}

/** Official user skills. Red-team tool paths are not used to judge whether they are available. */
export function officialSkillSummaries() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dir = join(home, 'skills')
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const out = []
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || entry.name === '.system' || entry.name.startsWith('.')) continue
    let filePath = ''
    let name = ''
    if (entry.isDirectory()) {
      filePath = join(dir, entry.name, 'SKILL.md')
      name = entry.name
    } else if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'SKILL.md') {
      filePath = join(dir, entry.name)
      name = entry.name.slice(0, -3)
    } else {
      continue
    }
    if (seen.has(name)) continue
    const safe = confinedSkillFile(dir, filePath)
    if (safe === null) continue
    let content = ''
    try { content = readFileSync(safe, 'utf8') } catch { continue }
    if (!content.trim()) continue
    seen.add(name)
    const title = (content.match(/^description:\s*(.+)$/m) || content.match(/^#\s+(.+)$/m) || [])[1] || name
    out.push({
      name,
      description: String(title).trim().replace(/^['"]|['"]$/g, ''),
      content,
      path: filePath,
      library: 'official',
      resourceBase: { kind: 'directory', path: dir },
    })
  }
  return out
}

/** The red-team check only uses red-team skills. Official skills take no part in path judging even when the host lists them. */
export function redteamSummariesForCheck(summaries, bundled, scoped) {
  const base = Array.isArray(bundled) ? bundled : []
  const names = new Set(base.map((item) => item && item.name).filter(Boolean))
  const picked = []
  const seen = new Set()
  for (const summary of Array.isArray(summaries) ? summaries : []) {
    if (!summary || !summary.name || seen.has(summary.name)) continue
    const library = skillLibraryOf(summary)
    if (library === 'official') continue
    if (library === 'redteam' || scoped === true || names.has(summary.name)) {
      seen.add(summary.name)
      picked.push(summary)
    }
  }
  for (const item of base) {
    if (!item || !item.name || seen.has(item.name)) continue
    seen.add(item.name)
    picked.push(item)
  }
  return picked
}

/** Read the body of a same-named skill from one skill root (returns null when it cannot be read). */
export function readSkillFromRoot(root, name) {
  if (typeof root !== 'string' || root === '') return null
  if (typeof name !== 'string' || name === '' || name === '.' || name === '..' || /[\/\\:\0]/.test(name)) return null
  for (const dir of [root, resolve(root, name)]) {
    for (const file of [resolve(dir, name + '.md'), resolve(dir, 'SKILL.md')]) {
      try {
        const safe = confinedSkillFile(root, file)
        if (safe !== null) return { path: safe, content: readFileSync(safe, 'utf8') }
      } catch { /* try the next one */ }
    }
  }
  return null
}

/** Call the fix-text generator; any failure degrades to an empty string (availability judging must not die on wording). */
function safeFix(issue) {
  try { return String(fixesForIssue(issue) || '') } catch { return '' }
}

/**
 * Check the availability of one skill.
 *
 * @param skill - ´{ name, description?, content?, path?, root? }´ (content is the skill body, root is the skill root it came from).
 * @param options - ´{ env?: NodeJS.ProcessEnv, sameNameIn?: string[] }´.
 *   ´sameNameIn´ holds the roots of **other registrations of the same name**: same-named skills are ranked by root order, and the one placed later
 *   gets ”shadowed”. It is used as a fallback to detect ”what actually loads is the bundled placeholder copy while your own configured copy sits behind it”.
 * @returns `{ name, status: 'available'|'broken'|'unknown', issues, problems, needs_user, checked, shadowed_by? }`
 *   ´issues´ is a ´{ kind, detail, fix }´ list (´kind´ ∈ file-missing / content-missing /
 *   env-missing / path-missing / placeholder / shadowed), and ´problems´ is the detail-text view of it.
 *   Missing paths, missing keys and unfilled placeholders all stay in issues; status is not set to broken for them.
 *   status=’unknown’ means ”the body cannot be read, so it cannot be judged” (a remote skill with only metadata whose body failed to load, for example).
 */
export function checkSkill(skill, options = {}) {
  const env = options.env || process.env
  const name = skill && skill.name ? String(skill.name) : '(unnamed)'
  const content = skill && typeof skill.content === 'string' ? skill.content : ''
  const file = skill && typeof skill.path === 'string' ? skill.path : null
  const root = skill && typeof skill.root === 'string' ? skill.root : null
  const issues = []
  const needsUser = []
  /** Record one issue: detail is the user-facing ”reason it is unavailable”, fix is ”how to fix it” (see skill-fixes.js). */
  const addIssue = (kind, detail, extra) => {
    const payload = Object.assign({ kind, skill: name }, extra || {})
    let fix = ''
    try { fix = String(fixesForIssue(payload) || '') } catch { fix = '' }
    issues.push(Object.assign({ kind, detail, fix }, extra || {}))
  }

  if (content.trim() === '') {
    /* The body cannot be read; split that in two: the file should be here and is not (it truly cannot load → broken),
       the rest (metadata only / remote skill source / host supplied no body → cannot judge → unknown). */
    const gone = file !== null && !existsSync(file)
    const detail = gone
      ? 'The skill file does not exist on this machine and its body cannot be read: ' + file
      : 'Skills body cannot be read (metadata only): usability cannot be judged and ´skill´ tools are actually loaded once when needed'
    const kind = gone ? 'file-missing' : 'content-missing'
    return {
      name,
      status: gone ? 'broken' : 'unknown',
      issues: [{ kind, detail, fix: safeFix({ kind, skill: name, file: file || undefined }) }],
      problems: [detail],
      needs_user: [],
      checked: { file, env: [], paths: [] },
    }
  }
  /* Body in hand = the skill can load. The path here is only a hint: it is an absolute path resolved on some machine earlier,
     so it must dangle after a move  -  record a non-blocking file-stale instead of marking the whole skill unavailable. */
  if (file !== null && !existsSync(file)) {
    addIssue('file-stale', 'The file path recorded by the skill does not exist on this machine (the skill body can still be loaded): ' + file, { file })
  }

  const envNames = requiredEnvOf(content)
  const missingEnv = envNames.filter((n) => !env[n])
  for (const n of missingEnv) {
    addIssue('env-missing', 'Missing environment variable ' + n, { env: n })
  }

  const paths = referencedPathsOf(content)
  const missingPaths = paths.filter((p) => !existsUnderAnyHome(p, env))
  if (missingPaths.length > 0) {
    addIssue('path-missing', 'Referenced local paths do not exist: ' + missingPaths.slice(0, 6).join('I don’t know.')
      + (missingPaths.length > 6 ? ' and ' + missingPaths.length + ' more' : ''), { paths: missingPaths })
  }

  /* External infrastructure placeholders: a body mentioning a bare VPS IP means it is not configured yet.
        But **an already configured deployment must not be falsely flagged**: as long as REDTEAM_VPS_HOST has a value,
        placeholders in the body are only documentation (real commands use the configured value) and no longer count as gaps.
        The order must be ”check the config first, then the placeholders”, otherwise on a machine with a configured VPS
        these skills would always show broken (template placeholders mixed with real configuration). */
  const vpsConfigured = typeof env.REDTEAM_VPS_HOST === 'string' && env.REDTEAM_VPS_HOST.trim() !== ''
  const placeholders = []
  if (!vpsConfigured) {
    if (content.includes('<YOUR_VPS_IP>')) placeholders.push('VPS address')
    if (content.includes('<YOUR_VPS_HOSTNAME>') || content.includes('<VPS_HOSTNAME>')) placeholders.push('VPS hostname')
    if (content.includes('Your VPS IP') || content.includes('<VPS_IP>')) placeholders.push('VPS Address')
    if (content.includes('Your VPS hostname') || content.includes('<VPS hostname>')) placeholders.push('VPS hostname')
  }
  for (const p of placeholders) {
    addIssue('placeholder', p + 'Or a placeholder?', { placeholder: p })
    needsUser.push(p)
  }
  for (const n of missingEnv) needsUser.push('Environmental variables ' + n)

  /* Fallback: another root holds a same-named copy with ”fewer problems” (usually the one the user configured,
     which the bundled placeholder copy placed in front is shadowing). Say so plainly instead of letting the user think the environment is unconfigured. */
  let shadowed = null
  for (const other of Array.isArray(options.sameNameIn) ? options.sameNameIn : []) {
    if (other === root) continue
    const alt = readSkillFromRoot(other, name)
    if (alt === null || alt.content === content) continue
    const verdict = checkSkill({ name, content: alt.content, path: alt.path }, { env })
    if (verdict.status === 'available' || verdict.problems.length < issues.length) {
      shadowed = { root: other, path: alt.path, status: verdict.status }
      addIssue('shadowed', '`' + other + '´ also holds a same-named skill (' + verdict.status + '),'
        + 'but by skill-root order the copy currently loaded is this one (the unavailable reasons above come from this one)', { other_root: other })
      break
    }
  }

  /* Reaching here means the body was definitely read → available. Missing tools / keys / placeholders / paths from another machine are only recorded as gaps. */
  return {
    name,
    status: 'available',
    issues,
    problems: issues.map((x) => x.detail),
    needs_user: Array.from(new Set(needsUser)),
    ...(shadowed === null ? {} : { shadowed_by: shadowed.root, shadowed_path: shadowed.path }),
    checked: { file, env: envNames, missing_env: missingEnv, paths, missing_paths: missingPaths },
  }
}

/** Summarize the statuses of a batch of skills (the panel header badges and the preflight return value both use it). */
export function summarizeSkills(results) {
  const out = { total: results.length, available: 0, broken: 0, unknown: 0 }
  for (const r of results) out[r.status] = (out[r.status] || 0) + 1
  return out
}
