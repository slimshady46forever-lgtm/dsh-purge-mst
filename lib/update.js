import { installedCommunityPackage } from "./installed-package.js";
import { removeTreeNoFollow } from "./remove-tree.js";
/**
 * Updater for dsh-purge-community.
 *
 * Derived from YuJunZhiXue/dsh-purge lib/update. js 1. 1. 71 (MIT, Copyright (c) 2026)
 * and kept under the original license. The original feature set  -  stable/beta channels,
 * GitHub branch & historical tag listing, branch pin, automatic update guard, multi
 * install-location planning and archive overlay  -  is restored here.
 *
 * Community fork additions:
 * - The default (stable) channel is the fork's own verified release package:
 * lib/community. js releasedVersions() + SHA256SUMS + installRelease() through
 * Maintenance (backup first, rollback on failure). No branch overlay for it.
 * - Upstream YuJunZhiXue/dsh-purge branches/tags stay visible only as a legacy
 * lane: never selected by default, every result carries `warning`, and installs
 * land in an isolated directory  -  the installed community package is never
 * overwritten by an upstream archive.
 * - Every network call has a timeout; listing failures degrade to ok: false + error
 * instead of throwing out of the route and into the host.
 */
import fs from "node:fs";
import { requestUpdate } from "./update-http.js";
import { profileVersions, summarizeProfileUpdates } from "./update-targets.js";
import { currentHost, resolveProfile } from "./instance.js";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { findDshHome, findAiBase } from "./core.js";
import {
  Maintenance,
  ROOT as COMMUNITY_ROOT,
  REPOSITORY,
  PACKAGE,
  PURGE_PACKAGES,
  releasedVersions,
  prepareRelease,
} from "./community.js";
import {
  UPSTREAM_REPO,
  STABLE_REF,
  BETA_REF,
  MAX_UPDATE_BYTES,
  NET_TIMEOUT_MS,
  LIST_BUDGET_MS,
  withBudget,
  archiveZipUrl,
  archiveTarballUrl,
  rewriteDownloadUrl,
  requestBuffer,
  remoteHeadSha,
  remotePackageVersion,
  listGithubTags as listUpstreamTags,
  listReleaseTagsFromAtom,
  fetchText,
} from "./update-net.js";
import {
  channelStatePath,
  historyPath,
  stampPath,
  autoUpdateGuardPath,
  upstreamStatePath,
  readJson,
  isBetaName,
  withdrawnVersion,
  splitVersion,
  versionIsNewer,
  latestStableVersion,
  sameRev,
  normalizeChannel,
  readChannelState,
  writeChannelState,
  readHistory,
  pushHistory,
  readStamp,
  writeStamp,
  readAutoUpdateGuard,
  markAutoUpdateGuard,
  guardIsFresh,
  readUpstreamState,
  writeUpstreamState,
} from "./update-state.js";
import {
  COPY_NAMES,
  realPath,
  isLinkSpec,
  resolveLinkDir,
  isGitCheckout,
  canGit,
  gitHead,
  gitTrackedDirty,
  gitResetTo,
  dirBackup,
  dirRestore,
  copyTree,
  downloadPluginArchive,
  overlayFromZip,
  swapDir,
} from "./update-install.js";

// I don’t know. I’m not sure. .
const EN_FORK = true;
const PLUGIN_ROOT = COMMUNITY_ROOT;

export const PACKAGE_NAME = PACKAGE;
export const CHANNELS = {
  stable: { id: "stable", ref: "releases", label: "Stable", source: "fork", legacy: false },
  beta: { id: "beta", ref: BETA_REF, label: "Test version (upstream)", source: "upstream", legacy: true },
};

export const UPSTREAM_WARNING =
  "Upstream YuJunZhiXue/dsh-purge has been discontinued and the upstream version is incompatible with the new version of DSH (the old host patch sheet is not consistent with current running)." +
  "This installation will only be written in a stand-alone directory and will not cover the currently installed community version; if enabled, you will have to switch to dependent spec.";

const UPDATE_REF_RE = /^(?:v?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?|master|main|beta|local-[\w.]+|[0-9a-f]{7,40})$/i;
const FORK_RELEASE_RE = /^v\d+\.\d+\.\d+$/;

function message(e) {
  return String((e && e.message) || e || "unknown error");
}

export function pluginRoot() {
  return PLUGIN_ROOT;
}

export function localVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "package.json"), "utf8"));
    return String(pkg.version || "");
  } catch {
    return "";
  }
}

// Capture once at module evaluation. localVersion() deliberately remains a disk
// read for installation diagnostics; it must not stand in for loaded code.
const LOADED_VERSION = localVersion();
export function runningVersion() { return LOADED_VERSION; }
export function installedVersion(home = findDshHome()) {
  const profile = resolveProfile(home).directory;
  return installedCommunityPackage(profile).package.version;
}

function safeChannelState() {
  try {
    return readChannelState();
  } catch {
    return { channel: "stable", pin: "" };
  }
}

function safeAiBase() {
  try {
    return findAiBase() || "";
  } catch {
    return "";
  }
}

function safeHome() {
  try {
    return findDshHome();
  } catch {
    return path.join(os.homedir() || ".", ".dsh");
  }
}

function shortSha(value) {
  return value ? String(value).slice(0, 7) : "";
}

/* ------------------------------------------------------------------ */
/* */
/* ------------------------------------------------------------------ */

export function currentChannelRef(state = safeChannelState()) {
  return (CHANNELS[state.channel] || CHANNELS.stable).ref;
}

export function channelPublic(state = safeChannelState()) {
  const meta = CHANNELS[state.channel] || CHANNELS.stable;
  const out = {
    channel: meta.id,
    channelLabel: meta.label,
    channelRef: meta.ref,
    pin: state.pin || "",
    source: meta.source,
    repository: REPOSITORY,
  };
  if (meta.source === "upstream") out.warning = UPSTREAM_WARNING;
  return out;
}

/* ------------------------------------------------------------------ */
/* I don’t know. profile / I’m not sure. */
/* ------------------------------------------------------------------ */

export function findPurgeProfiles() {
  const root = path.join(safeHome(), "profiles");
  if (!fs.existsSync(root)) return [];
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const pkg = readJson(path.join(dir, "package.json"));
    if (!pkg) continue;
    const specs = {};
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const packageName of PURGE_PACKAGES) {
        const spec = pkg?.[key]?.[packageName];
        if (spec && !specs[packageName]) specs[packageName] = String(spec);
      }
    }
    const packages = Object.keys(specs);
    if (!packages.length) continue;
    const primary = specs[PACKAGE] ? PACKAGE : specs["dsh-purge"] ? "dsh-purge" : packages[0];
    out.push({ name, dir, spec: specs[primary], package: primary, packages, specs });
  }
  return out;
}

