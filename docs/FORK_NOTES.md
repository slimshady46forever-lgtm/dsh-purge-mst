# Fork notes

## Baseline

This repository starts from the packaged source of dsh-purge Community `1.7.33-dsh021-en.5`. The package's original manifest and documentation were retained under [`docs/reference/`](reference/) before the curated root guides were written.

The fork keeps runtime identity `dsh-purge-community` because renaming the package would break owner resolution and host upgrade expectations. The repository and visible fork brand are `DSH Purge MST`.

## Maintained deltas

### 1. English operator localization

The inherited packaged version already carried an English localization line. This fork continues that presentation with curated English documentation and clearer release notes. Localization is broad across the panel and selected runtime messages, but it is not a guarantee that every string or diagnostic is idiomatic or free of upstream Chinese copy.

When changing a message, preserve interpolation placeholders, error codes, and technical identifiers. Translation must not hide whether an operation failed.

### 2. Sibling owner resolution for the `0.3.x` host line

**Location:** `lib/core.js`, `sessionOwner(file, oldName, newName)`.

The function locates the scope that owns the package and reads the manifest of `oldName` below that scope. The entry is considered owned only when its declared package name is exactly `@deepseek-ai/<oldName>`.

Fork behavior:

- The pinned-version check was broadened to accept any string version matching `^0.3.`.
- For a valid owner package in that range, the function returns the sibling owner path `<scope>/<newName>/lib/index.js`.
- If metadata is absent or invalid, the original exact anchors still apply.

**Why:** DeepSeek Harness patch releases and release candidates can move the concrete owner package while retaining the same sibling layout.

**Limit:** This is a shape assumption for the `0.3.x` line. A future host that relocates the owner or changes its module entry must not be enabled by widening this expression alone.

### 3. Stale unsigned ASAR header fallback

**Location:** `lib/extract-asar.js`, `matchesUnpackedSource(...)` and `verifyStagedAsar(...)`.

During staged verification:

- Signed-file entries are checked against the archive's signed digest map.
- Ordinary packed files retain their size check.
- An unpacked entry with no integrity metadata retains the original size-only rule.
- An unpacked entry that declares a digest must first use valid SHA-256 integrity metadata.
- If the header digest matches, the entry passes.
- If an unsigned header is stale, the staged file is accepted only when the official sidecar at `<asar>.unpacked/<relative path>` is a regular file of the same size and the staged file's SHA-256 equals that sidecar's SHA-256.
- Any other digest, size, type, or link mismatch fails closed with an unpacking error.

**Why:** Some official Electron builds leave stale size or integrity metadata for native files that are actually externalized in `.asar.unpacked`.

**Limit:** The fallback establishes equivalence with the sidecar attached to the same official archive. It does not independently attest that the entire official archive is trustworthy. Signed-file verification remains the stronger path.

**Coverage:** Real Chromium-pickle fixtures exercise packed and unpacked integrity, stale official-sidecar matching, malformed declarations, exact membership, replacement types, and truncated headers in Node. The symlink replacement fixture is skipped on Windows and runs on the Ubuntu CI job; this is not an Electron launch test. See [Testing](TESTING.md#real-asar-fixtures--testasar-fixtures-testmjs).

### 4. Applied-version drift repair

**Location:** `lib/reapply.js`, `healVersionDrift()`.

The function reads the applied-version stamp and current plugin version. If both exist and differ:

1. It awaits `hostReadyForVersionDriftHeal()`. A desktop surface still sealed by an ASAR boundary fails the check. Otherwise `hostCleanEnoughToKeep()` requires a located base, present clean markers, and an awaited patch report with no `pending` or `unmatched` row.
2. If inspection throws or returns false, it returns `false` without updating the stamp. `healVersionDrift` is async; callers must await it or handle its rejection.
3. Only after that proof does it atomically rewrite the applied stamp and return `true`. It prefers a non-placeholder revision from the installed-revision record, then from the previous stamp. If only a recognized `apply:<old-version>` placeholder is available, it refreshes that placeholder for the current plugin version. If neither record carries a revision, it creates `apply:<current version>` through `resolveApplySha` rather than publishing an empty SHA.

**Why:** Updating the plugin package can change the version string before the host stamp is refreshed, even when the managed host changes are still present.

The installed-revision record, applied-version stamp, and restart guard are published with `atomicWriteSync` using private creation mode, temporary-file sync, rename, and directory sync where supported. The revision and applied stamp remain two separate atomic files, not one transaction across both: a fault between them can leave a valid new revision beside the previous complete stamp. There is no torn JSON or plaintext partial record from the interrupted rename, and the next confirmed drift repair can reconcile the stamp.

**Limit:** This repairs recorded attribution/state for patches reported as currently applied. It does not install missing patches, roll back a host, serialize a concurrent `reapplyInstalled`, or prove that an arbitrary host version is compatible. The report is a point-in-time check and cannot prevent a host changing immediately afterward. Atomic replacement is not a guarantee against every filesystem or hardware-cache failure.

## Packaging changes in this fork

- `private: true` prevents accidental registry publication while leaving local `npm pack` available.
- Stale upstream development scripts were removed from the package manifest because the snapshot did not contain their complete monorepo inputs. Maintained scripts for validation, syntax checks, tests, local packaging, prompt embedding, and diagnostics are declared instead.
- Repository metadata points to the fork. Runtime compatibility metadata is preserved.
- Root docs are rewritten for the private preview. Packaged upstream docs are archived under `docs/reference/` and are not the maintained instructions.
- Original license terms and declared upstream authorship are preserved. See [NOTICE](../NOTICE.md).

## Known gaps before a public release

- No full live-host regression matrix has been run from this repository yet.
- The inherited browser bundle is large and prebuilt; rebuilding it from upstream tooling is outside this snapshot.
- Several inherited update and installer files still contain upstream assumptions. They are distributed as inherited source for review, not claimed as independently audited binaries.
- Dependency lockfile, static validation scripts, and release tests are repository additions and must pass before tagging.
