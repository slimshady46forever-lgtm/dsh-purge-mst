import { assertNoLinkedDescendants, assertWithinRoots } from "./path-boundary.js";
import { removeTreeNoFollowSync } from "./remove-tree.js";
import nodeFs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { signedSidecars } from "./signed-sidecars.mjs";
import { createHash, randomUUID } from "node:crypto";

let cachedDiskFs;

/**
 * The real-disk fs.
 * The fs that ships with Electron maps `resources/app` into the still-present `app.asar`,
 * Creating files inside it gives ENOENT. Unpacking a directory, and patching while the archive is still there, go through here.
 * A non-Electron environment has no original-fs, so it falls back to node:fs.
 */
export function diskFs() {
  if (cachedDiskFs) return cachedDiskFs;
  // `--no-deprecation` ( NODE_OPTIONS=--no-deprecation),
  // Node ({ value: true, writable: false }); 
  // ESM TypeError: Cannot assign to read only property. 
  // "", Node (Node 22). 
  try {
    process.noDeprecation = true;
  } catch {
    /*: */
  }
  try {
    cachedDiskFs = createRequire(import.meta.url)("original-fs");
  } catch {
    cachedDiskFs = nodeFs;
  }
  return cachedDiskFs;
}

/**
 * asar decision cache (startup performance fix / F14 + F17).
 *
 * `asarShadowsPath()` each call walks up to 12 levels, with 1~2 original-fs syscalls per level,
 * So **every** call through hostFs becomes about 25 syscalls. Measured:
 *   - the findAiBaseWeb fallback directory scan over 60,000 directories: bare node:fs 6.2 s → 94 s through this layer;
 *   - after the fallback scan was fixed, in the remaining module-load phase this probe alone still took 24% of host startup CPU
 *     (4117 ms / 17226 ms).
 *
 * The cache has two levels:
 *   1) persistent level: a 5 s lifetime. Any single **write operation** through hostFs clears it at once; the plugin functions that move app.asar themselves
 *      those functions (renameAsarAside / extractAsarToSide / commitExtractedDir / ...) also clear it explicitly.
 *      an out-of-process official updater swapping app.asar is covered by the 5 s lifetime, and an official update restarts the host anyway.
 *   2) scope level: a strong cache explicitly opened and closed by withFsProbeCache(). The scope must not change the filesystem,
 *      for one-off bursts such as a directory recursion with a hundred thousand calls.
 */

const PROBE_TTL_MS = 5000;
const PROBE_MAX_ENTRIES = 400000;

let probePersist = null;
let probePersistEpoch = 0;
let probeScope = null;

/** Drop the whole asar decision cache. Must be called after any operation that may touch app.asar. */
export function invalidateAsarProbes() {
  probePersist = new Map();
  probePersistEpoch = Date.now();
}

function activeProbes() {
  if (probeScope) return probeScope;
  const now = Date.now();
  if (!probePersist || now - probePersistEpoch >= PROBE_TTL_MS) invalidateAsarProbes();
  return probePersist;
}

/** Enables the strong cache inside the given synchronous function (the scope must not change the filesystem). Reentrant. */
export function withFsProbeCache(fn) {
  if (probeScope) return fn();
  probeScope = new Map();
  try {
    return fn();
  } finally {
    probeScope = null;
  }
}