export function profilePluginDir(profileDir, packageName = "dsh-purge") {
  if (!profileDir) return "";
  const nm = path.join(profileDir, "node_modules", packageName);
  return fs.existsSync(nm) ? realPath(nm) : "";
}

/**
 * `file: ` / `link: `, local tgz.
 * I don’t know. I’m not sure. "Overwrite";
 * spec node_modules, Maintenance.
 */
function specTarget(profileDir, spec) {
  const resolved = resolveLinkDir(profileDir, spec);
  const looksArchive = /\.(?:tgz|tar\.gz|tar|zip)$/i.test(resolved);
  let stat = null;
  try {
    stat = fs.statSync(resolved);
  } catch {
    stat = null;
  }
  if (stat && stat.isDirectory()) return { dir: resolved, link: true };
  if (looksArchive) return { dir: "", link: false };
  if (!stat) return { dir: resolved, link: true };
  return { dir: "", link: false };
}

/** (profile × purge); . */
export function detectInstallSites() {
  const sites = [];
  const seen = new Set();
  const push = (site) => {
    const key = `${String(site.dir || site.profileDir).toLowerCase()}::${site.package}`;
    if (seen.has(key)) return;
    seen.add(key);
    sites.push(site);
  };
  for (const p of findPurgeProfiles()) {
    for (const packageName of p.packages) {
      const spec = p.specs[packageName] || "";
      if (isLinkSpec(spec)) {
        const target = specTarget(p.dir, spec);
        if (target.link) {
          push({
            package: packageName,
            profile: p.name,
            profileDir: p.dir,
            spec,
            dir: target.dir,
            kind: canGit(target.dir) ? "git" : "zip",
            community: packageName === PACKAGE,
          });
          continue;
        }
      }
      const dir = profilePluginDir(p.dir, packageName);
      if (!dir) {
        push({
          package: packageName,
          profile: p.name,
          profileDir: p.dir,
          spec,
          dir: "",
          kind: "missing",
          community: packageName === PACKAGE,
        });
        continue;
      }
      push({ package: packageName, profile: p.name, profileDir: p.dir, spec, dir, kind: "dsh", community: packageName === PACKAGE });
    }
  }
  const rootKey = realPath(PLUGIN_ROOT).toLowerCase();
  const covered = sites.some((site) => site.dir && realPath(site.dir).toLowerCase() === rootKey);
  if (!covered) {
    push({
      package: PACKAGE,
      profile: "",
      profileDir: "",
      spec: "",
      dir: PLUGIN_ROOT,
      kind: canGit(PLUGIN_ROOT) ? "git" : "zip",
      community: true,
      running: true,
    });
  }
  return sites;
}

export function detectVia() {
  const profiles = findPurgeProfiles();
  const hasCommunity = profiles.some((p) => p.packages.includes(PACKAGE));
  if (canGit(PLUGIN_ROOT)) {
    const extra = profiles.some((p) => !isLinkSpec(p.spec));
    return extra || hasCommunity ? "mixed" : "git";
  }
  if (profiles.some((p) => !isLinkSpec(p.spec))) return "dsh";
  if (profiles.length) return "dsh";
  return "zip";
}

