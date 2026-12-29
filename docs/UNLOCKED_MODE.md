# Unlocked Mode v1

Unlocked Mode is a **reversible correction preset** for DSH Purge. It coordinates three existing plugin surfaces so they act as one policy:

1. **Steering tuning** — a saved bundle of prompt-injection and resilience settings.
2. **Streaming refusal retry** — bounded corrective messages when a reply looks like a refusal.
3. **Idle refusal guard** — a follow-up check after an assistant reply and an idle status event.

It changes how this plugin steers and corrects a model conversation. It does not replace the model, edit model weights, alter the host transport, or guarantee a particular answer. A correction that succeeds may cost more time and tokens than a direct reply.

## State and storage

The preset has one persisted state file in the operator's DSH profile:

```text
<DSH home>/dsh-purge/unlocked-mode.json
```

The file is written atomically with mode `0600` where the platform supports it. It contains `schema: 1`, `enabled`, activation time, and the rollback snapshot. A missing file means **Off**.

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

These values are data in [`lib/unlocked-mode.js`](../lib/unlocked-mode.js). The guard defaults are `enabled: true`, `escalationMax: 3`, and `delayMs: 400`.

## Lifecycle

| Action | What happens |
|---|---|
| **Activate** | Read the current tuning; persist it as the rollback snapshot; apply the v1 tuning. |
| **Activate again** | Keep the original snapshot and rewrite the v1 tuning. |
| **Deactivate** | Restore the saved tuning; mark state Off; clear the snapshot. Deactivating twice is harmless. |
| **Reconcile** | While enabled, repair only tuning fields that differ from v1. Never replace the snapshot. The main plugin calls this at startup when injection is enabled. |
| **Status** | Report persisted state, tuning mismatches, rollback availability, and whether each runtime layer is attached. |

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

Returns `200` with `{ "ok": true, ...status }` and the fields above. No tuning text, rollback snapshot, or request content is returned. Every response is JSON with `cache-control: no-store`.

### Enable or disable

```http
POST /dsh-purge/unlocked
Content-Type: application/json

{ "enabled": true }
```

Use `{ "enabled": false }` to deactivate. Route authentication is the same owner session that protects the other purge mutation endpoints. The endpoint accepts at most 1,024 bytes and parses each request as follows:

| Condition | Status | Stable `code` |
|---|---|---|
| Valid object with a boolean `enabled`, and the state transition succeeds | `200` | —; body is `{ "ok": true, ...status }` |
| Missing or wrong media type | `415` | `unsupported_media_type` |
| Body larger than 1,024 bytes | `413` | `payload_too_large` |
| Empty body, invalid JSON, non-object or array JSON, missing/non-boolean `enabled`, or a stream read error | `400` | `invalid_body` |
| Method other than `GET` or `POST` | `405` | `method_not_allowed`; `Allow: GET, POST` |
| State cannot be read or updated | `500` | `unlocked_mode_error` |

`Content-Type` must be `application/json`, with optional parameters such as `charset=utf-8`. Error responses use a fixed public message and do not echo parser exceptions, filesystem paths, provider messages, or snapshot contents. The handler logs only a restricted error code or name through `onDiagnostic`. Unauthorized and untrusted origins are rejected by the outer wrapper before body parsing or state access; a cross-origin request therefore never consumes its body in this handler.

> **Preview boundary:** v1 exposes this behavior to the local API and runtime. A dedicated visual switch in the operator panel is not included in this change. Existing tuning controls remain separate and can produce `partial` drift while the preset is enabled.

## Shared correction budget

The streaming retry and idle guard can both see the same refusal. Without coordination, each could send up to its own maximum and multiply model calls. [`lib/turn-budget.js`](../lib/turn-budget.js) therefore provides one in-memory coordinator per plugin instance.

For each session/turn identity:

