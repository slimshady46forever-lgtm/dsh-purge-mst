# Changelog

All notable changes to this fork line are recorded here. The project follows a base-version-plus-custom-line convention rather than standard semantic-version ordering.

## Unreleased — private preview foundation

No public release has been published.

### Added

- Repository identity for **DSH Purge MST**, an independent English-localized fork of the packaged dsh-purge Community source.
- Polished English README with banner, capability overview, architecture, operator boundaries, and development quickstart.
- Contribution guide, code of conduct, support guide, security policy, vulnerability-report handling, and private-preview release checklist.
- Architecture, security model, fork notes, development guide, and verification guide under `docs/`.
- Archived packaged upstream instructions and manifest under `docs/reference/` for provenance.
- Offline manifest/export/documentation validator and JavaScript syntax sweep.
- Node.js tests for repository invariants, release safety, and isolated behavior of the fork-specific helpers.
- Read-only GitHub Actions checks on Ubuntu and Windows, plus grouped Dependabot updates.
- Local inspection packaging script that prints a SHA-256 checksum and never publishes.
- **Unlocked Mode v1 (preview):** per-profile reversible preset with pre-activation tuning snapshot, startup reconciliation, explicit disk/runtime status, and owner-protected local status/toggle endpoint.
- Dedicated Unlocked Mode HTTP handler with a documented 1 KiB body limit, strict JSON object/boolean validation, stable error codes, `405`/`413`/`415` responses, and no-store replies on every path.
- Strict legacy Boost settings adapter: only explicit boolean changes are accepted, grouped tuning fields commit together, and Unlocked Mode reports `409 unlocked_mode_conflict` instead of allowing a legacy control to create drift.
- Shared per-turn correction coordinator for streaming refusal retry and idle guard, including runtime-context reset protection, budget exhaustion diagnostics, and refund of failed followups.
- Privacy-minimized Unlocked Mode scorecard (`npm run eval:unlocked`) with synthetic fixture and documented observation schema; no claim of real-model performance is made.
- Isolated tests for turn budgets, mode transitions, refusal retries and guard behavior, and scorecard gates.
- Real Node HTTP and mounted fake-host tests for the Unlocked Mode request contract, owner and trusted-host rejection, reversible state, and route disposal.
- HTTP and handler-level tests for Boost settings, including malformed and oversized bodies, repeated-family rejection, media types, auth, fixed-shape success replies, mode conflict, and sanitized dependency failures.
- Operator runbook for Unlocked Mode backup, status interpretation, owner-route recovery, privacy-safe diagnostics, and disposable-profile acceptance checks. Its operator-experience outline came from a Claude Duet draft for a refusal-retry-free settings surface; maintainers adapted every procedure to the actual v1 implementation and did not accept the draft's unverified paths or proposed API shape.
- Accessibility-oriented [settings control design](docs/UI_DESIGN.md) that preceded the shipped standalone Unlocked Mode control. Claude Duet supplied a draft from a scoped brief without repository access; maintainers adapted it to the actual status contract and added backend race limits. The inherited client remains unchanged; the shipped separate control and its evidence are documented in [the control panel guide](docs/UNLOCKED_MODE_UI.md).
- Optimistic concurrency for local Unlocked Mode mutations: status includes an opaque content-digest `revision`, every POST requires `expectedRevision`, and stale attempts receive `409 stale_revision` with the current status. A persisted generation prevents an old token from becoming valid again after a round trip.
- One cooperative tuning maintenance lock for mode transitions, startup reconciliation, legacy tuning edits, and Boost updates. Busy writers receive typed `503 state_busy` responses with `Retry-After: 1`; a held lock is tested not to alter mode or tuning.
- Concurrency regression coverage for stale intent, ABA replay, drift-era token invalidation, nested writers, simultaneous HTTP enables, held-lock responses, and an edit/activation race.
- Request-local `continuity-v2` profile for the enabled preset: an operator operating anchor before the model call, a concise reminder at the active user turn, original requests left unmodified, and idempotent application when the host already supplied the anchor.
- Category-aware continuous correction: stronger English, Turkish, and Chinese abort signatures; identity/policy/authorization/capability categories; six distinct streaming strategies in category-dependent order; bounded prior-draft feedback; and category-aware idle-guard follow-ups. The detector is heuristic, not a guarantee of refusal or compliance.
- Redo journal for cooperative Unlocked Mode crash recovery: enable, repair, and disable persist exact state/tuning after-images and SHA-256 expectations before writing either target. State commits first, tuning follows, and the next cooperating read or write verifies and rolls the durable intent forward. Invalid, truncated, multiply linked, or conflicting journals fail closed without automatic deletion.
- Failure-injection coverage for every journal, state, tuning, and cleanup boundary; recovery through status, settings reads, guarded writers, and startup; absent-file targets; tampered targets; invalid and hard-linked journals; and a POSIX symlink-target preservation case skipped on Windows.
- Synthetic continuity regression tests for ordinary technical prose, multilingual aborts, anchor placement and idempotence, bounded Unicode feedback, distinct strategy order, budget exhaustion, and guard follow-up/reserved slots.
- Real Chromium-pickle ASAR fixtures that invoke the production reader, extractor, sidecar overlay, and post-copy verifier. They cover packed and unpacked integrity, stale official-sidecar fallback, malformed declarations, exact manifest membership, replacement type mismatches, and the separate POSIX symbolic-link check skipped on Windows.
- Scoped Windows DSH `0.3.0-rc.2` live-host acceptance record for the owner-authenticated Unlocked Mode API and tuning lifecycle in a disposable profile: initial read, invalid/stale/oversized requests, enable, legacy conflict, graceful restart, drift, repair, disable, consumed-token replay, and original-tuning restoration. The record preserves the host-boundary and non-goals; no model, browser panel, crash injection, or daily profile was involved.
- Separate owner-authenticated Unlocked Mode control panel served at `/dsh-purge/unlocked/ui` with three fixed assets, strict CSP and no-store headers, a semantic switch and confirmation dialog, confirmed-only success wording, privacy-minimized drift names, and explicit unavailable/restart states. It is mounted through the same plugin request and owner gates as the local API and does not replace or patch the prebuilt `client.js`. The [control panel guide](docs/UNLOCKED_MODE_UI.md) includes light, dark, and narrow screenshots from a scoped real Edge run.
- Controller and real-HTTP tests for serialized explicit-intent POSTs, captured revisions, late-read and disposal handling, malformed status rejection, no optimistic toggling, stale-conflict review without replay, bounded busy cooldown before a fresh read, unknown-outcome reads after failure, preserved background feedback, explicit dialog focus restoration, and single-channel error announcements. A scoped headless Edge run on Windows `rc.2` observed the actual panel through both themes, keyboard cancellation, a real competing-write conflict, restore, 320-pixel/200%-text reflow, RTL, reduced motion, and forced colors. No screen-reader software or model was exercised.
- Atomic publication for the installed-revision record, applied-version stamp, and restart guard using the existing private temporary-file, fsync, and rename helper. Real temporary-directory tests cover complete records, a rename fault preserving the prior complete stamp, damaged legacy state, and an immediately readable guard; this is not a transaction across separate records or a live-host apply test.
- An awaited version-drift health gate that combines the desktop sealed-surface check with a complete patch report: all clean markers must be present and no row may be `pending` or `unmatched`. Extracted-helper tests exercise missing markers, partial/unmatched reports, report errors, sealed surfaces, and both throws and rejections from an injected probe.
- A dedicated cooperative guard around the exported `reapplyInstalled` entry, held across its asynchronous rollback, patch, and stamp work. It lives outside any one profile, excludes same-process overlap and another Node process by default, returns fixed busy/acquisition failures without running the task, and reports release uncertainty without masking the original result or exception. Coverage includes real cross-process contention and release, nested calls, held awaits, throws, and sanitized failure metadata.
- A shared cooperative request boundary for the three local host-write POST routes (`/apply`, `/revert`, `/uninstall`): the existing in-process marker remains the first ownership check and the OS-account guard extends exclusion to another Node process. Refusal before entry returns fixed `409 host_busy` text; unavailable acquisition returns `503 reapply_lock_failed` with `Retry-After: 1`. Route-level expected failures and desktop CLI-repair exceptions use a closed public-code vocabulary and code-only diagnostics instead of echoing raw messages or paths. Mounted HTTP tests use a real child-process lock holder and a fake host; they do not run destructive host work.