/** planUpdates: git / zip / dsh, Overwrite. */
export function planUpdates() {
  const jobs = [];
  const seen = new Set();
  //: `file: <tgz>`, 
  // dir, continue, "".
  const skipped = [];
  const remember = (dir, packageName) => {
    const key = `${realPath(dir).toLowerCase()}::${packageName}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  for (const site of detectInstallSites()) {
    if (!site.dir) {
      skipped.push({
        package: site.package,
        profile: site.profile,
        spec: site.spec,
        kind: site.kind,
        reason: site.spec && site.spec.startsWith("file:")
          ? "Reload first, or switch to distribution package"
          : "Cannot find installation directory",
      });
      continue;
    }
    if (!remember(site.dir, site.package)) continue;
    if (site.kind === "git" || site.kind === "zip") {
      jobs.push({ kind: site.kind, dir: site.dir, profile: site.profile, package: site.package, running: Boolean(site.running) });
    } else if (site.kind === "dsh") {
      jobs.push({
        kind: "dsh",
        profile: site.profile,
        spec: site.spec,
        dir: site.dir,
        profileDir: site.profileDir,
        package: site.package,
      });
    }
  }
  jobs.skipped = skipped;
  return jobs;
}

/** Community profiles, including declared packages missing on disk. */
function communityInstallSites() {
  // Do not deduplicate by real package path: two profiles may share a pnpm store
  // but still have independent manifests/links that must both be updated.
  return findPurgeProfiles().filter(p => p.packages.includes(PACKAGE)).map(p => ({
    package: PACKAGE, profile: p.name, profileDir: p.dir,
    dir: path.join(p.dir, "node_modules", PACKAGE),
  }));
}

function summarizeSites() {
  return detectInstallSites().map((site) => ({
    package: site.package,
    profile: site.profile,
    kind: site.kind,
    dir: site.dir,
    community: Boolean(site.community),
  }));
}

/* ------------------------------------------------------------------ */
/* */
/* ------------------------------------------------------------------ */

export function versionLabel(version, channel, sha = "") {
  const ver = String(version || "").replace(/^v/, "") || (sha ? String(sha).slice(0, 7) : "");
  const mark = channel === "beta" ? "beta" : "stable";
  return ver ? `${ver} (${mark})` : mark;
}

function rememberVersion(item, seen) {
  if (!item || !item.ref) return null;
  const key = `${item.sha || ""}|${item.ref}`.toLowerCase();
  if (seen.has(key)) return null;
  seen.add(key);
  return item;
}

/** The beta channel only tracks the beta branch head. Legacy beta/rc/pre tags are not listed. */
export function hideListedVersion(item, _stableVersion = "") {
  if (!item || withdrawnVersion(item)) return true;
  if (item.kind === "release" || item.kind === "local") return false;
  if (item.ref === BETA_REF && item.channel === "beta") return false;
  return item.channel === "beta" || isBetaName(item.version) || isBetaName(item.ref) || isBetaName(item.id);
}

export function ensureRunningVersion(versions, state, localVer, localSha) {
  const ver = String(localVer || "").replace(/^v/i, "");
  if (!ver || isBetaName(ver) || state?.channel === "beta") return versions;
  if ((versions || []).some((item) => item.channel === "stable" && String(item.version || "").replace(/^v/i, "") === ver)) {
    return versions;
  }
  return [{
    id: `local-${ver}`,
    ref: `local-${ver}`,
    sha: localSha || "",
    version: ver,
    channel: "stable",
    label: versionLabel(ver, "stable", localSha),
    kind: "local",
    source: "fork",
    latest: !(versions || []).some((item) => item.channel === "stable" && item.latest),
    current: false,
  }, ...(versions || [])];
}

export function markCurrent(versions, state, localVer, localSha) {
  const pin = String(state?.pin || "");
  const rows = versions || [];
  const ver = String(localVer || "").replace(/^v/i, "");
  const channel = state?.channel || "stable";
  const sameVersion = (item) => Boolean(ver) && String(item?.version || "").replace(/^v/i, "") === ver && item.channel === channel;
  const sameSha = (item) => Boolean(localSha && item?.sha && sameRev(localSha, item.sha));
  let chosen = null;
  if (pin) chosen = rows.find((item) => item.ref === pin) || null;
  if (!chosen) {
    const pool = rows.filter(sameVersion);
    const forkPool = pool.filter((item) => item.source !== "upstream");
    // A stale commit id in the install record must not label a lower version as current. Only a version equal to the running package.json counts.
    chosen = forkPool.find((item) => item.latest)
      || pool.find((item) => item.latest)
      || forkPool.find((item) => sameSha(item))
      || forkPool[0]
      || pool.find((item) => sameSha(item))
      || pool[0]
      || null;
  }
  return rows.map((item) => ({
    ...item,
    shaShort: item.shaShort || shortSha(item.sha),
    current: Boolean(chosen && item === chosen),
  }));
}

export function preferListed(list, localVer, pin) {
  const rows = list || [];
  const pinned = pin ? rows.find((item) => item.ref === pin) : null;
  if (pinned) return pinned;
  const ver = String(localVer || "").replace(/^v/i, "");
  const same = rows.filter((item) => ver && String(item.version || "").replace(/^v/i, "") === ver);
  if (same.length) {
    return same.find((item) => item.current) || same.find((item) => item.latest) || same[0];
  }
  return rows.find((item) => item.current) || rows.find((item) => item.latest) || rows[0] || null;
}

export function safeUpdateRef(ref) {
  const target = String(ref || "").trim();
  if (!target) return "";
  if (!UPDATE_REF_RE.test(target)) return "";
  return target;
}

function forkReleaseItem(row) {
  const version = String(row?.version || "").replace(/^v/i, "");
  return {
    id: String(row?.ref || ""),
    ref: String(row?.ref || ""),
    version,
    channel: "stable",
    label: `Purge Community ${version}`,
    kind: "release",
    source: "fork",
    latest: false,
    current: false,
    url: String(row?.url || ""),
    asset: String(row?.asset || ""),
    sums: String(row?.sums || ""),
  };
}

// 60: GitHub APII don’t know. 60/hI’m not sure. .
const FORK_CACHE_TTL = 60_000;
const FORK_STALE_TTL = 10 * 60_000;
let forkCache = { rows: [], at: 0 };

function sortReleases(items) {
  const sorted = items.sort((a, b) => (
    versionIsNewer(a.version, b.version) ? -1 : versionIsNewer(b.version, a.version) ? 1 : 0
  ));
  if (sorted.length) sorted[0].latest = true;
  return sorted;
}

/** releases. atom: releases/download/<tag>/<file>, SHA256. */
function atomReleaseItem(tag) {
  const ref = /^v/i.test(tag) ? tag : `v${tag}`;
  if (!FORK_RELEASE_RE.test(ref)) return null;
  const version = ref.slice(1);
  const name = `${PACKAGE}-${version}.tgz`;
  return {
    id: ref,
    ref,
    version,
    channel: "stable",
    label: `Purge Community ${version}`,
    kind: "release",
    source: "fork",
    latest: false,
    current: false,
    url: `https://github.com/${REPOSITORY}/releases/tag/${ref}`,
    asset: `https://github.com/${REPOSITORY}/releases/download/${ref}/${name}`,
    sums: `https://github.com/${REPOSITORY}/releases/download/${ref}/SHA256SUMS.txt`,
    assetSource: "atom",
  };
}

/** atom SHA256SUMS: tgz. */
async function verifyAtomRelease(item) {
  const name = `${PACKAGE}-${item.version}.tgz`;
  const text = await withBudget(fetchText(item.sums, 6000), 8000, "");
  if (!text) return null;
  const listed = String(text)
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .some((parts) => parts[1]?.replace(/^\*/, "") === name);
  return listed ? item : null;
}

/** fork stableI don’t know. GitHub Releases: tgz + SHA256SUMSI’m not sure. . */
export async function listForkReleases({ fresh = false, services = {} } = {}) {
  const now = Date.now();
  if (!fresh && forkCache.at && now - forkCache.at < FORK_CACHE_TTL) {
    return { rows: forkCache.rows, error: "", cached: true, degraded: forkCache.degraded || "" };
  }
  let failure = "";
  const attempt = (services.releases || releasedVersions)().catch((e) => {
    failure = message(e);
    return null;
  });
  const rows = await withBudget(attempt, LIST_BUDGET_MS, null);
  if (Array.isArray(rows)) {
    const items = sortReleases(rows.map(forkReleaseItem).filter((item) => FORK_RELEASE_RE.test(item.ref)));
    forkCache = { rows: items, at: Date.now() };
    return { rows: items, error: "" };
  }
  if (!failure) failure = "Read distribution list timeout";

  // API /: releases. atom stable tag, .
  const atom = await withBudget((services.atom || listReleaseTagsFromAtom)(REPOSITORY, {diagnostics:true}), 14000, {tags:[],error:"I’m sorry."});
  const tags = atom.tags;
  const fallbackReason = atom.error || "No verifiable distribution package found";
  const candidates = sortReleases((Array.isArray(tags) ? tags : [])
    .map(atomReleaseItem)
    .filter(Boolean))
    .slice(0, 12);
  const verified = (await Promise.all(candidates.map((item) => (services.verify || verifyAtomRelease)(item)))).filter(Boolean);
  const fallback = verified;
  if (fallback.length) {
    const items = sortReleases(fallback);
    forkCache = { rows: items, at: Date.now(), degraded: `Could not close temporary folder: %s${failure}), changed to list of releases.atom` };
    return { rows: items, error: "", degraded: `Could not close temporary folder: %s${failure}), changed to list of releases.atom` };
  }
  if (forkCache.at && Date.now() - forkCache.at < FORK_STALE_TTL && forkCache.rows.length) {
    return { rows: forkCache.rows, error: "", stale: true, degraded: `Could not close temporary folder: %s${failure}), following the last successful list; reasons for downgrading:${fallbackReason}` };
  }
  return { rows: [], error: failure, degraded: `I’m sorry.${fallbackReason}` };
}

