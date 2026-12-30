# Roadmap

DSH Purge MST is currently a **private preview**. This roadmap separates what the repository already contains from work that needs real execution evidence.

## Preview foundation

- [x] Preserve the custom English package snapshot and MIT attribution.
- [x] Establish a clear fork identity and independent-project notice.
- [x] Replace the inherited root readme with a maintained operator and maintainer guide.
- [x] Archive packaged upstream materials under `docs/reference/`.
- [x] Add contribution, conduct, support, security, architecture, and provenance documentation.
- [x] Guard against accidental npm publication.
- [x] Add offline source validation and local-patch checks.
- [x] Add a cross-platform read-only CI workflow.
- [x] Land the Unlocked Mode v1 state machine, shared correction budget, local owner API, and privacy-minimized scorecard.
- [x] Verify mode transitions, guard/retry coordination, and scorecard arithmetic with isolated Node.js tests.
- [x] Add real HTTP contract, owner/origin admission, child-context trusted-host, and route-disposal tests against the exported route installer with a fake host.
- [x] Publish an evidence-grounded operator runbook with backup, recovery, rollback limits, and manual acceptance checks.
- [x] Add request-local `continuity-v2` steering, multilingual abort categories, adaptive streaming/guard strategies, and synthetic budget/boundary tests without claiming measured real-model improvement.
- [x] Add a redo journal for enable, repair, and disable with state-first commits, verified before/after hashes, cooperating read/write roll-forward, and failure-injection plus fail-closed corruption tests. Live power-loss durability and the host acceptance matrix remain open.
- [x] Exercise real ASAR extraction, sidecar overlay, and staging verification fixtures for packed/unpacked integrity, malformed declarations, and exact manifest membership. These are Node-hosted archive fixtures, not an Electron launch.
- [x] Record a scoped Windows DSH `0.3.0-rc.2` disposable-profile smoke test for owner-authenticated Unlocked Mode routes, invalid/stale/oversized requests, graceful restart reconciliation, drift repair, disable, and original-tuning restoration ([evidence](docs/LIVE_HOST_ACCEPTANCE.md)).

## Before the first public release