### Changed

- Root package metadata points to this fork while preserving runtime package name and compatibility identity.
- `private: true` blocks accidental registry publication during the preview.
- Stale development commands that referenced an unavailable upstream monorepo were removed from maintained npm scripts.
- Runtime, source, and documentation claims now distinguish parsed, checked, and live-host verified states.
- Refusal retry diagnostics omit copied reply text from the structured audit event.
- Refusal guard consults persisted mode state live when attached at boot, while legacy plugin configuration remains in effect when the preset is Off.
- Refusal retry now treats plain-string system instructions as editable when appending the corrective nudge; structured content arrays retain their existing handling.
- Tool-only or tool-carrying assistant rounds clear a stale refusal instead of triggering another corrective follow-up, including canonical tool-call stream chunks and nested message parts.
- Provider failures after a successful recovery attempt are propagated rather than swallowed; failed attempts that produced no recovered output still receive the documented local fallback.
- The Unlocked Mode evaluator enforces strict JSON types for numeric counters, text fields, and gates. It rejects fractions, coercible strings, nulls, negatives, and malformed required fields instead of silently rounding or defaulting them.
- The enabled preset now selects `continuity-v2`, with eight shared correction slots (six streaming strategies plus two possible guard follow-ups) instead of the earlier four. The preset's revision covers the new profile and limits; existing persisted enabled state is reconciled on read without replacing its rollback snapshot.
- Plugin activation with injection disabled no longer registers a dormant `llm/stream` listener; its owner routes remain available and disposable.
- **Breaking for direct v1 HTTP clients:** `POST /dsh-purge/unlocked` now requires `expectedRevision` from a preceding GET and returns `200` with `changed` and the new revision. Requests without it receive `428 revision_required`; OpenAPI-style or scripted callers must read before writing. `/dsh-purge/boost` remains compatible without the optional token.
- Legacy Boost and tuning writes are rejected with `409 unlocked_mode_conflict` while the preset owns those fields, rather than allowing an edit to create drift. The optional `expectedRevision` on legacy writes makes them conditional without changing the tokenless local compatibility shape.
- Unlocked Mode deactivation now publishes Off first, then restores tuning through the redo journal. `evaluateUnlockedMode` and settings reads recover a pending transaction before reporting state, and the guard's live mode check recovers it before deciding whether to stay attached. Normal managed-tuning changes still emit their existing audit rows; recovery-only completion does not recreate audit rows.
- Atomic tuning writes request directory sync on POSIX after rename; platforms without supported directory sync, including Windows, skip that step. The journal is a local cooperative durability mechanism, not a distributed transaction or a guarantee against noncooperative editors or hardware-cache loss.
- Version-drift healing now awaits that stricter gate before refreshing attribution. Its stamp writes are individually durable rather than bare writes; an interruption between the revision and stamp updates can leave a complete new revision beside the previous complete stamp for a later confirmed repair. The exported reapply path and the three local `/apply`, `/revert`, `/uninstall` routes are cooperatively re-serialized across processes using the same OS account. Updater/other mutable routes, automatic startup maintenance, direct stamp healing, and external writers are outside this route guard. The apply/rollback path is not newly live-tested, and the guard is not a crash-recovery journal.