/** tagI don’t know. `channel` tag; beta / rc hideListedVersion I’m not sure. . */
export async function listGithubTags(repo = UPSTREAM_REPO) {
  const rows = await withBudget(listUpstreamTags(repo), LIST_BUDGET_MS, null);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => {
      const name = String(row?.name || "").trim();
      if (!name || !/^v?\d+\.\d+/.test(name)) return null;
      const sha = String(row?.sha || "");
      const channel = isBetaName(name) ? "beta" : "stable";
      return {
        id: name,
        ref: name,
        sha,
        version: name.replace(/^v/, ""),
        channel,
        label: `${versionLabel(name, channel, sha)} • Upstream`,
        kind: "tag",
        source: "upstream",
        legacy: true,
        latest: false,
        current: false,
        warning: UPSTREAM_WARNING,
      };
    })
    .filter(Boolean);
}

function upstreamHeadItem(ref, sha, version) {
  const channel = ref === BETA_REF ? "beta" : "stable";
  return {
    id: ref,
    ref,
    sha,
    version: version || "",
    channel,
    label: `${versionLabel(version, channel, sha)} • Upstream ${ref}(maintenance discontinued)`,
    kind: "head",
    source: "upstream",
    legacy: true,
    latest: false,
    current: false,
    warning: UPSTREAM_WARNING,
  };
}

export async function listRemoteVersions() {
  const state = safeChannelState();
  const seen = new Set();
  const out = [];
  const add = (item) => {
    const next = rememberVersion(item, seen);
    if (next) out.push(next);
  };

  const [fork, tags, masterSha, betaSha] = await Promise.all([
    listForkReleases(),
    listGithubTags(),
    withBudget(remoteHeadSha(STABLE_REF), LIST_BUDGET_MS, ""),
    withBudget(remoteHeadSha(BETA_REF), LIST_BUDGET_MS, ""),
  ]);

  for (const item of fork.rows) add(item);

  // Upstream head / tag: , , legacy.
  if (masterSha) {
    const version = await withBudget(remotePackageVersion(masterSha, STABLE_REF), LIST_BUDGET_MS, "");
    add(upstreamHeadItem(STABLE_REF, masterSha, version));
  }
  if (betaSha) {
    const version = await withBudget(remotePackageVersion(betaSha, BETA_REF), LIST_BUDGET_MS, "");
    add(upstreamHeadItem(BETA_REF, betaSha, version));
  }
  for (const tag of tags) add(tag);

  for (const item of readHistory()) {
    if (!item || !item.ref || withdrawnVersion(item)) continue;
    add({
      ...item,
      channel: item.channel === "beta" ? "beta" : "stable",
      label: item.label || versionLabel(item.version, item.channel, item.sha),
      kind: item.kind || "history",
      source: item.source || "history",
      latest: false,
      current: false,
    });
  }

  const localVer = localVersion();
  const localSha = (canGit(PLUGIN_ROOT) ? gitHead(PLUGIN_ROOT) : "") || readStamp();
  const withLocal = ensureRunningVersion(out, state, localVer, localSha);
  const ceiling = latestStableVersion(withLocal.filter((item) => item.channel !== "beta"));
  const visible = withLocal.filter((item) => !hideListedVersion(item, ceiling));
  const versions = markCurrent(visible, state, localVer, localSha);
  return {
    versions,
    releases: fork.rows,
    error: fork.error,
    degraded: fork.degraded || "",
    stale: Boolean(fork.stale),
    hasBeta: Boolean(betaSha),
    stableSha: "",
    betaSha: betaSha || "",
    upstream: {
      repo: UPSTREAM_REPO,
      masterSha: masterSha || "",
      betaSha: betaSha || "",
      tags: tags.length,
      available: Boolean(masterSha || tags.length || betaSha),
      warning: UPSTREAM_WARNING,
    },
  };
}

/* ------------------------------------------------------------------ */
/* I don’t know. lanesI’m not sure. */
/* ------------------------------------------------------------------ */

export function describeLane(id, listed, state, localVer, localRev) {
  const versions = (listed && listed.versions) || [];
  if (id === "beta") {
    const items = versions.filter((item) => item.channel === "beta");
    const latest = items.find((item) => item.latest) || items[0] || null;
    const sha = String((listed && listed.betaSha) || "");
    const onLane = state?.channel === "beta";
    const version = latest?.version || "";
    const hasRemote = Boolean(sha || items.length);
    const hasUpdate = onLane && hasRemote && (version
      ? versionIsNewer(version, localVer)
      : Boolean(sha && localRev && !sameRev(localRev, sha)));
    return {
      id,
      ref: BETA_REF,
      label: CHANNELS.beta.label,
      source: "upstream",
      legacy: true,
      isolated: true,
      warning: UPSTREAM_WARNING,
      version,
      sha: shortSha(sha),
      current: onLane && Boolean(latest && latest.current),
      hasUpdate,
      hasRemote,
      latestRef: latest?.ref || "",
    };
  }
  const releases = versions.filter((item) => item.channel === "stable" && item.source !== "upstream");
  const latest = releases.find((item) => item.latest) || releases[0] || null;
  const version = latest?.version || "";
  const pin = String(state?.pin || "");
  const pinned = pin ? versions.find((item) => item.ref === pin) : null;
  const onLane = state?.channel === "stable";
  const current = onLane && Boolean((pinned && pinned.current) || releases.some((item) => item.current));
  return {
    id: "stable",
    ref: CHANNELS.stable.ref,
    label: CHANNELS.stable.label,
    source: "fork",
    legacy: false,
    isolated: false,
    version,
    sha: "",
    current,
    hasUpdate: onLane && versionIsNewer(version, localVer),
    hasRemote: releases.length > 0,
    latestRef: latest?.ref || "",
    pinned: Boolean(pin),
    upstreamLegacy: versions.filter((item) => item.source === "upstream").length,
  };
}

export function lanesOf(listed, state, localVer, localRev) {
  return {
    stable: describeLane("stable", listed, state, localVer, localRev),
    beta: describeLane("beta", listed, state, localVer, localRev),
  };
}

/* ------------------------------------------------------------------ */
/* I don’t know. I’m not sure. */
/* ------------------------------------------------------------------ */

// Metadata-only fallback: a tag identifies the published version but cannot
// establish which assets are installable or supply an installation target.
export async function readPublishedVersion(fetch) {
  const url = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
  const {body} = await requestUpdate(url, {
    retryMetadata: true, authoritative: true, allowedHosts: new Set(["api.github.com"]), redirects: 0,
    timeout: NET_TIMEOUT_MS, maxBytes: 512 * 1024, fetch,
  });
  const release = JSON.parse(body.toString("utf8"));
  if (release.draft !== false || release.prerelease !== false ||
      !FORK_RELEASE_RE.test(release.tag_name) ||
      release.html_url !== `https://github.com/${REPOSITORY}/releases/tag/${release.tag_name}`) {
    throw Error("Official release metadata mismatch");
  }
  return release.tag_name.slice(1);
}

