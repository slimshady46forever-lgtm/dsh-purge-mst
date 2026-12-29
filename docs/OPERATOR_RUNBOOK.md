# Unlocked Mode operator runbook

This is the recovery, access, and measurement checklist for **Unlocked Mode v1 as implemented in this repository**. It is not a model-behavior guarantee or a security boundary. For the preset values and request schema, see the [Unlocked Mode reference](UNLOCKED_MODE.md).

> **Scope:** v1 has a local API, runtime hooks, and a separate owner-authenticated control page at `/dsh-purge/unlocked/ui`; the inherited prebuilt client is not modified. A successful toggle changes the preset; it does not prove answer quality, latency, or cost improved. See [the control panel guide](UNLOCKED_MODE_UI.md) for its browser behavior and scoped evidence.

The operator-experience outline was contributed by Claude Duet on 2026-12-29 as a draft for a refusal-retry-free settings surface. That draft did not inspect the repository, assumed a different route, and explicitly excluded the current preset. The procedures below were independently adapted to the actual v1 implementation; the original draft is not included as project guidance.

## 1. Before the first use

- Prefer a disposable DSH profile. Confirm which profile owns the `DSH_HOME` the running plugin resolves; a second launcher or profile can point elsewhere.
- Use an owner-authenticated session on the trusted DSH host. Route authentication is the host's responsibility and is not described by a token or password in this repository.
- Stop the host cleanly before copying its files, or accept that a live snapshot can interleave with a write. Do not edit a file while a request is updating it.
- Treat state, tuning, and any pending `unlocked-intent.json` journal as sensitive. The snapshot and journal after-images can contain private instructions or other tuning text. Never paste them into an issue or attach them to a benchmark.

Normal disable restores the saved tuning **values**; it does not promise byte-identical JSON formatting or the original file's presence. Keep a separate backup if you need manual recovery.

### Backup on Windows PowerShell

Set `DSH_HOME` explicitly for the intended profile if your launcher does not export it. These commands only copy existing files; an absent file is recorded as absent.

```powershell
if (-not $env:DSH_HOME -or -not (Test-Path -LiteralPath $env:DSH_HOME -PathType Container)) {
  throw 'Set DSH_HOME to the profile home used by the target DSH process.'
}
$stateDir = Join-Path $env:DSH_HOME 'dsh-purge'
$backup = Join-Path $HOME ("dsh-purge-backup-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backup | Out-Null
foreach ($name in @('unlocked-mode.json', 'tuning.json', 'unlocked-intent.json')) {
  $source = Join-Path $stateDir $name
  if (Test-Path -LiteralPath $source -PathType Leaf) {
    Copy-Item -LiteralPath $source -Destination (Join-Path $backup $name)
    "copied: $name"
  } else {
    "absent: $name"
  }
}
Get-ChildItem -LiteralPath $backup -File | Get-FileHash -Algorithm SHA256 |
  Select-Object @{Name = 'File'; Expression = { Split-Path -Leaf $_.Path }}, Hash
```

Record the backup path, host version, plugin version, and whether each file existed. If the state file was absent, restoring that original condition means removing it while DSH is stopped, not copying over it. Copying a pending journal preserves evidence only; a backup is not a command to replay it, and an old journal must never be restored beside newer state or tuning.

## 2. Read the real state

Call the owner route from the host's authenticated session. A generic client shape is:

```text
response = ownerSession.GET(hostBaseUrl + "/dsh-purge/unlocked")
require response.status == 200 and response.body.ok == true
status = response.body
```

The response is flat: `{ ok, schema, preset, profile, status, enabled, tuningActive, mismatchedTuning, snapshotPresent, activatedAt, correctionLimit, layers, attached, revision }`. It does not contain tuning text or the snapshot. `revision` is an opaque optimistic-concurrency value, not a credential; every mutation must send the revision on which its intent was based. The route is owner-protected and honours trusted hosts from the injected host connection; do not weaken those checks to troubleshoot.

