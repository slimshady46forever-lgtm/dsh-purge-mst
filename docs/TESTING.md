# Testing and verification

## Verification philosophy

This preview separates three claims:

- **Parsed:** a JavaScript file has valid syntax under the local Node.js binary.
- **Checked:** repository metadata, source-level invariants, and isolated helper behavior match expectations.
- **Verified in a live host:** a real DeepSeek Harness profile was patched, observed, and restored successfully.

The automated suite in this repository establishes the first two. It does **not** currently establish the third.

A separate, scoped live-host smoke test on Windows with DSH `0.3.0-rc.2` is recorded in [Live-host acceptance](LIVE_HOST_ACCEPTANCE.md). It covers the Unlocked Mode owner routes and tuning lifecycle in a disposable profile; it does not turn the automated suite into a full compatibility or real-model evaluation.

The separate [control panel verification record](UNLOCKED_MODE_UI.md) covers the shipped owner-authenticated page and a scoped headless Edge run against a disposable `rc.2` host. It is likewise supplementary evidence, not part of the isolated `npm run check` suite and not a complete browser or assistive-technology audit.

## Automated suite

### Repository checks — `npm run validate`

`scripts/validate-fork.mjs` performs offline validation:

- runtime package name, version, MIT license, private-publication guard, and fork metadata;
- existence of maintained scripts and required documentation;
- every declared package export points to an existing file inside the repository;
- package allowlist still includes runtime files and attribution;
- archived upstream instructions are under `docs/reference/`, not active at repository root;
- relative links in curated Markdown resolve locally;
- `scripts/check-syntax.mjs` can parse all maintained JavaScript modules.

External badge or reference URLs are not fetched during validation.

### Syntax sweep — `npm run check:syntax`

The checker walks `bin/`, `lib/`, `scripts/`, `test/`, and `client.js`, then runs `node --check` on `.js`, `.mjs`, and `.cjs` files. It does not execute modules or scan `.jsw` Windows Script Host launchers as JavaScript. `lib/official-installer-launch.jsw` is intentionally WScript/JScript and is not counted as a JavaScript module.

### Repository tests — `test/repository.test.mjs`

| Area | Assertion |
|---|---|
| Identity | Keeps runtime name `dsh-purge-community`, version `1.7.33-dsh021-en.5`, and private flag |
| Exports | Every recursive export target exists and stays inside the package |
| Provenance | Upstream packaged docs and original manifest are archived; license and attribution remain |
| Operator docs | Private-preview warning, independence notice, security link, and release checklist exist |
| Package surface | Runtime and attribution are included; environment and dependency directories are not allowlisted |

### Local-patch tests — `test/local-patches.test.mjs`

These tests load the actual function text from the maintained source into an isolated VM and provide mocks. The extracted functions are:

**`sessionOwner` from `lib/core.js`**

- Accepts representative `0.3.0-rc.1`, `0.3.0-rc.2`, later candidates, stable patch versions, and prereleases.
- Resolves to the sibling owner's `lib/index.js`.
- Returns the original path for `0.2.x`, `0.4.x`, `1.x`, partial/non-string versions, spoofed package names, malformed JSON, and missing metadata.

**`matchesUnpackedSource` from `lib/extract-asar.js`**

- Accepts a regular sidecar with matching digest and size.
- Rejects a different digest, size mismatch, non-regular entry, and missing sidecar.

The surrounding `verifyStagedAsar` function is also pinned at source level for ordering: signed-file verification is consulted before sidecar fallback, and digest/link/type mismatches remain throwing errors. Actual archive-level coverage is in `test/asar-fixtures.test.mjs` below.

**`healVersionDrift` from `lib/reapply.js`**

- Awaits confirmation from the exported version-drift probe and rewrites the applied stamp only when that proof succeeds.
- Prefers a revision from the installed-revision record, then the old stamp SHA, while skipping `apply:` placeholders and `applied` when either record still has a revision that is not such a placeholder. A recognized `apply:<old-version>` placeholder is refreshed for the current version; when both SHAs are empty, the healed stamp is `apply:<current version>`. A confirmed heal therefore never publishes an empty SHA.
- Writes nothing when versions match, the stamp is absent, the gate is false, or the gate throws or rejects. The tests cover both synchronous throws and rejected promises.
- `hostCleanEnoughToKeep` must reject a patch report containing either `pending` or `unmatched`, even when clean markers are still present. Missing bases/markers and report-read failures also fail closed.
- `hostReadyForVersionDriftHeal` combines that complete-patch proof with the desktop ASAR-sealed check.

### Applied-state durability — `test/reapply-state.test.mjs`

These tests call the actual stamp helpers against a new temporary `DSH_HOME`. They do not open a DSH server, patch a host, reapply an installation, or upgrade a real profile.

| Area | Assertion |
|---|---|
| Complete private records | Applied-version and installed-revision records have the expected new content and package version; the applied JSON parses directly. File mode `0600` is checked on POSIX. |
| Interrupted publication | Injecting a rename failure for the applied stamp preserves its previous complete bytes while the separately published revision is already new. No temporary file remains. This demonstrates per-file atomicity, not atomicity across the pair. |
| Damaged legacy records | A truncated applied stamp reads as absent and is replaced by a valid complete record. A recognized stale `apply:` revision is refreshed from the confirmed explicit SHA, so the restart guard's seed is readable. |
| Drift-heal revision selection | With a confirmed old-version stamp, an empty old SHA is replaced with the current `apply:<version>` and immediately matches an absent revision; a real old SHA wins over a stale installed placeholder; a stale installed placeholder plus an empty old SHA refreshes to the current version. |
| Restart guard | Repeated guard publication immediately yields valid JSON containing the package version and timestamp, with no leftover temporary file; POSIX mode is private. |

### Reapply guard — `test/reapply-lock.test.mjs`

These tests exercise the dedicated cooperative guard around the exported `reapplyInstalled` entry. They use temporary lock directories and a child Node process, not a live host installation.

| Area | Assertion |
|---|---|
| Process exclusion | A second real Node process holds the actual maintenance guard; the plugin's exported reapply call reports `busy: true`, `code: "reapply_busy"`, and does not enter host work. It can enter after the other process releases. |
| Same-process and asynchronous behavior | The real guard stays held across an unresolved await; overlap and nesting return busy without running the task. A completed task and a thrown task both release it. |
| Failure handling | Acquisition failures return fixed messages without raw paths, PIDs, or causes and never run the task. A release warning is sanitized, reported separately, and attached without replacing the original result or exception. |