export async function checkUpdate(services = {}) {
  const state = safeChannelState();
  const localVer = localVersion();
  if (EN_FORK) {
    const localRev = (canGit(PLUGIN_ROOT) ? gitHead(PLUGIN_ROOT) : "") || readStamp();
    const listed = {
      versions: [],
      releases: [],
      error: "",
      hasBeta: false,
      stableSha: "",
      betaSha: "",
      upstream: { repo: UPSTREAM_REPO, masterSha: "", betaSha: "", tags: 0, available: false, warning: UPSTREAM_WARNING },
    };
    const lanes = lanesOf(listed, state, localVer, localRev);
    const result = {
      ok: true,
      hasUpdate: false,
      hasBeta: false,
      updateTarget: currentChannelRef(state),
      pinned: Boolean(state.pin),
      localVersion: localVer,
      remoteVersion: localVer,
      localSha: shortSha(localRev),
      remoteSha: "",
      via: detectVia(),
      versions: [],
      lanes,
      ...channelPublic(state),
      packageName: PACKAGE_NAME,
      releases: [],
      upstream: listed.upstream,
      upstreamWarning: UPSTREAM_WARNING,
      degraded: "",
      stale: false,
      installed: summarizeSites(),
      warnings: [],
      checkedAt: new Date().toISOString(),
    };
    result.englishFork = true;
    result.lanes = Object.fromEntries(
      Object.entries(lanes).map(([key, value]) => [key, {
        ...value,
        hasUpdate: false,
        hasRemote: false,
        version: localVer,
        sha: "",
      }]),
    );
    return rememberUpdate(result);
  }
  let listed;
  try {
    listed = await (services.listVersions || listRemoteVersions)();
  } catch (e) {
    listed = {
      versions: [],
      releases: [],
      error: message(e),
      hasBeta: false,
      stableSha: "",
      betaSha: "",
      upstream: { repo: UPSTREAM_REPO, masterSha: "", betaSha: "", tags: 0, available: false, warning: UPSTREAM_WARNING },
    };
  }
  const localRev = (canGit(PLUGIN_ROOT) ? gitHead(PLUGIN_ROOT) : "") || readStamp();
  listed.versions = markCurrent(listed.versions || [], state, localVer, localRev);
  const lanes = lanesOf(listed, state, localVer, localRev);
  const lane = lanes[state.channel] || lanes.stable;

  const warnings = [];
  if (listed.error) warnings.push(`Could not close temporary folder: %s${listed.error}`);
  if (listed.degraded) warnings.push(listed.degraded);
  else if (!(listed.releases || []).length) warnings.push("An official community version for installation has not yet been released");
  if (state.channel === "beta") warnings.push(UPSTREAM_WARNING);
  if (!listed.upstream?.available) {
    warnings.push("Upstream YuJunZhiXue/dsh-purge list is not available (legacy channel is not optional, without prejudice to official distribution package updates)");
  }

  const profileState = state.channel === "stable" && !state.pin && lane.version
    ? summarizeProfileUpdates(profileVersions((services.installSites || communityInstallSites)(), lane.version), Boolean(lane.hasUpdate))
    : { hasUpdate: Boolean(lane.hasUpdate), targets: [], retryIncomplete: false };
  lane.hasUpdate = profileState.hasUpdate;
  const result = {
    ok: !listed.error && !listed.stale,
    ...profileState,
    hasUpdate: listed.error || listed.stale ? null : profileState.hasUpdate,
    hasBeta: Boolean(listed.hasBeta),
    updateTarget: currentChannelRef(state),
    pinned: Boolean(state.pin),
    localVersion: localVer,
    remoteVersion: lane.version || lane.sha || "",
    localSha: shortSha(localRev),
    remoteSha: lane.sha || "",
    via: detectVia(),
    versions: listed.versions,
    lanes,
    ...channelPublic(state),
    packageName: PACKAGE_NAME,
    releases: (listed.releases || []).map((item) => ({
      ref: item.ref,
      version: item.version,
      latest: Boolean(item.latest),
      asset: item.asset,
      sums: item.sums,
      url: item.url,
    })),
    upstream: listed.upstream,
    upstreamWarning: UPSTREAM_WARNING,
    degraded: listed.degraded || "",
    stale: Boolean(listed.stale),
    installed: summarizeSites(),
    warnings,
    checkedAt: new Date().toISOString(),
  };
  // error / notice: error, to avoid"".
  if (listed.error) result.error = `Could not close temporary folder: %s${listed.error}${listed.degraded ? ";" + listed.degraded : ""}`;
  else if (listed.stale) result.error = listed.degraded || "Cache list only, latest version not confirmed";
  else if (state.channel === "beta") result.error = UPSTREAM_WARNING;
  if (listed.error || listed.stale) {
    try {
      result.publishedVersion = await (services.readPublishedVersion || readPublishedVersion)();
      result.error += `; GitHub current official version ${result.publishedVersion}Could not close temporary folder: %s`;
    } catch (e) {
      result.error += `; the latest official version could not confirm either:${message(e)}`;
    }
  }
  return rememberUpdate(result);
}

/* ------------------------------------------------------------------ */
/* */
/* ------------------------------------------------------------------ */

let lastUpdate = null;

export function rememberUpdate(result) {
  lastUpdate = result && typeof result === "object" ? { ...result, restartAfter: false, reloadClient: false } : lastUpdate;
  return lastUpdate;
}

export function lastUpdateResult() {
  return lastUpdate;
}

/* ------------------------------------------------------------------ */
/*: fork */
/* ------------------------------------------------------------------ */

function pseudoListing(releases, localVer) {
  const versions = releases.map((item) => ({
    ...item,
    current: String(item.version) === String(localVer),
  }));
  return { versions, releases, hasBeta: false, stableSha: "", betaSha: "" };
}