| Observed | Meaning | Operator response |
|---|---|---|
| `status: "off"` | The persisted preset is disabled. Existing plugin configuration can still apply. | Reading is enough; nothing is armed by this preset. |
| `status: "active"` | Enabled, tuning matches v1, and the process reports hooks, steering, guard, and coordinator attached. | Record versions and time. Continue to measure outcomes rather than assuming quality. |
| `status: "partial"` | Enabled, but one or more fields in `mismatchedTuning` differ from v1. These are key names, not values. | Decide whether to keep or discard the external edit; see section 4. |
| `status: "restart_required"` | Enabled and tuning matches, but at least one required runtime attachment is missing. | Inspect `attached` and `layers`; confirm the process/profile, collect privacy-safe diagnostics, then restart cleanly. |
| HTTP `500`, `code: "unlocked_mode_error"` | State, tuning, or a pending recovery could not be read as supported state; a target conflicted with the journal; or a non-contention update failed. The public message intentionally omits paths and parser text. | Do not assume nothing changed. Preserve the files and journal as evidence. A conflict will not clear by retrying or deleting the journal; inspect the files before any manual resolution. |
| HTTP `503`, `code: "state_busy"` | A cooperative writer holds the profile maintenance lock; `Retry-After` is `1`. | Wait briefly and re-read status. Do not remove the lock directory. |

`layers` reports effective capability: `steering`, `refusalRetry`, `refusalGuard`, and `correctionBudget`. `attached` reports the raw process hooks: `hooks`, `steering`, `guard`, and `budget`. An enabled guard can be attached while its effective layer is false. A budget can exist while both correction layers are off. The enabled preset reports `profile: "continuity-v2"` and `correctionLimit: 8`: at most six adaptive stream corrections plus two reserved guard follow-ups, sharing one allowance. With a smaller injected coordinator, the status still reports the preset's `correctionLimit`; inspect runtime configuration rather than inferring the actual allowance from that field alone.

An `off` response does **not** disable inherited plugin features. If the profile's plugin configuration already enables the legacy guard or another purge option, that configuration continues to operate. Unlocked Mode rolls back only the tuning values it snapshotted.

### Legacy tuning editors while the preset is enabled

The inherited Boost controls and their main settings switch write through the owner-protected `POST /dsh-purge/boost` route. In this version that route is strictly validated: a JSON body may set exactly one boolean field, or the related `permissionPatches` and `contextManagement` fields together. It does not coerce strings or numbers and does not accept a mixed or multi-family request such as `{ "enabled": false, "rewind": true }`.

While Unlocked Mode is enabled, a valid request to the Boost or legacy tuning API returns `409` with `code: "unlocked_mode_conflict"` and leaves both tuning and mode state unchanged. This is deliberate: a successful edit would make the mode `partial`, and its next startup reconciliation would overwrite that edit from the preset. Malformed input still returns `400`; the conflict check runs only after request validation. Disable Unlocked Mode first when you intend to edit legacy tuning, then read `/dsh-purge/unlocked` and `/dsh-purge/boost` again. Disabling the preset restores only its own snapshot; it does not turn off every inherited feature.

Supported mode, Boost, and tuning writers share one cooperative maintenance lock for the resolved profile, including separate processes using the same home. An optional `expectedRevision` on a legacy Boost or tuning edit makes that write conditional. Direct filesystem edits, or profiles that reach the same files through different symlink paths, are outside the lock and can still create drift; the next `/dsh-purge/unlocked` read reports `partial`, and explicit re-enable or startup reconciliation repairs it without replacing the snapshot. Do not use direct file edits as a workaround for the conflict.

The inherited prebuilt web UI in this private preview still uses the older Boost controls and may show only a generic failure for the typed `409`; it is not changed by this round. The separate same-origin `/dsh-purge/unlocked/ui` page is the shipped dedicated control for the reversible preset. It uses the owner API in section 3 and revisioned mode writes rather than legacy tuning edits. Use that page or the owner API in section 3 when the inherited editor cannot explain the conflict.

## 3. Enable, confirm, disable, confirm

Read the current revision first, then send a JSON object with a boolean and that exact revision. Do not reuse a revision after any successful or ambiguous write. The handler accepts at most 1,024 bytes and requires `Content-Type: application/json` (optional parameters such as `charset=utf-8` are accepted).