function probeKey(kind, p) {
  return kind + String(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function probeAsarFileIn(dir) {
  try {
    const asar = path.join(dir, "app.asar");
    return diskFs().existsSync(asar) && diskFs().statSync(asar).isFile();
  } catch {
    return false;
  }
}

function asarFileIn(dir) {
  if (!dir) return false;
  const cache = activeProbes();
  const k = probeKey("f:", dir);
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  const v = probeAsarFileIn(dir);
  if (cache.size < PROBE_MAX_ENTRIES) cache.set(k, v);
  return v;
}

function computeAsarShadows(raw) {
  let dir = path.normalize(raw);
  for (let i = 0; i < 12; i += 1) {
    const base = path.basename(dir).toLowerCase();
    if ((base === "app" || base.endsWith(".asar")) && asarFileIn(path.dirname(dir))) return true;
    if (asarFileIn(dir)) return true;
    const parent = path.dirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return false;
}

/** This path would be mapped by Electron into the adjacent app.asar. False once it is unpacked and the archive has been moved away. */
export function asarShadowsPath(targetPath) {
  const raw = String(targetPath || "").trim();
  if (!raw) return false;
  const cache = activeProbes();
  const k = probeKey("s:", raw);
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  const v = computeAsarShadows(raw);
  if (cache.size < PROBE_MAX_ENTRIES) cache.set(k, v);
  return v;
}

/**
 * Which fs the host files use.
 * When there is no app.asar (Web, third-party desktop, or an official package already unpacked with the archive moved away), keep using node:fs.
 * When the archive is still there and Electron maps resources/app into it, switch to the real disk.
 */
export function fsFor(targetPath) {
  return asarShadowsPath(targetPath) ? diskFs() : nodeFs;
}

function fsForPair(left, right) {
  return asarShadowsPath(left) || asarShadowsPath(right) ? diskFs() : nodeFs;
}

// These methods change the filesystem and may add or remove app.asar, so the probe cache must be invalidated before calling them.
// openSync is deliberately excluded: it is usually a read-only open and including it would flush the cache.
const HOST_WRITE = new Set([
  "writeFileSync", "mkdirSync", "chmodSync", "unlinkSync", "rmdirSync", "rmSync",
  "renameSync", "appendFileSync", "symlinkSync", "copyFileSync",
]);

function route(method, pair) {
  const isWrite = HOST_WRITE.has(method);
  return (first, ...rest) => {
    if (isWrite) invalidateAsarProbes();
    const f = pair ? fsForPair(first, rest[0]) : fsFor(first);
    return f[method](first, ...rest);
  };
}

const HOST_SYNC = [
  "existsSync", "statSync", "lstatSync", "readFileSync", "writeFileSync",
  "readdirSync", "mkdirSync", "realpathSync", "chmodSync", "unlinkSync",
  "rmSync", "rmdirSync", "renameSync", "appendFileSync", "openSync", "symlinkSync",
];

/** Picks node:fs or the real disk per path automatically. Patching, probing and status all go through this one. */
export const hostFs = {
  // Descriptors opened through original-fs still need a real close. Missing
  // closeSync leaked backup placeholders and made Windows atomic rename EPERM.
  closeSync: (fd) => diskFs().closeSync(fd),
  fsyncSync: (fd) => diskFs().fsyncSync(fd),
  copyFileSync: route("copyFileSync", true),
  promises: {
    readFile: (p, ...args) => fsFor(p).promises.readFile(p, ...args),
    writeFile: (p, ...args) => { invalidateAsarProbes(); return fsFor(p).promises.writeFile(p, ...args); },
    mkdir: (p, ...args) => { invalidateAsarProbes(); return fsFor(p).promises.mkdir(p, ...args); },
    unlink: (p, ...args) => { invalidateAsarProbes(); return fsFor(p).promises.unlink(p, ...args); },
    rm: (p, ...args) => { invalidateAsarProbes(); return fsFor(p).promises.rm(p, ...args); },
    copyFile: (src, dest, ...args) => { invalidateAsarProbes(); return fsForPair(src, dest).promises.copyFile(src, dest, ...args); },
    link: (src, dest) => { invalidateAsarProbes(); return fsForPair(src, dest).promises.link(src, dest); },
    rename: (src, dest, ...args) => { invalidateAsarProbes(); return fsForPair(src, dest).promises.rename(src, dest, ...args); },
  },
};
for (const method of HOST_SYNC) hostFs[method] = route(method, false);

/** Electron disguises app.asar as a directory. Reading the archive must go through original-fs, otherwise isFile is false and it cannot be unpacked. */
function archiveFs() {
  return diskFs();
}

function renameBusy(error) {
  const code = error && error.code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

export function renameAsarAside(asarPath) {
  // This step directly changes whether app.asar exists, so the asar decision cache must be invalidated at once.
  invalidateAsarProbes();
  const afs = archiveFs();
  if (!asarPath || !afs.existsSync(asarPath)) return { renamed: false };
  const bak = `${asarPath}.bak`;
  try {
    if (afs.existsSync(bak)) afs.rmSync(bak, { force: true });
    afs.renameSync(asarPath, bak);
    return { renamed: true, bak };
  } catch (error) {
    if (renameBusy(error)) return { renamed: false, busy: true, bak };
    throw error;
  }
}

export function asarArchiveIsFile(p) {
  try {
    const afs = archiveFs();
    return Boolean(p) && afs.existsSync(p) && afs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Recognizes whether it is the same archive by size and modification time. */
export function asarFileIdentity(asarPath) {
  try {
    const st = archiveFs().statSync(asarPath);
    if (!st.isFile()) return null;
    return { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  } catch {
    return null;
  }
}

export function sameAsarIdentity(left, right) {
  return Boolean(
    left && right
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs,
  );
}

/**
 * A usable directory paired with the same archive: no unpacking.
 * Directory missing, or the recorded archive size/time changed: unpack once.
 * An upgrade marker meeting a different archive unpacks once as well. Directory still present, never recorded, and not an upgrade: accept this archive first, no unpack.
 */
export function shouldExtractAsar({ usable, identity, recorded, upgrade }) {
  if (!identity) return false;
  if (!usable) return true;
  const same = sameAsarIdentity(identity, recorded);
  if (upgrade && !same) return true;
  if (recorded && !same) return true;
  return false;
}

function readHeader(fd, afs, verifySidecars = false) {
  const pre = Buffer.alloc(16);
  if (afs.readSync(fd, pre, 0, 16, 0) !== 16) throw new Error("asar header truncated");
  if (pre.readUInt32LE(0) !== 4) throw new Error("not an asar archive");
  const headerSize = pre.readUInt32LE(4);
  const jsonSize = pre.readUInt32LE(12);
  if (headerSize < 8 + jsonSize || !jsonSize || jsonSize > 256 * 1024 * 1024 || 8 + headerSize > afs.fstatSync(fd).size) throw new Error("asar header size invalid");
  const jsonBuf = Buffer.alloc(jsonSize);
  if (afs.readSync(fd, jsonBuf, 0, jsonSize, 16) !== jsonSize) throw new Error("asar header short");
  return {
    header: JSON.parse(jsonBuf.toString("utf8")),
    signedFiles: verifySidecars ? signedSidecars.get(createHash("sha256").update(jsonBuf).digest("hex")) : undefined,
    dataOffset: 8 + headerSize,
  };
}

function safeArchiveName(name) {
  // Reject both platform syntaxes so an archive cannot become unsafe after transfer.
  if (!name || name === "." || name === ".." || /[\\/\x00-\x1f:]/.test(name)
    || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error(`Invalid asar entry name: ${JSON.stringify(name)}`);
  }
}
function walk(node, prefix, out, unpacked = false) {
  const files = node && node.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error(`Invalid asar directory: ${prefix}`);
  for (const [name, raw] of Object.entries(files)) {
    safeArchiveName(name);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Invalid asar entry: ${name}`);
    const info = {...raw, unpacked: unpacked || raw.unpacked === true};
    const rel = prefix ? `${prefix}/${name}` : name;
    if (info.files) {
      if (info.link !== undefined) throw new Error(`Ambiguous asar entry: ${rel}`);
      out.push({rel, info, directory: true});
      walk(info, rel, out, info.unpacked);
    } else out.push({rel, info});
  }
}
function archiveLinkPath(link) {
  if (typeof link !== "string" || !link) throw new Error("Invalid asar link");
  // ASAR link targets are relative to the archive root (not the link's parent).
  const parts = link.replace(/\\/g, "/").split("/");
  for (const part of parts) safeArchiveName(part);
  return parts.join(path.sep);
}

function copyRange(afs, fd, offset, size, outPath, mode = 0o644) {
  const outFs = diskFs();
  const out = outFs.openSync(outPath, "wx", mode);
  try {
    const buf = Buffer.alloc(Math.min(1024 * 1024, Math.max(size, 1)));
    let left = size;
    let pos = offset;
    while (left > 0) {
      const n = afs.readSync(fd, buf, 0, Math.min(buf.length, left), pos);
      if (n <= 0) throw new Error(`asar short read at ${outPath}`);
      let written = 0;
      while (written < n) {
        const bytes = outFs.writeSync(out, buf, written, n - written);
        if (!bytes) throw new Error(`asar short write at ${outPath}`);
        written += bytes;
      }
      pos += n;
      left -= n;
    }
  } finally {
    outFs.closeSync(out);
  }
}

// Match the sidecar's directory entries to parents of declared unpacked files
// as well as directories that are themselves declared unpacked.
function unpackedOverlayPaths(asarPath) {
  const afs = archiveFs();
  const fd = afs.openSync(asarPath, "r");
  try {
    const { header } = readHeader(fd, afs);
    const entries = [];
    walk(header, "", entries);
    const files = new Set();
    const directories = new Set();
    for (const { rel, info, directory } of entries) {
      if (!info.unpacked) continue;
      const parts = rel.split("/");
      for (let i = 1; i < parts.length; i += 1) directories.add(parts.slice(0, i).join("/"));
      if (directory) directories.add(rel);
      else if (typeof info.link !== "string") files.add(rel);
    }
    return { files, directories };
  } finally {
    afs.closeSync(fd);
  }
}

/** Native files marked unpacked are not in the archive body. They must be copied into resources/app before starting from the unpacked directory. */
export function overlayAsarUnpacked(asarPath, destDir) {
  const outFs = diskFs();
  const unpacked = `${asarPath}.unpacked`;
  if (!destDir) throw new Error("Missing extraction destination");
  try { outFs.lstatSync(unpacked); }
  catch (error) { if (error.code === "ENOENT") return { copied: 0, missing: true }; throw error; }
  assertNoLinkedDescendants(unpacked, unpacked, outFs);
  assertNoLinkedDescendants(destDir, destDir, outFs);
  // Preflight the complete copy plan. An undeclared or linked sidecar entry
  // must not leave a partly populated destination behind.
  const allowed = unpackedOverlayPaths(asarPath);
  const plan = [];
  const inspect = (dir) => {
    for (const ent of outFs.readdirSync(dir, { withFileTypes: true })) {
      const from = path.join(dir, ent.name);
      const rel = path.relative(unpacked, from).split(path.sep).join("/");
      assertNoLinkedDescendants(unpacked, from, outFs);
      if (ent.isDirectory()) {
        if (!allowed.directories.has(rel)) throw new Error(`unexpected unpacked entry: ${rel}`);
        plan.push({ from, rel, directory: true });
        inspect(from);
      } else if (ent.isFile()) {
        if (!allowed.files.has(rel)) throw new Error(`unexpected unpacked entry: ${rel}`);
        plan.push({ from, rel, directory: false });
      } else {
        throw new Error(`unexpected unpacked entry: ${rel}`);
      }
    }
  };
  inspect(unpacked);
  for (const entry of plan) {
    entry.to = path.join(destDir, ...entry.rel.split("/"));
    assertNoLinkedDescendants(destDir, entry.to, outFs);
  }
  let copied = 0;
  for (const { from, to, directory } of plan) {
    assertNoLinkedDescendants(unpacked, from, outFs);
    assertNoLinkedDescendants(destDir, to, outFs);
    if (directory) {
      outFs.mkdirSync(to, { recursive: true });
      continue;
    }
    if (outFs.existsSync(to)) continue;
    outFs.mkdirSync(path.dirname(to), { recursive: true });
    outFs.copyFileSync(from, to);
    copied += 1;
  }
  return { copied };
}

function fileDigestHex(disk, file, buffer) {
  const fd = disk.openSync(file, "r");
  try {
    const hash = createHash("sha256");
    let bytes;
    while ((bytes = disk.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytes));
    }
    return hash.digest("hex");
  } finally {
    disk.closeSync(fd);
  }
}

function verifyFileDigest(disk, file, digest, buffer, rel) {
  if (fileDigestHex(disk, file, buffer) !== digest) throw new Error(`SHA256 mismatch: ${rel}`);
}

function declaredIntegrity(integrity, rel, kind) {
  if (!integrity) return "";
  if (integrity.algorithm !== "SHA256" || typeof integrity.hash !== "string"
    || !/^[0-9a-f]{64}$/i.test(integrity.hash)) {
    throw new Error(kind === "unpacked" ? `invalid unpacked integrity: ${rel}` : `invalid packed integrity: ${rel}`);
  }
  return integrity.hash.toLowerCase();
}

// The manifest is an allow-list, not only a checklist: extraction must not
// retain files, links or empty directories that it never declared.
function assertOnlyStagedEntries(disk, stage, entries) {
  const expected = new Set(entries.map(({ rel }) => rel));
  const inspect = (dir, prefix) => {
    for (const ent of disk.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (!expected.has(rel)) throw new Error(`unexpected staged entry: ${rel}`);
      if (ent.isDirectory()) inspect(path.join(dir, ent.name), rel);
    }
  };
  inspect(stage, "");
}

// Some official Electron builds leave stale size/integrity metadata in the
// archive header for unpacked native files. Accept that stale header only when
// the staged file is a regular file byte-identical to the official sidecar.
function matchesUnpackedSource(disk, asarPath, rel, stagedDigest, size, buffer) {
  const source = path.join(`${asarPath}.unpacked`, ...rel.split("/"));
  let sourceStat;
  try { sourceStat = disk.lstatSync(source); } catch { return false; }
  if (!sourceStat.isFile() || sourceStat.size !== size) return false;
  return fileDigestHex(disk, source, buffer) === stagedDigest;
}

/** Check the complete manifest after copying external unpacked entries and before renaming any live directory. */
export function verifyStagedAsar(asarPath, stage) {
  const afs = archiveFs();
  const disk = diskFs();
  const fd = afs.openSync(asarPath, "r");
  try {
    const { header, signedFiles } = readHeader(fd, afs, true);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const entries = [];
    walk(header, "", entries);
    if (!disk.lstatSync(stage).isDirectory()) throw new Error("Invalid staging directory");
    assertOnlyStagedEntries(disk, stage, entries);
    // walk emits each parent first. A symlink in place of a directory fails before its children are visited.
    for (const { rel, directory, info } of entries) {
      const file = path.join(stage, rel);
      const stat = disk.lstatSync(file);
      if (directory && stat.isDirectory()) continue;
      if (typeof info.link === "string" && stat.isSymbolicLink()
        && path.resolve(path.dirname(file), disk.readlinkSync(file)) === path.resolve(stage, archiveLinkPath(info.link))) continue;
      if (!directory && info.link === undefined && stat.isFile()) {
        const signedDigest = info.unpacked && signedFiles?.get(rel);
        if (signedDigest) {
          verifyFileDigest(disk, file, signedDigest, buffer, rel);
          continue;
        }
        if (!info.unpacked) {
          const packedDigest = declaredIntegrity(info.integrity, rel, "packed");
          if (stat.size === info.size) {
            if (packedDigest) verifyFileDigest(disk, file, packedDigest, buffer, rel);
            continue;
          }
        } else {
          const headerDigest = declaredIntegrity(info.integrity, rel, "unpacked");
          // Preserve the original size-only rule for unpacked entries that do not declare integrity.
          if (!headerDigest && stat.size === info.size) continue;
          const stagedDigest = fileDigestHex(disk, file, buffer);
          if (headerDigest && stat.size === info.size && stagedDigest === headerDigest) continue;
          if (matchesUnpackedSource(disk, asarPath, rel, stagedDigest, stat.size, buffer)) continue;
          if (headerDigest && stat.size === info.size) throw new Error(`SHA256 mismatch: ${rel}`);
        }
      }
      throw new Error(`unexpected entry type, size or link target: ${rel}`);
    }
  } catch (error) {
    throw new Error(`Unpacking incomplete. Unpacking:${error.message}`, { cause: error });
  } finally {
    afs.closeSync(fd);
  }
}

function discardDir(dir) {
  if (!dir) return;
  try { removeTreeNoFollowSync(dir, { fs: diskFs() }); } catch { /* */ }
}

/** Unpacks into a directory next to the target. On failure the half-built directory is removed and the one in use is left untouched. */
export function extractAsarToSide(asarPath, destDir) {
  const disk = diskFs();
  const usual = `${destDir}.dshpurge-next`;
  // A failed commit may have left the only complete staged copy here, even
  // when the recovery record could not be written.
  // Never take paths from the marker as filesystem instructions.
  disk.mkdirSync(path.dirname(usual), { recursive: true });
  let next;
  if (disk.existsSync(`${destDir}.dshpurge-recover.json`)) {
    next = disk.mkdtempSync(usual + "-");
  } else {
    try {
      disk.mkdirSync(usual);
      next = usual;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      next = disk.mkdtempSync(usual + "-");
    }
  }
  try {
    const count = extractAsar(asarPath, next);
    return { next, count };
  } catch (error) {
    discardDir(next);
    throw error;
  }
}

function restoreFromPrev(fs, destDir, prev) {
  if (!prev || fs.existsSync(destDir)) return false;
  try {
    fs.renameSync(prev, destDir);
    return true;
  } catch {
    return false;
  }
}

/** Only after unpacking finishes is the old directory moved away and the new one swapped in. If the swap fails the old directory goes back; if that also fails, recover.json is written and nextDir is kept for the next retry. */
export function commitExtractedDir(destDir, nextDir) {
  const fs = diskFs();
  if (!nextDir || !fs.existsSync(nextDir)) throw new Error("unpacked directory does not exist");
  const recover = `${destDir}.dshpurge-recover.json`;
  let prev = "";
  let oldMoved = false;
  let operation = "activate-stage";
  try {
    if (fs.existsSync(destDir)) {
      prev = `${destDir}.dshpurge-prev`;
      if (fs.existsSync(prev)) prev += `-${randomUUID()}`;
      operation = "preserve-current";
      fs.renameSync(destDir, prev);
      oldMoved = true;
      operation = "activate-stage";
    }
    fs.renameSync(nextDir, destDir);
  } catch (cause) {
    const prevRestored = oldMoved && restoreFromPrev(fs, destDir, prev);
    const record = {
      when: new Date().toISOString(), destDir, nextDir, prev: oldMoved ? prev : "", prevRestored,
      operation,
      code: cause.code, syscall: cause.syscall, source: cause.path, destination: cause.dest,
      error: cause.message,
    };
    const temporary = recover + "." + randomUUID();
    let recordError;
    try {
      fs.writeFileSync(temporary, JSON.stringify(record, null, 2), { flag: "wx" });
      fs.renameSync(temporary, recover);
    } catch (error) {
      recordError = error;
      try { fs.unlinkSync(temporary); } catch { /* temporary file may not exist */ }
    }
    const details = recordError ? `recovery record unavailable: ${recordError.message}` : `recover=${recover}`;
    const hint = ["EPERM", "EACCES", "EBUSY"].includes(cause.code)
      ? "I don’t know. Check if the error-reporting path is occupied and if the current account has the permission to rename its directory; try again after release."
      : "";
    const err = new Error(`commitExtractedDir failed; nextDir kept at ${nextDir}; ${details}; ${cause.message}${hint}`, { cause });
    err.code = cause.code;
    err.keepStage = true;
    if (!recordError) err.recover = recover;
    throw err;
  }
  // A successful rename commits the new directory. Failure to remove an old
  // status file must not send the caller down the rollback path.
  try { fs.unlinkSync(recover); } catch (error) {
    if (error.code !== "ENOENT") process.emitWarning(`The repackaging has been completed and old recovery records have not been cleared:${error.message}`);
  }
  return { prev };
}

/** The old directory the upgrade script moved away beforehand. Used to put it back when patching did not finish. */
export function newestPreservedDir(destDir) {
  const fs = diskFs();
  const parent = path.dirname(destDir);
  const prefix = `${path.basename(destDir)}.dshpurge-prev`;
  let names = [];
  try { names = fs.readdirSync(parent); } catch { return ""; }
  let best = "";
  let bestTime = -1;
  for (const name of names) {
    if (name !== prefix && !name.startsWith(`${prefix}-`)) continue;
    const full = path.join(parent, name);
    let time = 0;
    try { time = fs.statSync(full).mtimeMs; } catch { continue; }
    if (time >= bestTime) {
      best = full;
      bestTime = time;
    }
  }
  return best;
}

/** Puts the just-moved old directory back when patching did not finish. */
export function restoreExtractedDir(destDir, prev) {
  const fs = diskFs();
  if (!prev || !fs.existsSync(prev)) return false;
  let failed = "";
  if (fs.existsSync(destDir)) {
    failed = `${destDir}.dshpurge-failed-${Date.now()}`;
    fs.renameSync(destDir, failed);
  }
  try {
    fs.renameSync(prev, destDir);
  } catch (error) {
    if (failed && !fs.existsSync(destDir)) {
      try { fs.renameSync(failed, destDir); } catch { /* the old directory is still in prev */ }
    }
    throw error;
  }
  if (failed) {
    try { removeTreeNoFollowSync(failed, { fs }); } catch { /* */ }
  }
  return true;
}

export function extractAsar(asarPath, destDir) {
  const afs = archiveFs();
  const fd = afs.openSync(asarPath, "r");
  let count = 0;
  try {
    const { header, dataOffset } = readHeader(fd, afs);
    const entries = [];
    walk(header, "", entries);
    const outFs = diskFs();
    const archiveSize = afs.fstatSync(fd).size;
    // Validate the entire plan before creating any output. No partial-success skip.
    for (const entry of entries) {
      entry.outPath = assertNoLinkedDescendants(destDir, path.resolve(destDir, ...entry.rel.split("/")), outFs);
      const info = entry.info;
      if (typeof info.link === "string") {
        entry.linkPath = assertNoLinkedDescendants(destDir, path.resolve(destDir, archiveLinkPath(info.link)), outFs);
      } else if (!entry.directory && !info.unpacked) {
        const size = info.size;
        const offset = Number(info.offset);
        if (!Number.isSafeInteger(size) || size < 0 || !/^\d+$/.test(String(info.offset))
          || !Number.isSafeInteger(offset) || offset < 0 || offset + size > archiveSize - dataOffset) {
          throw new Error(`Invalid asar data range: ${entry.rel}`);
        }
      }
    }
    outFs.mkdirSync(destDir, { recursive: true });
    for (const entry of entries) {
      const {info, outPath} = entry;
      assertNoLinkedDescendants(destDir, outPath, outFs);
      if (info.unpacked || entry.linkPath) continue;
      if (entry.directory) { outFs.mkdirSync(outPath, {recursive: true}); continue; }
      outFs.mkdirSync(path.dirname(outPath), { recursive: true });
      assertNoLinkedDescendants(destDir, outPath, outFs);
      copyRange(afs, fd, dataOffset + Number(info.offset), info.size, outPath, info.executable ? 0o755 : 0o644);
      count += 1;
    }
    // Create links last: no archive file writes can traverse an archive-created link.
    for (const {outPath, linkPath, info} of entries) {
      if (!linkPath || info.unpacked) continue;
      assertNoLinkedDescendants(destDir, outPath, outFs);
      assertWithinRoots(linkPath, [destDir], outFs);
      outFs.mkdirSync(path.dirname(outPath), {recursive: true});
      outFs.symlinkSync(path.relative(path.dirname(outPath), linkPath), outPath);
    }
  } finally {
    afs.closeSync(fd);
  }
  return count;
}