export async function installForkRelease({ ref = "", channel = "stable", pin, reason = "manual" } = {}, services = {}) {
  if (EN_FORK) {
    throw new Error("This is the English build of dsh-purge. Upstream updates stay disabled - reinstall the English package to upgrade.");
  }
  const listed = await (services.listReleases || listForkReleases)();
  if (listed.error && !listed.rows.length) throw new Error(`Could not close temporary folder: %s${listed.error}`);
  const releases = listed.rows;
  if (!releases.length) throw new Error("No community official release available");
  const release = ref
    ? releases.find((item) => item.ref === ref || item.id === ref || item.version === String(ref).replace(/^v/i, "")) || null
    : releases[0];
  if (!release) throw new Error(`Not in distribution list ${ref}(The version may not have been published or withdrawn)`);

  const targets = (services.installSites || communityInstallSites)();
  if (!targets.length) {
    throw new Error("No installed dsh-purge-compunity found; please install the community version with dsh plugin add and then update it online");
  }

  const home = safeHome();
  const aiBase = currentHost();
  const pinValue = pin === false ? "" : typeof pin === "string" && pin ? pin : release.latest ? "" : release.ref;
  const results = [];
  const errors = [];

  for (const site of targets) {
    const disk = profileVersions([site], release.version)[0];
    if (disk.version === release.version || (reason === "auto" && disk.version && !disk.needsUpdate)) {
      results.push({ profile: site.profile, dir: site.dir, ok: true, applied: false, skipped: "current", version: disk.version });
      continue;
    }
    let manager;
    try {
      manager = services.createManager ? services.createManager(site) : new Maintenance({ home, profile: site.profileDir, aiBase });
    } catch (e) {
      errors.push(`${site.profile}: ${message(e)}`);
      results.push({ profile: site.profile, ok: false, error: message(e) });
      continue;
    }
    let backup = null;
    try {
      // Network and integrity failures must not start an installation or rollback.
      const prepared = await (services.prepareRelease || prepareRelease)(manager, release);
      //: Maintenance. backup(), failed.
      if (typeof manager.backup === "function") backup = await manager.backup("before-release-update");
      const installed = services.installRelease ? await services.installRelease(manager, release, prepared) : await manager.install(prepared);
      if (profileVersions([site], release.version)[0].version !== release.version) throw Error("Validation of post-installation version failed");
      results.push({
        profile: site.profile,
        dir: site.dir,
        ok: true,
        applied: true,
        version: release.version,
        cleanup_warnings: installed?.cleanup_warnings || [],
        note: installed?.note || "",
        backupId: (installed && installed.backup_id) || (backup && backup.id) || "",
        restart_required: Boolean(installed && installed.restart_required),
      });
    } catch (e) {
      let rollback = "";
      if (backup && e?.code !== "DSH_CLI_PREFLIGHT" && typeof manager.rollback === "function") {
        try {
          await manager.rollback(backup.id);
          rollback = "Scattered Back to Update";
        } catch (err) {
          rollback = `Rollback failed:${message(err)}`;
        }
      }
      errors.push(`${site.profile}: ${message(e)}${rollback ? `I don’t know.${rollback}I’m not sure.` : ""}`);
      results.push({ profile: site.profile, dir: site.dir, ok: false, error: message(e), rollback });
    }
  }

  const applied = results.some((item) => item.applied);
  const ok = results.length > 0 && results.every(item => item.ok);
  const saved = ok ? writeChannelState({ channel: "stable", pin: pinValue }) : safeChannelState();
  if (applied) {
    pushHistory({
      ref: release.ref,
      sha: "",
      version: release.version,
      channel: "stable",
      label: ok ? release.label : `${release.label || release.version} • Partially failed targets`,
      complete: ok,
      targets: results,
      kind: "release",
      source: "fork",
      at: new Date().toISOString(),
    });
    if (ok && reason === "auto") markAutoUpdateGuard(release.ref, release.version);
  }

  const localVer = localVersion();
  const listing = pseudoListing(releases, localVer);
  const lanes = lanesOf({ ...listing, error: "" }, saved, localVer, "");
  lanes.stable.hasUpdate = !ok;
  return rememberUpdate({
    ...channelPublic(saved),
    ok,
    applied,
    source: "fork",
    via: "release",
    release: { ref: release.ref, version: release.version, asset: release.asset, sums: release.sums, url: release.url },
    targets: results,
    cleanup_warnings: results.flatMap(item => item.cleanup_warnings || []),
    errors,
    localVersion: localVer,
    remoteVersion: release.version,
    localSha: shortSha((canGit(PLUGIN_ROOT) ? gitHead(PLUGIN_ROOT) : "") || readStamp()),
    remoteSha: "",
    hasUpdate: !ok,
    retryIncomplete: !ok && results.some(item => item.ok),
    hasBeta: false,
    pinned: Boolean(saved.pin),
    needRestart: applied,
    needsFullQuit: applied,
    restartAfter: false,
    reloadClient: false,
    versions: listing.versions,
    lanes,
    packageName: PACKAGE_NAME,
    error: ok ? undefined : errors.join(";"),
  });
}

/* ------------------------------------------------------------------ */
/*: Upstream legacy I don’t know. I’m not sure. */
/* ------------------------------------------------------------------ */

export function upstreamDirFor(ref) {
  const slug = String(ref || BETA_REF).trim().replace(/[^\w.@-]+/g, "-").replace(/^-+|-+$/g, "") || "legacy";
  return path.join(safeHome(), "dsh-purge-upstream", slug);
}

async function installUpstreamLane({ ref = BETA_REF, channel = "stable", reason = "manual" } = {}) {
  const targetRef = safeUpdateRef(ref) || BETA_REF;
  const targetDir = upstreamDirFor(targetRef);
  const staged = `${targetDir}.new-${randomBytes(4).toString("hex")}`;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "dsh-purge-upstream-"));
  let backup = null;
  let pkg = null;
  let verifiedSha = "";
  try {
    const { unpacked, sha } = await downloadPluginArchive(targetRef, { tmpDir: tmp });
    verifiedSha = sha;
    pkg = readJson(path.join(unpacked, "package.json")) || {};
    if (pkg?.name && pkg.name !== "dsh-purge") throw new Error(`Upstream package marking anomalies:${pkg.name}`);
    fs.mkdirSync(path.dirname(staged), { recursive: true });
    copyTree(unpacked, staged, { skip: new Set([".git", "node_modules"]) });
    //, swapDir, failed.
    backup = swapDir(staged, targetDir);
  } finally {
    await removeTreeNoFollow(tmp).catch(() => {});
    await removeTreeNoFollow(staged).catch(() => {});
  }

  const sha = verifiedSha;
  writeUpstreamState({ ref: targetRef, dir: targetDir, sha });
  const saved = writeChannelState({ channel: channel === "beta" ? "beta" : "stable", pin: "" });
  const version = String(pkg?.version || "");
  pushHistory({
    ref: targetRef,
    sha,
    version,
    channel: channel === "beta" ? "beta" : "stable",
    label: `${versionLabel(version, channel === "beta" ? "beta" : "stable", sha)} :: Upstream isolation catalogue`,
    kind: "upstream",
    source: "upstream",
    isolatedDir: targetDir,
    at: new Date().toISOString(),
  });

  return rememberUpdate({
    ...channelPublic(saved),
    ok: true,
    applied: true,
    source: "upstream",
    via: "archive",
    legacy: true,
    isolated: true,
    appliedToRunningInstall: false,
    upstreamRef: targetRef,
    upstreamVersion: version,
    target: targetDir,
    backupId: backup?.id || "",
    dependencySpec: `file:${targetDir}`,
    warning: UPSTREAM_WARNING,
    // error: error, .
    error: UPSTREAM_WARNING,
    note: `Upstream ${targetRef} Unpressed to an independent directory ${targetDir}, does not rewrite any profile dependency and does not cover the current community version.`
      + `If enabled, replace the dependency in the profile package.json with ”${PACKAGE}": "file:${targetDir}” Then re-installed.`,
    localVersion: localVersion(),
    remoteVersion: version || targetRef,
    localSha: shortSha((canGit(PLUGIN_ROOT) ? gitHead(PLUGIN_ROOT) : "") || readStamp()),
    remoteSha: shortSha(sha),
    hasUpdate: false,
    hasBeta: false,
    pinned: false,
    needRestart: false,
    needsFullQuit: false,
    restartAfter: false,
    reloadClient: false,
    packageName: PACKAGE_NAME,
  });
}