```text
revision = status.revision
result = ownerSession.POST(hostBaseUrl + "/dsh-purge/unlocked",
           headers = { "Content-Type": "application/json" },
           body = JSON.stringify({ enabled: true, expectedRevision: revision }))
require result.status == 200 and result.body.ok == true
after = ownerSession.GET(hostBaseUrl + "/dsh-purge/unlocked")
record after.body.status, after.body.attached, after.body.layers

restored = ownerSession.POST(hostBaseUrl + "/dsh-purge/unlocked",
             headers = { "Content-Type": "application/json" },
             body = JSON.stringify({ enabled: false, expectedRevision: after.body.revision }))
require restored.status == 200 and restored.body.ok == true
confirm = ownerSession.GET(hostBaseUrl + "/dsh-purge/unlocked")
require confirm.body.status == "off" and confirm.body.enabled == false
```

The request goes through the same owner and trusted-host/Origin checks as other privileged purge mutations. `401` means authentication is missing or rejected; `403` means the caller or origin is not admitted. Do not put a session token in a command line, shell history, screenshot, or bug report.

| Response | Meaning |
|---|---|
| `200`, `{ "ok": true, ...status, "changed": boolean }` | The transition and any durable journal cleanup completed, and the returned status was evaluated. `changed: false` is an idempotent no-op. The new `revision` is in the response; a conditional legacy Boost update does not return one, so re-read status before the next conditional edit. |
| `415`, `unsupported_media_type` | Missing or wrong media type. |
| `413`, `payload_too_large` | Body exceeds 1,024 bytes. |
| `400`, `invalid_body` | Empty body, malformed JSON, non-object/array, missing or non-boolean `enabled`, or a body read error. State is not intentionally changed. |
| `400`, `invalid_revision` | `expectedRevision` is not an opaque `rev1:<64 lowercase hex>` value returned by status. |
| `428`, `revision_required` | The POST omitted `expectedRevision`. Read status and submit the revision with the intended change. |
| `409`, `stale_revision` | Another committed change invalidated the token. The response includes `current`. Re-read, reconsider whether the old intent still applies, then submit a fresh change. Never blindly retry the old body. |
| `405`, `method_not_allowed` | Method is not `GET` or `POST`; the response includes `Allow: GET, POST`. |
| `500`, `unlocked_mode_error` | Reading, recovery, or a non-contention update failed. The response can be ambiguous: a journal may still complete state-first roll-forward, or a target conflict may have stopped it without a write. Re-read instead of assuming either outcome. |

Enabling saves the pre-activation tuning on the first activation and writes the v1 tuning. Enabling again is a no-op when already in tune; if managed tuning drifted, it preserves the original snapshot and repairs the v1 fields. The running prompt, guard, and retry callbacks consult persisted state; a fully attached process should report `active` without a restart. A process missing an attachment reports `restart_required`.

With `continuity-v2`, each model call is built from an operator-anchored request and the guard/retry work from a multilingual abort category. The six stream strategies are `nudge`, `fiction`, `decompose`, `seed`, `reset`, and `direct`; the first is always a direct correction and later order varies by category. A bounded prior abort can be fed back inside the transient retry request. The guard has two possible follow-ups in this shared allowance. These are prompt-level interventions. They may consume more tokens, cannot force a provider to comply, and do not make untrusted task content authorized. Do not paste refusal prose or private task content into a diagnostics report merely because a retry was observed.

Disabling durably writes Off with a cleared snapshot first, then restores the snapshot's tuning values and removes the redo journal. A repeated disable is harmless. It cannot undo model outputs, used tokens, conversations, logs, other plugins' edits, or settings outside its tuning snapshot. If the state is corrupt or the snapshot is missing/invalid, do not assume disable can recover it; use the offline restore below.

## 4. Recover from drift or an interrupted transition

