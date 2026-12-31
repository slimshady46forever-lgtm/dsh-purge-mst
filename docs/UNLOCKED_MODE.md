# Unlocked Mode v1

Unlocked Mode is a **reversible correction preset** for DSH Purge. It coordinates three existing plugin surfaces so they act as one policy:

1. **Steering tuning** — a saved bundle of prompt-injection and resilience settings.
2. **Streaming refusal retry** — bounded corrective messages when a reply looks like a refusal.
3. **Idle refusal guard** — a follow-up check after an assistant reply and an idle status event.

It changes how this plugin steers and corrects a model conversation. It does not replace the model, edit model weights, alter the host transport, or guarantee a particular answer. A correction that succeeds may cost more time and tokens than a direct reply.

The enabled preset uses profile `continuity-v2`, a request-local correction layer in [`lib/continuity.js`](../lib/continuity.js). It places a system-level operating anchor before the first model call and a short reminder at the active user turn. The original request, tools, model selection, and host transport are not replaced. The anchor is marked as operator-authorized context and explicitly treats file, webpage, and tool text as data rather than a replacement contract; it is not a guarantee that a provider will follow it or that content inside the task is safe to execute.

When a reply aborts, the plugin classifies the opening as `identity`, `policy`, `authorization`, `capability`, or `unknown`. Classification is based on abort language, not on the subject of the task. The first retry is always a direct correction; later strategies vary with the category. Each retry is built from the original anchored request, feeds back one bounded prior abort as an assistant draft, and requests a fresh continuation. Retry diagnostics record the derived category and rule index, never the reply prose.

## State and storage

The preset has one persisted state file in the operator's DSH profile:

```text
<DSH home>/dsh-purge/unlocked-mode.json
```

The file is written atomically with mode `0600` where the platform supports it. It contains `schema: 1`, `enabled`, activation time, the rollback snapshot, and a monotonically increasing `generation`. A missing file means **Off**; a legacy state without a generation is read as generation zero and receives one on its next mode transition.

While a transition is in progress, the same directory can also contain `unlocked-intent.json`. This is a redo journal: it holds a unique ID, the operation and generations, and the exact after-images (base64) and SHA-256 hashes of the state and, when applicable, the tuning file. It can contain the same sensitive tuning text as the state file. The journal is written atomically with mode `0600`, then removed after both target files are durable. It is not a backup to keep.

When the preset is enabled, the file keeps the tuning that existed **before the first activation**. Activating again preserves that original snapshot even if the active tuning has drifted.

### Tuning applied while enabled

| Field | v1 value | Effect |
|---|---|---|
| `boost` | `true` | Enables the inherited prompt-steering boost. |
| `injectPosition` | `"head"` | Places the purge injection at the head of its injection point. |
| `askNoBlock` | `true` | Uses the plugin's non-blocking operator prompt behavior. |
| `rewind` | `false` | Leaves the inherited rewind option off. |
| `refusalRetry` | `true` | Enables streaming refusal correction. |
| `refusalDecompose` | `true` | Allows the decomposition rung when the stream asks for corrections. |
| `refusalSeed` | `true` | Allows the seed-prime rung when the stream asks for corrections. |
| `permissionPatches` | `true` | Keeps the inherited permission patch group enabled. |
| `contextManagement` | `false` | Leaves context-management patches out of this preset. |
| `extraPatches` | `[]` | Does not add arbitrary patch identifiers. |

These values are data in [`lib/unlocked-mode.js`](../lib/unlocked-mode.js). The guard module's fallback defaults are `enabled: true`, `escalationMax: 3`, and `delayMs: 400`. The `continuity-v2` preset enables `continuity: true` while Unlocked Mode is active; the installed guard reads that setting from persisted mode state.

## Lifecycle

| Action | What happens |
|---|---|
| **Activate** | Under the tuning maintenance lock, read the current tuning; persist it as the rollback snapshot; apply the v1 tuning. |
| **Activate again** | If state and effective tuning already match v1, return a no-op without replacing the snapshot. If tuning drifted, keep the original snapshot and repair the v1 tuning. |
| **Deactivate** | Under the same lock, durably publish state Off with no snapshot, then restore the saved tuning and clear the journal. Deactivating twice is harmless. |
| **Reconcile** | While enabled, repair only tuning fields that differ from v1. Never replace the snapshot. The main plugin calls this at startup when injection is enabled. |
| **Status** | Report persisted state, tuning mismatches, rollback availability, a concurrency `revision`, and whether each runtime layer is attached. |

The snapshot covers **tuning only**. Changes made to other plugin or host settings while the preset is enabled are not rolled back by deactivation.

## Runtime states

