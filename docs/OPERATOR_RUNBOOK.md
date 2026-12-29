# Unlocked Mode operator runbook

This is the recovery, access, and measurement checklist for **Unlocked Mode v1 as implemented in this repository**. It is not a model-behavior guarantee or a security boundary. For the preset values and request schema, see the [Unlocked Mode reference](UNLOCKED_MODE.md).

> **Scope:** v1 has a local API and runtime hooks, not a dedicated visual switch. A successful toggle changes the preset; it does not prove answer quality, latency, or cost improved.

The operator-experience outline was contributed by Claude Duet on 2026-12-29 as a draft for a refusal-retry-free settings surface. That draft did not inspect the repository, assumed a different route, and explicitly excluded the current preset. The procedures below were independently adapted to the actual v1 implementation; the original draft is not included as project guidance.

## 1. Before the first use

- Prefer a disposable DSH profile. Confirm which profile owns the `DSH_HOME` the running plugin resolves; a second launcher or profile can point elsewhere.
- Use an owner-authenticated session on the trusted DSH host. Route authentication is the host's responsibility and is not described by a token or password in this repository.
- Stop the host cleanly before copying its files, or accept that a live snapshot can interleave with a write. Do not edit a file while a request is updating it.
- Treat the state file as sensitive: its rollback snapshot can contain the prior tuning, including private instructions. Treat tuning the same way. Never paste either into an issue or attach it to a benchmark.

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
foreach ($name in @('unlocked-mode.json', 'tuning.json')) {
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

Record the backup path, host version, plugin version, and whether each file existed. If the state file was absent, restoring that original condition means removing it while DSH is stopped, not copying over it.

## 2. Read the real state

Call the owner route from the host's authenticated session. A generic client shape is:

```text
response = ownerSession.GET(hostBaseUrl + "/dsh-purge/unlocked")
require response.status == 200 and response.body.ok == true
status = response.body
```

The response is flat: `{ ok, schema, preset, status, enabled, tuningActive, mismatchedTuning, snapshotPresent, activatedAt, correctionLimit, layers, attached }`. It does not contain tuning text or the snapshot. The route is owner-protected and honours trusted hosts from the injected host connection; do not weaken those checks to troubleshoot.

| Observed | Meaning | Operator response |
|---|---|---|
| `status: "off"` | The persisted preset is disabled. Existing plugin configuration can still apply. | Reading is enough; nothing is armed by this preset. |
| `status: "active"` | Enabled, tuning matches v1, and the process reports hooks, steering, guard, and coordinator attached. | Record versions and time. Continue to measure outcomes rather than assuming quality. |
| `status: "partial"` | Enabled, but one or more fields in `mismatchedTuning` differ from v1. These are key names, not values. | Decide whether to keep or discard the external edit; see section 4. |
| `status: "restart_required"` | Enabled and tuning matches, but at least one required runtime attachment is missing. | Inspect `attached` and `layers`; confirm the process/profile, collect privacy-safe diagnostics, then restart cleanly. |
| HTTP `500`, `code: "unlocked_mode_error"` | State or tuning could not be read or updated. The public message intentionally omits paths and parser text. | Do not toggle repeatedly. Stop and preserve evidence, then use the backup procedure below. |

`layers` reports effective capability: `steering`, `refusalRetry`, `refusalGuard`, and `correctionBudget`. `attached` reports the raw process hooks: `hooks`, `steering`, `guard`, and `budget`. An enabled guard can be attached while its effective layer is false. A budget can exist while both correction layers are off. With a smaller injected coordinator, the status still reports the preset's `correctionLimit`; inspect runtime configuration rather than inferring the actual allowance from that field alone.

An `off` response does **not** disable inherited plugin features. If the profile's plugin configuration already enables the legacy guard or another purge option, that configuration continues to operate. Unlocked Mode rolls back only the tuning values it snapshotted.

### Legacy tuning editors while the preset is enabled

The inherited Boost controls and their main settings switch write through the owner-protected `POST /dsh-purge/boost` route. In this version that route is strictly validated: a JSON body may set exactly one boolean field, or the related `permissionPatches` and `contextManagement` fields together. It does not coerce strings or numbers and does not accept a mixed or multi-family request such as `{ "enabled": false, "rewind": true }`.

While Unlocked Mode is enabled in the serving process, an otherwise valid request to that route returns `409` with `code: "unlocked_mode_conflict"` and leaves both tuning and mode state unchanged. This is deliberate: a successful edit would make the mode `partial`, and its next startup reconciliation would overwrite that edit from the preset. Malformed input still returns `400`; the conflict check runs only after request validation. Disable Unlocked Mode first when you intend to edit legacy tuning, then read `/dsh-purge/unlocked` and `/dsh-purge/boost` again. Disabling the preset restores only its own snapshot; it does not turn off every inherited feature.

This guard is not a cross-process transaction. Deliberately running another process or editing `tuning.json` directly at the same moment can still create drift; the next `/dsh-purge/unlocked` read reports `partial`, and explicit re-enable or startup reconciliation repairs it without replacing the snapshot. Do not use direct file edits as a workaround for the conflict.

The prebuilt web UI in this private preview still uses the older Boost controls and may show only a generic failure for the typed `409`. It is not yet a dedicated Unlocked Mode switch. Use the owner API in section 3 or the offline recovery steps below when the UI cannot explain the conflict.

## 3. Enable, confirm, disable, confirm

Send a JSON object with a boolean. The handler accepts at most 1,024 bytes and requires `Content-Type: application/json` (optional parameters such as `charset=utf-8` are accepted).

```text
result = ownerSession.POST(hostBaseUrl + "/dsh-purge/unlocked",
           headers = { "Content-Type": "application/json" },
           body = JSON.stringify({ enabled: true }))
require result.status == 200 and result.body.ok == true
after = ownerSession.GET(hostBaseUrl + "/dsh-purge/unlocked")
record after.body.status, after.body.attached, after.body.layers

restored = ownerSession.POST(hostBaseUrl + "/dsh-purge/unlocked",
             headers = { "Content-Type": "application/json" },
             body = JSON.stringify({ enabled: false }))
require restored.status == 200 and restored.body.ok == true
confirm = ownerSession.GET(hostBaseUrl + "/dsh-purge/unlocked")
require confirm.body.status == "off" and confirm.body.enabled == false
```

The request goes through the same owner and trusted-host/Origin checks as other privileged purge mutations. `401` means authentication is missing or rejected; `403` means the caller or origin is not admitted. Do not put a session token in a command line, shell history, screenshot, or bug report.

| Response | Meaning |
|---|---|
| `200`, `{ "ok": true, ...status }` | The transition completed and the returned status was evaluated. Read status again when another operator may be changing settings. |
| `415`, `unsupported_media_type` | Missing or wrong media type. |
| `413`, `payload_too_large` | Body exceeds 1,024 bytes. |
| `400`, `invalid_body` | Empty body, malformed JSON, non-object/array, missing or non-boolean `enabled`, or a body read error. State is not intentionally changed. |
| `405`, `method_not_allowed` | Method is not `GET` or `POST`; the response includes `Allow: GET, POST`. |
| `500`, `unlocked_mode_error` | Reading or writing state failed. Do not interpret this as a successful toggle. |

Enabling saves the pre-activation tuning on the first activation and writes the v1 tuning. Enabling again preserves that original snapshot and rewrites the v1 tuning, which also reconciles drift. The running prompt, guard, and retry callbacks consult persisted state; a fully attached process should report `active` without a restart. A process missing an attachment reports `restart_required`.

Disabling restores the snapshot values and clears the saved snapshot. A repeated disable is harmless. It cannot undo model outputs, used tokens, conversations, logs, other plugins' edits, or settings outside its tuning snapshot. If the state is corrupt or the snapshot is missing/invalid, do not assume disable can recover it; use the offline restore below.

## 4. Recover from drift or an interrupted transition

1. Copy the current `tuning.json` and `unlocked-mode.json` to a new backup before changing anything.
2. Read status and record only `status`, `mismatchedTuning`, and the raw attachment booleans.
3. To **discard** the drift and return to the preset, send `{ "enabled": true }` through the owner route. Startup reconciliation does this for mismatched managed fields while enabled, preserving unrelated tuning values. This overwrites the drifted managed values.
4. To **keep** an external edit, back it up first. Disabling restores the original snapshot and discards post-activation edits to managed fields. Record any wanted values from your backup before choosing that outcome.
5. Read status again and confirm `partial` is gone or the preset is off.

An interrupted **enable** can leave enabled state on disk with tuning not yet changed, or tuning changed with no state. No cross-file transaction is claimed. An interrupted **disable** can return an error after tuning was restored while enabled state and snapshot remain on disk. Retry the disable through the route; do not delete the state file first. A restart in that condition treats the preset as enabled and reconciles tuning.

### Offline restore after corruption or lost state

Only do this with the DSH process for that profile stopped. First verify the backup hashes from section 1. Restore files that existed at backup time; if `unlocked-mode.json` was originally absent, move the current state aside rather than restoring it. Restore normal disable only when the state is readable; manual file replacement bypasses the plugin's own recovery logic. Preserve the broken files, restart, and read status before enabling again.

If the backup contains no `tuning.json`, do not invent values. Either restore only a file that existed, or use normal disable when it still works to return tuning to its snapshotted values. Manual restoration is operator-controlled; the plugin cannot confirm that an out-of-band backup matches your intended profile.

## 5. Privacy-safe diagnostics and measurement

Collect version numbers, state names, boolean attachments, drift key names, file sizes, and file modes. Do not collect prompts, answers, snapshot values, cookies, or session credentials in a report. A hash of a small or guessable value can still be brute-forced; share whole-file hashes only when necessary.

Useful local metadata checks; these do not print file contents:

```powershell
$stateDir = Join-Path $env:DSH_HOME 'dsh-purge'
foreach ($name in @('unlocked-mode.json', 'tuning.json')) {
  $item = Get-Item -LiteralPath (Join-Path $stateDir $name) -ErrorAction SilentlyContinue
  if ($item) { "$name`: $($item.Length) bytes" } else { "$name`: absent" }
}
```

On POSIX, `wc -c < "$STATE_FILE"` and `ls -l "$STATE_FILE"` provide size and mode without printing content. JSON validity checks should print only valid/invalid and the exception class, never the parser message or raw document.

- **False positives:** Refusal heuristics and provider/tool failures are different causes. A tool denial or transport error is not evidence of a model refusal. Keep refusal as its own outcome and review false positives against labelled cases.
- **Tokens and latency:** Added steering text can cost input tokens on every request. Retried turns can add output tokens, time-to-first-token, and total latency. Compare the same tasks with the preset off and on; record model, host version, turns of context, input/output tokens, latency, and errors. Count each retry; do not report only successful recoveries.
- **Interpretation:** `npm run eval:unlocked` scores privacy-minimized observations against explicit gates. Its bundled fixture is synthetic and demonstrates arithmetic only. This repository contains no controlled benchmark from a real model and no recorded live-host acceptance pass. Do not present synthetic results as evidence that real replies improved.
- **Runaway cost:** disable through the owner route and inspect local diagnostics. Successful retries and idle followups share a four-action per-turn budget in one plugin process. Restart resets that in-memory budget; it is not a cross-process rate limit. A failure after recovered output has been delivered is propagated, not reported as clean success.

## 6. Disposable-profile acceptance checklist

These are release checks for a maintainer, not claims already performed on a live host. Record pass/fail, platform, host and plugin version, and the final state for each.

| # | Check | Pass condition |
|---|---|---|
| 1 | Clean start | With no state file, status is `off`; reading status does not create the state file. |
| 2 | Backup and enable | Owner POST `{ "enabled": true }` returns `200`; status is `active` when all runtime attachments are present. |
| 3 | Repeat enable | A second enable preserves the original rollback snapshot. |
| 4 | Normal rollback | Owner POST `{ "enabled": false }` restores original parsed tuning values; status is `off`; legacy settings are reported separately. |
| 5 | Request validation | Wrong/missing media type, bodies over 1,024 bytes, malformed/non-object/missing/non-boolean bodies return `415`/`413`/`400`; modes and state are unchanged. Unsupported methods return `405`. |
| 6 | Caller admission | Anonymous, rejected, or guest sessions and untrusted Host/Origin values cannot read or toggle state. An owner on a configured trusted remote host can. No state or snapshot is disclosed. |
| 7 | Drift and reconcile | Changing one managed tuning field yields `partial` and its key name; re-enabling or a clean restart reconciles it without replacing the original snapshot. |
| 8 | Corrupt state | Invalid state yields the sanitized `500` and remains untouched for evidence; invalid snapshots are not accepted. Restore offline before normal use. |
| 9 | Failed/interrupted writes | Exercise an unwritable/full test target and an interruption between state and tuning writes. Errors remain visible; no file is silently truncated; retry/restore follows this runbook. |
| 10 | Restart and attachment loss | After a clean restart an enabled, attached runtime reports `active`; a missing hook/steering/guard/coordinator is visible rather than inferred from disk. |
| 11 | Disposal | Disabling injection registers no dormant stream interceptor; disposing plugin routes removes the local API until a new instance attaches. |
| 12 | Measurement and privacy | A labelled live-host smoke set records outcomes, false positives, tokens, and latency separately from the synthetic fixture; logs and status disclose no raw prompts, answers, tuning, or credentials. |

Public-release gate: complete the live-host checks on supported platforms, resolve or explicitly list every limitation, and keep the artifact private until that review is approved. Existing automated coverage is described in [Testing](TESTING.md).