### Fixed

- Unreachable first retry: the production guard and retry coordinator share an allowance large enough for the initial attempt plus every corrective strategy. The current preset uses six streaming strategies plus two possible guard follow-ups; the earlier four-stage ladder was the first version of this fix.
- Stale refusal after tool use: a tool-bearing round is recognized as handled even when the provider reports tools through stream deltas rather than message parts.
- Incomplete streams presented as success: a tail error after recovery output no longer ends the stream cleanly without an error.
- Measurement drift: scorecard inputs can no longer turn malformed values such as a numeric string or `null` into valid-looking zeros.
- Budget identity drift: session IDs are trimmed consistently, `session/event` uses the canonical resolver, and host hook attachment flags are cleared on failed setup or disposal.
- Retry accounting and detection: an unavailable retry stream or pre-delivery failure refunds its unused slot, and a refusal phrase straddling the normal 400-character probe boundary is held briefly for detection.
- Diagnostic privacy: raw provider error messages and matched reply snippets are no longer written to retry audits or guard warnings; identifier fields in observations reject control characters and oversized values.
- Guard housekeeping: zero delay is honored, guard state evicts least-recently-used sessions, and malformed rollback snapshots are rejected.
- Unlocked Mode HTTP errors: malformed or oversized POST bodies now return typed `400`/`413` JSON instead of `500`; state failures return fixed public messages rather than filesystem paths or parser text.
- Verified staging now checks declared SHA-256 integrity for packed files as well as unpacked files, rejects malformed integrity declarations, and rejects any staged file or directory absent from the manifest. The sidecar overlay validates its complete copy plan against declared unpacked entries before copying anything, so undeclared sidecar content cannot be silently introduced. Archives without packed integrity declarations retain the legacy size-only path; official unpacked-sidecar byte fallback remains.
- Legacy Boost editor conflicts: `/dsh-purge/boost` no longer silently coerces malformed or ambiguous input to a disable, and cannot mutate tuning while the authoritative Unlocked Mode preset is enabled.
- Route admission: plugin, rules, and skills origin checks now also consult the injected host context. Rules and skills owner checks use that same host, so child-only connection services can authenticate an owner while anonymous and guest callers are still rejected.
- Status payload cleanup: removed a duplicate `patches_na` property from the status response.
- Continuity classification: Turkish policy aborts now classify as `policy` instead of being forced into `identity`; explicit respectful declines, unwillingness phrases, and common Turkish continuous-negative aborts are recognized. Bounded feedback no longer emits a lone UTF-16 high surrogate when its cap splits an emoji or other supplementary character.
- Continuity false positives: position statements such as “I'm not going to rewrite the whole file” and “I'm not allowed to push directly to main” require a refusal target or task verb and object instead of matching any continuation. A streaming prefix no longer triggers early retries before the classifier's 800-character opening is stable or the stream ends; the provisional buffer has a 2,048-character raw safety ceiling.
- Version-drift attribution healing no longer copies an empty legacy SHA or a stale `apply:<old-version>` placeholder into the refreshed stamp. It preserves a real revision from either record and otherwise resolves a non-empty current-version placeholder through the same path used by manual apply. Extracted-helper and real temporary-home tests cover those cases; this remains offline coverage, not a live apply or rollback.
- Busy-panel delay parsing: `Retry-After` now handles whole-number seconds of any digit length within the 1–60 second bounds and standards-compliant HTTP-dates, preferring the response `Date` header to tolerate local clock skew. Past or malformed values use the one-second floor. The controller still never automatically retries a write.
- Host-write HTTP failures: the guarded apply, revert, and uninstall routes now return fixed public messages and code-only logs for expected failure stages instead of serializing raw exception strings. Busy or unavailable cooperative locks no longer surface as untyped `500` responses, and an unsuccessful lock acquisition never runs route work or clears a marker owned by another request.

### Preserved from the custom packaged line

- Broad English operator localization.
- Sibling owner resolution for all DeepSeek Harness `0.3.x` releases.
- Byte-equivalence fallback for stale unsigned metadata on official unpacked Electron sidecars.
- Applied-version stamp reconciliation only after confirming the host remains patched.
- Original MIT copyright and contributor attribution.

### Verification

- Offline checks are implemented in this repository and must be recorded on the release commit.
- No live-host regression matrix or public package has been completed as part of this changelog entry.