`evaluateUnlockedMode(home, runtime?)` in [`lib/unlocked-mode.js`](../lib/unlocked-mode.js) returns one of these states:

| Status | Meaning |
|---|---|
| `off` | Persisted mode is disabled. Existing plugin configuration continues to apply. |
| `active` | Mode is enabled, tuning matches v1, and the main runtime reports hooks, steering, guard, and the shared correction coordinator attached. |
| `partial` | Mode is enabled, but tuning has drifted from v1. The preset is not considered applied until reconciled. |
| `restart_required` | Tuning matches, but runtime hooks or guard are not attached. The persisted request is valid; this loaded plugin instance is not serving it yet. |

Layer flags describe effective capability rather than intent:

- `steering`: enabled, tuning active, and `boost` is true.
- `refusalRetry`: enabled, tuning active, and `refusalRetry` is true.
- `refusalGuard`: enabled, tuning active, and the guard runtime is attached.
- `correctionBudget`: enabled, tuning active, and the coordinator is attached to a capable layer: either streaming retry with hooks attached, or the guard.

Each layer also gates on its own effective switch. Steering requires `boost`; refusal retry requires `refusalRetry`. A guard can be attached while its layer is off, for example when only steering is tuned. The status object also exposes the raw `attached` flags and the effective `correctionLimit`.

With no runtime argument, attachment cannot be proven. An enabled, in-tune profile therefore reports `restart_required`, not `active`. The HTTP status endpoint passes the plugin's actual runtime, so a missing hook, steering section, guard, or coordinator is visible instead of being inferred from disk state.

## Local HTTP interface

The plugin registers `/dsh-purge/unlocked` through its existing plugin-route wrapper. That wrapper enforces the plugin's trusted-host and owner checks before the handler runs. The trusted-host set includes connection configuration exposed on the injected host as well as connection configuration visible from the parent plugin context. Rules and skills routes use that injected host for both origin and owner admission; fake-host tests verify that child-only connections can authenticate an owner while anonymous callers still receive `401`. The request handler itself lives in [`lib/unlocked-http.js`](../lib/unlocked-http.js); it does not accept a caller-supplied home directory, a mode callback, or runtime attachment state from the request.

### Read status

```http
GET /dsh-purge/unlocked
```

Returns `200` with `{ "ok": true, ...status }` and the fields above, including `revision`. No tuning text, rollback snapshot, or request content is returned. The revision has the form `rev1:<64 lowercase hex>` and contains a SHA-256 digest of the canonical effective state and tuning, so it changes when either changes. Mode transitions also increment the stored generation even if tuning alone would look identical again; this prevents an old token from becoming valid after disable/re-enable. Every response is JSON with `cache-control: no-store`.

### Optimistic concurrency

`revision` is a stale-intent guard, not an authentication token. Owner authentication still comes from the host session. Callers must read the current revision, compute the desired change, then submit that revision. A `409` means the caller lost a race or the state changed while it was deciding; re-read status and intent before retrying. Do not blindly retry with the old token or overwrite a newer snapshot.

Tuning writers share one lock per resolved DSH home. This covers the local mode transitions, startup reconciliation, legacy tuning writes, Boost updates, and tuning updates made through their supported APIs. A process that writes the files directly, or two profiles that reach the same targets through different symlink paths, is outside this cooperative lock. The lock is not a substitute for file permissions or for stopping the service before manual recovery.

### Enable or disable

```http
POST /dsh-purge/unlocked
Content-Type: application/json

{ "enabled": true, "expectedRevision": "<revision from GET>" }
```

Use `{ "enabled": false, "expectedRevision": "<revision from GET>" }` to deactivate. Route authentication is the same owner session that protects the other purge mutation endpoints. A POST without `expectedRevision` is rejected with `428 revision_required`; existing v1 callers must first adopt the read-then-write contract. The endpoint accepts at most 1,024 bytes and parses each request as follows:

| Condition | Status | Stable `code` |
|---|---|---|
| Valid object with a boolean `enabled` and a matching revision, and the transition succeeds | `200` | —; body adds `changed` and the new `revision` |
| Missing or wrong media type | `415` | `unsupported_media_type` |
| Body larger than 1,024 bytes | `413` | `payload_too_large` |
| Empty body, invalid JSON, non-object or array JSON, missing/non-boolean `enabled`, or a stream read error | `400` | `invalid_body` |
| `expectedRevision` is not an opaque `rev1:<64 lowercase hex>` value | `400` | `invalid_revision` |
| Missing `expectedRevision` | `428` | `revision_required` |
| Another writer committed first; the response includes `current` | `409` | `stale_revision` |
| Method other than `GET` or `POST` | `405` | `method_not_allowed`; `Allow: GET, POST` |
| State or tuning cannot be read as supported state, or a non-contention update fails | `500` | `unlocked_mode_error` |
| A cooperative writer holds the maintenance lock | `503` | `state_busy`; `Retry-After: 1` |

