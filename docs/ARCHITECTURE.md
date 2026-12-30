# Architecture

## Runtime shape

DSH Purge MST is published to DeepSeek Harness as a Cordis plugin bundle. The package retains the runtime name `dsh-purge-community` so existing host metadata and upgrade paths continue to recognize it.

[`package.json`](../package.json) declares three important surfaces:

- `main` points at `lib/index.js`, the main plugin entry.
- `msdsh.bundle.patch` points at `cordis.patch.yml`, which describes the browser/client contribution.
- `exports` exposes the main entry, `./client`, `./presets-plugin`, and the optional `./redteam*` modules.

The compatibility metadata in the manifest describes the inherited host range and per-release observations. It is useful discovery metadata, not proof that every build in that range passes the same test matrix.

## Component map

### Main plugin and host lifecycle

`lib/index.js` is the package entry. The main runtime is split across modules in `lib/`, including:

- **Host discovery and layout:** `host.js`, `owner-admission.js`, `host-layout.js`, `runtime-layout.js`, `next-host.js`.
- **Path and filesystem safety:** `checked-path.js`, `path-boundary.js`, `atomic-files.js`, `atomic-writers.js`, `remove-tree.js`.
- **Patch and archive work:** `core.js`, `extract-asar.js`, `signed-sidecars.mjs`, `tar-import.js`, `zip-extract.js`, `rollback-transaction.js`.
- **State and recovery:** `patch-state.mjs`, `restore-backup.js`, `reapply.js`, `reapply-lock.js`, `host-write-guard.js`, `request-authority.js`, `http-response.js`, `http-body.js`, `http-public-errors.js`, `rewind.js`, `selfcheck.js`.
- **Profile features:** `presets.js`, `presets-plugin.js`, `rules.js`, `steering.js`, `skills.js`, `tuning.js`, `continue-retry.js`, `refusal-guard.js`, `refusal-retry.js`.
- **Network and update helpers:** `net-scope.js`, `update-*.js`, `official-update.js`, `update-http.js`, `update-integrity.js`.

These are purpose-oriented groupings; several modules participate in more than one flow. The source files remain the authority for exact call paths.

The request error boundary is deliberately separate from state recovery. `host-write-guard.js` builds fixed refusal and failure payloads for host writes, projects uninstall step status onto safe response fields, and commits an uninstall response before starting cleanup scheduling. `http-response.js` is the shared one-shot JSON writer: it refuses writes after headers were sent or the response or socket ended or was destroyed, and reports whether a write occurred. `sendJsonAndClose()` stages a fixed-length terminal JSON reply with `Connection: close` and discards unread input only for a bounded unref'd linger (default 500 ms). It marks the socket as closing after headers are accepted. An ordinary `sendJsonResponse()` call honors a socket already marked by its abandoning reader and forces `Connection: close`, even over a caller-supplied keep-alive header, so loss of the original error upstream does not leave a normal reply advertising reuse of an unread upload. `http-response.js` exports `markConnectionClosing()`, which `http-body.js` calls immediately when it abandons a drain, before returning the outcome for reply staging; an in-budget drain does not mark the socket. `isConnectionClosing()` lets each plugin route entry reject later pipelined requests before auth, body reads, or handler work. A pre-header write failure in `sendJsonAndClose()` alone sends nothing and adds no mark; an earlier abandonment mark remains on that socket. `closeRequestAfterResponse()` tears down an abandoned request after the reply's `finish`/`close` event or an unref'd grace fallback, idempotently and without claiming to cancel server-side work. `http-body.js` is the shared bounded collector for the main plugin, default red-team handler, and separate Unlocked Mode and Boost readers. Each read starts one unref'd cumulative receive deadline (default 10,000 ms, measured with a monotonic clock); completing chunks does not reset it. Before a complete within-limit body is accepted, expiry releases retained input, marks the socket closing, and returns a typed timeout for a fixed `408 request_timeout` with `Connection: close`, before parsing or action. Normal completion and ordinary read failure clear that timer. It retains input up to the body limit; after overflow it discards chunks and counts only excess bytes toward a post-overflow drain budget. A drain that reaches EOF within the default 2 MiB excess and remaining total/drain time reports an ordinary `413`; an over-budget or timed-out drain asks the caller to deliver `Connection: close` through `sendJsonAndClose()`. An overflow recorded early may shorten remaining time to the smaller drain budget, never extending the original total. Expiry after overflow was recorded returns `413` with close; a deadline that fired before a late chunk is processed returns `408` and that chunk is not counted. The timer is not a cancellation signal for an iterator or handler. `http-request-order.js` complements that closing check with per-socket response ordering for plugin-owned routes. Its `runInRequestOrder(request, response, run)` keeps a `tail` promise and a waiting count in a `WeakMap` keyed by `request.socket`; there is no global cross-socket lock. A waiting request first awaits the preceding queued response's `finish`/`close`, or socket `close`, then awaits its own `ServerResponse` acquiring a socket. Node keeps that socket unassigned until earlier responses release it, so a plugin request also waits behind a slow host-owned reply. Release listeners are installed before the current handler runs, so an early `finish` is not missed; work continuing after a response settles does not hold the next handler. Each handler receives its own result or rejection immediately, without waiting for transport flush. A socket retains at most `16` waiting requests; a seventeenth destroys that socket and returns without running, which can also drop the active reply and bounded earlier waiters. A queued request skipped on disconnect or a closing mark releases its successor. Already-admitted nested calls for one request bypass the queue; requests without a real `EventEmitter` socket and HTTP/2 do not enter it. Closing-state gating, native HTTP pipelining behavior here, and route coverage apply to plugin-owned routes; host-owned handlers are neither wrapped nor reordered, and already-running work is not cancelled on disconnect. `http-public-errors.js` maps authenticated operation codes to fixed messages, carries typed input errors for the shared JSON reader, adds a connection-close header for an abandoned drain or expired body deadline, and replaces top-level restart error/note text while retaining the existing protocol flags and handoff status. The reader in `lib/index.js` accepts a JSON object or an empty body, rejects non-object JSON before route logic, and reports fixed `400`/`408`/`413` codes. The separate Unlocked Mode and Boost handlers use the shared response helper and collector while preserving their typed codes, including the fixed `408 request_timeout` terminal reply, and give a recorded overflow precedence over a later stream error. Internal cleanup reports and planner objects remain available to the code that owns them; not every successful or diagnostic result is passed through this boundary.

