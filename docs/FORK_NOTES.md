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

**Limit:** This repairs recorded attribution/state for patches reported as currently applied. It does not install missing patches, roll back a host, or prove that an arbitrary host version is compatible. The report is a point-in-time check and cannot prevent a host changing immediately afterward. Atomic replacement is not a guarantee against every filesystem or hardware-cache failure. Direct stamp healing and startup maintenance are not serialized with host-write requests by the route guard below, so an independent heal is not covered by that guard.

### 5. Cooperative re-serialization of host writes

**Location:** `lib/reapply-lock.js` (`withReapplyLock()`), `lib/host-write-guard.js` (`runGuardedHostWrite()`, `sendUninstallJsonResponse()`), `lib/http-response.js` (`sendJsonResponse()`, `markConnectionClosing()`, `isConnectionClosing()`, `sendJsonAndClose()`, `closeRequestAfterResponse()`), `lib/http-body.js` (`readBoundedRequestBody()`), exported `reapplyInstalled()` in `lib/reapply.js`, the bounded readers in `lib/unlocked-http.js` and `lib/settings-http.js`, and the mounted routes in `lib/index.js`.

The asynchronous reapply operation previously relied only on an in-process host-mutation marker around selected HTTP routes. That did not stop a second Node process or a separate entry point from entering the same reapply concurrently. The exported reapply entry point now acquires a dedicated `acquireMaintenanceLock` guard before inspecting or changing host state. The guard is held until the awaited operation settles, including early returns and exceptions. A busy or unusable guard returns a fixed failure without running the operation. Acquiring and releasing it never writes a second profile's mode state. A release warning is reported with fixed codes and is attached to the operation's result as metadata; it does not replace the original exception or claim that the operation failed.

The three local host-write POST routes (`/apply`, `/revert`, `/uninstall`) retain their original in-process marker as the first ownership check and acquire the same kind of dedicated guard across asynchronous work. A route refused before entry returns a fixed `409 host_busy` response; an unavailable guard returns `503 reapply_lock_failed` with `Retry-After: 1`. These are typed plugin responses at the handler boundary. They do not replace outer-host authentication or trusted-origin admission. A release warning after the handler settles is sanitized and logged separately, and does not turn an already-entered operation into a refusal. The direct HTTP error paths for these routes and the desktop CLI-repair helper use a closed public-code vocabulary instead of interpolating exception text into the response.

The error boundary is wider than the guard. `lib/http-public-errors.js` owns the fixed messages: malformed or unreadable request JSON returns `400 invalid_json`, valid non-object JSON returns `400 json_object_required`, an oversized body returns `413 request_too_large`, and an unsupported community maintenance operation returns `400 maintenance_operation_invalid`. The reader rejects non-object shapes before a handler can inspect them. Once input exceeds its limit it releases stored chunks, skips conversion of subsequent chunks, and attempts only the bounded drain described below before returning the typed error; one incoming chunk exists transiently in flight, and transport buffering is outside this promise. The apply route recognizes these input errors before its host-write failure log or `apply_failed` mapping. The separate Unlocked Mode and Boost readers do not use that shared input helper, but they use the same collector and one-shot JSON response helper and check an earlier overflow before a later read error. After overflow they skip conversion of subsequent chunks, including a throwing string conversion. The red-team UI reader is outside these changes. Other caught handler exceptions return a fixed operation code and message with status `500`; diagnostics receive only a code-shaped token. The shared helper lives at module scope so the community handler in `apply()` and the rules and skills handlers outside the main server closure reach it too. The uninstall HTTP route projects its internal result through `publicUninstallResult()`, retaining step outcomes and an error count while replacing arbitrary cleanup messages with generic issue text. The restart route uses `publicRestartResult()` to replace the planner's error and note text while preserving `restarting`, `already`, `manualQuit`, `handoff`, and full-quit protocol flags. The internal report still reaches the owned cleanup scheduler and is not serialized by that route.

Response delivery is one-shot. `lib/http-response.js` checks whether the response was committed, ended, or destroyed before writing headers or a JSON body, and returns whether the write occurred. The plugin, owner-admission rejection, Unlocked Mode, and Boost paths use it. `sendUninstallJsonResponse()` commits the safe uninstall reply once, then starts restart scheduling only for a successful result. It still starts that scheduling if the client disappeared and the reply could not be written. Synchronous scheduling throws and asynchronous rejections are caught and reported as code-only diagnostics; they cannot replace the already-written HTTP status or cause a second write. The diagnostic callback invocation is itself contained: a callback that throws or returns a rejected promise cannot escape into an outer response attempt or become an unhandled rejection. Suppressing a late write does not cancel filesystem work already started or make cleanup/restart transactional.