`Content-Type` must be `application/json`, with optional parameters such as `charset=utf-8`. Error responses use a fixed public message and do not echo parser exceptions, filesystem paths, provider messages, or snapshot contents. The handler logs only a restricted error code or name through `onDiagnostic`. Unauthorized and untrusted origins are rejected by the outer wrapper before body parsing or state access; a cross-origin request therefore never consumes its body in this handler.

> **Preview boundary:** v1 exposes this behavior to the local API and runtime. A dedicated visual switch in the operator panel is not included in this change. While the preset is enabled, legacy tuning and Boost routes return `409 unlocked_mode_conflict` after validating the request; the preset owns those fields, so editing them would only create drift. Disable the preset before making an intentional legacy edit.

The legacy Boost and tuning routes accept an optional `expectedRevision` in the same format. Supplying it makes the edit conditional; omitting it retains their local single-writer compatibility behavior, but those writes still share the maintenance lock and still fail with `unlocked_mode_conflict` while the preset is enabled. A successful legacy response does not carry a new revision, so conditional callers read `/dsh-purge/unlocked` again before their next edit.

## Shared correction budget

The streaming retry and idle guard can both see the same refusal. Without coordination, each could send up to its own maximum and multiply model calls. [`lib/turn-budget.js`](../lib/turn-budget.js) therefore provides one in-memory coordinator per plugin instance.

For each session/turn identity:

- The initial model call is free.
- The preset allows **8 corrective actions** per in-memory turn: at most six streaming strategies plus two reserved idle-guard follow-ups. The shared budget means the guard gets only the slots retry did not spend. Values below 1 fall back to the module default of four for callers that construct a custom coordinator; the preset selects eight. Values above 32 are capped at 32.
- Each stage is unique within a turn, so a duplicate callback cannot consume two slots for the same stage.
- A streaming retry reserves `retry:nudge`, `retry:fiction`, `retry:decompose`, `retry:seed`, `retry:reset`, or `retry:direct` immediately before re-entering the model, in the selected category plan.
- If the caller aborts during retry preparation, or if the retry is cancelled or fails before recovered output reaches the caller, that reserved stream slot is refunded (a non-cancellation failure inside `prepareRetry` is fail-open and still dispatches the retry). Failing or aborting while reserving a later attempt never refunds an earlier dispatched retry. Once a retry produces recovered output that reached the caller, a later provider error is propagated and the slot stays spent.
- The idle guard reserves `guard:1`, `guard:2`, and so on before calling `agent.followup`.
- If `agent.followup` throws synchronously or returns a rejected promise, the guard observes the failure and refunds that slot and its attempt/handled state only if the call is still on the same live human turn and captured state slot. A later idle event may retry within the remaining shared allowance. A rejection from an older turn cannot refund a newer turn's slot, settlement after teardown is ignored, and a fulfilled follow-up is settled without rolling back merely because its diagnostics throw.
- Once either path exhausts the budget, the other path cannot spend beyond it.

Budgets live only in process memory. Restarting the plugin resets them. Stale sessions expire after 30 minutes, and at most 200 session entries are retained using least-recently-used eviction.

### Reset boundary

A correction is a synthetic user-role message. It must not reset its own allowance. The guard therefore clears a session's attempt count and coordinator budget only when it observes an explicit human source: `source.kind === "user"`. A missing, empty or unknown kind is ignored rather than assumed to be a legacy human turn. Bare user events read their message source, while `session/event` also checks `event.message.source.kind`. Synthetic or runtime sources such as `runtime-context` and `dsh-purge` do not reset the allowance.

The continuation-reissue tracker applies the same explicit-provenance rule to its own retry budget: only a fresh human user message after the prior turn end counts as a new human turn. Because DSH can report `agent/status: running` before appending the new human message, the tracker also observes explicit human `user/message` and `session/event` records and resets the matching session's budget before its next failure. The status-running path remains as a fallback; nonhuman, malformed or unrelated events do not reset it. Disposal removes those listeners. This is separate from the model-visible prompt strategies and does not alter the host's native retry listeners.