/* ------------------------------------------------------------------ */
/*: git / zip / dsh I don’t know. , I’m not sure. */
/* ------------------------------------------------------------------ */

function pinInstalledSpec(profileDir, ref, packageName = "dsh-purge") {
  if (!profileDir || packageName === PACKAGE) return false;
  const url = archiveTarballUrl(ref);
  const pkgPath = path.join(profileDir, "package.json");
  const pkg = readJson(pkgPath);
  if (!pkg) return false;
  let changed = false;
  for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
    if (pkg[key] && Object.hasOwn(pkg[key], packageName) && pkg[key][packageName] !== url) {
      pkg[key][packageName] = url;
      changed = true;
    }
  }
  if (changed) fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  return changed;
}

async function legacyApply(jobs, { ref, channel = "stable", force = true, reason = "manual", includeRunning = false } = {}) {
  const target = safeUpdateRef(ref);
  if (!target) throw new Error("unknown version");
  const zipDirs = [];
  const specProfiles = [];
  const vias = new Set();
  const skipped = [];
  const installedShas = new Set();
  let zipSha = "";
  for (const job of jobs) {
    if (!job || !job.dir) continue;
    //: I don’t know. I’m not sure. Overwrite.
    if (job.running && !includeRunning) {
      skipped.push(`${job.profile || "running"}:${job.dir}`);
      continue;
    }
    if (job.package === PACKAGE) {
      skipped.push(job.profile || job.dir);
      continue;
    }
    if (job.kind === "git") {
      // git Overwrite; reset failed, zip Overwrite.
      const backup = dirBackup(job.dir, { home: safeHome(), reason, label: target });
      try {
        gitResetTo(job.dir, target, { force });
        installedShas.add(gitHead(job.dir));
        vias.add("git");
        continue;
      } catch (e) {
        if (!force && /未提交改动/.test(message(e))) throw e;
        if (backup) {
          try {
            dirRestore(backup, job.dir);
          } catch {
            // failed zip Overwrite, zip.
          }
        }
        zipDirs.push(job.dir);
        continue;
      }
    }
    if (job.kind === "dsh") {
      zipDirs.push(job.dir);
      if (job.profileDir) specProfiles.push(job.profileDir);
      continue;
    }
    zipDirs.push(job.dir);
  }
  if (zipDirs.length) {
    const verified = await overlayFromZip(zipDirs, target, { home: safeHome(), reason });
    zipSha = verified.sha;
    if (zipSha) installedShas.add(zipSha);
    vias.add("zip");
  }
  for (const dir of specProfiles) pinInstalledSpec(dir, zipSha);
  const via = vias.size > 1 ? "mixed" : [...vias][0] || detectVia();
  const sha = installedShas.size === 1 ? [...installedShas][0] : "";
  if (sha) writeStamp(sha);
  pushHistory({
    ref: target,
    sha: sha || "",
    version: "",
    channel,
    label: `${target}(upstream coverage)`,
    kind: "overlay",
    source: "upstream",
    at: new Date().toISOString(),
  });
  return rememberUpdate({
    ...channelPublic(safeChannelState()),
    ok: true,
    applied: true,
    source: "upstream",
    via,
    legacy: true,
    warning: UPSTREAM_WARNING,
    skippedCommunity: skipped,
    localVersion: localVersion(),
    remoteVersion: target,
    needRestart: true,
    needsFullQuit: true,
    restartAfter: false,
    reloadClient: false,
    hasUpdate: false,
    hasBeta: false,
    packageName: PACKAGE_NAME,
  });
}

/* ------------------------------------------------------------------ */
/* applyUpdate                                                         */
/* ------------------------------------------------------------------ */

let applyUpdateInflight = null;

export async function applyUpdate(jobs, options = {}) {
  // Only one applyUpdate may run at a time. A second call before the first finishes shares the same Promise,
  // Overwrite, writeStamp.
  if (applyUpdateInflight) return applyUpdateInflight;
  applyUpdateInflight = (async () => {
    try {
      return await applyUpdateImpl(jobs, options);
    } finally {
      applyUpdateInflight = null;
    }
  })();
  return applyUpdateInflight;
}

function isUpstreamRef(ref, channel) {
  const value = String(ref || "").trim();
  if (!value) return channel === "beta";
  if (value === BETA_REF) return true;
  if (value === STABLE_REF || value === "main") return channel === "beta";
  if (FORK_RELEASE_RE.test(value)) return false;
  return true;
}

async function applyUpdateImpl(jobs, options) {
  if (EN_FORK) {
    throw new Error("This is the English build of dsh-purge. Upstream updates stay disabled - reinstall the English package to upgrade.");
  }
  if (jobs && !Array.isArray(jobs)) {
    options = jobs;
    jobs = undefined;
  }
  const opts = options && typeof options === "object" ? options : {};
  const state = safeChannelState();
  const channel = normalizeChannel(opts.channel || state.channel);
  const requested = opts.ref ? safeUpdateRef(opts.ref) : "";
  if (opts.ref && !requested) throw new Error("unknown version");

  if (Array.isArray(jobs)) {
    return legacyApply(jobs, { ...opts, ref: requested || currentChannelRef(state), channel });
  }
  if (opts.source === "upstream" || (!opts.source && isUpstreamRef(requested, channel))) {
    return installUpstreamLane({ ref: requested || BETA_REF, channel, reason: opts.reason });
  }
  return installForkRelease({ ref: requested, channel, pin: opts.pin, reason: opts.reason });
}

/* ------------------------------------------------------------------ */
/* / */
/* ------------------------------------------------------------------ */

export async function switchChannel(channel, { apply = true } = {}) {
  if (EN_FORK) {
    throw new Error("This is the English build of dsh-purge. Upstream updates stay disabled - reinstall the English package to upgrade.");
  }
  const next = normalizeChannel(channel);
  if (!apply) {
    writeChannelState({ channel: next, pin: "" });
    return checkUpdate();
  }
  if (next === "stable") {
    const current = safeChannelState();
    if (current.channel === "stable" && !current.pin) {
      const check = await checkUpdate();
      if (check.ok && !check.hasUpdate) return { ...check, applied: false, skipped: "latest" };
      if (!check.ok) return check;
    }
    return applyUpdate(undefined, { ref: "", channel: "stable", pin: false, reason: "channel" });
  }
  // beta = Upstream legacy: , .
  return applyUpdate(undefined, { ref: BETA_REF, channel: "beta", pin: false, reason: "channel" });
}