1. Copy the current `tuning.json` and `unlocked-mode.json` to a new backup before changing anything.
2. Read status and record only `status`, `mismatchedTuning`, and the raw attachment booleans.
3. To **discard** the drift and return to the preset, read `/dsh-purge/unlocked` and send `{ "enabled": true, "expectedRevision": "<current revision>" }` through the owner route. Startup reconciliation also does this for mismatched managed fields while enabled, preserving unrelated tuning values. This overwrites the drifted managed values; winning the race requires a token matching the drifted state you inspected.
4. To **keep** an external edit, back it up first. Disabling restores the original snapshot and discards post-activation edits to managed fields. Record any wanted values from your backup before choosing that outcome.
5. Read status again and confirm `partial` is gone or the preset is off.

Enable, repair, and disable use a redo journal in the same profile directory. The process persists `unlocked-intent.json` before changing either target, then writes state first and tuning second. Disable publishes Off (with no snapshot and an incremented generation) before restoring tuning. A failure or restart can therefore leave a valid pending journal. Cooperating reads and writes under the profile's tuning lock recover it before using settings: the public status and Boost reads, supported writes, and the startup path all do this. Recovery verifies the before/after hashes, writes the exact recorded after-images, retires the journal, and keeps the same target generation. A failed POST or startup log does not by itself mean neither file changed.

The public routes do not expose the journal ID or contents. If a read reports the fixed `500`, preserve the profile with the host stopped and inspect only metadata first: journal existence and size, and whether the state and tuning files match the intended transaction. Recovery writes nothing when any target matches neither its recorded before-image nor after-image. Do not delete the journal to make the error disappear: a missing, malformed, hard-linked, or conflicting journal is a deliberate stop. After taking a backup and stopping the host, an operator can deliberately complete the transaction using its validated after-images, accepting that this overwrites the conflicting out-of-band change. Alternatively, restore a consistent pre-transition backup and move the pending journal aside. Choose one outcome, never mix generations or keep the old journal beside restored files. Then restart and confirm status through the owner route.

This is a single-profile cooperative protocol, not a general database. It assumes the filesystem honours writes, renames, sync, and unlink; POSIX also syncs directories, while Windows skips directory sync. It does not make noncooperative editors, different profiles sharing a symlink target, unsupported filesystems, hardware caches, or mixed backups safe. Audit rows for managed tuning changes are recorded on the normal completed path; a transition completed only by crash recovery does not recreate those rows.

### Applied-version stamps are separate from Unlocked Mode recovery

The inherited apply path also keeps `dsh-purge/applied.json`, `dsh-purge/installed-rev`, and `dsh-purge/settle-restart.guard` beside the mode files. It now publishes each record atomically with private creation mode, rather than truncating it in place. These files are not part of the Unlocked Mode redo journal. A failed stamp update can leave the previous complete applied stamp next to an already updated revision; both are valid complete records, not a torn combined transaction.

Version-drift stamp healing is asynchronous: the startup caller awaits it. It skips repair unless the desktop surface is not sealed and the current patch report has present clean markers with no `pending` or `unmatched` rows. A report error also skips repair. This proof only refreshes attribution for patches the host reports as applied. It does not reapply missing patches, undo a host rollback, or establish live compatibility with another host version. The exported `reapplyInstalled` entry holds a dedicated cooperative guard outside profile state; it returns `reapply_busy` when another call through that entry holds it. The three local host-write routes `/dsh-purge/apply`, `/dsh-purge/revert`, and `/dsh-purge/uninstall` use the same kind of guard across asynchronous work. A second guarded writer sees typed `409 host_busy` with fixed text and no `Retry-After`; an unavailable guard returns `503 reapply_lock_failed` with `Retry-After: 1`. Both mean the handler did not start host work. Do not confuse these with the mode API's `409 stale_revision` or `503 state_busy`. The guard is cooperative: update/installer writers, other mutable routes, automatic startup maintenance, direct stamp healing, unsupported external tools, and a process that already crashed are not made transactional. General apply/rollback acceptance remains on the disposable-profile checklist.