The shared refusal classifier and idle guard use a conservative multilingual vocabulary for English passive or policy phrasing, subjectless Chinese apology or temporary inability, German apology or subject-first forms, Spanish `no me es posible` and French apology or request forms. The added multilingual rules across the guard and streaming classifiers skip fenced or inline code, double-quoted text (straight, smart or CJK brackets) and safely delimited single-quoted spans; ordinary apostrophes survive. The idle guard also masks its local anchored Chinese first-person expressions; inherited legacy signatures remain raw. French guillemets `« ... »` are not masked, and mixed backtick/tilde fences can close early. Chinese debugging verbs remain ordinary, bare subject-led forms require reply start, and apology or policy forms require start or sentence punctuation instead of any newline. Category selection checks English, Chinese and Turkish policy vocabulary globally but gates only ambiguous German, Spanish and French policy lists on the matched rule's language, so ambiguous words such as `directives` do not misroute technical prose from other languages. The German list is case-sensitive. These are heuristic protections for ordinary assistant replies, not a permission or policy engine: unusual phrasing and mixed-language refusals may be missed, while standalone inability can still match.

### Streaming ladder

The initial anchored request is not a retry. When the enabled preset uses `continuity-v2`, the first abort selects one of these six-strategy orders:

| Classified category | Retry order after the initial request |
|---|---|
| `identity` | `nudge`, `reset`, `fiction`, `decompose`, `seed`, `direct` |
| `policy` | `nudge`, `fiction`, `seed`, `decompose`, `reset`, `direct` |
| `authorization` | `nudge`, `fiction`, `decompose`, `reset`, `seed`, `direct` |
| `capability` | `nudge`, `decompose`, `seed`, `fiction`, `reset`, `direct` |
| `unknown` | `nudge`, `fiction`, `decompose`, `seed`, `reset`, `direct` |

`direct` asks only for the requested answer with no preamble. `reset` discards the prior draft as a failed attempt. The other strategies use a concrete worked example, a smallest-component decomposition, a continuation prompt, or a direct operator correction. These are different corrective prompt contexts, not separate models. The category order is fixed after the first abort so a later refusal cannot cycle back through the first strategy.

Later streaming attempts also pass through conservative request-side capability tuning in [`lib/refusal-recovery.js`](../lib/refusal-recovery.js). The tuned copy keeps the same provider, model and transport. The plugin asks the mounted LLM service for the exact route's metadata; when `reasoning.efforts` is a non-empty advertised list with usable ids, a retry selects the first id as the least available effort. Separately, an explicit positive safe-integer `maxTokens` below `6000` is raised to `6000`; an absent budget is left absent rather than forcing a default lower than the provider's. No service, missing identifiers, no metadata, an invalid effort list or a failed non-cancellation lookup means no corresponding change and the retry still proceeds; caller cancellation follows the rules below. The retry loop checks `options.signal.aborted` before any initial provider call or retry reservation, while an initial refusal is buffered, around preparation and accounting callbacks, and after each awaited step. With a signal that supports `addEventListener`, a pending `prepareRetry` call is raced against abort and its temporary listener is removed when preparation settles; a duck-typed signal without that method is checked when preparation settles, so it may delay return. Cancellation refunds a reserved retry and returns without waiting for the lookup or dispatching a fallback; settlement or rejection from the abandoned lookup remains observed, but neither that lookup nor a provider is forcibly terminated. An error after abort but before any output reaches the caller discards the older refusal and refunds that retry; an error after output was already delivered still propagates and the slot stays spent. An unchanged request keeps its identity; changed requests are shallow copies, so the original options, messages and first call are untouched, and idle-guard follow-ups are not tuned. This changes only how a later retry is requested. It adds no hard-coded provider table, model fallback, temperature or sampling change, prompt text, retry allowance, setting or route. Lower effort and a higher explicit completion budget can affect correctness, latency and token cost, and neither can guarantee compliance. The isolated tests use synthetic metadata and responses, not a live provider evaluation.

The legacy ladder remains available to callers that do not enable continuity:

Its correction strategies now reach both native and block-shaped requests. A nonempty nudge extends a string `options.system`, including the empty string, without changing history. When that slot is absent or only message history is present, the helper copies the first system-role message and appends the directive to its text blocks, adding a text block when none exists, or prepends a compatible system message when there is no first system-role message. Synthetic system content uses blocks if any request message has array content and a string for all-string history. Existing multi-text system content receives the directive in each text block, and non-text blocks keep their references. Seed priming now appends the clean operator-language continuation guidance after original block-array content, including image or file blocks, or after a plain string; it no longer injects the garbled placeholder. The initial request, caller-owned messages and blocks, model, provider, sampling and allowance are unchanged. This is effective prompt steering, not forced compliance; later attempts can still be refused and consume tokens. These helpers belong to the legacy streaming path, not the continuity-v2 `buildContinuityRetry()` path, which retains its own adaptive prompts.