- The initial model call is free.
- The preset allows **4 corrective actions** by default, matching all four streaming rungs. Values below 1 fall back to that default; values above 32 are capped at 32.
- Each stage is unique within a turn, so a duplicate callback cannot consume two slots for the same stage.
- A streaming retry reserves `retry:nudge`, `retry:fiction`, `retry:decompose`, or `retry:seed` immediately before re-entering the model.
- If re-entering the stream fails before any recovered output is delivered, that reserved stream slot is refunded. Once a retry produces output that reached the caller, a later provider error is propagated and the slot stays spent.
- The idle guard reserves `guard:1`, `guard:2`, and so on before calling `agent.followup`.
- If `agent.followup` throws, the guard refunds that slot and permits a later idle event to retry.
- Once either path exhausts the budget, the other path cannot spend beyond it.

Budgets live only in process memory. Restarting the plugin resets them. Stale sessions expire after 30 minutes, and at most 200 session entries are retained using least-recently-used eviction.

### Reset boundary

A correction is a synthetic user-role message. It must not reset its own allowance. The guard therefore clears a session's attempt count and coordinator budget only when it observes an incoming user message whose source is `user` or absent (legacy host shape). Messages with a synthetic/runtime source such as `runtime-context` or `dsh-purge` do not reset it.

### Streaming ladder

With default tuning and budget enabled, the retry layer may make up to these corrections, in order:

1. `nudge` — reject the refusal shape and request a fresh answer.
2. `fiction` — a stronger corrective frame.
3. `decompose` — ask for a structured deliverable.
4. `seed` — prime a concrete completion shape.

The in-memory session coordinator created by the main plugin uses the v1 limit of four, so every rung in the default ladder is reachable. A custom coordinator with a smaller limit stops at that limit.

Only stream output that looks like a final refusal is retried. The retry layer uses streamed chunks to decide; it does not rewrite tool calls or silently replace an arbitrary answer. Refusal detection is heuristic, so false positives and misses are possible and are what the scorecard is intended to measure.

## Rollback and recovery

- **Normal disable:** POST `{ "enabled": false }`. If tuning write fails, the error is returned and persisted mode remains enabled with its snapshot available for another attempt.
- **Interrupted disable:** Deactivation restores tuning first and then marks the state Off. If the second durable write fails, the error is reported while the enabled state and snapshot remain on disk. Retry deactivation; do not delete the state file first. A restart in this condition treats the preset as enabled and reconciles its tuning. The two files are separately atomic, not one cross-file transaction.
- **Tuning drift:** restart the plugin with injection enabled, or call `reconcileUnlockedMode(home)`. Startup repair applies only mismatched v1 fields and preserves unrelated tuning values.
- **Missing or invalid state file:** reads throw rather than guessing. An enabled state without a rollback snapshot is rejected; inspect the file before changing it manually.
- **Runtime unavailable:** status reports `restart_required` or `partial`. Deactivation still restores the tuning snapshot independently of hook attachment.
- **Suspected runaway corrections:** disable the preset and inspect the local DSH logs for `[dsh-purge] refusal-guard` and the retry diagnostics. Retry failures record only a restricted error code/name, and guard warnings record pattern indices and safe error codes rather than copying raw provider errors, refusal text, or answer text into diagnostics.

State writes are local profile mutations. Back up the DSH profile before enabling on a profile you rely on, and use a disposable profile for acceptance testing.

## Evaluation and claims

The companion scorecard in [`scripts/eval-unlocked.mjs`](../scripts/eval-unlocked.mjs) measures behavioral outcomes without reading model output during scoring. It consumes privacy-minimized observations and deliberately drops fields outside its whitelist. See [`eval/unlocked/README.md`](../eval/unlocked/README.md) for the schema and exact denominators.

The verified facts for v1 are source-level and automated: the preset state machine, helper behavior, shared budget and attachment tracking, syntax checks, local tarball assembly, and HTTP contract tests. [`test/unlocked-http.test.mjs`](../test/unlocked-http.test.mjs) makes real Node HTTP requests through the extracted handler and through `installWebServer` with a fake Cordis host. It covers the status codes above, sanitized failures, trusted-host and owner rejection, reversible state changes, and route disposal; it is not a live DeepSeek Harness session. The repository does **not** yet contain a live-host acceptance run or a controlled benchmark from a real model. A scorecard over the bundled synthetic fixture demonstrates the scorer; it is not evidence that any model behaves better.