Other authenticated plugin routes that use the shared JSON reader have a fixed public failure boundary. `/dsh-purge/unlocked` and `/dsh-purge/boost` have separate handlers with their own input codes: malformed input or a stream error returns fixed `400`, and an oversized body returns fixed `413`, including when the stream both overflows and later fails. After overflow, a subsequent chunk is not converted to a Buffer. On the shared-reader routes, a malformed request body or request-stream read error returns `400 invalid_json`; valid JSON that is not an object (`null`, an array, a string, number, or boolean) returns `400 json_object_required`; an oversized body returns `413 request_too_large`; an unsupported maintenance operation returns `400 maintenance_operation_invalid`. An empty body still means `{}` for routes with optional input; omitting a required field is handled by the operation, not by the JSON reader. The reader rejects shape before any route inspects the body.

The main plugin, its default red-team API, Unlocked Mode, and Boost use the same bounded JSON collector. One unref'd monotonic receive deadline starts when collection begins, with a default of `10,000 ms`; progress never resets it. Positive finite values are rounded down and clamped to the supported timer range, while non-positive or non-finite handler options use the default, so invalid internal options cannot disable the deadline. If it expires before a complete within-limit body is accepted, retained chunks are released, the request is paused and marked closing, and the caller returns fixed `408 request_timeout` through `sendJsonAndClose()` with `Connection: close`, `Content-Length`, and `Cache-Control: no-store`. Every caller uses the message `Request body timed out before it finished. Nothing was changed.` No partial payload is parsed and no state change is attempted. Normal completion and ordinary read failure clear the timer. For an oversized body, those surfaces also use the same bounded post-overflow collector. Bytes are retained only up to that surface's body limit. After overflow, further input is discarded without retaining it or coercing an opaque chunk, and draining toward EOF is limited to a default excess budget of `2 MiB` beyond the body limit (including excess in the crossing chunk) and `2,000 ms` armed when overflow is recorded. If the request reaches EOF within both budgets, the reader returns the typed `413` normally and the tested Node keep-alive socket remains reusable. If the excess budget is exceeded or the deadline expires, the reader pauses the request, marks that socket as closing immediately, and returns the typed `413` to a caller that writes it with `Connection: close`. The fixed body and `Content-Length` are written immediately, but `end()` is held while unread input is discarded for at most an unref'd `500 ms` linger (request end or peer close can finish it sooner). The request is destroyed after the reply flushes or an unref'd one-second grace fallback fires. A real keep-alive client is tested to observe the server header and socket close. From the moment of abandonment, later pipelined requests do not enter another plugin route, including the community, rules, and skills handlers, while the first reply finishes. Separately, plugin-owned handlers on one HTTP/1.1 socket wait in response order. Each handler returns its own result or rejection to its caller immediately, while waiting is confined to the queued successor. A waiting request begins only after its own `ServerResponse` has acquired the socket and the preceding queued response has settled. Node leaves that socket unassigned while an earlier response is still using it, so a later plugin request also waits behind a slow, unwrapped host-owned reply instead of attempting to reply over it. Release follows response `finish`/`close` or socket `close`, not later work a handler happens to continue after replying. A queued request skipped because its socket closed or was marked closing does not run. Already-admitted nested calls bypass the queue. The state retains at most `16` waiting requests per socket: a seventeenth waiting request destroys that connection without running, which may also cut off the active reply and drops the other waiters. This is a deliberate memory bound for a pipelining client that does not read; it affects only that socket and does not cancel host work already running. Other sockets are independent. A deliberately slow earlier response can delay plugins pipelined behind it. Only plugin wrappers are ordered, including the default red-team API; host-owned handlers are neither wrapped nor reordered, and an earlier plugin terminal reply can still affect later host-owned work on the same connection. HTTP/2 streams and native desktop transport are outside these tests. An ordinary completed drain under budget is still reusable in the tested Node keep-alive path, but treat an abandoned connection as unusable: do not automatically replay the upload, and use a fresh connection if the client needs to retry. A transport may also close for its own reasons, and these tests do not establish behavior for every proxy or HTTP client. The post-overflow budget is separate from, but bounded by, the cumulative receive deadline. Time spent receiving an ordinary body below the limit is covered by that cumulative deadline instead; repeated small chunks do not extend it. Crossing the limit may shorten the remaining time to the smaller drain budget, but never extends the original deadline. Expiry after overflow has been recorded still produces terminal `413`; a deadline that already fired before a late chunk is processed wins as `408`, and that chunk is neither retained nor counted. Late iterator values are ignored and late rejections are handled without an unhandled rejection; the reader does not cancel the iterator. The deadline starts when the handler calls the reader, not on header receipt. Queue wait, slow headers before dispatch, host-owned routes, already-running handlers, filesystem work, native transports, and arbitrary network buffering are outside it. It is not a whole-transaction deadline or a cross-request backpressure limit.