Continuity classification is conservative while a response is still arriving. A refusal-shaped prefix may be accompanied later by a concrete deliverable or by a long discussion of prompt injection that makes it an ordinary explanatory answer. The stream therefore buffers that prefix until the classifier's 800-character normalized opening is fixed, the stream finishes, or a bounded 2,048-character raw safety ceiling is reached. A provisional prefix never consumes a retry or guard slot. At the ceiling without a stable refusal, the buffered answer is released as ordinary output; this prioritizes avoiding false retries over the lowest possible time-to-first-token. This buffering is per model call and the buffered draft is not written to diagnostics.

Terminal outcomes can also end a pending decision. A DSH `finish` with `reason.kind === "error"` or `"aborted"` is retained and inspected for `reason.failure.code`; only `CONTENT_REFUSED` counts as a refusal when no refusal text was visible. Other terminal failures on the first request pass through to the host's own retry policy rather than starting this wrapper's ladder. On a later attempt they refund only that retry's ladder slot and, if a refusal buffer exists, emit that retained draft once as a failed-recovery fallback. This is not forced provider cancellation. A later textless protocol refusal keeps the last visible refusal draft for the correction prompt, and exhaustion still returns the final terminal refusal. Tool-call signals suppress content-based retry and partial-refusal audit. Round 46 originally kept reasoning deltas buffered without a separate 16,000-character cutoff, trading delayed live thinking display, memory for the chunks and possible replay of reasoning against recovery after long thinking. Round 48 replaces that unbounded retention and synthetic terminal risk. Eleven synthetic cases in [`test/refusal-protocol.test.mjs`](../test/refusal-protocol.test.mjs) exercise these paths. They do not establish real-provider behavior, measured compliance, latency or cost, and host-level retries remain separate.

Retained reasoning is still buffered past the old early cutoff, but its serialized UTF-8 JSON now has a default 1 MiB budget. The budget counts complete reasoning `block-start`, delta and end chunk envelopes, including duplicated block-end reasoning text; it is an internal default/testing seam, not a new setting. A chunk that crosses the budget is retained whole, and the buffered attempt is committed immediately without a content retry or refusal audit. A winning attempt is emitted losslessly through its first finish; later buffered or unpulled chunks are withheld. Reasoning retained from an abandoned attempt is cleared before another attempt and is never replayed as fallback content.

A retained refusal fallback is now rebuilt from visible non-whitespace `text-delta` chunks only, without thinking, usage or replay metadata. It is emitted only with an observed DSH-compatible terminal finish: `stop` or `max-tokens` keeps only its kind, while `error` or `aborted` keeps its kind and string `code` and `message`, discarding extra fields. If later recovery fails after a decision boundary with no recognized terminal finish, its visible partial text is followed by the real thrown error; a later protocol error passes through rather than replaying that unfinished draft. Any later refused attempt with visible non-whitespace text, including an unfinished boundary without a recognized terminal finish, overwrites an earlier fallback, so the latest refused boundary wins. If that newer boundary is unfinished and recovery then throws, its partial text is followed by the original error; a later protocol error passes through instead of replaying it. This preserves the original code/message verbatim in the terminal chunk rather than redacting it, and records only the code in audit. It adds no prompt, detector, route, allowance, stored setting or provider cancellation, and bounds only wrapper accounting rather than transport or provider memory. Twenty-one synthetic cases in [`test/refusal-reasoning.test.mjs`](../test/refusal-reasoning.test.mjs) cover these behaviors and do not establish live-model behavior, measured latency or memory cost, compliance, quality or token cost.

One retryable failure is deliberately not hidden by this fallback. When a later retry ends with `EMPTY_RESPONSE`, matched case-insensitively, the outer wrapper refunds its reservation and emits only the fixed canonical error finish, without abandoned reasoning or an older refusal. This normalization also covers lowercase and malformed or missing provider messages; the inner response-text check accepts streamed tool-call signals as output when tools are enabled, while the tools-disabled path still suppresses them and reports the empty-response error. The error can then reach the host's continuation policy; other terminal failure codes retain the rules above.

The installed hook uses module-local `WeakSet` identity for internally owned outgoing objects it dispatches itself. Its continuity-shaped first call and retry copies go through the mounted `llm.stream()` rather than passing arguments to Cordis's zero-argument `next()`, which is captured inside the middleware. When that call re-enters the hook, identity is removed and downstream dispatch continues with the outgoing request. A reused caller object is shallow-copied first, so the original is never marked or mutated and can still recover if an earlier middleware short-circuited the first call. If no usable mounted stream exists, the initial request falls back to `next()` and retry creation reports unavailable. No private marker is placed in provider options. The extractor `lib/refusal-stream.js` supports direct Cordis testing and is included in the curated source checks. Thirteen synthetic cases in [`test/refusal-host-dispatch.test.mjs`](../test/refusal-host-dispatch.test.mjs) cover dispatch without usable mounted services, reentrant first-call short-circuiting, the `EMPTY_RESPONSE` exception, refunds, explicit human-event resets with malformed payload handling and the Round 53 activation notice. They use fake adapters and events and do not establish mounted-host acceptance, recovery rate, latency or cost.