export async function switchVersion(ref) {
  if (EN_FORK) {
    throw new Error("This is the English build of dsh-purge. Upstream updates stay disabled - reinstall the English package to upgrade.");
  }
  const raw = String(ref || "").trim();
  if (withdrawnVersion({ ref: raw, version: raw })) throw new Error("that version has been withdrawn");
  const target = safeUpdateRef(raw);
  if (!target) throw new Error("choose a version to roll back to");
  if (target.startsWith("local-")) throw new Error("There are no toggle distribution packages in this machine’s development version");
  const state = safeChannelState();
  const fork = await listForkReleases();
  const hit = fork.rows.find((item) => item.ref === target || item.id === target || item.version === target);
  if (hit) {
    const pin = hit.latest ? "" : hit.ref;
    return applyUpdate(undefined, { ref: hit.ref, channel: "stable", pin, reason: "switch", source: "fork" });
  }
  if (fork.error && FORK_RELEASE_RE.test(target)) {
    throw new Error(`Could not close temporary folder: %s${fork.error}`);
  }
  return applyUpdate(undefined, { ref: target, channel: state.channel, reason: "switch", source: "upstream" });
}

/* ------------------------------------------------------------------ */
/* */
/* ------------------------------------------------------------------ */

export async function autoUpdateIfNeeded() {
  if (EN_FORK) {
    return rememberUpdate({
      ok: true,
      auto: true,
      skipped: "english-fork",
      hasUpdate: false,
      hasBeta: false,
      packageName: PACKAGE_NAME,
      ...channelPublic(),
    });
  }
  try {
    const state = safeChannelState();
    if (state.channel === "beta") {
      return rememberUpdate({
        ok: true,
        auto: true,
        skipped: "upstream-lane",
        hasUpdate: false,
        warning: UPSTREAM_WARNING,
        ...channelPublic(state),
      });
    }
    const check = await checkUpdate();
    if (!check.ok) return rememberUpdate({ ...check, auto: true, skipped: "offline" });
    if (!check.hasUpdate) return rememberUpdate({ ...check, auto: true, skipped: "latest" });

    const lane = (check.lanes && check.lanes.stable) || {};
    const targetRef = lane.latestRef || "";
    const guard = readAutoUpdateGuard();
    if (guard && guardIsFresh(guard)) {
      const sameTarget = (targetRef && guard.ref === targetRef)
        || (guard.version && String(guard.version) === String(lane.version || ""));
      if (sameTarget && !check.retryIncomplete) return rememberUpdate({ ...check, auto: true, skipped: "guard", hasUpdate: true });
    }
    const applied = await applyUpdate(undefined, { ref: "", channel: "stable", reason: "auto" });
    return rememberUpdate({ ...applied, auto: true });
  } catch (e) {
    return rememberUpdate({
      ok: false,
      auto: true,
      skipped: "error",
      hasUpdate: false,
      error: message(e),
      ...channelPublic(),
    });
  }
}

/* ------------------------------------------------------------------ */
/* / */
/* ------------------------------------------------------------------ */

export function planReport() {
  const state = safeChannelState();
  return {
    ok: true,
    pluginRoot: PLUGIN_ROOT,
    packageName: PACKAGE_NAME,
    repository: REPOSITORY,
    localVersion: localVersion(),
    git: {
      checkout: isGitCheckout(PLUGIN_ROOT),
      head: shortSha(gitHead(PLUGIN_ROOT)),
      dirty: canGit(PLUGIN_ROOT) ? gitTrackedDirty(PLUGIN_ROOT) : false,
    },
    sites: detectInstallSites(),
    plan: planUpdates(),
    skippedSites: planUpdates().skipped || [],
    upstream: {
      repo: UPSTREAM_REPO,
      root: path.join(safeHome(), "dsh-purge-upstream"),
      installed: readUpstreamState(),
      warning: UPSTREAM_WARNING,
    },
    channels: Object.values(CHANNELS),
    upstreamWarning: UPSTREAM_WARNING,
    ...channelPublic(state),
  };
}

export async function handleUpdateOp(body = {}) {
  const op = String(body.op || (body.auto ? "auto" : "apply")).toLowerCase();
  try {
    if (op === "check" || op === "status" || op === "versions") return await checkUpdate();
    if (op === "channel") return await switchChannel(body.channel, { apply: body.apply !== false });
    if (op === "switch" || op === "rollback") return await switchVersion(body.ref || body.version || body.id);
    if (op === "auto") return await autoUpdateIfNeeded();
    if (op === "plan" || op === "sites" || op === "inspect") return planReport();
    if (op === "upstream") {
      return await applyUpdate(undefined, {
        ref: body.ref || BETA_REF,
        channel: safeChannelState().channel,
        source: "upstream",
        reason: "explicit",
      });
    }
    const channel = normalizeChannel(body.channel || safeChannelState().channel);
    // doUpdate op: "apply", ref: "master"; "".
    const requested = String(body.ref || "").trim();
    const ref = channel === "stable" && (!requested || requested === STABLE_REF || requested === "main") ? "" : requested;
    return await applyUpdate(undefined, { ref, channel, reason: "manual" });
  } catch (e) {
    return { ok: false, applied: false, hasUpdate: false, error: message(e), ...channelPublic() };
  }
}

/* ------------------------------------------------------------------ */
/* I don’t know. API, /betaI’m not sure. */
/* ------------------------------------------------------------------ */

export {
  STABLE_REF,
  BETA_REF,
  MAX_UPDATE_BYTES,
  NET_TIMEOUT_MS,
  LIST_BUDGET_MS,
  UPSTREAM_REPO,
  archiveZipUrl,
  archiveTarballUrl,
  rewriteDownloadUrl,
  requestBuffer,
  remoteHeadSha,
  remotePackageVersion,
  channelStatePath,
  historyPath,
  stampPath,
  autoUpdateGuardPath,
  upstreamStatePath,
  isBetaName,
  withdrawnVersion,
  splitVersion,
  versionIsNewer,
  latestStableVersion,
  sameRev,
  normalizeChannel,
  readChannelState,
  writeChannelState,
  readHistory,
  pushHistory,
  readStamp,
  writeStamp,
  readAutoUpdateGuard,
  markAutoUpdateGuard,
  readUpstreamState,
  writeUpstreamState,
  COPY_NAMES,
  realPath,
  isLinkSpec,
  resolveLinkDir,
  isGitCheckout,
  canGit,
  gitHead,
  gitTrackedDirty,
  gitResetTo,
  dirBackup,
  dirRestore,
  downloadPluginArchive,
  overlayFromZip,
  pinInstalledSpec,
  PURGE_PACKAGES,
};