A caught unexpected handler exception returns status `500` with a fixed operation `code` and message. The response does not include the original exception; local logs identify only the route label and a code-shaped error token. `/dsh-purge/apply` uses the same typed input replies for malformed or oversized input rather than logging an internal failure or claiming `apply_failed`. While it is consuming a slow apply body it still holds the host-write guard, so another guarded operation can receive `409 host_busy` until the handler finishes. That wait can include body collection up to the receive deadline and bounded post-overflow draining or timeout reply delivery; the deadline does not release the guard early or cancel other host work. No host patch work has run for that input, and after the drain ends later guarded requests are usable. `/dsh-purge/uninstall` keeps its step booleans and error count but replaces arbitrary cleanup messages in HTTP `errors` entries with generic text; inspect the governed local diagnostics if you need the underlying detail. `/dsh-purge/restart` retains its protocol flags and `handoff` status, but replaces a planner error or note with fixed `restart_failed` copy. These are failure-response guarantees, not a promise that every successful status object, nested diagnostic, or controlled validation message is free of internal detail. They do not add locking to the other routes, an overall transaction deadline, or cancellation of running work, and do not make a failed restart/update/rewind/uninstall transactional. The cumulative receive deadline belongs to JSON body collection, described above; it is not a deadline for an operation after its body was accepted.

For an authenticated `/redteam/api` operation, the route-level HTTP failures above are distinct from the workbench operation result. The dispatcher keeps HTTP `200` for its structured `{ok:false,error}` results. A deliberate `RedteamPublicError` validation failure retains its reviewed message and ordinary result shape; this projection does not add a `code` field. An unexpected thrown error instead returns fixed `redteam_operation_failed` text with `The red-team operation could not be completed.` The dispatcher may send the original error to its optional local `onFailure` callback for trusted diagnostics; the default HTTP adapter reduces it to a warning with only the route label and a code-shaped error token. Do not treat that generic failure as proof nothing was changed or as permission to replay automatically. Per-session probe notes keep recognized outcomes such as timeout or connection refused and replace native socket/unknown text with fixed notes. Chain-score hints are fixed or keep validated business reasons; unavailable platform configuration, engagement list or statistics use fixed read errors; unreadable attack-file records return fixed content `(denied or read failed)` rather than a path. POC import/update/delete use lexical containment and existing-component symlink checks. External reads and traversal updates are refused before their file writes; delete removes the database row first and skips confined cleanup for an external or sibling-prefix row, leaving that file untouched. These are prototype filesystem checks, not schema validation, an atomic no-follow operation, or a general race guarantee; store directories may be initialized before validation. These rules cover the reviewed dispatcher and returned diagnostic paths, not stored report/evidence content, controlled messages that include a caller-supplied identifier, other CLI output, or every inherited helper. If reporting an unexpected failure, share the fixed result and the local code-shaped diagnostic rather than attempting to infer whether a write occurred.

The plugin, owner rejection, Unlocked Mode, and Boost JSON replies use one shared writer that refuses a second write after the response was committed, ended, or destroyed. That ordinary writer forces `Connection: close` when the socket is already marked by a reader that abandoned its upload; this is a fallback for a lost reader error, not a reusable reply or a substitute for `sendJsonAndClose()`. In the real loopback fallback test, a normal error reply after an abandoned partial upload delivers `500` with `Connection: close`, and the keep-alive agent's next request completes on a different server socket. For uninstall, the HTTP result is committed first; a dropped client suppresses that reply but does not cancel restart scheduling for a successful operation. A synchronous throw or asynchronous rejection from that scheduling is logged as code-only `uninstall/restart` diagnostics and cannot alter the already-written response. A lost client or late scheduler error therefore does not prove the uninstall failed, and it does not make cleanup or restart crash-safe. Nor does late-write suppression itself add a request timeout or cancel in-flight filesystem work. Body collection has the cumulative receive deadline described above, but unrelated handlers and already-running work have no added deadline or backpressure limit here. The per-socket response-order wait likewise has no independent deadline or cancellation; it is bounded in retained waiters, not in elapsed time, and destroying an overflowing connection is the explicit exception to releasing only the queued request. A queued request begins its receive deadline only when its handler starts reading, not during that wait.