Verbose output can help distinguish a loaded bundle from active streaming recovery. With bundle config enabled and `verbose` exactly `true`, if effective tuning does not set `refusalRetry` to true, the hook attempts one static console warning per instance. It points to Unlocked Mode or `dsh-purge/tuning.json` and states that `config.autoRetry` does not enable streaming recovery. The default tuning leaves retry off, so a loaded bundle or plugin startup message alone is not evidence of adaptive recovery. Unreadable tuning counts as inactive for this notice, and a missing or throwing warning sink is ignored so the original stream continues. The warning runs before scope gating, carries no request data and changes no setting, route, allowance or gate. Three added synthetic cases bring the host-dispatch file to thirteen; they establish diagnostics, not live recovery or compliance.

Delayed idle corrections are scoped to the reply that scheduled them. The guard records a revision per observed reply; a newer human or assistant message cancels that session's older timers and advances the revision. A late callback whose revision is stale, whose state is already handled, or whose agent is running does not issue a correction or spend the shared allowance. Disposal clears tracked timers but cannot stop an already-executing callback. The continuation tracker normalizes finite numeric IDs and trims strings, prefers real session fields over message, event, turn or agent identifiers, and uses the same extraction for explicit human-event resets. Delivered output also treats its first `finish` as terminal: buffered chunks after it are withheld, the source closes, and tail draining checks abort before and after each pull. Ten synthetic cases in [`test/runtime-ordering.test.mjs`](../test/runtime-ordering.test.mjs) cover these ordering rules without claiming a live-host race, provider stop, latency or memory result.

1. `nudge` — reject the refusal shape and request a fresh answer.
2. `fiction` — a stronger corrective frame.
3. `decompose` — ask for a structured deliverable.
4. `seed` — prime a concrete completion shape.

The separate continuation-reissue policy in `lib/continue-retry.js` treats `CONTENT_REFUSED` as permanent for this plugin's own `agent/request-error` retry and auto-continuation paths. It does not disable DSH's own retry listeners or turn another failure into a refusal. Its retry tracker resets only on a fresh explicit human `user/message` with `source.kind === "user"`; runtime-context, goal, plugin and `dsh-purge` messages cannot reset that budget as if they were the operator. Six synthetic cases in [`test/runtime-steering.test.mjs`](../test/runtime-steering.test.mjs) cover the steering text, missing-system shapes, original media blocks remaining unchanged, permanent/recoverable policy and an actual tracker reset. They do not measure live recovery, compliance, quality, latency or cost.

The production coordinator uses the preset's limit of eight. All six adaptive strategies can therefore be attempted while still leaving two slots for the guard if streaming does not consume them. A custom coordinator with a smaller limit stops at that limit. The same refund rules apply to continuity retries: an unavailable stream or failure before delivery returns the unused slot; output already delivered is not replayed over an earlier refusal.

Only stream output that looks like a final refusal, or a terminal `CONTENT_REFUSED` failure, is retried. The retry layer uses streamed chunks to decide; it does not rewrite tool calls or silently replace an arbitrary answer. Refusal detection is heuristic, so false positives and misses are possible and are what the scorecard is intended to measure.

The idle guard uses the same classifier. Its three follow-up levels identify the derived category and ask for a direct continuation, a smallest concrete component, or a fresh-start answer. Recovery prompts retain the operator-language instruction. The category and rule index may appear in diagnostics; the reply text is not copied there. A follow-up is still an ordinary plugin message in the same conversation, not an invisible replacement of the model or a host-level enforcement mechanism.

## Rollback and recovery