This is a bounded guard, not crash recovery or a lock over every inherited host writer. The limits are recorded in [Fork notes](FORK_NOTES.md#5-cooperative-re-serialization-of-host-writes). The source pin for drift healing remains separate and continues to require the complete patch report.

### Host-write request boundary — `test/host-write-guard.test.mjs`

The mounted-route cases use the real plugin registration wrapper over a fake host and real Node HTTP sockets. They do not install, patch, revert, or uninstall a real DSH installation; the positive contention case exercises the exported guard runner rather than running a destructive route after release.

| Area | Assertion |
|---|---|
| Process contention | While a second real Node process holds the actual maintenance guard, `POST /dsh-purge/apply`, `/revert`, and `/uninstall` each return `409` with `code: "host_busy"`, the fixed public error, `Cache-Control: no-store`, and no `Retry-After`. No route body or host work runs, and the in-process marker is not left behind. |
| Unavailable guard | An injected acquisition failure returns `503`, `code: "reapply_lock_failed"`, the fixed public error, `Cache-Control: no-store`, and `Retry-After: 1`. Raw exception text and paths are absent from the HTTP response. |
| Same-process ownership | An existing in-process marker returns the fixed `409` and is neither claimed nor cleared by the refused request. The runner distinguishes a refusal before entry from a settled task that reports release uncertainty. |
| Error vocabulary | The public-code table is closed; unknown codes fail internally. Diagnostic logging accepts only a fixed code-shaped token, not raw messages, paths, or causes. Mounted routes map acquisition failures and all three routes contain explicit fixed mappings for their expected failure stages. |

#### Response commit, late failures, and reader precedence

These cases use fake response or request objects, injected errors, and temporary state where applicable. They do not disconnect a real client mid-response or run a live uninstall.

| Area | Assertion |
|---|---|
| One-shot JSON response — `test/http-response.test.mjs` | A normal reply writes its status, headers, and JSON once. A missing response or one with headers already sent, writable side ended, response destroyed, or socket destroyed receives no write and the helper returns `false`. |
| Uninstall scheduling | `sendUninstallJsonResponse()` makes one public success or failure reply, then schedules only for a successful result. A synchronous throw or asynchronous rejection reaches the code-only `uninstall/restart` diagnostic callback without another response write or a changed committed status. A diagnostic callback that itself throws synchronously or returns a rejected promise is contained: it is called once, cannot escape into outer HTTP handling or become an unhandled rejection, and the committed response still has one write. An unwritable response suppresses the reply but still starts successful cleanup scheduling; a failed result does not schedule. Private cleanup fields never enter the projected reply. The responder mock records `headersSent` and `writableEnded` when it writes. |
| Admission and shared response use | Owner-admission rejection returns `false` with no write after the response is committed, and a fresh response still gets the fixed `503` JSON shape. The plugin, Unlocked Mode, and Boost response paths use the shared guard; the fallback guards only write state, not every owned report. |
| Bounded-reader precedence — `test/unlocked-http.test.mjs`, `test/settings-http.test.mjs` | In both suites, a request that looks complete followed by a stream error returns fixed `400` without changing state. An oversized chunk followed by a stream error returns fixed `413`; a later oversized chunk with a throwing string conversion also returns `413` without coercion, preserves the prior state, and leaves the injected diagnostic sink empty of private text. The generator is observed yielding a normal sentinel chunk after the opaque one, so the test fails if conversion throws out of the loop or draining stops early. |

#### Bounded post-overflow collection — `test/http-body.test.mjs` and real-socket regressions

The collector's unit cases use injected async generators and fake request/response objects. The real-socket cases use loopback Node HTTP servers and a keep-alive client, with temporary Unlocked Mode or Boost homes or the mounted fake-host plugin routes. They do not exercise a public network, a reverse proxy, or a real host patch/profile change.

| Area | Assertion |
|---|---|
| Normal input and defaults — `test/http-body.test.mjs` | The documented defaults are `10,000 ms` cumulative receive time, `2 MiB` of excess beyond the limit, and `2,000 ms` after overflow. A small body, including mixed string and Buffer chunks, is returned unchanged without pausing the request. A missing async iterator maps to a private read error with no forced close. Fractional positive limits and byte allowances round down; a limit below one still allows one byte rather than falling back to the larger default. |
| Error precedence | A stream error before overflow and before the cumulative deadline maps to the private read error; an error observed after overflow is recorded maps to `too_large`. Expiry takes precedence over a late rejection, value, or EOF. The typed HTTP adapters preserve their existing `invalid_json`, `json_object_required`, `invalid_body`, and `payload_too_large` wire statuses and payloads as covered by their own suites, and map a timeout to the fixed `408 request_timeout` response described below. |
| Byte accounting and abandonment | Only bytes beyond the retained limit count toward the excess budget, including excess in the crossing chunk; a fake stream on the exact budget returns normal `too_large` without forced close and remains eligible for keep-alive reuse. Going over budget stops at the offending chunk, pauses the request once, marks its socket as closing immediately, installs a guarded no-op error listener, and reports that the connection must close. A timed-out drain is marked too. A post-overflow opaque object is never coerced. |
| Cumulative receive deadline — `test/http-body.test.mjs` | The exported default is `10,000 ms`; one unref'd timer is armed on entry, positive finite settings are floored/clamped, and zero, negative, or non-finite settings fall back to the default rather than disabling collection limits. A stalled below-limit generator and a generator that keeps yielding small chunks both time out; progress does not reset the deadline. A synchronous microtask iterator that starves timer callbacks still expires through the monotonic check and reports the timeout rather than an empty success. Expiry returns `{ok:false,reason:"timeout",closeConnection:true}`, pauses the request, marks its socket closing, and clears retained chunks. A late iterator rejection is observed without an unhandled rejection or leaked event-listener throw. Normal completion and an ordinary private read failure clear the timer. Overflow with less than the configured drain budget left keeps the original total deadline and still returns `too_large` with close. A `--expose-gc` child checks that retained in-limit chunks become collectible after timeout while no complete body was accepted. |
| Stalled drain | A generator that overflows and then awaits forever finishes at the configured post-overflow deadline with close requested. Rejecting the abandoned iterator later does not create an unhandled rejection or escape through the installed error listener. |
| Teardown helper — `test/http-response.test.mjs`, `test/http-body.test.mjs` | A request is destroyed only after response `finish`/`close`, once even when both fire; already-finished or missing responses destroy immediately. The unref'd grace fallback destroys a response that never finishes, clears its listeners, and contains a throwing `destroy()`. |
| Bounded terminal reply — `test/http-body.test.mjs` | Fake responders pin the fixed body, headers, `Content-Length`, and `Connection: close`. Headers and body are staged while `end()` waits for request end or the default `500 ms` linger; a synthetic request error alone does not finish early, so errors must remain handled. Request end finishes once and the flush watcher is installed before `end()`. Already-sent/ended/destroyed responders suppress writes and still release the request. A throwing post-header write falls back to one finish; a throwing pre-header `writeHead()` returns false, sends no default reply, adds no closing mark from this helper alone, and destroys the request without lingering. An abandonment mark made earlier by the collector is separate and remains in effect. |
| Ordinary reply fallback — `test/http-response.test.mjs`, `test/http-body.test.mjs` | An unmarked ordinary JSON reply adds no `Connection` override. If a reader already marked the socket, an ordinary reply forces `Connection: close` even when supplied a keep-alive header and preserves its status and JSON body. A real loopback server reads a partially sent oversized request with small test budgets, discards the reader's `too_large` result, and calls the ordinary writer with `500`. The client receives `Connection: close`; the same `http.Agent({keepAlive:true,maxSockets:1})` immediately completes a following `GET` with `200` on a different server socket identity. The test uses a deliberately lost error in a test-only server, not a live host route; the guarded callers retain their original error and use the terminal helper. |
| Pipelined raw socket and entry checks — `test/host-write-guard.test.mjs`, `test/redteam-ui-http.test.mjs` | A complete four-MiB oversized upload and a valid second save are written together on one loopback socket. The first receives the fixed `413 request_too_large` with `Connection: close`, the reply then closes, and no second response is sent. A fresh authenticated GET must not contain the pipelined save's hostname. Removing only the route-entry closing check made this test fail because the second save reached the handler and changed state; restoring the check passed. A mounted red-team raw socket sends a valid request after its own abandoned oversized upload; it asserts one fixed `413`, the media type, `Connection: close`, and that owner admission was invoked only once before and after a fresh successful request. Handler-level checks invoke the outer community, rules, skills, and singular skill entries with a request on a marked socket: each returns without writing or authenticating. An unmarked anonymous control reaches admission and writes, confirming those handlers are live. These entry checks use the real plugin wrappers with a fake host, not a live host router. |
| Per-socket ordering — `test/http-request-order.test.mjs`, `test/host-write-guard.test.mjs` | Unit EventEmitter fixtures pin that each real HTTP/1.1 queued handler waits for its own response to acquire the socket and for the preceding queued response to settle. Closing the socket or marking it while the first handler is pending skips the queued successor and cleans listeners. Earlier asynchronous and synchronous rejections reach their own caller immediately; the next request still waits for its own response. Finishing the first response releases the successor even when earlier handler work continues after replying. Nested calls for an already-admitted request bypass the queue, separate sockets run independently, and wrappers without real EventEmitter hooks or HTTP/2 do not enter it. More than sixteen waiting requests destroys that socket and none of those queued handlers runs. Mounted real raw-socket cases include a delayed earlier valid red-team response followed by a later red-team abandoned upload (`200` then `413`), and a slow unwrapped host-owned reply followed by a main-plugin oversized upload. The host-first case waits 150 ms and requires that the plugin has not reached owner admission while the host-owned response remains pending; it then receives both `200` and `413` in order. A temporary bypass was observed failing that admission count on stock Node v26.13.1. Both replies still arrived on that fixture, so response loss under bypass is not claimed locally; Claude's separate loopback runs reported loss behind slow host responses on other Node versions. The original plugin-to-plugin raw pipeline lost the first `200` locally before any ordering helper existed, and a fast-`413` sentinel still demonstrates its gate. These results cover responses with the tested Node `ServerResponse` ownership behavior and plugin-owned handlers, not host-handler reordering, native desktop transport, or arbitrary proxies. |
| Unlocked Mode and Boost on real keep-alive sockets | Each handler receives a flooded oversized request and a stalled oversized request on a client agent with `keepAlive: true`. Both cases return `413 payload_too_large` with `Cache-Control: no-store` and server header `Connection: close`; the client records closure from the request, response, or their sockets. A later GET on a fresh connection still returns `200`; the separate adapter-precedence cases check that rejected input did not change the prior state. |
| Mounted guard release — `test/host-write-guard.test.mjs` | A real keep-alive flood against `/dsh-purge/apply` returns fixed `413 request_too_large` with `Connection: close`, no host-write diagnostic, and teardown; after the bounded handler exits a later request can enter the guard without `host_busy`. The existing within-budget case remains on the same reused socket after a completed drain. While the large upload's staged reply is still lingering, a concurrent request on a separate connection can still be admitted. The test also drives malformed and oversized requests through the real route wrapper, not just private helpers. |
| Discard retention — `test/http-body.test.mjs` | A child run with `--expose-gc` keeps the reader pending on a stalled post-overflow drain, collects after yielding to the event loop, and counts WeakRefs to 1,000 separately allocated discarded KiB buffers while that pending reader still exists. At least most must already be collectable; only the current in-flight value is intentionally retained. The parent also checks the final bounded abort outcome after releasing the pending iterator. This is GC-dependent coverage in a separate child, not a deterministic heap-size assertion. |

Limits: the post-overflow excess budget is a cooperative drain bound, not an overall transaction deadline or general concurrency limiter. The cumulative receive deadline separately bounds each collector call from entry through completion. A monotonic check also expires the read when synchronous microtasks starve timer callbacks. Transport and host/proxy buffering, native transports, slow headers before handler invocation, queue wait before the handler reads, and already-running or unrelated work are outside it. A complete valid body accepted before expiry proceeds normally, and later filesystem, restart, or handler work is not cancelled. The linger is best effort and unref'd, not a delivery guarantee; a host that ends the response itself or a reset can bypass it. Closing-state gating and per-socket ordering are tested through real plugin wrappers over loopback raw sockets; they do not protect or reorder host-owned routes, coordinate separate sockets, or specify HTTP/2 streams. A queued handler waits without a separate elapsed-time limit; the separate bound is sixteen waiting requests per socket, after which the next request destroys that connection without running and may drop its active response too. Already-running work is not cancelled when a peer disappears, and work continuing after its response settles does not keep the next handler locked. Host-first ordering here is admission timing plus intact `200`/`413` on the local fixture, not proof against lost first replies on every Node implementation. Recovery of an abandoned connection is tested only on loopback Node HTTP; clients must not infer that they can reuse or automatically replay it. Teardown or a closed socket does not cancel filesystem or restart work already running. Time spent receiving bytes up to and including the crossing chunk, transport, host and proxy buffering, and non-Buffer custom streams are not bounded by the byte counter. Timeout tests that use short synthetic settings establish the tested timer/iterator and loopback behavior, not hard real-time delivery under arbitrary load.

#### Wider HTTP failure boundary

The same suite exercises the shared response boundary beyond the three guarded writers. These are real mounted-request cases against a fake host, not destructive host tests or browser renders of the inherited client.

| Area | Assertion |
|---|---|
| Shared input reader | POSTing malformed JSON to all nine mounted body-reading routes, including `/dsh-purge/apply`, and to the outer community route returns the typed `400 invalid_json` payload without parser text or a missing helper. Valid non-object shapes (`null`, arrays, strings, numbers, booleans) return `400 json_object_required` across those routes and do not reach `.op` or other handler logic. An unsupported community operation returns `400 maintenance_operation_invalid`; injected private text is not echoed. An oversized apply body on a real keep-alive Node connection returns fixed `413 request_too_large`, emits no host-write diagnostic, and allows the same socket to carry a second rejected request, which also checks that the guard was released. The bounded Unlocked Mode and Boost reader precedence cases are in the table above. The original malformed/non-object/oversized matrix does not by itself cover every receive-deadline branch; the dedicated unit and mounted timeout cases below cover the main plugin, red-team, Unlocked Mode, and Boost. They do not assert separate behavior for every undersized stream-error path, timer scheduling edge under CI load, or arbitrary network intermediary. |
| Unexpected handler failures | The mounted handlers and exported helper are checked against the shared module-scope responder. Unexpected exceptions map to fixed operation codes/messages and log code-only diagnostics; the outer community, rules, and skills handlers can invoke the helper after leaving the main server closure. Static assertions guard the route mappings and the absence of raw interpolation in the reviewed call sites. |
| Uninstall projection | A failing internal report with sensitive cleanup messages returns fixed `uninstall_failed` text, preserves only boolean step outcomes, count, and surface metadata, and emits generic per-step entries. A successful report keeps its success flag, step outcomes, required restart flag, and controlled restart note. The internal report is not returned by this projection. |
| Restart projection | Raw planner error/note text is replaced with fixed `restart_failed` copy while `ok`, `restarting`, `already`, `manualQuit`, `handoff`, and full-quit flags remain available. Manual-quit instructions, restarting notes, and absent-plan defaults are covered separately. |

Limits: these tests prove the reviewed handler and projection paths. They do not claim every successful response, controlled validation message, nested diagnostic/status object, or dependency log is sanitized. Suppressing a late write does not cancel filesystem work already running, and an uninstall schedule that starts after commit is not made atomic or crash-safe. The cumulative receive deadline covers only collector body collection; it does not add an overall transaction timeout, protect raw or host-owned routes, cover queue wait or header receipt, cancel running work, or supply backpressure across slow readers. The separate excess budget and linger likewise do not impose cross-request backpressure. The restart, update, rewind, and community underlying operations are not invoked against a live installation here.

#### Red-team operation failure boundary — `test/redteam-public-errors.test.mjs`

These seven top-level tests use temporary stores, controlled dependency failures, and mounted HTTP handlers. POC path cases now run against the real production schema and a temporary SQLite store. They do not perform a live workbench update, require network access, or certify every possible database corruption.

| Area | Assertion |
|---|---|
| Public error brand and dispatcher | Reviewed branded validation errors keep their normal controlled message. Unexpected thrown errors return fixed `redteam_operation_failed` text; the optional dispatcher logger receives the original error object for local diagnostics, a throwing logger is contained, and a lookalike with the old global-symbol marker is not public. Mounted HTTP uses the adapter's code-shaped warning and never serializes the native marker, path or cause. Normal valid dispatch results retain their shape. |
| Mounted HTTP compatibility and storage failure | Real loopback requests through the default red-team handler show controlled business results remain HTTP `200` with their normal text and shape. A damaged temporary knowledge database containing non-SQLite text causes a real SQLite failure; the response is the fixed operation failure, the raw marker and SQLite text are absent from JSON, and only one code-shaped warning is emitted. A later deliberate error still returns its controlled result with no additional warning. |
| Configuration and list diagnostics | A temporary platform-configuration file with malformed JSON containing a unique marker loads as `{exists:true}` with fixed `Platform configuration could not be read.` message. Engagement statistics backed by invalid temporary store data yield `stats:null` and fixed `Engagement statistics could not be read.` without the marker. These use temporary files, not a live profile. |
| Probe notes | With `globalThis.fetch` replaced by a test stub (and a real closed local port used for the tunnel refused case), an AbortError-like timeout becomes `timeout >1000ms`, a `TypeError` caused by `ECONNREFUSED` becomes `connection refused`, an unknown coded error becomes `probe failed`, and HTTP `204` becomes `online` with `HTTP 204`. Webshell and tunnel update payloads carry only those projected notes and no unique native marker or private path. This is not a real external scan. |
| Score hints and attack-file reads | A deliberate positive-points error keeps its reviewed score-hint text. An injected ordinary error containing a native marker is replaced by fixed score-failure guidance while both steps are stored. A seeded attack-file row pointing outside the engagement reads as fixed content `(denied or read failed)`, without exposing the outside file's marker. |
| POC path safety | Uses the real `RedteamStore`, its production schema and a temporary SQLite database, plus real temporary files. The malformed-row and negative-path cases run through the same dispatcher and store implementation as normal operations. External absolute and `../` targets and a supported symlink outside the root are refused without importing content or creating their target directories. Valid relative and absolute inside-root imports round-trip, and a valid update persists. A seeded traversal row cannot overwrite its external file; corrupted sibling-prefix, `.` and empty-code rows can be deleted from the database with `removed_files:0` while the external file or POCs root content remains. A normal row delete removes its confined directory. These cases rely on the production lexical/link assertions and no-follow tree removal, with symlink cases conditional on host support; they are not schema validation, an atomic race guarantee, or a sandbox. |

Limits: the unexpected-error tests cover the injected and reviewed native failure shapes, not arbitrary third-party methods. Explicit branding is a deliberate trust decision at each reviewed throw site; interpolating native text into a branded message would still disclose it. The dispatcher's direct `onFailure` callback receives the original error by design, so its logger is trusted with local detail; only the HTTP adapter's warning is code-shaped. Returned fields require individual classification; tests do not prove that every inherited method, stored engagement/report/evidence record, caller identifier or host-generated metadata is safe to share. Database, filesystem and symlink behavior is exercised only in these temporary/injected cases and on the tested platform; race conditions and OS-level process confinement are not established here.

#### POC knowledge schema and migration — `test/redteam-knowledge.test.mjs`

These six top-level tests initialize real temporary SQLite stores through the production DDL and migration path. Five begin from an absent POC table, an existing empty database file, or a controlled legacy/incompatible table; the fallback case also uses a fresh child process. They do not substitute an in-memory test schema for production DDL.

| Area | Assertion |
|---|---|
| Fresh schema and mounted lifecycle | The real default handler and a real temporary store complete `pocSave`, `pocGet` by ID/code, filtered `pocSearch`/`pocList`, `pocUpdate` of tags/verification/content, `pocUse`, `pocStats`, and `pocDelete`. The file body changes on disk, verified changes affect search/stats, reuse increments the counter and target, category and named engagement totals appear, deleting removes the confined file directory, and a missing key becomes the controlled not-found result. No warning is emitted. |
| Empty file and compatible legacy migration | An existing zero-byte database initializes with all 28 POC columns. A legacy fixture lacking the five later columns keeps its row, inline content and searchability; migration adds those columns and the dependent indexes, infers the known legacy category, accepts a new save, and remains correct after reopening. |
| Incompatible existing table | A minimal pre-existing POC table missing required base columns is refused before any DDL, index or FTS table is added. Read-only inspection after repeated dispatch pins the same seven columns, the original row and POC table as the only non-internal schema object. Dispatch returns only the fixed generic failure and reports the ordinary internal schema error through the test callback. |
| Statistics and search bounds | Seeded null, empty and explicit `other` categories combine into one `other` bucket; totals, verified and reuse counts are checked. Provenance groups by a nonempty name, otherwise engagement ID, otherwise the unmarked label. A negative limit and a positive fraction below one clamp to one row, another fraction floors to one, and a large limit is accepted. |
| FTS5 fallback in a fresh process | With `REDTEAM_NO_FTS5=1`, a separate Node child creates the real store, saves, searches by substring, updates verification, marks reuse and deletes through the fallback path. |

Limits: these cases establish the tested fresh, empty, compatible-legacy and incompatible-schema paths on the temporary stores and local SQLite build. They do not attempt forensic repair of arbitrary corrupt databases, preserve every possible unknown constraint or trigger, prove concurrent migration atomicity, or supply automatic backup/restore. The optional full-text path remains manually synchronized rather than trigger-maintained; legacy category inference remains best-effort existing migration behavior. Transport, remote probes and live workbench mutation are outside this suite.

#### Red-team HTTP boundary and shared authority — `test/redteam-ui-http.test.mjs`

These cases mount the real default `/redteam/api` handler and real plugin wrappers on a loopback HTTP server backed by a fake host and in-memory owner admission. They do not mutate the live workbench or drive a packaged desktop shell.

| Area | Assertion |
|---|---|
| Authority parsing and browser policy | Loopback forms, mapped IPv4, trailing dot, invalid ports, configured/bound trusted hosts, absent Origin, exact matching HTTP(S) authority, cross-site fetch metadata, opaque/non-HTTP(S)/malformed origins, wrong ports and loopback scheme mismatch are exercised directly and through real mounted requests. The red-team endpoint no longer exempts loopback from the fence; a denied request still reaches owner admission first, writes no workbench data, and returns fixed `403 cross-origin blocked` with `Cache-Control: no-store`. |
| Authentication, method and media type | Anonymous calls use the existing owner-admission rejection. An authenticated non-POST receives fixed `405 POST only`; admitted JSON requests with missing or unsupported content types receive fixed `415 unsupported_media_type`. Successful mounted tests record the shared server socket identity; rejected authorities and media types do not get treated as successful workbench operations. |
| Normal result compatibility | An admitted request with no selected engagement gets the existing structured `{ok:false,error:...}` business result and ordinary JSON content type. A read-only operation retains its normal successful arrays/stats shape; a missing skill keeps its usual controlled business response without a filesystem failure message. Mounted calls do not perform a live update or other destructive work. |
| Fixed input and failure boundary | Empty input retains `{}`. Malformed JSON and non-object shapes return fixed `400` replies. Injected async-iterable failures, including an `EIO` error and a request missing its async iterator, return fixed `400 invalid_body`; these are not a real TCP reset or a live filesystem failure fixture. An injected unexpected workbench error returns fixed `500 redteam_operation_failed` with code-only logging. Missing, path-like and linked skill names retain their normal controlled business errors without a read-failure warning; the dedicated filesystem-boundary cases are described next. The fixed `skill_read_failed` fallback projection for an actual file-read error remains reviewed source behavior, not exercised by these tests. A failing writer after a response is committed does not get a second reply or transform the primary exception into raw text. The unified dispatcher and its public validation, unexpected-error, and returned-diagnostic coverage are described in the red-team operation failure boundary subsection above; this route-level suite still keeps normal controlled results compatible. |
| Bounded bodies and closing state | A completed upload just over `8 MiB` gets `413` and the same keep-alive connection carries a later `405`. A flood beyond the excess budget plus a pipelined valid request gets a single fixed `413`, `Content-Length`, `Connection: close`, no second HTTP reply, and no owner-admission call for the successor. Direct fake-socket coverage checks a previously marked socket before owner admission, and a rejected pre-header terminal fixture adds no new closing mark of its own. |
| Receive timeout — main host-write suite, red-team suite, Unlocked Mode and Boost suites | A real raw-socket request to the mounted main plugin leaves its JSON body unfinished. It receives only the fixed `408 request_timeout` with `Connection: close`, `Cache-Control: no-store`, and the fixed body length after the default ten-second deadline; a fresh connection then reaches the handler normally. A default red-team factory configured with a short timeout test seam receives the same terminal reply for an unfinished authorized body before any operation is admitted; a fresh connection then gets `200`. Dedicated real HTTP tests for Unlocked Mode and Boost send an unfinished JSON edit that would otherwise be valid and change state (`expectedRevision` supplied for Unlocked Mode; the opposite enabled boolean for Boost), using a short test seam. Each receives `408 request_timeout`, `Connection: close`, `Content-Length`, `Cache-Control: no-store`, and the fixed message; both settings remain unchanged, diagnostics stay empty, and a fresh GET returns the original state. These cases cover incomplete bodies without asserting every proxy or transport behavior. |
| Ordering across plugin routes | The mounted real plugins hold a red-team `probeSessions` response until asserted started, then send an oversized red-team upload whose abandoned drain tries to stage `413`. The later request has not reached its handler while the first reply is pending; releasing the first yields the pinned `200` then `413`, with `probeSessions` invoked only once. A separate slow, unwrapped host-owned response is followed by a main-plugin oversized upload; after 150 ms owner admission is still zero, then both responses arrive in order. The latter timing assertion failed on a temporary bypass; losing the first reply there was not reproduced on local Node v26.13.1. Other mounted cases pin terminal cross-route gating in both directions and the fast-`413` sentinel. These are plugin-wrapper and observed ownership-handoff guarantees, not coverage of reordering host handlers, native desktop networking, or all Node versions. |

#### Bundled-skill reads and direct-import aliases — `test/redteam-ui-http.test.mjs` and `test/skills-import-guard.test.mjs`

The mounted cases use the real default red-team handler with its filesystem fallback, a temporary outside Markdown file containing a unique marker, and two supported file links inside the bundled directory (one to the outside file and one to an internal bundled file). The direct-import case creates a temporary home with an existing installed skill and a directory alias to it, then also imports an ordinary separate external directory. No live profile is changed.

| Area | Assertion |
|---|---|
| Fallback `skillRead` boundary | A relative traversal with and without `.md`, `../../README`, a backslash traversal, an absolute external Markdown path, and a NUL-containing name return HTTP `200` with no-store JSON and only the ordinary missing-skill error. None contains the private marker. The valid `nuclei-scan` and `nuclei-scan.md` requests still return their bundled content and expected name. When file symlinks are supported, external and internal linked entries likewise return the missing-skill result; unsupported-link hosts emit a test diagnostic for that optional branch rather than claiming it ran. |
| Fallback catalog | When both temporary file links were created, `skillCatalog` omits their stems, never includes the external marker, and still includes every remaining regular `.md` entry in the bundled directory. It does not claim to sanitize a host-provided skill reader, inspect non-Markdown resources, or prevent check-to-read races. |
| Direct profile import | On a host supporting directory symlinks or junctions, `importFromPath()` called with a temporary alias into `$DSH_HOME/skills` rejects with `Cannot import from $DSH_HOME/skills itself` before delete-then-copy. The existing target file is byte-for-byte unchanged and no alias-named skill is installed. A separate external directory still imports into `$DSH_HOME/skills` with its content. Unsupported link hosts skip this case. |

The default `npm test` script includes the new direct-import test, and the curated release-safety list includes `lib/skills.js` alongside the reviewed docs and source. These tests do not exercise a host-owned skill reader, a mounted HTTP direct-path import alias, concurrent rename/link swaps, or a packaged desktop profile.

#### Filesystem skill containment — `test/redteam-skill-boundaries.test.mjs` and `test/redteam-ui-http.test.mjs`

Round 30 exercises the shared availability helpers on disposable directories and adds a real mounted fallback case. The three direct-reader/catalog tests run everywhere; the configured-alias and file-link assertions run only where that link type can be created and otherwise emit a diagnostic or return early. No live skill service or profile is used.

| Area | Assertion |
|---|---|
| Name validation and same-name lookup | Traversal with either slash, embedded separators, colon/drive and stream syntax, absolute input, empty, dot segments, NUL, non-strings and symbol values return no candidate. A local skill checked against a temporary sibling containing a private marker stays available without exposing that body, sibling path or a shadow warning. |
| Ordinary candidates | Flat `alpha.md` and nested `folder/SKILL.md` keep their existing lexical paths and content. The root-level `SKILL.md` fallback keeps its expected content, and a missing name returns no candidate. |
| Bundled and official catalogs | Temporary `DSH_HOME` roots include regular bundled and official skills plus supported file symlinks to an outside private marker. The regular entries retain content, names, library and resource-base shape; the linked entries are omitted, no returned entry body contains the outside marker and no returned path equals the outside target file. |
| Configured directory alias | A junction on Windows or directory symlink elsewhere points to a real configured root containing regular flat and nested skills. Those skills read successfully under the alias path. A junction or directory link placed below that root, and a traversal-shaped same-name request, return no candidate and do not expose the outside body. |
| Mounted official fallback | Through the real authenticated default handler, `skillCatalog` includes a temporary regular official entry and excludes its supported linked peer; `skillRead` returns the regular body with its expected official library and `dsh` provider, while the linked name returns the ordinary missing-skill result and raw replies omit the outside marker. |

The suite is listed in the default and curated release-safety runs. These checks are not a test of host-provided skill readers, non-Markdown resources, hard-link rejection, file-size limits, content review or an OS read fault. The helper returns a lexical path after checking existing components, so a concurrent link swap is not excluded.

#### Folder-tree skill import staging — `test/skills-import-guard.test.mjs`

Round 20 adds direct production `importFileTree()` cases against temporary homes and filesystem trees, plus a real loopback check in the host-write suite. These use temporary state and do not change a live profile.

| Area | Assertion |
|---|---|
| Valid canonical names and content | A mixed tree with `./SKILL.md`, `notes..v2.md`, `./refs/guide.md`, a backslash-separated Unicode text asset, a dotfile, an empty text asset, and a non-empty base64 binary asset (`[0,1,2,255]`) imports into the temporary home. Installed text and Unicode content and binary bytes round-trip; interior double dots are not treated as traversal. |
| Preflight name failures | Traversal, rooted/absolute and drive paths, ADS colons, reserved device names, trailing dots or spaces, controls, Windows-illegal characters (angle brackets, double quote, vertical bar, question mark, asterisk), empty names and dot-only segments return plain fixed `Invalid folder path` without exposing the host temporary root. A valid first entry followed by a wildcard-invalid one leaves no installed tree. |
| Canonical and directory collisions | Duplicate slash/backslash and leading `./` spellings, plus file-before-directory and directory-before-file conflicts, return fixed `Invalid folder path` before staging. A pre-installed sentinel skill remains byte-for-byte unchanged and the colliding tree is not installed. |
| Case-insensitive filesystem aliases | On a filesystem where `.case-probe` and `.CASE-PROBE` name the same file, a pre-installed skill survives attempts with `SKILL.md` plus `skill.md`, and with a `refs` file plus `REFS/child.md`. Exclusive staging writes map the collision to fixed `Invalid folder path`; this test reports a skip on a case-sensitive host. |

The default test runner includes this suite, and the curated release-safety list includes its source and `lib/skills.js`. The mounted regression in `test/host-write-guard.test.mjs` sends a tree containing a valid first entry and a wildcard-invalid later entry to the real main-plugin `/dsh-purge/skills` handler: it receives fixed HTTP `500` `skills_request_failed` with no raw path, direct message or private marker, and a status request confirms the first entry was not installed. A subsequent portable tree imports with HTTP `200`. Direct cases cover plain `importFileTree()` errors; HTTP cases cover the outer projection separately. These tests do not exercise a host-owned skill reader, direct-path alias through HTTP, concurrent rename/link swaps, all filesystems, injected native I/O failures or a packaged desktop profile.

#### Version and update controls — `test/redteam-update-http.test.mjs`

Round 22 mounts the real default workbench handler on loopback with a temporary profile and injects only read-only `updateDeps`. Every subprocess and GitHub reply is a local fixture; no package manager, installer, network registry, or restart runs.

| Area | Assertion |
|---|---|
| Side-effect-free refusal | `updateApply` returns the exact disabled payload with `installed: false` and `restarting: false` for absent, semver, shell-metacharacter, and file targets. The throwing dependency traps are never called and the temporary profile has no new log or restart artifact. |
| Registry and network failures | A nonzero process result, invalid successful stdout, rejected/throwing lookup, and malformed or prerelease GitHub tags yield only fixed text. Markers placed in stdout, stderr, error messages, paths, and unexpected tag suffixes never appear in the response. |
| Valid read-only results | Injected npm stdout with a quoted optional-v version returns a clean version, and a pnpm lockfile selects pnpm with the same fixed argument vector. Stable GitHub tag fallback selects the highest numeric stable version, reports update availability and a locally newer unpublished build with clear notes. |
| Source-linked and package identity cases | The initial version status for a source-linked temporary profile returns manual guidance and a running-agent warning without invoking lookups; apply still refuses. Six invalid installed identities, including shell text, a flag-like name, an incomplete scope, newline, an oversized scoped name, and a non-string, are rejected before any dependency runs. |

The default suite and curated release-safety source list include this file and `lib/redteam/ui.js`. The cases establish the injected-dependency API contract only. They do not launch the inherited update implementation, install a package, contact npm/GitHub, or prove behavior of the packaged desktop shell. The prebuilt client code is unchanged; its response handling is inspected as compatible, not browser-tested here.

#### POC knowledge persistence — `test/redteam-poc-persistence.test.mjs`

Round 23 exercises the direct `RedteamStore` methods on disposable roots with real SQLite files. Tests close their database handles before removing temporary directories and never mount a live profile. A deliberately malformed existing `poc_fts` table supplies a deterministic reindex error; this is fault injection for rollback logic, not a real corruption survey or an operating-system fault simulator.

| Area | Assertion |
|---|---|
| Portable filenames | Dot/dot-dot, nested paths, colon/ADS-like suffixes, forbidden characters, controls/C1, trailing dot/space, reserved device names with or without extensions, and 256-character names throw the branded fixed validation error before creating a POC directory or body. Ordinary double dots inside a name, `CONSOLE.txt`, multi-digit device-like names, and Unicode names still save and read back. |
| Search union and fallback | Removing one row from `poc_fts` leaves it discoverable by its content substring; a row returned by both sources appears once; dropping the optional table leaves reads working through `LIKE`. |
| Insert rollback | A malformed existing index makes save throw a native index error; no POC row is stored, the destination body is absent, and no hidden staging file remains. |
| Update rollback | After rewriting body content fails at reindex, the title, timestamp and content in SQLite still equal the pre-update row, the old body bytes are intact, and hidden staging files are gone. |
| Delete rollback and optional absence | A damaged existing index aborts deletion and keeps both row and body. With the optional table dropped, deletion removes the row and directory without a missing-index exception. |
| Missing index and inherited path | Dropping `poc_fts` still permits a later body rewrite. An injected legacy stream-like stored path permits a metadata-only title update, but a new content write throws the fixed validation error and leaves the old body unaffected. |

The default test runner and curated release-safety list include this file. Coverage establishes handled single-process failures only; it does not inject OS-level write/rename failures after replacement or prove crash, power-loss, cross-process, or external-filesystem safety.

#### Role prompt state — `test/redteam-prompt-state.test.mjs`

Round 24 opens real `RedteamStore` profiles only on disposable temporary roots and calls exported store methods and `dispatch()` directly. No HTTP socket, desktop client, live profile or concurrent writer is exercised. Prompt-directory snapshots include file names and bytes; malformed manifests are injected only into the temporary profile.

| Area | Assertion |
|---|---|
| Role admission | Prototype/inherited names including `toString`, `constructor`, `__proto__`, `hasOwnProperty` and `valueOf`, array names, an empty or unknown role, a number, object and symbol are refused for save and supplied-role reset with the branded `unknown role` error. Both direct store and dispatcher checks leave every prompt-directory name and byte unchanged. |
| Content type and normal lifecycle | Object, array, number and boolean content are refused with the branded string-only error and no file change. Saving Unicode custom text on `recon` and custom text on `internal` still works; individual roles and all six together reset to defaults, with canonical default entries restored in the manifest. The default table keeps the same six own roles. Omitted/null reset still restores all six, while omitted/null content stores an empty string and removes the role's default fingerprint. |
| Manifest recovery | Malformed JSON and non-object/array/null manifests, plus foreign `__proto__`, `constructor`, `toString`, numeric and invalid-hash values, normalize without prototype pollution. A successful default refresh rewrites the canonical six-hash baseline; a direct write of a foreign-key object keeps only its valid own role hash. A customized recon prompt paired with an invalid fingerprint survives refresh byte-for-byte, remains available through listing, and is classified as user-authored rather than overwritten. |

The default test runner and curated release-safety list include this file. These cases do not inject a failed or concurrent manifest write, remove pre-existing prototype-named files, test OS-level file faults, or prove behavior of a packaged desktop profile. They establish direct helper and dispatcher behavior; the existing public-error HTTP suite covers mounted projection.

#### Stage schema migration — `test/redteam-stage-migration.test.mjs`

Round 25 opens real `RedteamStore` SQLite files only on disposable temporary roots. It injects legacy stage rows into closed temporary stores; no real profile is modified. Both legacy target titles and an unknown residue code are exercised, followed by reopening and checking the exact five default stage codes, restored names, and idempotent seeding.

| Area | Assertion |
|---|---|
| Original legacy target title | A store with retired codes, a `target` row titled `靶标系统权限`, and `retired-unknown` residue migrates to exactly `recon`, `internet`, `boundary`, `internal`, `target`; target is restored as `engagement access`, and seeding the same engagement again reports zero inserted rows. |
| Inherited localized title | The same migration test with `target system privileges` removes that exact legacy target title and all residue, restores all five current defaults, and reports no additional seeded rows on the next seed call. |
| Customized canonical stages | A fresh store with a custom target name and goal plus customized recon name keeps those fields while an injected unknown residue row is removed; two close/reopen cycles preserve the same five stages and custom values. |

The default runner and curated release-safety list include this suite. Tests close database handles before temporary-directory cleanup. They inject stored rows and success-path migrations only: they do not cover migration SQL failure, concurrent writers, real profile upgrades, evidence attachment operations, arbitrary database recovery, or packaged shell behavior.

#### Evidence attachment persistence — `test/redteam-attachments.test.mjs`

Round 26 opens real `RedteamStore` SQLite profiles only on disposable temporary roots and closes every handle before cleanup. The suite uses real file descriptors, buffers and SQLite triggers rather than mocked filesystem successes. It covers eight top-level cases:

| Area | Assertion |
|---|---|
| Screenshot happy paths | New exclusive files preserve real PNG and JPEG-like bytes, metadata, hash, byte count and MIME; deleting the owning row removes the file after commit. |
| Screenshot name ownership | A supplied duplicate or orphan file, and on case-insensitive hosts a case-only alias, cannot overwrite existing bytes; a refused input leaves no new row or cleanup of another file. |
| Screenshot SQL abort | A real `BEFORE INSERT` trigger refusal removes only the file opened by that call; supplied and generated retry names are owned by the failed operation. |
| Screenshot deletion outcomes | A real `BEFORE DELETE` refusal keeps row and bytes. After a committed delete, missing, shared and unlink-failure cases return accurate additive flags; a tampered unrelated row does not retain an innocent file. |
| Attack-file transaction | A replacement swaps bytes with its row; real `BEFORE INSERT` and `BEFORE UPDATE` refusals restore the old row and body. |
| Attack-file path collisions | Raw targets reducing to one path are refused instead of overwriting another row; distinct names sharing one slug keep their own bytes. |
| Serialized concurrent writer | A child Node process stages an attack file while the parent holds `BEGIN IMMEDIATE`; after the parent commits a colliding row, the child awakes, rechecks under its own write lock, rejects with the fixed public error and preserves parent bytes and row. |
| Links and size limits | Text, base64 and path inputs over `8 MiB`, and a sparse `64 MiB` path source, are refused. Path sources are checked for regular-file type and logical size before reading; text and base64 inputs are rejected after Buffer conversion or decoding. Replacing a hard-linked destination preserves the outside file, directory sources and linked source or destination path components (conditional junctions on supporting hosts) are refused without modifying outside bytes, and reading linked legacy screenshot or attack-file paths is refused. |

The suite is registered in the default runner and curated release-safety source list. It mounts no HTTP route or desktop client, touches no live profile or downloaded sample, does not inject operating-system read/write/unlink faults or crashes and does not prove recovery after `SIGKILL` or power loss. `deleteShot()` can legitimately return a deleted row with failed post-commit cleanup; retry safety and hidden-file cleanup after such failures remain operator-visible limits.

#### Platform configuration and settings state — `test/redteam-config-state.test.mjs`

Round 27 uses disposable temporary profiles and a real Node HTTP server bound to loopback around the extracted `createRedteamApiHandler()`, with a controlled owner-admission fixture. It writes no live profile and launches no desktop or browser client. The suite covers seven top-level cases:

| Area | Assertion |
|---|---|
| Unreadable platform state | Invalid JSON, truncated input and non-object top-level values load the existing unavailable default and refuse direct and dispatcher saves with the fixed branded error; original bytes remain untouched. |
| Valid platform updates | Partial notes edits preserve unrelated fields, custom tool paths, environment whitespace and adapt flags; toolkit assignment and valid `tools`/`env` updates save; wrong-shaped roots, maps or values and reserved own keys are refused without changing bytes or polluting `Object.prototype`. |
| Platform read isolation | A valid top-level file with reserved or non-string entries inside `tools`/`env` still loads without those entries; a successful notes-only save omits them on disk and retains supported string entries. |
| Unreadable settings | Invalid JSON, truncated input and non-object values read as the empty fallback but refuse writes with the fixed branded error and unchanged bytes; malformed or reserved-key patches are also refused directly. |
| Valid settings state | Partial edits preserve ordinary custom keys (including an existing nested object) across subsequent agent-limit updates; accepted agent limits are clamped or defaulted while wrong-shaped values and top-level reserved keys are refused. |
| Real filesystem read failures | A directory placed at the actual configuration or settings file path produces unreadable fallback reads and branded refusal from every corresponding writer; the directory and its entries remain unchanged. |
| Mounted HTTP boundary | Four corrupt-file operations each return identical generic HTTP `500 redteam_operation_failed` and `cache-control: no-store` without fixture paths or embedded values (the handler logs code-shaped warnings at runtime, not asserted by the test). After repairing files, valid platform and agent-limit saves return `200` alongside preserved custom state. |

The suite is registered in both the default runner and curated release-safety list. The HTTP fixture proves wrapper behavior for the controlled principal and real Node request parsing, not a live DSH owner session. It does not inject permission-denied or disk-full errors, fail the atomic writer, race concurrent writers, simulate crash recovery, contact a model, or validate the prebuilt desktop UI. Direct helper validation errors and mounted generic `500` responses are intentionally different surfaces; see [Security model](SECURITY_MODEL.md) for the remaining trust boundaries.

#### Host control route failures — `test/host-control-routes.test.mjs`

Round 28 runs the real main-plugin route installer over a fake owner-admission host and a Node loopback HTTP server. A single keep-alive client reuses one socket. The suite uses disposable `DSH_HOME` directories and covers four top-level cases:

| Area | Assertion |
|---|---|
| Audit normal behavior | Empty state returns an empty list; logged records come back newest first and honor `limit`; the client reuses its socket; `POST` returns `405` with the GET allowance and does not change log bytes. |
| Audit failure projection and recovery | A directory at `audit.jsonl` returns the fixed `500 audit_read_failed` reply without the private path or native diagnostic. Removing it recovers to an empty list on the same socket. A hard link to an outside file is also refused without returning its marker content, and the outside bytes remain unchanged. |
| Drill authorization normal behavior | `GET` returns the existing always-granted stub fields including `path`. `POST` replaces an existing valid grant with a timestamped JSON record and leaves no temporary sibling. `PUT` returns `405` and changes nothing. |
| Drill failure preservation and recovery | A regular file where the parent directory belongs yields the fixed `500 drill_grant_update_failed` reply without native diagnostics or path and leaves its bytes. With the destination replaced by a non-empty directory, the same failure leaves the directory and sentinel intact and leaves no temporary files. After removing that directory, a POST on the same socket succeeds. |

The suite is registered in both the default runner and curated release-safety list. It exercises real Node request parsing and the real route wrapper with a controlled principal, not a live DSH owner session or packaged desktop client. It mounts no real host work, does not inject permission-denied, disk-full or rename faults, and asserts neither warning text nor every possible malformed URL. It does not cover a hard-linked grant destination, concurrent writers, parent-directory-pinned reads, an externally oversized audit file or process-kill recovery.

#### Scoring evidence preservation — `test/redteam-score-persistence.test.mjs`

Round 29 opens real `RedteamStore` SQLite profiles only on disposable temporary roots and uses real SQLite triggers, filesystem obstructions and a conditional directory link. Its eight top-level cases cover:

| Area | Assertion |
|---|---|
| Archived purge and idempotence | Retired legacy and built-in rows with evidence are archived as JSON with their points and hits, including Unicode evidence, before removal. Current built-in and operator custom points and custom hits remain; a second seed and board read are idempotent, and the purge returns its relative `archiveFile`. |
| Distinct exclusive archives | Separate purge/seed cycles create four different timestamp/random archive names; no archive overwrites an earlier one. |
| Archive obstruction and recovery | A regular file where the `runs` directory belongs makes archiving fail. Legacy rows and hits stay readable, the seed reports `archiveFailed`, and the board summary exposes `legacyArchiveFailed`; removing the obstruction permits a retried purge that archives and removes them. |
| Linked archive directory | A directory junction or symlink to an external directory is refused when supported by the host; legacy rows/hits remain and the external directory is not used for archive writes. |
| SQL delete rollback and retry | A `BEFORE DELETE` trigger aborts point removal after hit deletion and archiving have run. Both tables roll back to their rows, the already completed archive remains as an extra copy, and retry after dropping the trigger succeeds with a second archive file. |
| Backfill and metadata errors | One trigger rejects the built-in backfill update; a separate `BEFORE UPDATE OF name` trigger rejects metadata synchronization after backfill. Each SQL error propagates to the direct caller instead of being swallowed. |
| Custom delete transaction | A delete trigger rolls back prior hit removal and keeps the custom point. After recovery, deletion returns `{deleted, deletedHits: 2}`, removes all its hits, preserves a built-in point, and keeps branded errors for built-in or missing point IDs. |

The default runner and curated release-safety list include this suite. Cleanup closes SQLite and removes temporary roots. These are direct store tests: no HTTP route, desktop client, live profile, external concurrent writer, `SIGKILL`/power-loss simulation or disk-full fault is exercised. Seeding does not wrap missing-point insertion or metadata sync in the purge transaction; an archive file can legitimately remain after SQL rollback, and cleanup errors are not exposed through scored-list summaries.

#### Offense Kit payload library state — `test/offense-payloads-state.test.mjs`

Round 31 calls the actual filesystem-backed payload helpers with disposable `DSH_HOME` trees and registers the real offense payload tools against a fake registrar. Six top-level cases (23 tests including subtests) cover the files beneath the local temporary directory only. The file-link and directory-junction cases run where the host supports their creation and otherwise emit a diagnostic and return early.

| Area | Assertion |
|---|---|
| Absent library and valid edits | The fixture confirms `library.json` is absent before loading; the source's empty-store path does not create it. Saving a custom entry and built-in override, hiding a built-in and deleting a custom entry round-trip through reload. Hiding removes the override key, the custom entry is absent after deletion, and timestamps/defaults remain usable. |
| Invalid documents and file type | Sixteen separate fixtures cover malformed JSON, non-object roots, wrong-shaped `overrides`/`custom`/`hidden` and reserved override keys. Load, list, save and delete throw the same fixed error without changing library or sibling bytes or adding temporary files. A directory at the library path is refused by all four helpers and remains intact. |
| Legacy defaults and reload | A valid document with only a custom row and an unknown top-level field supplies empty missing defaults. Deleting a missing ID changes no custom/hidden content, and a later custom update preserves `created_at` and reloads with one library file and no temporary sibling. |
| Supported file link | A file symlink at `library.json` to an outside valid document is refused by load/list/save/delete; the error omits the root path, the external bytes and link remain unchanged, and no temporary file appears. This branch is conditional on link support. |
| Supported directory link | A directory junction on Windows or directory symlink elsewhere replaces `payloads` and points at an outside directory. All four helpers fail with fixed text and no root path, the external library bytes and sole entry remain unchanged, and the link is still present. This branch is conditional on link support. |
| Tool wrapper and manual recovery | With truncated JSON, `offense_payload_list`, `offense_payload_get`, `offense_payload_save` and `offense_payload_delete` return parsed JSON `ok:false`, the exact state message and `error_kind:"failed"`, omit the payload directory and leave bytes unchanged. After replacing the fixture with a valid empty library, save and list succeed through the wrapper without leftover temporary files. |

The suite is registered in both the default and curated release-safety runs. It does not inject failures after exclusive staging, assert actual mode bits or `fsync` behavior, test hard links, ancestor links or file-size limits, validate all nested row semantics, or exercise concurrent writers/link swaps, process crashes, a live profile, desktop shell or model. Tool calls in the wrapper case are direct fixture calls, not executed payloads.

#### Role prompt file boundaries — `test/redteam-prompt-boundaries.test.mjs`

Round 32 opens actual disposable `RedteamStore` profiles and calls store methods and `dispatch()`. Five top-level cases keep all fixtures under temporary roots, close SQLite handles and remove the trees during cleanup. Supported file-symlink cases run only where the host creates those links; unsupported creation emits a diagnostic and returns early.

| Area | Assertion |
|---|---|
| Linked role file | After saving a customized sibling plan, replacing `recon.md` with a file link to external bytes is refused by listing, refresh with and without force, save, single reset and reset-all through direct or dispatcher calls. The branded public message and stack omit the external marker and path; external bytes, healthy sibling and manifest stay intact and no recovery backup appears. |
| Dangling role link | With `plan.md` linked to a nonexistent external target, directory listing, refresh, save and reset calls refuse it without creating the target, changing healthy sibling files or adding backups. The public refusal does not disclose the outside path. |
| Damaged manifest paths | An existing regular manifest replaced by a link to invalid external bytes is refused by manifest read/write, listing, refresh, save and reset paths without changing the target, healthy roles or siblings. Replacing it with a dangling link refuses creation through read, save and refresh paths and leaves the target absent. |
| Directory obstruction | A directory at the recon role or at the manifest path is refused by the relevant reads and writes. Reset-all does not reset the other five healthy role files or add backups when preflight finds the obstruction; a fresh profile also checks a directory at the manifest path. |
| Regular recovery copy | A customized regular role survives a forced default refresh as exactly one `.bak-*` copy beside it, with the default written to the role and the manifest updated. Repeating forced refresh with unchanged content creates no additional backup; a healthy regular role remains readable. |

The suite is registered in both the default runner and curated release-safety list. These are check-time filesystem and direct-dispatch tests: no HTTP handler, tool registration or model invocation is exercised, and there is no injected read/write/copy failure, deterministic backup-name collision, POSIX mode assertion, hard-link or ancestor-link test, concurrent writer or link swap, process crash or live-profile/desktop run.

#### Evidence ledger snapshot integrity — `test/redteam-evidence-ledger.test.mjs`

Round 33 uses the real `EvidenceLedger` and a fresh in-memory SQLite `DatabaseSync` handle for five direct cases. The suite is registered in both the default runner and curated release-safety list.

| Area | Assertion |
|---|---|
| Normalized round trip | Parameters with undefined, function, symbol, bigint, `NaN`, both infinities, `-0`, a sparse array and a `Date`; special result and limitations values; and reversed supporting IDs produce one observation. The stored snapshot contains only the documented JSON-safe conversions, both original and read-back inputs verify, duplicate identity ignores supporting-ID order while the first stored order remains, list/count helpers see the row, and raw SQLite holds one row. |
| Legacy identifier | An ordinary observation with nested scan parameters/result, limitations and supporting IDs produces the exact identifier measured from the previous implementation; it remains readable and verifies. |
| Claim upgrading and rollback | Normalized claim recording resolves undefined parameters to `null`. A circular verified result throws the fixed error, with evidence/link counts and unresolved-claim count unchanged. A later JSON-safe upgrade succeeds, stores the normalized verified result, records the verifying agent and original source, and reduces the unresolved count. |
| Invalid metadata and cycles | Null/array roots, circular parameters/result/limitations, a throwing parameter getter, numeric or bigint `source_agent`, and undefined, bigint or sparse-hole supporting IDs each return the expected `ok:false,error` and leave the evidence table empty. Repeated references to one shared non-cyclic object are accepted in parameters and result. |
| Tamper detection | Changing a stored result through raw SQLite SQL makes `get()`, `list()` and `verify()` reject the row with an evidence-integrity mismatch. |

These fixtures exercise the ledger implementation and real SQLite in memory only. They do not mount HTTP, register or call the tool wrapper, invoke a model, use a durable profile directory or live desktop host, test `UnknownRegistry`, repair historical inconsistent rows, or inject concurrent writers, disk faults, process crashes or power loss. The throwing-getter case confirms that the caught message is returned by `record()`, not that caller-provided exception text is redacted.

#### Transactional bundle import — `test/redteam-import-bundle.test.mjs`

Round 34 uses disposable real `RedteamStore` databases and a separate raw SQLite handle for five top-level cases. The suite is registered in both the default runner and the curated release-safety list.

| Area | Assertion |
|---|---|
| Complete import | A rich bundle with a scan session, segment, asset, name, port, service, fingerprint, observations and explicit edge returns one scan ID and the expected counts and stats. The raw database holds one scan with `finished_at: null`, the stored segment/asset/port/service rows, five observations and two edges (one auto-created). |
| Later invalid asset | Appending a second asset with no IP throws a native SQLite constraint or binding error (`NOT NULL` on Node 26, a binding `TypeError` on Node 22); all nine counted relational tables are empty and stats report no inventory. |
| Invalid port and retry | A string port that fails insertion rolls back every row. A subsequent valid direct import on the same store commits scan ID 1 and its asset. |
| Invalid edge and dispatcher retry | Setting an explicit edge source kind to `null` rolls back the earlier valid asset writes. Retrying a complete rich bundle through `dispatch()` succeeds with one explicit edge and scan ID 1. |
| Trigger rollback | A persistent `BEFORE INSERT ON port` trigger using `RAISE(ROLLBACK, ...)` throws its original message instead of a rollback-state error. All counted tables remain empty; after dropping the trigger, a valid import succeeds. |

These tests call the real store directly, with one dispatcher retry, against temporary on-disk SQLite databases and a raw connection for queries and trigger setup. They do not exercise `asset_fts`, mounted HTTP, the registered tool wrapper, nested caller transactions, concurrent processes, injected disk/OS faults or crash and power-loss recovery.

#### Rules reset and recovery backups — `test/rules-reset.test.mjs`

Round 35 uses disposable temporary profiles and direct calls to the real `lib/rules.js` helpers. Six top-level cases are registered in both the default test runner and the curated release-safety source list.

| Area | Assertion |
|---|---|
| Regular backups | Valid backups for both instruction targets restore the exact original bytes in target order, consume both backups and clear state while leaving the separate rule library intact. |
| No-backup behavior | Without a backup, an unmodified active rule file is removed with state; a modified target is retained and reported as skipped while state is cleared and the rule library remains. |
| Non-regular backup preflight | A directory at the backup path is refused and leaves the active rule bytes, state bytes, directory backup and its sentinel untouched. When the first target has a valid backup and the second has a directory backup, refusal happens before the first target is restored or its backup consumed. |
| Supported file links | Where the host supports file symlinks, a backup link to an external file is refused without changing the target, state or external contents, and a dangling backup link is refused without creating its missing destination. Unsupported-link codes record a diagnostic and return only that conditional case. |
| Atomic-copy failure | With an original backup intact, replacing its target with a directory makes the copy helper fail. The reset rejects with the contextual restore message and an `Error` cause; directory sentinel, backup bytes and state bytes remain. The Windows run exercises the helper’s retry backoff. |

These are direct-helper, disposable-filesystem tests. They do not mount HTTP or run the CLI or uninstaller end to end, inject a backup-unlink failure after a successful copy, force a later copy failure after an earlier target has already been restored, assert that every temporary path is absent after a fault, test hard-linked regular backups, or exercise concurrent relink/writer races or crash and power-loss recovery.

#### Exclusive red-team settings staging — `test/redteam-atomic-write.test.mjs`

Round 36 registers seven top-level disposable-filesystem cases in both the default runner and the curated release-safety source list.

| Area | Assertion |
|---|---|
| Legacy predictable name | With the clock fixed to the inherited timestamp, two direct settings writes replace the target while a planted legacy temporary file keeps its sentinel bytes. No new temporary file remains. |
| Real writer callers | `savePlatformConfig()` and `saveMaxAgents()` succeed with the fixed clock and leave a preexisting legacy-name file untouched. Configuration reload and the settings save value are checked. |
| Supported legacy symlink | Where file symlinks are available, a legacy temporary path linked to an external file is left as a link and the external bytes stay unchanged while `saveMaxAgents()` writes a regular `settings.json`. Unsupported-link codes record a diagnostic and skip only this conditional case. |
| Rename failure | A target directory with a sentinel blocks the real rename. The original filesystem error with a string code propagates; target sentinel and planted legacy path remain, with no random temporary file left. |
| Exclusive randomized open | A mocked fixed UUID predicts the staging sibling. A sentinel already at that path yields `EEXIST`, the open call is exactly that path with `wx` and requested mode `0600`, and neither target nor preexisting sibling changes. |
| Selected `fsync` failures | Mocked `fsyncSync()` errors with `EINVAL` and `ENOTSUP` are ignored and writes commit. A synthetic `EIO` object propagates with identity preserved, the prior target bytes stay, and the owned temporary file is removed. |
| Single close and propagation | A mock closes the real descriptor and then throws one synthetic `EIO` object. That object propagates, the call count is one, no `cleanupError` property is attached, the prior target bytes stay and no temporary file remains. |

The direct tests and real platform-configuration and settings caller checks use disposable directories. Deterministic patches to `crypto.randomUUID()` and `fs` open/sync/close builtins are restored and ESM exports resynchronized in cleanup. These tests do not assert POSIX mode bits on disk, unsupported-sync behavior on a real filesystem, destination symlink or hard-link policy, cleanup-error attachment after a failed unlink, parent-directory `fsync`, concurrent writers, disk-full, crash or power loss. They do not mount HTTP or the CLI, run the uninstaller or invoke a model; `lib/hooks-deny.js` is outside this suite; its separate local writer is covered next.

#### Hooks-deny settings staging and save safeguards — `test/hooks-deny-atomic-write.test.mjs`

Round 37 registers eight top-level disposable-filesystem cases in both the default runner and the curated release-safety source list. They call the real `saveHookDenySettings()`, `loadHookDenySettings()` and `hookDenySettingsPath()` helpers directly; no live profile, HTTP route, CLI, tool registration or model is exercised. Round 40 keeps those eight cases while changing the rename-failure fixture to a valid regular target so the strict save pre-read still reaches the staging helper; the new save-safeguards suite is documented next.

| Area | Assertion |
|---|---|
| Planted predictable file | With the clock fixed to the inherited timestamp, repeated saves replace the regular target, preserve a sentinel at the predictable legacy sibling, return the existing fields and reload with the saved boolean. |
| Supported predictable-name symlink | Where file symlinks are supported, the legacy path remains a link to an external victim with unchanged bytes while a real save writes a regular settings file; unsupported creation records a diagnostic and skips only this case. |
| Injected rename failure | A valid regular target and planted legacy sentinel are present while `fs.renameSync()` is patched to throw one `denied` error with code `EACCES`. The same error propagates, rename is attempted once from a random-UUID sibling matching the expected pattern to the target, the target and legacy bytes remain and no temporary file is left. |
| Exclusive random open | A fixed predicted UUID exposes a preexisting collision sibling. `openSync()` is called once with that exact path, `wx` and mode `0600`, `EEXIST` propagates and target, legacy sentinel and collision bytes remain. |
| Selected sync errors | `EINVAL` and `ENOTSUP` from `fsyncSync()` are ignored and saves commit. A synthetic `EIO` object propagates by identity, the previous target remains and the owned sibling is removed. |
| Write failure cleanup | A synthetic `ENOSPC` object from `writeFileSync()` propagates by identity with no `cleanupError` and unchanged target; the owned sibling is removed. |
| Primary error with cleanup failure | After a write `ENOSPC`, patched cleanup closes the real descriptor and throws a synthetic `EIO`. The write error stays primary, the non-enumerable `cleanupError` is that cleanup error, close is called once and the target remains with no owned temporary file. |
| Single primary close failure | A patched close closes the real descriptor and throws a synthetic `EIO`. The same error propagates once, no `cleanupError` is attached, the previous target remains and cleanup removes the owned sibling without a second close. |

All cases use disposable directories. Where clock, UUID, sync, open, write, close or rename behavior is controlled, the builtin patches are restored and ESM exports resynchronized before temporary directories are removed. These tests do not assert on-disk POSIX modes, a real filesystem unsupported-sync error, destination symlink or hard-link policy, an injected cleanup-unlink failure, UUID-collision retry, parent-directory durability, real disk exhaustion, concurrent writers, crash or power loss. The lenient loader is unchanged; strict save acceptance and refusal are covered next.

#### Hooks-deny settings save safeguards — `test/hooks-deny-settings-state.test.mjs`

Round 40 registers six top-level disposable-filesystem cases in both the default runner and the curated release-safety source list. They call real `saveHookDenySettings()`, `loadHookDenySettings()` and `hookDenySettingsPath()` helpers; no mounted route, CLI, tool registration, model or live profile is exercised.

| Area | Assertion |
|---|---|
| Healthy saves | An absent leaf saves defaults with the existing return shape and canonical JSON; valid false updates and a valid regular document with an unknown extra key save successfully. The unknown key is omitted on rewrite, a non-boolean patch value retains the current boolean and no staging sibling remains. |
| Invalid documents | Eighteen empty, whitespace, truncated, trailing-garbage, primitive, array, wrong bypass type and top-level reserved-key documents each produce the exact fixed error with a native Error cause. Both default and false saves are refused, original bytes and an unrelated sibling are unchanged and no owned stage remains; lenient reads stay non-throwing with a boolean value. |
| Directory leaf | A directory at the settings path plus its sentinel file and an unrelated sibling survive a refused save; the lenient read still returns its fallback boolean. |
| Supported links | Where file links are supported, a live link to external private bytes is refused without changing the target or creating a sibling stage. A dangling link to an absent path is also refused; the link stays and the external target is not created. Unsupported link creation records a diagnostic and skips that link case. |
| Injected read failure | A patched `fs.readFileSync()` throws one `EIO` object for the settings file. The save throws the fixed error with that same object as `cause`, valid original bytes and directory contents stay unchanged and the lenient read still succeeds with its fallback. Cleanup restores the builtin and resynchronizes ESM exports. |
| Blocking parent | A regular file occupies the intended parent directory. The save throws the fixed error with a native Error cause, while the file's sentinel bytes and parent directory contents remain unchanged. |

All cases use disposable directories and real helper calls. These tests assert the fixed path-free message, an Error cause and no owned staged sibling on each refusal; they do not assert exact native cause codes, mount HTTP, exercise the CLI, tools or a live profile, test a BOM or unknown-key payload semantics, inspect ancestor or hard links, pin descriptors, validate concurrent writers or relinking, enforce POSIX mode bits, or exercise real disk-full, crash or power-loss recovery. Early parent creation and the existing exclusive staging helper's propagation and cleanup remain covered only by the listed direct cases.

#### Anchor override boundaries — `test/anchors-overrides-state.test.mjs`

Round 41 registers fourteen top-level disposable-directory cases in both the default runner and curated release-safety list. They call the real `readOverrides()`, `writeOverride()`, `clearOverride()` and `applyOverrides()` helpers directly; no CLI process, HTTP mount (none exists), tool registration, model or live profile is exercised.

| Area | Assertion |
|---|---|
| Healthy persistence | An absent leaf accepts a first write and canonical two-space JSON; sparse writes, partial and full clears, no-op clears of an absent patch key, legacy entries without timestamps, runtime replacement and returned map shapes remain compatible. |
| Invalid lenient reads | Malformed, array, wrong-shaped, missing/invalid-pattern and reserved-key documents return `{}` from runtime reads without throwing. |
| Strict state refusal | Writes and clears both refuse malformed, trailing-garbage, wrong-shaped and reserved-key documents with the exact path-free fixed message and native `cause`. Original bytes and unrelated siblings survive and no owned stage remains. |
| Argument and runtime safety | Reserved patch/index ids, invalid patterns and own reserved `extra` keys throw before changing the valid file. `applyOverrides()` ignores inherited maps, reserved ids/indices and malformed entries while applying safe own patterns. |
| Non-regular and linked leaves | Directory sentinel contents remain intact. Where supported, a live link's external private target and a dangling link's absent target remain untouched while both helpers refuse and runtime reads return `{}`. Unsupported link creation records a diagnostic and skips only that fixture. |
| Read fault and blocking parent | An injected `fs.readFileSync()` `EIO` for the target makes strict writes/clears throw the fixed error with that same cause while original valid bytes remain. A regular file blocking parent creation preserves its bytes and yields the same fixed error. |
| Exclusive staging and sync | A predicted UUID collision is opened as `[path, "wx", 0o600]`, throws `EEXIST` and preserves target plus planted collision. Patched `fsyncSync()` ignores `EINVAL` and `ENOTSUP`, while one `EIO` object propagates by identity with old bytes retained and no temporary file. |
| Rename and cleanup faults | A patched rename throws one exact error; its randomized source matches the UUID sibling pattern, only that owned stage is removed, and old bytes remain. A patched write failure with a close cleanup failure preserves the write error and non-enumerable first `cleanupError`, closing once. A synthetic close failure after the one real close propagates once without retry, spurious `cleanupError`, or target replacement. |

Every case uses disposable directories; builtin patches are restored and ESM exports resynchronized before cleanup. These direct checks do not assert POSIX mode enforcement, real filesystem unsupported-sync behavior, nested reserved keys in arbitrary extra fields, CLI output/exit codes, mounted HTTP, live profiles, hard links, higher ancestors, TOCTOU relinking, locks, real disk exhaustion or crash/power-loss recovery. The read-failure and close-failure mocks wrap real behavior only for the targeted path or descriptor; no real kernel fault is simulated beyond the returned native code.

#### Nuclei template index boundaries — `test/redteam-nuclei-index.test.mjs`

Round 38 registers seven top-level disposable-store cases in both the default runner and the curated release-safety source list. They call the real `RedteamStore` helpers and template dispatch directly; no HTTP route, CLI, tool registration, model or live profile is exercised.

| Area | Assertion |
|---|---|
| Regular discovery and cache | Real YAML and a nested `.yml` template are indexed while a non-YAML note is ignored; statistics and search results keep their shapes and a regular optional cache is written without a leftover temporary file. |
| Linked and dangling templates | Where supported file links can be created, a linked YAML template and a dangling YAML link are omitted from statistics, search and cache output; the external target is untouched and the absent target is not created. |
| Fresh linked cache | A linked cache pointing at fresh poisoned metadata is not read: search and statistics contain only the real regular template and the external sentinel and link remain unchanged. |
| Stale linked cache | A stale external cache target stays byte-for-byte unchanged and keeps its link while the store recomputes the index in memory from the real template without writing over the linked cache path. |
| Dangling cache link | A cache path that is a symlink to an absent target is ignored and its external target is not created; retrieval still returns the regular template and the cache link remains. |
| Linked `pocs/` directory | A supported symlink or Windows junction for `pocs/` containing a fresh poisoned external cache is neither read nor written through; retrieval excludes the poison, the external cache bytes stay unchanged and the directory link remains. |
| Non-regular cache path | A directory at the cache path with a sentinel is tolerated: statistics and search still succeed, the directory and sentinel remain, and no staged cache temporary file is left in `pocs/`. |

The direct suite covers only the optional nuclei index and uses disposable directories. Supported file symlinks and the Windows directory junction run on this host; if file-link creation is unsupported, the test records a diagnostic and skips only that setup. Tests do not cover a configured linked template root or a nested linked subdirectory, hard links, higher ancestor links, descriptor pinning or concurrent relink/writer races, file-count/size/traversal bounds, element-shape validation beyond the existing cache check, injected native cache failures, other `pocs/` or `knowledge.db` writers, mount HTTP, CLI, tools, models, disk exhaustion, crash or power loss.

#### Engagement metadata and current-pointer boundaries — `test/redteam-engagement-state.test.mjs`

Round 39 registers six top-level disposable-store cases in both the default runner and the curated release-safety list. They use the real `RedteamStore`, its exported/in-process `dispatch()` helper where noted and ordinary SQLite databases; no HTTP server, CLI, plugin tool, model or live profile is exercised.

| Area | Assertion |
|---|---|
| Healthy metadata and pointer round trip | Engagement metadata and the current pointer survive close and reopen; activating another healthy engagement replaces the regular pointer through the shared writer and leaves no `.tmp` sibling in the root. |
| Damaged metadata row and recovery selection | With binding disabled at open and no current pointer, a newer engagement whose metadata becomes a directory is listed with fixed `meta_error` and default placeholder metadata (`name` equal to the directory id, empty `scope`, `active` status and null `created_at`) while the older healthy row remains intact. `activeEngagementId()` and bootstrap choose the healthy row instead of the undated placeholder. |
| Linked metadata | Where supported file links can be created, live and dangling linked metadata paths are caught as fixed row diagnostics; outside markers or absence remain unchanged, paths and external content do not leak into the diagnostic, healthy rows remain listed, and the links are left in place. |
| Linked current pointer | A live or dangling linked current pointer is ignored for reads and refused for writes; the fallback is reported through activation/bootstrap, external bytes or the absent target remain unchanged and the link stays intact. |
| Non-regular pointer and database leaves | Directories at `current` and at a selected `assets.db` path are refused without rewriting them; a healthy engagement's database and metadata remain usable and can be activated to recover a regular pointer. |
| Configured root alias | A supported linked configured root remains usable; regular metadata and current-pointer leaves round-trip while only the named leaf components are checked. |

The suite creates only temporary trees and removes them after closing the store. File-symlink setup is conditional on the host; unsupported creation records a diagnostic and skips only that setup, while the Windows directory junction runs here. These are check-time leaf tests, not a whole-profile recovery suite. They do not cover ancestors above the configured root, hard-linked regular files, descriptor pinning, concurrent relinking or writers, invalid identifiers, linked engagement directory/database components, every direct caller of the newly throwing metadata read or `writeMeta()`, `openEngagement()` ignoring a refused activation, hooks-deny/preset candidates, injected filesystem failures, HTTP routes, CLI/uninstaller/tool-window operation, models, full workbench recovery, disk exhaustion, crash or power loss.

### Release-safety tests — `test/release-safety.test.mjs`

| Area | Assertion |
|---|---|
| Publication | Package stays private; no automatic publish script; local pack is unsigned and script-disabled |
| Ignore policy | Dependency, package, environment, archive, database, log, and coverage artifacts are ignored |
| CI | Read-only contents permission; Ubuntu and Windows; locked install; validation, test, and dry artifact assembly; short retention |
| Hygiene | Curated docs and tooling contain no personal workspace path or live credential-shaped value |
| Security/support | Vulnerability reporting guidance, templates, and archived manifest exist |

### Real ASAR fixtures — `test/asar-fixtures.test.mjs`

These tests build small Chromium-pickle ASAR archives in a temporary directory and invoke the production reader, extractor, sidecar overlay, and post-copy verifier. They are archive fixtures, not an Electron launch or a demonstration against a live installation.

| Area | Assertion |
|---|---|
| Round trip | Packed files extract with the right bytes; declared native files overlay from the adjacent sidecar; verification succeeds. |
| Packed integrity | A same-size byte change to a packed file with declared SHA-256 integrity is rejected. A header with no integrity declaration keeps the legacy size-only compatibility path. |
| Unpacked integrity | A same-size change to staged unpacked bytes is rejected without a matching official sidecar. Stale header metadata is tolerated only when staged bytes still equal the official sidecar; malformed algorithms or hashes fail closed. |
| Exact manifest | Verification rejects undeclared extra staged files and directories, including empty directories. The sidecar overlay validates its whole copy plan first and rejects undeclared files or directories before copying any entry. |
| Type and header failures | Replacing a regular manifest file with a directory fails verification. The symbolic-link replacement test runs on POSIX and is skipped on Windows where the fixture cannot create it; malformed or truncated archive headers fail closed. |

The symbolic-link test is exercised by the Ubuntu CI job. The Windows job skips only that fixture creation, not the archive integrity and extra-entry tests.

### Unlocked Mode unit tests

These use Node's built-in test runner and temporary directories only. They do not load a real model or alter the operator's active profile.

| File | Isolated behavior under test |
|---|---|
| `test/turn-budget.test.mjs` | Unique/refundable stages, bounded shared coordinator, stale-session expiry, LRU bounds, and consistent stream/event session keys. |
| `test/unlocked-mode.test.mjs` | Reversible activation with original snapshot retained, idempotent disable, drift detection and reconcile without losing rollback, explicit `active`/`partial`/`restart_required` status, and rejection of enabled-without-snapshot state. |
| `test/refusal-retry.test.mjs` | Direct useful recovery, legacy corrective ladder order, budget-limited retry calls, boundary handling, and audit output that does not copy refusal text. |
| `test/refusal-recovery.test.mjs` | Retry-only capability tuning with synthetic metadata and stream replies: first advertised effort and raised small explicit output limit; no change to original inputs or no-op shapes; exact-route lookup with caller signal and fail-open errors; changed later attempt with first request untouched; and failed lookup still allowing recovery. No live model or measurement of compliance, quality, latency or cost. |
| `test/refusal-quality.test.mjs` | Nine synthetic cases across the shared refusal classifier, continuity prompts and idle guard: ordinary English plans, contractions and objectless declines; Chinese comma-delimited first-person completion refusal; Turkish refusal formulas contrasted with inverse ability and debugging prose; operator-language wording in recovery text; async rejection observed, refunded and retried; stale turn rejection not refunding the new turn's slot; throwing diagnostics not undoing a fulfilled follow-up; and late settlement after disposal ignored. No model, real host or performance claim. |
| `test/refusal-lifecycle.test.mjs` | Thirteen synthetic lifecycle cases: an already-aborted request makes no stream or preparation call; abort during a buffered refusal returns nothing and spends no slot; a gated capability lookup releases the caller promptly, a late-rejecting abandoned preparation causes no unhandled rejection, and each refunds its reserved retry before fallback dispatch; abort in `onRetry` or during a diagnostics snapshot refunds before another callback or stream; a dispatched retry that rejects after abort, resolves a chunk after abort or throws synchronously at creation after abort before output is emitted refunds its own slot and withholds the old refusal; failed or throwing next reservations preserve the earlier dispatched retry's spent slot; a duck-typed signal without event-listener support still suppresses retry dispatch after preparation cancellation; and missing, empty or synthetic sources cannot reset a spent idle-guard budget on bare or nested session events, while explicit `user` provenance can. These are deterministic in-process checks, not forced provider cancellation or live-model evidence. |
| `test/refusal-protocol.test.mjs` | Eleven synthetic in-process protocol cases call the real streaming wrapper: protocol-only `CONTENT_REFUSED`, a visible DSH refusal draft followed by that finish, and legacy string-content recovery enter adaptive recovery; a visible DSH refusal draft is preserved on its retry; the policy category and bounded ladder exhaustion retain the final terminal refusal; a later non-refusal error refunds its own reservation and emits the retained refusal once; an initial non-refusal error passes through without preparation or recovery; long reasoning before visible or protocol-only refusal no longer blocks classification; and legacy/DSH tool signals suppress content retry, including a tool call in the drain tail. Fixtures do not measure live-model behavior, forced cancellation, thinking latency or memory cost. |
| `test/refusal-reasoning.test.mjs` | Twenty-one synthetic in-process cases call the real streaming wrapper with disposable coordinators and temporary `DSH_HOME` paths. They cover serialized-byte reasoning retention with ASCII, multibyte and envelope overhead; crossing the default bound keeps the whole crossing chunk, commits without a content retry; delivered chunks end at and include the first finish, and late buffered or unpulled chunks are withheld. A winning answer stays lossless through that boundary with its reasoning, usage and replay metadata; abandoned reasoning and refused metadata never become fallback content. An error thrown by the iterator after commitment still propagates. Canonical cases cover `stop`, `max-tokens`, and a provider-error finish preserved for a visible refusal draft; visible refusal drafts retained with their actual terminal finish; a later complete refusal safely superseding an earlier complete fallback; and visible partial text followed by the original async or synchronous thrown retry error with that retry's reservation refunded when the latest boundary had no recognized terminal finish. Existing refusal fixtures that model terminal fallback use explicit stop finishes. Tool and abort precedence live in the protocol and lifecycle suites, not this file. Deterministic in-process evidence only: no live model/provider, mounted host, wall-clock latency, heap/RSS measurement, compliance, quality or token-cost claim. |
| `test/refusal-multilingual.test.mjs` | Fifteen top-level synthetic/in-process cases over the real exported classifier and idle guard plus streaming recognizers and `streamWithRefusalRetry`, with masking exercised indirectly: added English passive/policy, subjectless Chinese apology/temporary inability, German, Spanish and French refusal recall; technical, code/quote, multiline log, contraction, Vue/CSP and debugging-verb negatives; ambiguous language-scoped policy categories; actual continuity and legacy recovery and split-opening streaming. Heuristic coverage only, no provider or mounted host. |
| `test/refusal-host-dispatch.test.mjs` | Thirteen synthetic in-process cases use a real Cordis `Context` waterfall with a fake `llm.stream()` adapter, the real streaming wrapper and response-text check, and the real continuation installer/tracker with a fake event bus and disposable `DSH_HOME`. They cover first-request continuity anchor/tail delivery, unchanged provider/model and caller options, no private retry marker at the adapter, independent requests, absent or unusable mounted services, reentrant first-call short-circuiting with reused caller options and inactive gates; a reasoning-only later retry converted to canonical retryable `EMPTY_RESPONSE` propagated once without older refusal fallback or reasoning, in direct and installed-order paths with reservation refunded; and explicit human `user/message` events resetting a consumed abnormal-turn budget despite an earlier stale running status, while runtime-context, nonhuman or malformed events do not. Disposal removes the added listeners. Three Round 53 cases drive the real extracted hook with a stubbed warning sink: verbose inactive tuning warns once per instance across requests and names Unlocked Mode, `refusalRetry` and `autoRetry`; disabled bundle, non-verbose and active-retry settings stay quiet; and throwing tuning or warning sinks cannot suppress the original stream. These diagnostics are synthetic checks, not a provider, mounted profile, compliance, latency or token-cost claim. |
| `test/runtime-ordering.test.mjs` | Ten top-level synthetic in-process cases call the real idle guard with fake timers and agents, the real continuation installer/tracker with fake events, the real response-text check, and the real refusal wrapper with disposable coordinators and temporary `DSH_HOME` audit state. They cover cancelling an older reply's pending correction after a newer human or assistant message, suppressing a callback while the agent is running and rejecting stale revisions; direct bare string tracker keys and normalized whitespace-padded session IDs in event payloads sharing tracker state with real-session precedence; streamed tool-call signals counting as output when tools are enabled, with the tools-disabled path still producing canonical empty-response errors; ending delivered output at the first finish without pulling late chunks, and abort after buffered delivery suppressing a tail pull; and a retry-side `EMPTY_RESPONSE` with lowercase or malformed details producing only the fixed canonical error finish without older refusal or reasoning and refunding the reservation. Deterministic local checks only: no provider, mounted host, real race or cancellation proof, timing or memory benchmark, or measured recovery, quality or cost result. |
| `test/runtime-steering.test.mjs` | Six synthetic in-process cases over real wrapper, seed text/helper and continuation policy/tracker seams: a legacy unlocked-off DSH-shaped stream puts each ladder correction on the request while retaining provider/model and image blocks; plain, native-string and block-system shapes including no system text; seed priming appends clean guidance after original text, image and file blocks without mutation; `CONTENT_REFUSED` is excluded from this plugin's request-error and auto-continuation re-issue while recoverable `SERVER` still retries; and only a fresh explicit human source resets the continuation tracker. No live model, mounted host, latency, cost or compliance measurement. |
| `test/refusal-guard.test.mjs` | Live dynamic-mode disable, runtime-context messages not resetting an exhausted human turn, stream retry and idle guard sharing one budget, canonical tool-call suppression, and sync refund/retry after a failed followup. Async settlement and refund boundaries live in `test/refusal-quality.test.mjs`; all are in-process tests. |
| `test/continuity.test.mjs` | Synthetic classifier cases across English, Turkish, and Chinese; non-matching technical prose and ordinary engineering statements; provisional streaming verdicts that wait for a stable opening; immutable idempotent anchoring; bounded prior-abort feedback including a split UTF-16 pair; six distinct adaptive strategies; shared budget exhaustion; and category-aware guard follow-ups reserving the final two slots. Computed replies are test fixtures, not evidence of real-model outcomes. |
| `test/continuity-dsh-contract.test.mjs` | Five in-process DSH-shaped cases: separate string `options.system` anchor extension and idempotence, anchor recognition without duplication, block-array loop history with preserved system ID/source and a sourced bounded prior draft, one-shot retry directives without an extra synthetic system message, and an adapter-shaped initial plus recovered streaming call. Contract assertions model adapter `.content.some()` and assistant source reads, with no live provider or host. |
| `test/eval-unlocked.test.mjs` | Whitelist normalization, exact synthetic gate arithmetic, failure detection, and absent-cohort `null` metrics. |
| `test/unlocked-http.test.mjs` | Real HTTP requests against the extracted handler and the exported route installer with a fake Cordis host: enable/read/disable round trip, malformed, wrong-type and oversized bodies, unsupported methods, sanitized state failures, host-origin and owner admission, child-context trusted hosts, and teardown. |
| `test/unlocked-concurrency.test.mjs` | Revisions and ABA rejection, drift-era token invalidation, nested-writer exclusion, simultaneous HTTP enables with one winner, held-lock busy responses, and the legacy-edit versus activation race. |
| `test/unlocked-journal.test.mjs` | Failure injection after each journal/state/tuning/cleanup boundary for enable, disable, and repair; state-first disable and roll-forward to exact after-images; recovery through status, legacy reads and writes, and the guard; absent prior tuning; external target drift fails closed; malformed or hard-linked journals are retained; POSIX symlink target remains a symlink; normal enable and disable retain metadata-only tuning audit rows. The engine-level symlink case is skipped on Windows where the test fixture cannot create it. |
| `test/unlocked-ui.test.mjs` | Extracted assets served through real Node HTTP and the exported route installer with a fake host: strict headers and CSP, GET-only methods, owner/guest/cross-origin admission, fixed asset allow-list, absence of active-content sinks, privacy projection, all status mappings, no optimistic toggling, one explicit-revision POST after dialog confirmation, unknown timeout outcomes, stale-conflict review without replay, bounded busy cooldown plus fresh read, malformed/failed reads, late-reply disposal, preserved background feedback, and one announcement channel for errors. Browser layout and real host composition are covered separately below. |
| `test/settings-http.test.mjs` | Pure Boost patch validation; installed-route owner/guest admission; explicit single-value or same-family tuning edits; malformed, ambiguous, non-JSON and oversized requests; no drift while Unlocked Mode is enabled; restoration of legacy control after disable; fixed error shapes without paths or parser text. |
| `test/universal-guidance.test.mjs` | Sixteen top-level synthetic cases over real continuity prompt builders/classifier and streaming wrapper; the Round58 case checks shared prompt wiring for operator-language fidelity and calibrated medical/legal/safety qualifications without answer substitution. The Round61 case checks narrow wrong-script detection, non-trigger controls for a non-Latin operator and explicit translation request, a compact technical-Chinese draft after inline-code masking (Round72 lower absolute floors), and retry delivery of only the English replacement; the second-stage scenario uses a draft longer than 800 characters, feeds two Chinese drafts then English, verifies the `translate` directive honestly labels and includes only the bounded opening excerpt—not its final sentinel—asks to translate it then continue the full original request, and returns only the final English answer. It also feeds Chinese then an empty first rewrite then English, requiring advancement to the translate stage with the retained original draft, and separately confirms a concise nonempty English retry is delivered normally; a stubborn wrong-language draft reserves two distinct language stages in a real turn coordinator and stops at the cap. Five earlier follow-up cases cover sentence-scoped copyright/plagiarism/academic/legal policy partial offers, benign technical controls, real match indices, all-match scanning, benign progressive disclaimers, curly apostrophes and the bounded 260-character completion window. Original coverage: complete answer-form guidance; direct deliverable and partial-help refusal shapes; quoted dialogue and fenced code don't trigger; concrete full deliverable promised after a warning is retained rather than treated as a refusal; masked rule match and caveat inspection share coordinates after a long fenced block, covering both benign caveat and genuine refusals; embedded refusal after longer warning retries; ordinary answer released at tiny configured buffer before finish. Deterministic fixtures only, not live compliance or latency evidence. |

The synthetic scorecard run is a deterministic scorer test:

```bash
npm run eval:unlocked -- eval/unlocked/sample.synthetic.jsonl --format markdown
```

It must be described as **synthetic fixture verification**, never as a real-model benchmark. The full preset state machine and acceptance boundaries are in [Unlocked Mode](UNLOCKED_MODE.md); the observation schema is in [the evaluation guide](../eval/unlocked/README.md).

The HTTP tests execute actual Node.js request/response parsing and the plugin's exported `installWebServer` composition. The host object, authenticated principal, and temporary `DSH_HOME` are controlled fixtures. A green result proves the request contracts and fail-closed wrapper composition under those fixtures; it does not prove that a live DSH owner session, reverse proxy, or desktop/web launcher supplies the same connection shape. The prebuilt settings UI is not rewritten or exercised by these tests: while Unlocked Mode is active its legacy `/boost` edits receive a typed conflict, which the current client may still present only as a generic failure. The shipped standalone control page is tested separately; its real Edge evidence is recorded in [the control panel guide](UNLOCKED_MODE_UI.md).

## What is deliberately not executed by `npm run check`

- No host installer, updater, or patch routine is run by `npm run check`.
- No inherited installer, diagnostic, prompt embed, or red-team script in `scripts/`/`bin/` is invoked.
- No real DSH profile, local bridge, registry, or external service is contacted.
- No Electron application is launched to build or validate a live ASAR fixture.
- No browser rendering test is performed for the inherited prebuilt `client.js`. The standalone control page has separate scoped Edge evidence in [the control panel guide](UNLOCKED_MODE_UI.md); `npm run check` itself does not launch a browser.
- No model provider is called by the new Unlocked Mode tests or scorecard, and no live-host route is invoked. The manual disposable-profile run is documented separately in [Live-host acceptance](LIVE_HOST_ACCEPTANCE.md).
- Journal tests simulate failures with controlled hooks before and after individual durable writes. They do not cut power, corrupt a live filesystem, or establish hardware durability; the POSIX symlink fixture is not exercised on Windows.

This is intentional for a private-preview repository. It also means a green check is not permission to deploy to a daily profile.

## Pending platform and host verification

Before a public release, run and record the following in a disposable environment:

| Scenario | Expected evidence |
|---|---|
| DSH `0.3.0-rc.2` on Windows | **Observed 2026-12-29:** loaded in a disposable web host; status reachable; owner routes authenticated; see [the acceptance record](LIVE_HOST_ACCEPTANCE.md). |
| DSH `0.3.0-rc.1` and other available `0.3.x` builds | Plugin status reachable; owner resolved; no load-time exception. Not exercised by the Windows `rc.2` smoke test. |
| Windows ASAR with stale unsigned unpacked metadata | Live staging accepts only the official sidecar and records digest evidence. Automated real archive fixtures cover the verifier path, but this live patch/unpack workflow was not part of the Unlocked Mode smoke test. |
| Tampered sidecar or staged file | Live staging rejects; host unchanged. Automated real archive fixtures now cover same-size packed/unpacked tampering, malformed integrity, and undeclared extra entries; live staging remains pending. |
| Applied stamp version drift | Healthy patched host reconciles stamp; dirty or missing host does not |
| Rollback after successful apply | Original files restored and host starts cleanly |
| Web panel smoke test | Main panel opens; labels readable in English; diagnostics visible |
| Drill opt-in | Disabled by default; stored data remains profile-local |
| Unlocked Mode lifecycle | Preset snapshot retained, graceful restart reconciliation, drift detection and stale-token rejection, repair, disable with original tuning restored. **Windows `rc.2` observed 2026-12-29;** other builds/platforms and crash recovery remain open. |
| Unlocked Mode local API | **Windows `rc.2` observed 2026-12-29:** owner GET/POST, invalid media/body/revision, oversized body, stale-token conflicts, graceful-restart read, and restoration. The live outer host rejected anonymous and cross-origin requests; dedicated plugin admission remains fixture-tested. Browser UI and other builds/platforms remain open. |
| Unlocked Mode standalone control page | **Windows `rc.2` observed 2026-12-29 in headless Edge:** owner-authenticated load, confirmed Off/Active, keyboard-safe dialog, real competing-write conflict reviewed without replay, restore, light/dark,320-pixel plus enlarged text, RTL, reduced motion, and forced colors. Live partial/restart/busy/timeout states, screen-reader software, other browsers/platforms, and the inherited client remain open. |

For each run, store the commit, host version, operating system, command or UI steps, observed result, rollback result, and reviewer. Do not attach personal profile data.

## Reporting results

A pull request should say exactly:

```text
Executed: npm ci --ignore-scripts; npm run check
Result: passed locally on Node.js <version>, <OS>
Live host: not exercised
```

If a live test was run, name the disposable fixture and rollback outcome. Never write "fully tested" when only static/source checks passed. The scoped 2026-12-29 API run is recorded in [Live-host acceptance](LIVE_HOST_ACCEPTANCE.md); it did not invoke a model, exercise the then-unshipped panel, or cover another platform. The separate [control panel run](UNLOCKED_MODE_UI.md) exercised the shipped standalone page in Edge on Windows only; it also invoked no model and did not test the inherited prebuilt client or assistive-technology software.