### Operator panel

`client.js` is the browser-side community panel shipped as a prebuilt bundle. `lib/asset-table.js` is generated runtime support for asset delivery, not an editable source bundle. Rebuilding the client is an upstream engineering workflow; this fork does not make the shipped bundle look like a new upstream release.

English localization touches both server-originated text and browser-facing labels. Some protocol keys, CSS identifiers, and technical names remain untranslated intentionally.

### Drill workbench

`lib/redteam/` is an optional, separately exported workbench. Its modules cover schema and presets, server index and settings, tools, scoring, skill availability, report replay, the evidence ledger, and the UI. The server is loaded with the bundle, while its operational capabilities are opt-in through configuration and user action.

The default-mounted `/redteam/api` POST handler uses the shared HTTP boundary and the same plugin request-order wrapper as the other plugin-owned routes. Entry checks `isConnectionClosing()` before authentication. An earlier plugin request on the same socket keeps this handler waiting until that response settles and its own response acquires the socket; an earlier slow host-owned response holds it behind the same ownership wait. If a preceding plugin reply abandoned its upload, this and later plugin handlers are skipped while that terminal reply finishes. The per-socket queue admits at most `16` waiters, with the next request destroying that connection without running. The mounted cross-route tests use this red-team endpoint as a real second plugin route, not a separate HTTP server. Owner admission runs before the method and browser-authority checks; non-POST requests receive the existing fixed `405`, and an admitted POST must carry `application/json`. `lib/request-authority.js` holds the shared Host/Origin/fetch-metadata parser and policy used by both the main plugin and this route. Loopback is a valid Host but not an origin bypass: an absent Origin is accepted for same-host clients, a supplied Origin must be HTTP(S) with the exact Host authority, `null` and non-HTTP(S) origins are denied, cross-site fetch metadata is denied, and loopback must match the request socket's encrypted/unencrypted scheme. Explicitly configured non-loopback trusted hosts retain HTTP(S) compatibility for local TLS-terminating proxies. These are plugin-side restrictions in addition to Host authentication, not a new credential or a guarantee about host-owned routes.