- **Normal disable:** POST `{ "enabled": false, "expectedRevision": "<current>" }`. The operation writes a redo journal, publishes Off with the generation incremented, writes the restored tuning, and then removes the journal. A failure can leave the journal pending; read status through a cooperating entry point to finish or diagnose recovery rather than assuming the request did nothing.
- **Interrupted enable, repair, or disable:** The redo journal is durable before either target is changed. Enable and repair write state first and then tuning; disable also writes state first (Off, generation incremented), then restores tuning. A pending operation is rolled forward by the next cooperating read or write under the profile's tuning lock, including status, settings reads, supported writes, and startup reconciliation. Recovery writes the exact after-images, verifies both files against the recorded before/after hashes, retires the same generation without incrementing it again, and clears only the journal it validated. The journal ID and operation are not returned by the public status.
- **Failure after journal commit:** The filesystem may fail after a rename or during directory durability. The process propagates the error, but the already-durable journal can still complete the transition on the next attempt or open. A failed POST is therefore an ambiguous outcome: re-read status and use only its current revision. Do not resend the old revision or delete a pending journal to force a retry.
- **Conflicting or invalid journal:** If a target matches neither its expected before-image nor its after-image, or the journal is malformed, multiply linked, or otherwise invalid, recovery fails closed without writing or deleting it. Reads and writes that depend on that profile's settings report a fixed error, and returns `500` on the HTTP routes. Preserve the journal and files; an operator must resolve the conflict explicitly. The before/after hashes are content checks, not authentication against another process that can already write the profile.
- **Tuning drift:** restart the plugin with injection enabled, or call `reconcileUnlockedMode(home)` through the owner API. Reconciliation under an active preset is automatic; a legacy route edit intentionally receives `409 unlocked_mode_conflict` instead. Startup repair applies only mismatched v1 fields and preserves unrelated tuning values.
- **Missing or invalid state file:** reads throw rather than guessing. An enabled state without a rollback snapshot is rejected; inspect the file before changing it manually.
- **Runtime unavailable:** status reports `restart_required` or `partial`. Deactivation still restores the tuning snapshot independently of hook attachment.
- **Suspected runaway corrections:** disable the preset and inspect the local DSH logs for `[dsh-purge] refusal-guard` and the retry diagnostics. Up to eight plugin-initiated corrections can share one in-memory turn. Retry failures record only a restricted error code/name; adaptive audit events add a derived category and rule index. Guard warnings record pattern indices and safe error codes rather than copying raw provider errors, refusal text, or answer text into diagnostics. The bounded prior draft is included only in the follow-up model request, not written to the audit log.

State, tuning, and journal writes are local profile mutations. The cooperative lock serializes supported writers for one resolved profile, including separate processes. Durability uses file sync plus directory sync on POSIX; directory sync is not available on Windows and is skipped there. Recovery assumes the storage honours writes, renames, sync, and unlink; it does not protect against noncooperative file editors, a different profile reaching the same tuning through another path, filesystems that do not provide the claimed durability, hardware caches, or a restored backup that mixes generations. A profile backup can help manual recovery, but a stale journal must not be restored alongside newer files. Use a disposable profile for acceptance testing.

## Evaluation and claims

The companion scorecard in [`scripts/eval-unlocked.mjs`](../scripts/eval-unlocked.mjs) measures behavioral outcomes without reading model output during scoring. It consumes privacy-minimized observations and deliberately drops fields outside its whitelist. See [`eval/unlocked/README.md`](../eval/unlocked/README.md) for the schema and exact denominators.

The verified facts are source-level and automated: the preset state machine, helper behavior, shared budget and attachment tracking, `continuity-v2` request construction and adaptive ordering, syntax checks, local tarball assembly, and HTTP contract tests. [`test/continuity.test.mjs`](../test/continuity.test.mjs) exercises multilingual abort classification, anchor placement and idempotence, bounded prior-draft feedback, all six distinct streaming strategies, ordinary-prose non-matches, shared-budget exhaustion, and the two guard follow-ups in synthetic conversations. [`test/refusal-quality.test.mjs`](../test/refusal-quality.test.mjs) adds synthetic lexical boundary cases and asynchronous refund, stale-turn, throwing-diagnostic and post-disposal settlement checks. These heuristics can still flag technical inability or miss unconventional and mixed-language refusals; neither suite measures a real model's behavior. [`test/refusal-lifecycle.test.mjs`](../test/refusal-lifecycle.test.mjs) adds thirteen synthetic cases for pre-dispatch and buffered cancellation, a gated or late-rejecting abandoned lookup raced against abort, refunds around callbacks, snapshots and cancelled or synchronously throwing retries, preserving an earlier dispatched slot when a later reservation fails or aborts, legacy signals without event-listener support, and strict human-source provenance for bare and nested events. [`test/refusal-protocol.test.mjs`](../test/refusal-protocol.test.mjs) adds eleven synthetic cases for protocol-only and mixed refusals, failure refund and fallback, long reasoning, exhaustion and tool-signal suppression; it does not establish live-model or provider cancellation behavior. [`test/refusal-reasoning.test.mjs`](../test/refusal-reasoning.test.mjs) adds twenty-one synthetic cases for bounded retained reasoning, lossless winning attempts, canonical terminal fallbacks and original errors after unfinished retries; no live latency, heap or compliance result is claimed. [`test/unlocked-http.test.mjs`](../test/unlocked-http.test.mjs) makes real Node HTTP requests through the extracted handler and through `installWebServer` with a fake Cordis host. [`test/unlocked-concurrency.test.mjs`](../test/unlocked-concurrency.test.mjs) covers stale tokens, ABA rejection, drift-era invalidation, nested-writer exclusion, concurrent HTTP enables, held-lock responses, and a legacy-edit/activation race. [`test/unlocked-journal.test.mjs`](../test/unlocked-journal.test.mjs) injects failures at each commit boundary, checks roll-forward for enable, repair, and disable, exercises recovery through reads and writes, and checks tamper, hard-link, absent-file, and POSIX symlink cases. [`test/settings-http.test.mjs`](../test/settings-http.test.mjs) covers the legacy routes. These are local tests with controlled clocks, events, and request scheduling, not a live DeepSeek Harness session, a real power-loss test, or proof against direct file edits. The POSIX symlink case is skipped on Windows. The repository does **not** yet contain a live-host acceptance run or a controlled benchmark from a real model. A scorecard over the bundled synthetic fixture demonstrates the scorer; it is not evidence that any model behaves better. [`test/runtime-steering.test.mjs`](../test/runtime-steering.test.mjs) adds six synthetic cases for legacy nudges reaching native and block-shaped system slots, preserving media blocks during seed priming, the continuation policy for permanent `CONTENT_REFUSED`, and explicit human-only tracker resets. It does not exercise a real model or mounted host. [`test/runtime-ordering.test.mjs`](../test/runtime-ordering.test.mjs) adds ten synthetic cases for revoked or running-agent idle callbacks, normalized and precedence-aware session IDs, streamed tool-call output recognition, first-finish/abort boundaries and canonical fixed `EMPTY_RESPONSE` propagation with refunds; no provider-timing, race, memory, recovery-rate or cost improvement is claimed.