**Bounded post-overflow draining:** `lib/http-body.js` is shared by the plugin reader and the separate Unlocked Mode and Boost readers. Input up to the body limit is collected as before. At the first chunk that crosses it, retained chunks are released, the excess bytes in that crossing chunk count toward the extra budget, and only a bounded continuation toward EOF is allowed. By default the extra budget is `2 MiB` beyond the body limit and the deadline is `2,000 ms` armed when overflow is recorded; both are chosen for all three surfaces, including the 1 KiB APIs. Post-overflow chunks are counted without coercing opaque values or retaining their bytes. Positive fractional limits round down but never below one byte. Finishing within both budgets returns the normal typed `413` with no forced connection close; the mounted shared-reader test still reuses its keep-alive socket after a 640 KiB body, and the collector does not mark that socket. Exceeding either budget marks the socket closing immediately through `markConnectionClosing()`, pauses the request, installs a guarded no-op error listener so a late reset is not an uncaught event, and asks the caller to deliver `413` through `sendJsonAndClose()`. That function writes the fixed body with `Content-Length` and `Connection: close`, discards unread input only until request end, peer close, or an unref'd `500 ms` linger expires, and holds `end()` until then. It also marks the socket after `writeHead()` succeeds, in addition to the collector's earlier mark on abandonment. An ordinary `sendJsonResponse()` reply on a socket already marked by its abandoning reader forces `Connection: close`, overriding any caller-supplied keep-alive header; the guarded callers preserve the original reader error and use the terminal helper, so this is a fallback rather than a claim that every caller handles the outcome correctly. The real loopback fallback test sends a normal error reply after abandoning a partial upload and checks that the same keep-alive agent's next request uses a different server socket. The duplicate guarded no-op request error listener from the abandoning reader and terminal fallback is left bounded on a terminal request, not a general listener-leak guarantee. Plugin route entry checks `isConnectionClosing()` before authentication, guards, body reads, or handler work, so Node may still emit a pipelined request while the first unread body is discarded, but it cannot start another plugin operation or send a second response. The outer community route and the generic rules/skills wrappers have the same entry check, exercised at handler level with marked and unmarked requests; host-owned routes are outside it. Once `end()` runs, `closeRequestAfterResponse()` destroys the request after response `finish`/`close` or an unref'd one-second grace fallback; it is idempotent and cleans its listeners and timers. A rejected `writeHead()` sends nothing, adds no closing mark of its own, cleans the request's reply listeners, and makes a best-effort request destruction. `/apply`, Unlocked Mode, and Boost use this same terminal delivery path for an abandoned drain. This is only a post-overflow budget: there is no new total-request or pre-overflow idle timeout, no concurrency cap in this helper, and no cancellation of filesystem or restart work already running. Host and transport buffering, proxy behavior, and non-Buffer custom streams are outside the byte guarantee. A closed or abandoned connection is not reusable and an automatic replay of the request would be unsafe.

**Scope:** The default guard directory is `dsh-purge-reapply-lock` under the current OS account's home directory, not under a particular `DSH_HOME`. It deliberately over-serializes guarded operations across profiles sharing that account and plugin version. It does not coordinate with a different OS account, another installed copy of the plugin with a different home, update/installer or other routes such as `/dsh-purge/update`, `/dsh-purge/override`, `/dsh-purge/hooks-deny`, `/dsh-purge/own-servers`, or `/dsh-purge/drill-grant`, automatic startup maintenance and direct stamp healing, arbitrary host writers, or a previously crashed operation. Only the three named routes are wrapped by this request guard. The public-error mapping covers more caught failures but does not make those operations transactional or safe to run concurrently. Release uncertainty is not crash recovery. There is no host-patch journal or started/finished record here, and no claim that a process killed mid-operation leaves the host unchanged. Those limits remain open for live apply/rollback acceptance.

**Error-response boundary:** Unexpected exceptions at the authenticated HTTP handler boundary are replaced by fixed public fields. This is not a blanket guarantee that every string in every reply is sanitized. Successful responses, controlled legacy validation messages (some of which echo a requested identifier or operation), returned nested status/detected-patch/update or diagnostic objects, and handoff records remain their existing shapes. The rewind, update, and community operations can still return controlled failure payloads or diagnostics built by their own modules. The boundary does not cover CLI output, logs emitted by dependencies, unrelated host services, or arbitrary exported helper calls. No live host restart, apply, rollback, or uninstall was performed to verify these projections. The late-write guard adds no client timeout, and a response already committed by another caller is not rewritten. The separate post-overflow deadline bounds only that drain; a slow or idle request before overflow can still hold its handler and the cooperative guard.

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