The default red-team handler is built by `createRedteamApiHandler()` with shared defaults; its `bodyTimeoutMs` factory option exists as an explicit test seam and is not loaded from plugin configuration. It reads through `readBoundedRequestBody()` with an `8 MiB` limit, the shared post-overflow budgets, and the default cumulative receive deadline. Fixed `413 request_too_large` uses ordinary JSON when the drain completes within budget and the terminal close helper when it abandons. Failed reads return fixed `400 invalid_body`; invalid JSON and non-object JSON have their own fixed `400` replies. Empty input retains the existing `{}` operation dispatch. Unexpected handler failures return fixed `500 redteam_operation_failed` with a code-shaped diagnostic. An unavailable injected skill reader may use the existing filesystem fallback; if it fails, the HTTP result is fixed `skill_read_failed` rather than interpolating the original exception. Successful results and deliberate public validation errors retain their structured shapes and text. The workbench POC knowledge base lives under the store root in `knowledge.db` with source bodies under `pocs/`; its fresh schema, additive five-column legacy migration, required-column check and statistics queries are separate from transport handling. A preflight checks an existing POC table before any schema, index or full-text statement runs. Compatible rows survive additive migration; an incompatible table is refused without schema changes, and an incompatible table or unreadable database raises internally and is projected to the fixed dispatcher failure. For dispatched operations, `lib/redteam/public-errors.js` supplies an explicit public-error class and the shared failure projection. `dispatch()` and `dispatchAsync()` return reviewed branded validation errors as controlled HTTP `200` results, but replace unexpected thrown errors with fixed `redteam_operation_failed` text. They may pass the original error object to the optional local `onFailure` callback; the route adapter turns it into a code-shaped warning, and callback failure does not replace the fixed reply. Explicit return-value diagnostics are mapped separately: unavailable platform configuration and engagement statistics use fixed read errors, probe notes allow only recognized target-side outcomes, chain-score hints use validated reasons or fixed fallback, and attack-file read failures return fixed `(denied or read failed)` content. This is not automatic sanitization of every string: deliberate validation messages, stored report/evidence text, and caller-supplied identifiers remain application data. An expired receive deadline releases retained bytes, marks the connection closing, and returns fixed `408 request_timeout` with `Connection: close` through the terminal helper before any workbench operation sees the incomplete body. The deadline is not cancellation of an iterator or operation already running, and it does not include queue wait.

**Private-preview version controls:** `handleUpdateOp()` in `lib/redteam/ui.js` is a separate read-only branch before skill and store dispatch. `updateApply` returns the fixed `redteam_update_disabled` result as soon as the operation name is recognized, before package validation or any injected dependency. `version` and `updateCheck` still report the current local version and manual-update guidance. They check a single validated package name, accept a registry stdout value or GitHub tag only if it matches the complete optional-v numeric version pattern, and turn all lookup failures into fixed text. The response omits install directories, deleted restart/config fields and raw subprocess or network messages. The prebuilt client already displays `error` on a failed response and respects `blockers`, so it stays unchanged. `createRedteamApiHandler()` exposes `updateDeps` only as a test seam; `apply(ctx)` does not read it from configuration. Tests substitute those dependencies and never run an actual update.

**POC knowledge persistence:** `RedteamStore` in `lib/redteam/store-core.js` owns the `poc` rows, optional `poc_fts` index, and body files under `pocs/<code>/`. `assertPortablePocFilename()` is the naming boundary for a single file component; it trims surrounding whitespace and rejects residual trailing dot/space, control and C1 characters, path separators, Windows-forbidden characters, ADS colons, reserved device names with or without an extension, dot/dot-dot, empty names, and names over 255 characters. The validation error is a branded public error for direct callers. Existing rows can still be inspected: a metadata-only update leaves an inherited path untouched, while a content rewrite revalidates the stored basename before staging. `searchPocs()` merges the bounded FTS5 and seven-column `LIKE` candidate sets as a union, so an unindexed/partially indexed row remains findable and duplicate IDs are removed before the final filters, ordering, and limit. `#hasPocFts()` treats an absent table as an optional-index degradation, not as a failed mutation. When a table exists, `#reindexPoc()` and delete use real indexed statements and do not swallow their errors. `#mutatePoc()` stages new UTF-8 bytes in an exclusive hidden sibling, starts `BEGIN IMMEDIATE`, runs row and index SQL, rotates the existing regular file to a backup, installs the staged file, and commits; handled exceptions roll back SQLite and attempt to restore the previous file and clean staging artifacts. Recovery failures are retained as non-enumerable diagnostics on the original error. This is not a two-phase commit or crash/power-loss guarantee: process death between filesystem and SQLite actions, external writers, and failures while restoring/cleaning up can still leave hidden siblings or disagreement. It is also not an OS sandbox for other filesystem APIs.