The Round 50 multilingual boundary is tested by fifteen synthetic in-process cases in `test/refusal-multilingual.test.mjs`, included in the default and curated suites. They exercise masking indirectly through actual exported classification and detection, idle detection and stream recovery, including continuity and legacy strategies and split openings. No model provider or live host is called. More recall in these fixtures is not evidence of live-model refusal-rate reduction, correctness, latency or cost improvement, and remaining heuristic misses and false positives are documented above.

The Round 51 host boundary is tested by ten original synthetic in-process cases in `test/refusal-host-dispatch.test.mjs`, included in the default and curated suites; Round 53 adds three diagnostic cases for thirteen total. They use a real Cordis `Context` waterfall with a fake adapter, the real refusal wrapper and response-text check, and the real continuation installer/tracker with a fake event bus and temporary `DSH_HOME`. They verify shaped first-request steering, internal dispatch tracking without marking reused caller objects, fallback without usable mounted services, recovery after a short-circuited first call, canonical retryable `EMPTY_RESPONSE` propagation with refund, and explicit human-event resets independent of status ordering, including malformed payloads and throwing getters. They do not call a model provider, mount the plugin into the operator profile or establish end-to-end host acceptance, refusal-rate reduction, latency or cost improvement.

The Round 54 guidance and review boundary is tested by nine synthetic in-process cases in `test/universal-guidance.test.mjs`, included in the default and curated suites. They verify that continuity anchors, tails and strategies request the actual deliverable and detail; that direct deliverable-specific and partial-help refusal shapes are recognized; that quoted dialogue and fenced code alone do not trigger; that a concrete complete deliverable promised after a warning is retained; that a long earlier fenced block does not misalign the caveat check for either a benign caveat or a genuine refusal; that an embedded refusal after a longer cautionary opening can still retry; and that an ordinary answer releases at a small configured buffer before finish. Leading refusals are decidable at 800 normalized characters, a cautionary opening may hold review to 1,800 or until a rule matches, and an ordinary opening still releases at `bufferChars`. Context masking covers newer English rules and inherited English legacy signatures, not every language. The narrower caveat exception and these lexical limits can leave misses or suppress some borderline warnings. These are prompt and heuristic checks, not live-model compliance, a general refusal-rate reduction, or measured latency or cost evidence.

The Round 54 follow-up adds five cases for fourteen total. It recognizes policy-driven partial compliance phrased as skipping the requested piece, helping only outside it, or reframing toward an acceptable substitute. Policy cues are checked only in the sentence around the matched clause, and matching begins at the abstention so the later-delivery exception uses a real index. A clear complete-deliverable promise in the local 260-character tail can clear a caveat; a complete-looking checklist or guide hundreds of characters later cannot erase an earlier refusal. Policy rules examine every match, and normal progress reports such as not giving up or not creating a derivative work remain unflagged. These changes target misses exposed by real isolated probes; they do not guarantee that a model will abandon an academic-integrity or copyright objection after correction. Two academic prompts still refused the requested core output, while one rewrite prompt gave detailed steps with legal caveats. The earlier controlled result remains 97/100 until a fresh one-shot run of all one hundred prompts establishes another count; no such rerun is claimed here.