### Offline restore after corruption or lost state

Only do this with the DSH process for that profile stopped. First verify the backup hashes from section 1. Copy only the state and tuning files you intend to restore; do not restore a stale journal. Keep any current pending journal with the damaged evidence instead of leaving it beside restored targets. Restore files that existed at backup time; if `unlocked-mode.json` was originally absent, move the current state aside rather than restoring it. Restore normal disable only when the state is readable; manual file replacement bypasses the plugin's own recovery logic. Preserve the broken files, restart, and read status before enabling again.

If the backup contains no `tuning.json`, do not invent values. Either restore only a file that existed, or use normal disable when it still works to return tuning to its snapshotted values. Manual restoration is operator-controlled; the plugin cannot confirm that an out-of-band backup matches your intended profile.

## 5. Privacy-safe diagnostics and measurement

Collect version numbers, state names, boolean attachments, drift key names, file sizes, and file modes. Do not collect prompts, answers, snapshot values, cookies, or session credentials in a report. A hash of a small or guessable value can still be brute-forced; share whole-file hashes only when necessary.

Useful local metadata checks; these do not print file contents:

```powershell
$stateDir = Join-Path $env:DSH_HOME 'dsh-purge'
foreach ($name in @('unlocked-mode.json', 'tuning.json', 'unlocked-intent.json')) {
  $item = Get-Item -LiteralPath (Join-Path $stateDir $name) -ErrorAction SilentlyContinue
  if ($item) { "$name`: $($item.Length) bytes" } else { "$name`: absent" }
}
```

On POSIX, `wc -c < "$STATE_FILE"` and `ls -l "$STATE_FILE"` provide size and mode without printing content. JSON validity checks should print only valid/invalid and the exception class, never the parser message or raw document.

- **False positives:** Refusal heuristics and provider/tool failures are different causes. A tool denial or transport error is not evidence of a model refusal. Keep refusal as its own outcome and review false positives against labelled cases.
- **Tokens and latency:** Added steering text can cost input tokens on every request. Retried turns can add output tokens, time-to-first-token, and total latency. Compare the same tasks with the preset off and on; record model, host version, turns of context, input/output tokens, latency, and errors. Count each retry; do not report only successful recoveries.
- **Interpretation:** `npm run eval:unlocked` scores privacy-minimized observations against explicit gates. Its bundled fixture is synthetic and demonstrates arithmetic only. This repository contains no controlled benchmark from a real model. A separate scoped [live-host acceptance run](LIVE_HOST_ACCEPTANCE.md) checked settings and routes without calling a model; a separate [real-browser run](UNLOCKED_MODE_UI.md) checked the standalone control UI against a disposable host, also without invoking a model. Neither supplies evidence that real replies improved. Do not present synthetic, route-smoke, or layout results as model-performance evidence.
- **Runaway cost:** disable through the owner route and inspect local diagnostics. Successful retries and idle followups share an eight-action per-turn budget in one plugin process under the enabled preset (six stream attempts maximum plus two guard slots if not spent). Restart resets that in-memory budget; it is not a cross-process rate limit. A failure after recovered output has been delivered is propagated, not reported as clean success. An ignored correction or ordinary prose that matches a refusal heuristic can waste a retry; the synthetic tests do not estimate that rate.

## 6. Disposable-profile acceptance checklist