The workbench's filesystem fallback for bundled skills is separate from its host-provided skill reader. In that fallback, `skillRead` treats `name` as one Markdown filename: separators, colon/drive syntax, NUL, `.` and `..` are refused before joining, and existing links are checked before reading. `assertWithinRoots()` and `assertNoLinkedDescendants()` from `lib/path-boundary.js` apply the same lexical and existing-component boundary to individual reads and catalog entries; refused catalog entries are omitted, and invalid, linked or missing names share the existing controlled missing-skill result. This does not constrain a host-provided reader, non-Markdown resources or a concurrent filesystem rename between check and read. Separately, the profile importer in `lib/skills.js` resolves real paths in `pathsOverlap()` using its filesystem import. A direct `importFromPath()` alias pointing into `$DSH_HOME/skills` is therefore rejected before delete-then-copy; an ordinary separate external directory remains importable. The mounted HTTP route's folder-tree staging branch now uses the shared archive-name contract described next; `importFromPath()` itself remains unchanged.

**Folder-tree skill imports:** `importFileTree()` in `lib/skills.js` serves only the mounted main-plugin `/dsh-purge/skills` and `/dsh-purge/skill` import branches, staging the caller-supplied tree under a temporary directory and then using the existing installation path. It validates all entries with `safeArchiveName()` from the ZIP extractor and additionally refuses `< > " | ? *` before calling `mkdtemp()`. Valid ordinary names such as `notes..v2.md` survive; traversal, absolute/drive syntax, colons, controls, trailing dots or spaces, reserved device names, Windows-illegal characters and empty paths throw a plain `Error("Invalid folder path")` for direct callers. Canonical duplicates and conflicts between a file and another entry's parent are rejected before staging. Exclusive writes beneath the temporary tree map supported filesystem name-collision errors, including case-only aliases on case-insensitive filesystems, to that same validation message; other native I/O errors stay internal. Over HTTP, plain validation errors and native failures both reach `sendRouteFailure()` and return fixed HTTP `500` with `{ok:false,code:"skills_request_failed",error:"The skills request did not finish. Check local diagnostics before retrying."}` and a code-shaped warning, never the direct-call text or filesystem path. Existing per-file and complete-tree size limits still apply. This is lexical and check-time containment plus exclusive staging writes, not an atomic no-follow guarantee against an external concurrent race or a content policy.

Drill data is intended to be profile-local. Treat any exported report or shared preset as sensitive until reviewed.

### Update and installer helpers

The package includes inherited installer and update helpers for several runtime layouts, including Windows-specific handoff behavior. Their presence does not make this fork the publisher of those artifacts. Public releases must use the fork's own reviewed workflow described in [RELEASE.md](RELEASE.md).

## Host patch flow

At a high level, the managed patch flow is:

1. Detect the DSH home, active profile, owning package, and host version.
2. Resolve the relevant anchors and stage the requested changes outside the live directory.
3. Verify the staged archive or tree against expected entries, digests, sizes, and link targets.
4. Preserve the previous host files in a recoverable backup boundary.
5. Promote the staged tree and record applied state.
6. On reapply or restore, inspect that state and restore the saved originals through the rollback path.

The three fork-specific changes affect steps in this lifecycle:

- `sessionOwner` resolves a sibling owner for every `0.3.x` host.
- ASAR verification accepts a native unpacked entry that is byte-identical to the official sidecar when an unsigned header is stale.
- Version-drift repair reconciles the applied stamp only after confirming the host still has the patches.

Read [FORK_NOTES.md](FORK_NOTES.md) for the exact conditions and limitations.

## State and data flow

```mermaid
sequenceDiagram
    actor Operator
    participant UI as Community panel
    participant Plugin as Main plugin
    participant Stage as Staging area
    participant Host as DSH installation
    participant Backup as Profile backup

    Operator->>UI: Inspect status / request managed change
    UI->>Plugin: Local operator action
    Plugin->>Host: Resolve version and anchors
    Plugin->>Stage: Prepare and validate changed files
    alt Validation fails
        Plugin-->>UI: Return diagnostic; live host remains unchanged
    else Validation succeeds
        Plugin->>Backup: Preserve recoverable originals
        Plugin->>Host: Promote staged changes
        Plugin->>Plugin: Record applied state
        Plugin-->>UI: Report result and recovery information
    end
```

Runtime state, logs, archives, and backups should never be committed. The exact profile paths are host-version-dependent; resolve them through the plugin's diagnostics instead of copying a path from an old guide.

## Design principles for this fork

- **Preserve compatibility identity.** Keep the runtime package name, export layout, and provenance clear.
- **Change behavior in small, pinned deltas.** Document each fork-specific branch and test its guard conditions.
- **Separate source confidence from runtime proof.** A parsing test does not prove a host upgrade works.
- **Keep documentation honest.** Archive inherited claims; state new verification explicitly.
- **Prefer reversible operations.** Backups and rollback are part of the feature, not cleanup afterthoughts.