- [x] Exercise `GET`/`POST /dsh-purge/unlocked` through a live owner-authenticated host session on Windows `rc.2`, including malformed, oversized, stale, anonymous, and cross-origin requests ([scope and host-boundary caveat](docs/LIVE_HOST_ACCEPTANCE.md)).
- [x] Run a disposable-profile acceptance test of enable, graceful restart/reconcile, drift, disable, and snapshot restoration against Windows DSH `0.3.0-rc.2`. Crash injection, model/provider evaluation, and browser rendering were not part of this run.
- [x] Add a separate, owner-authenticated visual Unlocked Mode control with confirmed Off/On/with-changes/restart-needed/unavailable states and safe rollback wording. A [real browser acceptance run](docs/UNLOCKED_MODE_UI.md) covers Off, Active, a competing-write conflict, and restore on Windows Edge; live partial/restart states and assistive-technology testing remain open.
- [x] Harden local applied-version bookkeeping: atomic private revision/stamp/restart-guard writes, fault-injection coverage for an interrupted stamp publication, and an awaited check that no patch is pending or unmatched before healing attribution. The exported reapply entry and the three local host-write POST routes use a dedicated cooperative OS-account guard, exercised with a real second Node process and mounted HTTP requests. Those routes return fixed busy/unavailable failures; the wider authenticated HTTP failure boundary uses fixed messages and codes for unexpected errors, typed input errors, and safe uninstall/restart summaries. Its shared reader rejects valid non-object JSON before handlers inspect it. The main plugin, default red-team API, Unlocked Mode, and Boost share bounded JSON collection: one cumulative unref'd deadline defaults to 10,000 ms from the first read and is not reset by progress. Before a complete within-limit body is accepted, expiry drops retained bytes, marks closing, and produces fixed terminal 408 request_timeout with Connection: close before parsing or any state change. At overflow the remaining time may shorten to the 2 MiB excess / 2,000 ms drain budgets but never extend the original total; expiry after overflow is recorded still produces terminal 413, while expiry already observed before a late chunk wins as 408. Normal completion and read errors clear the timer. A drain completed within budget returns `413` and preserves a tested keep-alive connection; an abandoned flood or stall stages `413` with `Connection: close`, discards only during a bounded 500 ms linger, and tears the request down after the reply flushes or a grace fallback. Abandoning the drain marks the socket as closing immediately, and accepting that terminal header also marks it; plugin route entry refuses an already-closing socket before auth or handler work, and plugin-owned handlers on the same HTTP/1.1 socket wait until their own response owns the socket after the preceding queued reply settles. This keeps a later plugin request behind a slow earlier host-owned response too. At most `16` requests wait per socket; a further waiting request destroys that connection without running, which may also drop the active response. Host-owned handlers remain unwrapped and unreordered. Ordinary replies from the shared writer also force `Connection: close` when the socket already carries an abandonment mark, covering a lost reader error without making an abandoned connection reusable. A shared one-shot response helper suppresses late writes after commit or disconnect; Unlocked Mode and Boost prioritize an earlier overflow over a later read error, and post-commit uninstall scheduling failures become code-only diagnostics without rewriting the committed reply. This is bounded plugin serialization, response projection, and isolated filesystem/request-boundary coverage, not crash-safe host patching, a complete native pipelining guarantee, a whole-transaction deadline, cancellation of running work, or a live apply/rollback test. The cumulative deadline covers only collector reads; header receipt, queue wait, already-running handlers, host-owned routes, native transports, and arbitrary proxies remain outside it. The authenticated workbench dispatch additionally distinguishes deliberate public validation errors from unexpected thrown failures and maps returned probe, score, attack-file, configuration and statistics diagnostics; its file path checks guard the POC operation only and do not sandbox all inherited workbench actions. Controlled validation text, stored reports and caller identifiers remain outside a blanket sanitization claim. The workbench POC knowledge base now has a valid fresh schema, additive migration for the five late-added columns, indexes created after those columns, required-column validation that fails closed, and corrected statistics grouping. A fresh real store completes the POC lifecycle; compatible legacy rows survive, while corrupt files and incompatible schemas return the fixed generic operation failure and remain untouched. The search index remains optional/manually synchronized, and the repair is not an arbitrary database recovery or backup mechanism. The main-plugin `/dsh-purge/skills` and `/dsh-purge/skill` folder-tree import branches share the archive extractor's path-name rules and additionally refuse `< > " | ? *`. They validate every entry, reject canonical duplicates and reject file/parent conflicts before staging, then use exclusive temporary writes so case-only aliases on case-insensitive filesystems map to the same plain validation error. Direct calls receive plain `Error("Invalid folder path")`; over HTTP, plain validation failures and native I/O errors project to fixed `500 skills_request_failed` without exposing paths. Ordinary interior-dot names remain valid. Direct profile imports, host-provided skill readers, trusted content, native I/O failures and concurrent races are outside this claim. Round 22 makes the private-preview update action a fixed fail-closed refusal and narrows the read-only version panel to validated package identity, full numeric versions, and fixed diagnostics. The isolated HTTP tests use injected dependencies; no automatic update, restart, or live registry verification is claimed.
- [x] Harden bundled red-team fallback skill reads and direct skill-import overlap checks: path-like or linked catalog/read entries are refused, and real-path overlap detection recognizes directory symlinks and junctions before delete-then-copy. Mounted traversal and linked-entry cases plus a temporary-home import alias guard preserve valid bundled reads and ordinary external imports. Host-owned skill readers, non-Markdown resources, concurrent filesystem races, and stored report content remain outside this proof.
- [x] Harden workbench POC knowledge persistence: portable single-component body names, rollback of handled SQL/index failures across metadata and body files, and FTS-plus-substring search with duplicate removal and optional-index degradation. Regression coverage uses disposable stores and injected malformed indexes; crash-safe two-phase storage and schema-migration residue cleanup remain separate candidates.
- [x] Harden workbench role prompt state: save and reset accept only own built-in role names; content must be a string; fixed public validation errors precede writes; manifest normalization retains only canonical twelve-hex fingerprints for current roles. Real-store tests cover all six roles and malformed/foreign-key containers. Manifest writes remain best-effort and separate, old prototype-named files are not automatically cleaned, and concurrent or OS-fault behavior is not claimed.

- [ ] Integrate a switch and drift/restart feedback into the inherited prebuilt client, implement the adapted [settings control design](docs/UI_DESIGN.md) there, and add the dedicated backend `409` explanation to its legacy tuning controls. The standalone control uses the serialized mode API; it does not edit tuning directly or modify the prebuilt client.
- [ ] Produce a controlled, non-synthetic evaluation of refusal quality, false positives, correctness, retention, and cost against the legacy configuration; keep raw transcripts private.
- [x] Run the full check suite on a clean clone from the published private remote (`b3835ad`, local verification recorded 2026-12-29).
- [ ] Enable branch protection and required CI checks.
- [ ] Enable private vulnerability reporting and any available secret scanning.
- [x] Add real archive-level fixtures for valid and tampered packed/unpacked files, stale official-sidecar fallback, and undeclared staged or sidecar entries.
- [ ] Record a live-host matrix for supported DSH builds on Windows and at least one secondary platform.
- [x] Exercise the Unlocked Mode enable, controlled drift repair, and disable/rollback path on a disposable Windows `rc.2` profile ([live-host record](docs/LIVE_HOST_ACCEPTANCE.md)).
- [ ] Exercise the inherited host apply and general version-drift stamp/rollback paths on disposable profiles.
- [ ] Review inherited update/installer code and document which parts are not maintained by this fork.
- [ ] Render-test the README banner and Mermaid diagrams on GitHub.
- [ ] Decide the first public version and release notes.

## Product quality after launch

- [ ] Expand English copy review beyond the operator-critical paths.
- [ ] Add reproducible diagnostics bundles with automatic secret redaction.
- [ ] Improve compatibility messages when a host layout is unknown.
- [ ] Document opt-in Drill workflows separately from host-patch operations.
- [ ] Add contributor-friendly fixture builders for host layouts without touching a real profile.

## Not planned for this preview

- Publishing to npm automatically from `main`.
- Treating static checks as proof of live-host compatibility.
- Rebranding or removing upstream authorship.
- Making the repository public automatically after CI turns green.

Priorities can change with maintainer feedback and real compatibility evidence.