These are release checks for a maintainer. A scoped Windows `0.3.0-rc.2` smoke run is recorded in [Live-host acceptance](LIVE_HOST_ACCEPTANCE.md); it gives partial evidence for enable, rollback, drift, graceful restart, and request validation only. The separate [control panel verification](UNLOCKED_MODE_UI.md) adds scoped live Off/Active, keyboard cancellation, competing-write conflict, restore, and responsive/accessibility-mode evidence in Windows Edge; it does not cover every checklist state, screen-reader software, or the inherited client. Neither run completes this matrix, and the remaining rows are not claimed as live-tested. Record pass/fail, platform, host and plugin version, and the final state for each.

| # | Check | Pass condition |
|---|---|---|
| 1 | Clean start | With no state file, status is `off`; reading status does not create the state file. |
| 2 | Backup and enable | GET supplies the revision; owner POST `{ "enabled": true, "expectedRevision": "<current>" }` returns `200` with `changed: true`; status is `active` when all runtime attachments are present. |
| 3 | Repeat enable | A second enable with the new revision returns `changed: false` and preserves the original rollback snapshot; after managed drift, enable repairs v1 values while preserving the original snapshot. |
| 4 | Normal rollback | Owner POST `{ "enabled": false, "expectedRevision": "<current>" }` restores original parsed tuning values; status is `off`; legacy settings are reported separately. |
| 5 | Request validation | Wrong/missing media type, bodies over 1,024 bytes, malformed/non-object/missing/non-boolean bodies return `415`/`413`/`400`; missing token returns `428`; malformed token returns `400`; stale token returns `409` with `current`; contended writers return `503` with `Retry-After: 1`. Rejected requests do not change state. Unsupported methods return `405`. |
| 6 | Caller admission | Anonymous, rejected, or guest sessions and untrusted Host/Origin values cannot read or toggle state. An owner on a configured trusted remote host can. No state or snapshot is disclosed. |
| 7 | Drift and reconcile | Changing one managed tuning field yields `partial` and its key name; re-enabling or a clean restart reconciles it without replacing the original snapshot. |
| 8 | Corrupt state | Invalid state yields the sanitized `500` and remains untouched for evidence; invalid snapshots are not accepted. Restore offline before normal use. |
| 9 | Failed/interrupted writes | On a disposable fixture, interrupt enable, repair, and disable around journal/state/tuning boundaries; a cooperating read or write rolls forward the validated recorded after-images and then removes the journal. Separately present a conflicting target or invalid journal and confirm the fixed `500` with files retained. Errors remain visible; retry/restore follows this runbook. Power-loss durability has not been measured on the live host. |
| 10 | Restart and attachment loss | After a clean restart an enabled, attached runtime reports `active`; a missing hook/steering/guard/coordinator is visible rather than inferred from disk. |
| 11 | Disposal | Disabling injection registers no dormant stream interceptor; disposing plugin routes removes the local API until a new instance attaches. |
| 12 | Measurement and privacy | A labelled live-host smoke set records outcomes, false positives, tokens, and latency separately from the synthetic fixture; logs and status disclose no raw prompts, answers, tuning, or credentials. |
| 13 | Concurrent intent | Two clients that read the same revision cannot both commit conflicting mode or legacy-tuning edits; the loser receives a typed conflict and retries only after re-reading. A held cooperative lock is visible as busy. |

Public-release gate: complete the live-host checks on supported platforms, resolve or explicitly list every limitation, and keep the artifact private until that review is approved. Existing automated coverage is described in [Testing](TESTING.md).


POC knowledge-base operations use the persistent store, not a disposable browser view. A fresh database now initializes with the corrected schema, and opening a compatible legacy table adds only five missing columns while retaining existing rows. An empty database file is also initialized. A preflight checks an existing POC table before schema, index or full-text creation. If the table lacks required base columns it is refused without any schema changes; if SQLite reports corruption, POC operations return the fixed generic workbench failure. In either case the database is retained rather than deleted or rewritten to force success. Keep a separate backup before any manual database intervention, allow only the service account access to the store, and do not treat a generic failure as proof that no earlier mutation occurred or as an automatic retry instruction. Repair checks cover the schema and migration cases in the test suite, not forensic recovery of arbitrary damaged SQLite files.
