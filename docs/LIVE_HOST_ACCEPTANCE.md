# Live-host acceptance record

## Windows Unlocked Mode smoke test — 2026-12-29

**Scoped result: passed.** Unlocked Mode loaded in a real DSH web host, enforced its owner-authenticated local API, survived a graceful process restart, detected and repaired tuning drift, and restored the original tuning on disable. This is one Windows build's evidence, not a compatibility matrix or a crash-durability guarantee.

### Build under test

| Item | Observed value |
|---|---|
| Operating system | Windows |
| Runtime | Node.js `v26.13.1`, npm `11.20.0` |
| Host | DSH CLI/web `0.3.0-rc.2` |
| Plugin source | Private `main` at `530f2edb32bb43d8907ad97e3e446b5654252657` |
| Installed package | Unsigned local preview `dsh-purge-community@1.7.33-dsh021-en.5`, built by `npm run pack:local` |
| Profile | Fresh disposable `DSH_HOME` under the operating system's temporary directory |
| Model/provider | None called; the checks exercised host routes and tuning files only |

The tarball was installed into the disposable profile with `dsh plugin --profile web add <preview-tarball>`. The host was started with `dsh web --no-open --port 0`. The launcher printed a temporary local URL containing an owner token; that token was exchanged for the host's session cookie and was never copied into this record or repository files. Authentication, requests, and assertions ran in one PowerShell session so the session cookie stayed in memory. The daily profile was not installed into, modified, or read for acceptance.

### Observed sequence

Revision values below are shortened for readability; the running checks compared the complete returned values.

| Step | Request or condition | Observed result |
|---|---|---|
| 1. Initial read | Authenticated `GET /dsh-purge/unlocked` | `200`; `status:"off"`, `enabled:false`, `tuningActive:false`, `mismatchedTuning:["refusalRetry"]`, `snapshotPresent:false`, `activatedAt:null`, `correctionLimit:8`, all four `layers:false`, all four `attached:true`, revision beginning `rev1:0d20fca6`. |
| 2. Legacy baseline | Authenticated `GET /dsh-purge/boost` | `200`; `enabled:true`, `rewind:false`, `permissionPatches:true`, `contextManagement:false`. |
| 3. Bad media type | `POST /dsh-purge/unlocked`, `Content-Type: text/plain` | `415 unsupported_media_type`; expected `application/json`. |
| 4. Malformed body | JSON request with body `{` | `400 invalid_body`; fixed error text, no parser detail. |
| 5. Missing revision | `{"enabled":true}` | `428 revision_required`; mode stayed off. |
| 6. Stale revision | `{"enabled":true,"expectedRevision":"rev1:000…000"}` | `409 stale_revision` with the current off-state status and revision; no change. |
| 7. Enable | `{"enabled":true,"expectedRevision":"rev1:0d20fca6…"}` | `200`; `status:"active"`, `enabled:true`, `tuningActive:true`, `mismatchedTuning:[]`, `snapshotPresent:true`, all layers true, `changed:true`, revision beginning `rev1:3ecbe865`. A second GET agreed. |
| 8. Legacy conflict | `POST /dsh-purge/boost`, `{"rewind":true}` while active | `409 unlocked_mode_conflict`; “Disable Unlocked Mode before changing these settings.” Current status and revision were included. |
| 9. Graceful restart | Stop the disposable host, start it again on the same disposable `DSH_HOME`, authenticate afresh | GET returned `200 status:"active"` with the same activation time, tuning, attached layers, and revision `rev1:3ecbe865…`. |
| 10. Idempotent enable | Repeat enable with that current revision | `200`, `changed:false`; no new logical state. |
| 11. External drift | Change only the disposable tuning file's `refusalRetry` from `true` to `false` | GET returned `200 status:"partial"`, `enabled:true`, `tuningActive:false`, `mismatchedTuning:["refusalRetry"]`, `snapshotPresent:true`, all effective layers false, attached all true, and a changed revision beginning `rev1:2179252f`. |
| 12. Stale repair attempt | Enable using the pre-drift revision | `409 stale_revision` with the partial status; no repair performed. |
| 13. Repair | Enable using the partial status's fresh revision | `200 status:"active"`, `changed:true`, all layers true, no mismatch; revision beginning `rev1:c9a1df3c`. |
| 14. Unauthorized requests | Anonymous GET or POST; owner-session POST with `Origin: https://attacker.example` | Anonymous requests received `401`. The cross-origin request received `403`. See the host-boundary caveat below. |
| 15. Oversized body | Valid revision with a JSON body larger than 1 KiB | `413 payload_too_large`, maximum 1024 bytes; a subsequent GET still reported the unchanged active revision. |
| 16. Disable | `{"enabled":false,"expectedRevision":"rev1:c9a1df3c…"}` | `200 status:"off"`, `enabled:false`, `tuningActive:false`, `mismatchedTuning:["refusalRetry"]`, `snapshotPresent:false`, `activatedAt:null`, all layers false, attached all true, `changed:true`, revision beginning `rev1:f16af615`. |
| 17. Idempotent disable | Repeat disable with the fresh off revision | `200`, `changed:false`. |
| 18. Consumed token replay | Disable again with the pre-disable `rev1:c9a1df3c…` | `409 stale_revision` with the current off revision; no change. |
| 19. Restored tuning | Read the disposable `tuning.json` after disable and the final authenticated host status before shutdown | Tuning matched the captured original, including `boost:true`, `rewind:false`, `refusalRetry:false`, `permissionPatches:true`, and `contextManagement:false`. The host read reported off with no snapshot or active layers. |
| 20. Legacy controls after disable | `POST /dsh-purge/boost` with `{"rewind":true}`, then `{"rewind":false}` | Both returned `200` with the requested value; the final legacy GET matched its original baseline. |

The host read reported `plugin_version:"1.7.33-dsh021-en.5"` and `host_version:"0.3.0-rc.2"`. No provider request was sent, so these checks say nothing about model quality, refusal behavior, or real-model scorecard performance.

### Boundaries and cleanup

- **Origin enforcement sits outside the plugin here.** The real cross-origin request was rejected with `403`, and the same authenticated session was then rejected on subsequent owner requests until the disposable host was restarted and reauthenticated. The plugin's own origin and owner-admission layer is covered separately with direct and mounted fake-host tests; this run does not attribute the live outer-host response path to the plugin handler.
- **This was a graceful restart, not injected power loss.** It verifies restart reconciliation and persistence through the real host. Journal failure injection and crash-window claims remain bounded by the automated tests and [the operator runbook](OPERATOR_RUNBOOK.md).
- **No visual UI acceptance.** The prebuilt web panel and a dedicated Unlocked Mode switch were not rendered or interacted with in a browser during this run. The legacy conflict was tested at the HTTP route.
- **One host, one platform.** Other DSH versions, Linux/macOS hosts, desktop packaging, live ASAR patching, model-provider evaluation, and release signing remain unverified here.
- All disposable host processes were stopped and the temporary profile, including its generated credentials, was removed after capturing these results. Only this sanitized record is retained.

For the automated contract and test boundaries, see [Testing and verification](TESTING.md). For request examples and recovery procedures, see [the operator runbook](OPERATOR_RUNBOOK.md).
