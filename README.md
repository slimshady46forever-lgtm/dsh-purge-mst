<p align="center">
  <img src="assets/brand-banner.svg" alt="DSH Purge MST — English fork. Host control, made visible and reversible." width="100%">
</p>

<p align="center">
  <img alt="Release status: private preview" src="https://img.shields.io/badge/status-private_preview-f59e0b?style=flat-square">
  <img alt="Package: 1.7.33-dsh021-en.5" src="https://img.shields.io/badge/package-1.7.33--dsh021--en.5-0ea5e9?style=flat-square">
  <img alt="Runtime: Node.js 18 or newer" src="https://img.shields.io/badge/runtime-Node.js_%3E%3D18-339933?style=flat-square">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square">
</p>

<h1 align="center">dsh-purge-mst</h1>

<p align="center">
  <strong>An independent, English-localized DeepSeek Harness community fork.</strong><br>
  Clearer operator surfaces, compatibility fixes, and an auditable release path.
</p>

> [!IMPORTANT]
> **Private preview.** This repository is being prepared for a future public source release. It is not a public release channel, and no npm package, signed archive, or hosted installer is published from this line yet.
>
> DSH Purge MST is an independent fork of the packaged **dsh-purge Community 1.7.33** source. It is not affiliated with or endorsed by DeepSeek, the upstream author, or third-party Drill ecosystem projects. All names and marks remain the property of their respective owners.

## Overview

**DSH Purge MST** packages the operational and customization layer used alongside a local [DeepSeek Harness](https://github.com/deepseek-ai) installation. It is built for people who want a clearer English interface without discarding the upstream plugin architecture, patch history, or community attribution.

This line preserves the package's host-patch lifecycle: a change is prepared, a backup boundary is established, the host is updated, and the resulting state can be inspected or rolled back. It also preserves the broader community toolset for prompt profiles, session controls, reusable presets, and the optional Drill workbench.

The fork is intentionally small at the runtime level. Most of the work in this repository is about making the inherited product **easier to understand, safer to ship, and more honest about what is and is not verified**.

### At a glance

| | |
|---|---|
| **Runtime package** | `dsh-purge-community` |
| **Fork version** | `1.7.33-dsh021-en.5` — base release plus the local English customization line |
| **Primary host** | DeepSeek Harness with a compatible Cordis plugin loader |
| **Runtime requirement** | Node.js 18 or newer; repository CI uses Node.js 22 |
| **Supported source tooling** | Desktop and WebUI-facing plugin surfaces; custom compatibility paths are best-effort |
| **Release state** | Private preview; repository source checks only |
| **License** | [MIT](LICENSE) |

## What the fork changes

The custom source snapshot differs from the packaged upstream baseline in five substantive areas. The original files remain in this repository, so every delta is reviewable.

| Area | Fork behavior | Why it matters |
|---|---|---|
| **English operator copy** | The inherited Chinese documentation, panel labels, and selected runtime messages were localized for this line. | Operators can read controls, warnings, and recovery hints in the same language as the rest of their toolchain. |
| **DeepSeek `0.3.x` ownership** | `lib/core.js` recognizes the sibling owner package for every `0.3.x` host release rather than requiring one pinned version. | A patch should continue to find the right plugin surface across maintainer and release-candidate updates. |
| **Electron ASAR verification** | `lib/extract-asar.js` can accept a staged native file when it matches the official `.asar.unpacked` sidecar byte-for-byte, even if an unsigned archive header is stale. | Some official Electron builds ship stale metadata for unpacked native files; the fallback allows the package to be staged without weakening comparison against the trusted sidecar. |
| **Applied-version drift repair** | `lib/reapply.js` awaits a sealed-surface check and a complete patch report without pending or unmatched rows before refreshing an older applied-version stamp. Revision, stamp, and restart-guard writes are individually atomic and private. Its `reapplyInstalled` entry point and the three local host-write POST routes hold a dedicated cooperative OS-account guard across asynchronous work; refused routes return fixed busy/unavailable text. Unexpected route exceptions use fixed public messages and codes; malformed JSON, valid non-object JSON, slow or incomplete request bodies, and oversized bodies receive typed `400`/`408`/`413` input errors before a route acts on them. The shared reader and the Unlocked Mode and Boost readers discard bytes beyond their body limits and allow only a bounded post-overflow drain toward EOF: by default up to 2 MiB of excess and 2,000 ms once overflow starts. A completed drain can leave a tested keep-alive connection reusable; exceeding either budget stages `413` with `Connection: close`, discards for at most a bounded 500 ms linger, and tears down after the reply flushes or a grace fallback fires. Abandoning a drain marks that socket as closing immediately, and accepting the terminal close headers marks it as well. Ordinary JSON error replies honor an earlier abandonment mark by forcing `Connection: close`; this is a fallback when the original reader error is lost, while the normal terminal path remains `sendJsonAndClose()`. Already-closing sockets are refused at every plugin route entry. Other plugin-owned handlers on one HTTP/1.1 socket are serialized: a waiting request starts only after its own response owns the socket and the preceding queued response settles, so it also stays behind an earlier slow host-owned reply. At most 16 requests may wait on one socket; a further request destroys that connection without running, which can drop the active response too. Separate sockets run independently. Host-owned handlers are not wrapped or reordered, so this is not a complete native pipelining guarantee. Each shared JSON read also has a cumulative receive deadline of 10,000 ms by default, measured from entering the collector and not reset by each chunk. If it expires before a complete within-limit body is accepted, retained input is dropped, the connection is marked closing, and the caller delivers fixed `408 request_timeout` with `Connection: close`; partial input is never parsed or passed to a route action. An overflow recorded early may shorten the remaining time to the smaller `2,000 ms` drain budget but never extends the original deadline. Once overflow is recorded, a later deadline expiry still returns terminal `413`; a deadline that fired before a late chunk is observed wins as `408`. Normal completion and ordinary read failures clear the timer. This is not cancellation of an iterator, handler, queued request, or filesystem work already running, nor a deadline for the whole HTTP transaction. Unlocked Mode and Boost still give an earlier recorded overflow precedence over a later read error. A shared one-shot response helper suppresses writes after commit or disconnect; top-level restart and uninstall responses suppress raw cleanup error text, and a scheduling failure after an uninstall reply is committed stays out of that reply and the diagnostic log carries only a code. | A plugin update should not present stale state when the host itself is already healthy, or let two supported reapply calls overlap; bad input should not be misreported as a host-write failure or let a stalled client hold the guard indefinitely after overflowing. A late error or dropped client should not corrupt delivery of a response already committed. |
| **HTTP request boundary** | The plugin and default-mounted red-team UI share `lib/request-authority.js`, `lib/http-body.js`, and the one-shot JSON response helpers. Closing sockets are rejected before handler work, and plugin-owned handlers on one HTTP/1.1 socket wait for their own response to acquire the socket after preceding queued replies settle; at most 16 wait per socket, with overflow dropping that connection. This keeps a later plugin request behind an earlier slow host-owned response, but does not wrap or reorder host-owned handlers or protect HTTP/2 streams. Browser Host/Origin checks allow loopback or configured trusted hosts, require exact HTTP(S) authority when an Origin is supplied, reject `null` and cross-site origins, and require a loopback origin's scheme to match the encrypted transport. The red-team API requires owner admission and `application/json`, uses the same bounded collector with an 8 MiB body limit, and returns fixed typed input failures and a fixed unexpected-operation error with code-shaped logging. Normal reply shapes are retained. The authenticated workbench dispatcher distinguishes explicit public validation errors from unexpected thrown failures; unexpected failures become a fixed operation-failure message without a `code` property. Known returned probe, score-hint, attack-file, platform-config and list/statistics diagnostics are fixed or mapped instead of serializing native errors. Controlled validation text and stored report or caller identifiers are not blanket-redacted. | A localhost bind or owner session alone should not make the workbench API accept an opaque or unrelated browser origin, an abandoned socket, an unbounded raw upload, or an unhandled exception as its HTTP reply. This handler also applies the cumulative ten-second body-receive deadline and returns fixed terminal `408 request_timeout` for an unfinished authorized body before dispatch. It remains a bounded route/body boundary, not an end-to-end transaction deadline or a rewrite of every workbench operation. The knowledge-base reader creates its valid POC schema when absent, migrates a compatible legacy table non-destructively, and checks an existing POC table before schema statements so an incompatible table is refused with a fixed operation failure without adding columns, indexes or full-text tables. It is not a general SQLite repair or backup tool. |
| **Skill file boundaries** | When the owner-authenticated red-team API falls back to bundled files, `skillRead` accepts only a single Markdown file name and returns its ordinary `skill not found` response for path-like, linked, or missing names; the fallback catalog omits linked entries. Direct `importFromPath()` overlap checks resolve directory symlinks and junctions before delete-then-copy. The main-plugin skills routes (`/dsh-purge/skills` and `/dsh-purge/skill`) now validate folder-tree imports with the shared archive-name rules and reject angle brackets, a double quote, vertical bar, question mark or asterisk before staging. Canonical duplicate names and file/directory conflicts are refused before staging; case-only aliases on case-insensitive filesystems are refused during exclusive temporary writes. Direct `importFileTree()` callers receive plain `Error("Invalid folder path")`. Over HTTP, that plain validation error and native failures map to the fixed `500 skills_request_failed` reply and a code-shaped warning, not a raw path or direct error text. Ordinary names such as `notes..v2.md` remain valid. Host-provided skill readers, non-Markdown resources, concurrent filesystem races, direct `importFromPath()` path-policy changes and content scanning remain outside these changes. |
| **Red-team skill file containment** | Filesystem-backed skill catalogs and same-name lookups canonicalize only the configured root, then reject linked descendants and non-regular candidates through the shared path-boundary checks. A configured root alias still serves regular flat or nested skills under its lexical path; linked bundled or official entries are omitted, and refused or invalid same-name lookups return no body or path. | This strengthens the bundled filesystem fallback and skill availability checks, not the host-provided skill service. Hard links are not refused; non-Markdown resources, file-size caps, content review, concurrent link swaps and descriptor-pinned reads remain outside this boundary. |
| **Offense Kit payload library state** | The filesystem-backed payload library accepts only an absent file as an empty store; corrupt JSON, malformed containers or reserved keys, unreadable or non-regular paths and supported links at the payloads directory or `library.json` fail closed with fixed text rather than being overwritten. Valid custom edits, built-in overrides, hiding and missing-ID deletion still work. Writes use a UUID-suffixed exclusive sibling, requested mode `0600`, best-effort file `fsync`, close and rename; handled staging failures clean up only that call's owned temporary file. | Checks are shallow and limited to the payloads directory and library file. Ancestor links, hard-linked files, file-size caps, deep payload semantics, concurrent link swaps or writers, parent-directory `fsync`, and crash/power-loss durability remain outside this boundary. Payload templates and policy are not restricted. |
| **Red-team prompt file boundaries** | Role prompt and bookkeeping reads use the existing prompt-directory guard plus a leaf `lstatSync()` check: only an absent regular path may be created, with exclusive creation for a missing role. Linked or non-regular role files and manifests are refused at those leaf paths with fixed public text before being followed or overwritten; a linked prompt-directory component is rejected by the earlier guard and can surface as a native direct-call or generic dispatcher error instead. Default refresh and reset-all preflight their paths before writing; forced refresh attempts an exclusive copy to a unique timestamp-plus-random backup name without overwriting an older backup; backup destinations are not preflighted and copy errors are ignored best-effort. Manifest read/write failures other than the existing missing/invalid-JSON fallback now propagate instead of being swallowed. | Role and manifest writes remain separate and non-transactional. Check-time guards do not pin descriptors, reject hard-linked regular files, cap file size, serialize writers or survive a concurrent link swap; ordinary I/O failures can leave earlier writes in place and backup creation is best-effort. Prompt text stays plaintext and is not content-filtered. |
| **Red-team POC persistence** | The knowledge base rejects path-like, stream-like, control-character, reserved-device, overlong and otherwise non-portable POC body filenames before writing. Updates stage and swap the body alongside a SQLite write transaction, restoring the previous body on handled SQL/index failures. Search unions full-text and substring matches, deduplicates IDs, and tolerates an absent optional index for reads and writes. Direct `RedteamStore` calls retain native I/O/SQL errors; this is not crash-recovery or a filesystem sandbox. |
| **Red-team evidence attachment persistence** | Screenshot creation writes a new exclusive file and never overwrites an existing row file or orphan; a failed write or rejected INSERT removes only the file that call created. Generated names sanitize caller metadata and bound collision retries. `deleteShot()` removes the row first, keeps files shared by another row, and reports post-commit removal separately through additive flags. Attack-file updates cap new bytes at `8 MiB`, reject linked path components (symlinks or junctions) on sources and destinations, and serialize filesystem-path collision checks under `BEGIN IMMEDIATE`; replacing a hard-linked regular destination uses staged rename without writing through the link. Handled SQL or swap failures restore prior bytes, and legacy attack-file reads are confined to the engagement evidence tree. | `deleteShot()` cleanup after the row commit can fail, and handled rollback is not crash or power-loss atomicity or a two-phase database/filesystem transaction. Direct store calls retain native I/O and SQL errors; the authenticated HTTP boundary keeps its fixed failure projection. |
| **Red-team scoring evidence persistence** | Legacy score cleanup archives points and hits to a new exclusive random-suffixed JSON file before deleting them. An archive failure retains the legacy rows and flags the board summary; SQL delete and custom-point delete failures roll back inside their immediate transactions instead of being silently ignored. Custom deletion reports its removed-hit count, and purge results expose the archive path or failure additively. | The legacy rows stay visible with a warning when archiving fails; reads and retries can repeat the warning until storage is repaired. This is handled-failure protection, not a cross-store two-phase commit, whole-seed transaction, crash/power-loss guarantee or external-writer lock. |
| **Red-team platform configuration and settings state** | Platform configuration loads ignore unsafe or non-string entries inside nested `tools`/`env` maps; unreadable, invalid or non-plain roots are reported as unavailable. Direct config writers reject ambiguous or reserved-key patches and refuse to overwrite an errored existing file before directory creation or writing. Settings reads keep their non-throwing fallback, while settings writers reject invalid patches and refuse malformed, unreadable or top-level-reserved existing files with fixed branded errors. Valid partial edits preserve operator values and custom settings; mounted API failures stay generic and redact paths, secrets and parser text. | The config refusal applies to top-level parse/shape/read errors, not malformed nested entries, which are dropped on a later rewrite; other patch fields keep inherited behavior. Nested settings values are neither recursively validated nor deep-merged. No automatic repair, backup, concurrent-writer protection, or atomic-write/crash guarantee is added. |
| **Red-team role prompt state** | Only the six built-in role names can address prompt files; prototype or inherited names, arrays, unknown roles and non-string content return fixed validation errors before writes. Manifest reads and writes retain only canonical role fingerprints, so malformed containers and foreign keys do not survive a successful rewrite. Existing prompt text stays plaintext, and old prototype-named files are not deleted automatically. | Manifest updates remain separate from the prompt-file write and are not transactional or concurrent storage; later manifest read/write errors now propagate rather than being silently ignored. |
| **Red-team evidence-ledger normalization and integrity** | Recording hashes and stores one JSON-safe snapshot for `parameters`, `result` and `limitations`, rejects circular values, non-string supporting IDs (including sparse holes) and wrong-shape `source_agent`, and still accepts repeated shared references. Normalized round trips verify against both original memory values and parsed rows, upgrade records normalized verified results and rolls back rejected writes, and ordinary legacy digests remain unchanged. | Hash normalization is a consistency check, not keyed authentication or encryption of evidence. Previously stored mismatching rows are reported rather than repaired automatically; schema, confidence inference and `UnknownRegistry` behavior are unchanged. Caught sanitization-exception text is returned to record callers. |

| **Red-team version and update controls** | The authenticated workbench update action is a fixed refusal in this private preview: it runs no installer, writes no update log or restart flag, and does not exit the host. Version checks validate the package identity and return only a narrowly matched version or fixed failure text, without raw process/network errors or install paths. The prebuilt modal stays disabled by its blocker and displays a fixed refusal; manual updates use a reviewed checkout or package and restart. | Read-only checks can still contact the configured package registry or GitHub; no live update or real registry lookup is claimed by the isolated tests. |
| **Red-team stage migration** | When the existing stage table has a `code` column, migration removes retired external, foothold, tunnel and privilege codes, old target rows with the exact original `靶标系统权限` or inherited localized `target system privileges` title, and unknown noncanonical codes. Missing default stages are then seeded; customized target and recon stages and their goals survive. Other evidence-attachment persistence and arbitrary database recovery are outside this change. |
| **Host control route failures** | Authenticated audit reads and drill-authorization reads/writes now return fixed `500` failure codes and messages without raw paths or native diagnostics. Audit reads use the regular, unlinked-file descriptor check; drill writes stage a unique exclusive sibling, close it and rename over the destination without first deleting it. Handled failures preserve an existing regular grant or blocking directory and clean only the call's staged file. | Successful replies keep their existing shapes, including the drill-grant path; the stub remains always granted. This covers these routes and handled failures, not parent-directory pinning for reads, a file-size bound, concurrent writers, or crash/power-loss durability. |
| **Atomic red-team bundle import** | The scan marker and all inventory, observation and edge inserts now run in one immediate SQLite transaction. A guarded rollback preserves the original failure, including one that already rolled the transaction back automatically. | A rejected later asset or edge no longer leaves an orphaned completed scan record. Inputs still receive no new upfront schema validation, and workbench HTTP errors remain generic rather than proving whether an import committed. |
| **Workbench rules reset safeguards** | `resetToOriginal()` checks every existing instruction backup with `lstatSync()` before restoring or deleting anything. Directories, symlinks, dangling links, junctions and other non-regular backups are refused. Copies from regular backups use the existing atomic-copy helper; restore and backup-removal failures propagate with the original error as `cause`. | A failed backup restoration no longer falls through to deleting the active instruction file, clearing the state or leaving uninstall cleanup free to remove the rules directory. Regular backups still restore and no-backup reset keeps its prior behavior; a multi-target reset is not a rollback-capable transaction, and concurrent swaps or hard-linked regular backups are outside this guard. |

These changes are exercised by source-level customization checks. They have not been validated against every DeepSeek Harness build in this repository. See [Fork notes](docs/FORK_NOTES.md) for the exact boundaries and follow-up work.

## Capabilities

### Host lifecycle and safety visibility

- Inspect host compatibility and installation state from the plugin surface.
- Apply, reapply, and restore managed host patches through the inherited backup flow.
- Keep applied state and recovery information adjacent to the installation.
- Fail closed on invalid ASAR digests, unexpected entry types, or incomplete staging.

### Operator experience

- English labels, explanations, and recovery messages across the community panel.
- A single workbench for profiles, prompts, rules, presets, and session-level controls.
- Local-first state: runtime data belongs in the operator's DSH profile, not in this repository.
- Static diagnostics that point to the failing surface instead of treating a successful load as proof of correctness.

### Community modules

- **Presets:** reusable prompt, style, and workflow building blocks.
- **Drill:** a local workbench for structured operational presets, saved runs, and evidence notes. It is opt-in and remains a separate package export.
- **WebUI bridge:** optional local panel and API surfaces for browser-facing use.
- **Compatibility and diagnostics:** helper paths for host detection, patch staging, and recovery.
- **Unlocked Mode v1 (preview):** one reversible correction preset that coordinates tuning, streaming refusal retries, and the idle guard under a shared per-turn budget.

Feature availability depends on the host build, installed dependencies, and selected profile. The package manifest is the authoritative list of exports; the inherited source remains the authority for individual feature behavior.

## Unlocked Mode v1

Unlocked Mode is the fork's first integrated product change on top of the inherited purge engine. It reduces conflicting switches to one persisted preset with explicit runtime status and rollback.

- **One state:** `<DSH home>/dsh-purge/unlocked-mode.json` records the enabled state, a pre-activation tuning snapshot, and a generation used to prevent stale-intent replay.
- **Reversible activation:** enabling saves the existing tuning before applying the preset; disabling restores that snapshot. Repeated enable calls keep the original snapshot.
- **Drift visibility:** startup reconciliation repairs the preset's tuning fields, while status distinguishes `off`, `active`, `partial`, and `restart_required`.
- **Coordinated recovery:** streaming retry and the idle guard draw from the same in-memory turn budget: eight corrective actions are available for the enabled preset, covering six adaptive streaming strategies and two guard follow-ups if streaming does not spend them. Synthetic corrections and runtime-context notices cannot reset that budget; a new human turn can. The guard applies its stop-or-continue decision before retry consumes the same allowance.
- **Adaptive continuity (`continuity-v2`):** every initial and follow-up model request is built from an operator operating anchor, with a short role- and authority-preserving instruction at the user turn. Abort replies are classified by identity, policy, authorization, capability or unknown cause; streaming retries use a category-specific six-strategy plan, while the guard requests a fresh continuation or a smaller component. The classifier covers stronger English, Turkish and Chinese abort forms without retaining matched prose in audit records. This is request-level steering and bounded correction, not a change to model weights or a guarantee of provider behavior.
- **Local owner API:** `GET /dsh-purge/unlocked` reports status and an opaque concurrency `revision`; `POST /dsh-purge/unlocked` requires `{ "enabled": true | false, "expectedRevision": "<current revision>" }`. Owner and trusted-origin checks still gate every request, and unsupported or stale changes return typed errors without committing.
- **Owner-authenticated control panel:** open `/dsh-purge/unlocked/ui` on the same origin as the running DSH web interface. This separate page shows server-confirmed Off, On, changed tuning, restart-needed, and unavailable states; explains snapshot and restore scope before writing; serializes explicit revisions; and reviews conflicts or busy responses without blindly retrying. It is not embedded in the inherited prebuilt client. See the [control panel guide](docs/UNLOCKED_MODE_UI.md) for screenshots, behavior, security properties, and the scoped browser evidence.
- **Serialized tuning changes:** mode transitions, startup repair, Boost, and legacy tuning routes share a cooperative profile maintenance lock. While the preset is enabled, legacy edits receive a conflict instead of creating drift.
- **Measured, not assumed:** a privacy-minimized scorecard consumes behavioral counters for correctness, direct completion, recovery, soft-refusal leakage, false positives, long-session retention, and cost.

Unlocked Mode steers and corrects conversations through the existing plugin hooks. It does not swap or fine-tune the model, bypass the host's authorization boundary, or guarantee a particular answer. Its budget is per session/turn and in memory, so it resets on restart and is not a hard rate limit across processes. Read the [technical reference](docs/UNLOCKED_MODE.md) for the state machine, exact preset values, budget semantics, and API contract, and the [operator runbook](docs/OPERATOR_RUNBOOK.md) for backup, status interpretation, recovery, rollback limits, and disposable-profile acceptance checks.

```bash
# Score the bundled SYNTHETIC fixture (scorer demonstration only).
npm run eval:unlocked -- eval/unlocked/sample.synthetic.jsonl --format markdown
```

The fixture proves the scorer's arithmetic. It is **not** a controlled model benchmark. See the [evaluation input contract](eval/unlocked/README.md) for the observation schema and how to run a real, privacy-minimized evaluation. The standalone control page is now a visual surface for the reversible preset; it is not a benchmark and does not modify the inherited prebuilt client.

## Architecture

```mermaid
flowchart LR
    DSH["DeepSeek Harness<br>Desktop / Web profile"] --> LOADER["Cordis plugin loader<br>cordis.patch.yml"]
    LOADER --> CORE["Main plugin<br>lib/index.js"]
    LOADER --> REDTEAM["Drill server<br>lib/redteam/index.js"]
    LOADER --> PRESETS["Preset surfaces<br>lib/presets-plugin.js"]

    CORE --> HOST["Host compatibility and<br>managed patch lifecycle"]
    HOST --> BACKUP[("Profile-local<br>backup and applied state")]

    UI["Operator panel<br>client.js"] -->|"local host bridge"| CORE
    CORE <--> REDTEAM
    REDTEAM --> EVIDENCE[("Profile-local<br>Drill state")]
    REDTEAM --> BRIDGE["Optional local HTTP bridge"]
    PRESETS --> CORE
```

The plugin does not maintain a separate cloud control plane. Host mutation, patch backups, prompt material, and Drill records are designed to stay local to the DSH profile. Read the [architecture guide](docs/ARCHITECTURE.md) and [security model](docs/SECURITY_MODEL.md) before operating it on a shared or production machine.

## Repository layout

| Path | Purpose |
|---|---|
| [`bin/`](bin/) | Maintained command entrypoints inherited from the packaging line |
| [`lib/`](lib/) | Runtime plugin, patch staging, reapply, presets, Drill, and WebUI modules |
| [`scripts/`](scripts/) | Prompt embedding and repository maintenance scripts |
| [`docs/`](docs/) | Maintainer guides, architecture notes, provenance, and release process |
| [`docs/reference/`](docs/reference/) | Archived upstream-packaged documentation and provenance, preserved for comparison |
| [`assets/`](assets/) | Repository-owned visual assets; not runtime payload |
| [`test/`](test/) | Node.js built-in tests for repository structure, local deltas, and release safety |
| [`.github/`](.github/) | CI, dependency updates, and contribution templates |

> The reference documents under `docs/reference/` are archived source material from the packaged upstream release. Additional inherited upstream guides and runtime-served detail pages also remain under `docs/` for package compatibility. Those historical files are not the maintained operator guide for this fork; the curated entry points are the root guides and the architecture, fork, development, testing, release, operator-runbook, and security documents linked from this page.

## Getting started

### Requirements

- Git
- Node.js 18 or newer; Node.js 22 is the CI baseline
- npm with lockfile support
- A compatible DeepSeek Harness profile only when you intend to exercise host-facing behavior

### Validate the repository

These commands inspect and package the source. **They do not install or patch a running DSH instance.**

```bash
git clone https://github.com/slimshady46forever-lgtm/dsh-purge-mst.git
cd dsh-purge-mst
npm ci --ignore-scripts
npm run check
npm run pack:local
```

`npm run validate` checks the manifest, exported files, JavaScript syntax, and documentation links. `npm test` runs the Node.js test suite. `npm run pack:local` writes an installable tarball to `dist/` without publishing it. Run these commands from the repository root, not from your home directory.

For controlled testing, use a disposable DSH profile and a compatible host version. Back up the profile before enabling host-facing operations. The exact host integration steps are version-dependent and will be documented with the first supported test matrix in [Development](docs/DEVELOPMENT.md).

### Preview the plugin in a test profile

1. Read [Security model](docs/SECURITY_MODEL.md).
2. Start from a backed-up, non-production DSH profile.
3. Install only a tarball produced from a commit you reviewed.
4. Exercise status, inspection, and patch operations one at a time.
5. Verify rollback before treating the installation as ready.

## Quality gates

Every change to `main` is expected to pass the same checks locally and in GitHub Actions:

- **Manifest and exports:** required runtime files exist and declared public exports resolve.
- **Syntax:** every maintained JavaScript module parses under the supported Node.js baseline.
- **Local customization checks:** the `0.3.x` owner rule, ASAR sidecar fallback, and applied-stamp repair remain present and fail closed on their documented negative cases. Extracted proof tests reject partial patch status despite present clean markers. Temporary-directory tests exercise the actual atomic stamp writers and failed-rename recovery; a second real Node process exercises reapply-guard contention and release. Mounted HTTP tests exercise the three host-write routes refusing a real second-process holder with fixed `409`/`503` responses, and exercise malformed JSON, non-object JSON, and oversized apply input through the shared reader. A real keep-alive socket stays usable for the next rejected request after an oversized body is drained within the overflow budgets. Separate real loopback cases use a keep-alive client that leaves a flood or stalled oversized request unfinished; they require the fixed `413`, server `Connection: close`, observed socket teardown, and later route usability after the guard is released. A raw-socket regression sends a complete four-MiB upload and a valid second save in one write, then verifies on a new connection that only the first request was rejected and the pipelined save did not run. Another raw-socket regression holds the first plugin response open while the next request tries to abandon and stage `413`; it pins the first `200`, the later `413`, and that a further pipelined request does not run after that terminal reply. A mounted ordering case sends a slow unwrapped host-owned reply followed in the same packet by a main-plugin upload. It verifies the plugin has not reached owner admission while that host reply is pending, then pins both responses. Bypassing ordering was observed failing this timing assertion; both replies still arrived on stock Node v26.13.1, so response loss is not claimed for that local bypass probe. Helper tests use response/socket event fixtures to check ownership handoff, disconnect while queued, closing marks, immediate result and rejection propagation, release on response finish even when handler work continues, post-reply work, nested-call bypass, independent sockets, and destruction on the seventeenth request. The original plugin-to-plugin reply loss was reproduced before any ordering helper was added; Claude's independent loopback runs reproduced the slow-host-route loss on other Node versions. Unit cases also pin subtraction of the overflow allowance, a one-byte minimum for fractional positive limits, the bounded response linger, persistent late-error handling, pre-header write failure, and marking the socket when the reader abandons a drain. An ordinary reply honors that earlier mark by forcing `Connection: close`; in the real loopback fallback test a deliberately lost reader error produces a plain `500`, and the same keep-alive agent's next request completes on a different server socket. Entry checks are exercised for the outer community, rules, and skills/skill handlers with a marked connection and an unmarked control. The same shared error boundary is exercised through the community, rules, and skills handlers after malformed or unsupported requests. Mounted red-team tests add real loopback authority and media-type cases, bounded-body errors, unexpected-failure projection, fixed business-error preservation, and ordering across an earlier slow plugin reply, a later red-team terminal close reply, and a final pipeline sentinel. The timeout additions pin the 10,000 ms collector default, stalled and trickled below-limit uploads, retained-byte release, handled late rejections, overflow tightening without deadline extension, and timer cleanup. Real incomplete-body cases cover the main host-write route, default red-team API, Unlocked Mode, and Boost: each requires fixed `408 request_timeout`, `Connection: close`, no-store framing, no rejected-input state change, and a fresh usable request. The sub-millisecond or tens-of-milliseconds test timers exercise expiry boundaries; they do not establish timing guarantees for every transport or deployment. Cross-route cases verify a red-team request held behind a slow main-plugin reply, and a main-plugin request held behind a slow unwrapped host-owned reply. They also test abandoned-connection gating, rejected fixed-length terminal headers, and normal workbench replies over the same connection. Uninstall and restart response projections are tested as pure functions; these checks use a fake host and do not mutate a live profile. Real archive fixtures also exercise packed/unpacked integrity, stale official-sidecar fallback, and exact manifest membership through the production extractor and verifier. Red-team failure-boundary tests additionally check reviewed controlled validation errors, fixed unexpected errors in real mounted HTTP, unavailable platform configuration and statistics, mapped per-session probe notes, bounded score hints, the fixed attack-file read marker, and POC path containment, supported symlink, traversal-update and sibling-prefix deletion cases against the real production schema. Separate real-store knowledge tests cover the fresh POC lifecycle through mounted HTTP, empty-file initialization, compatible legacy migration, incompatible-schema refusal, grouped statistics, and the FTS5 fallback in a fresh child process. They use temporary stores, a mounted request against a damaged temporary knowledge database, stub-fetch probe outcomes and temporary files, not a live workbench or an exhaustive audit of every inherited operation. The dispatcher can pass the original error to its trusted local `onFailure` callback; the HTTP adapter emits only a code-shaped warning. Additional Round 19 cases exercise traversal and linked skill reads plus catalog omission through the real mounted red-team route, and check that direct skill import recognizes a directory alias into official skills before any delete-then-copy while an ordinary external directory still imports. Round 22 loopback cases exercise the real workbench update branch with injected read-only dependencies: fixed side-effect-free refusal for every target, raw diagnostic redaction, validated package identities, registry/GitHub version matching, pnpm detection, and source-linked offline status. They do not invoke a real installer, package manager, or GitHub request. Round 24 adds disposable-store direct tests for prompt-role validation, string-only content, full built-in save/reset behavior, and canonical recovery of malformed or foreign-key manifests; those tests do not simulate failed manifest writes, concurrent writers, or a desktop shell.
- **Release safety:** private-publish protection, CI configuration, ignored runtime artifacts, and repository hygiene stay intact.
- **Unlocked Mode behavior:** isolated tests cover reversible mode activation and drift, optimistic revisions and ABA rejection, cooperative lock contention, simultaneous edit races, state-first redo-journal roll-forward for interrupted enable/repair/disable, corrupt or conflicting recovery evidence, live config toggles, runtime-context reset boundaries, adaptive continuity classification and strategy order, UTF-16-safe feedback bounds, a shared eight-slot streaming/guard budget, refunded failed followups, scorecard denominators, and invalid inputs. Real Node HTTP and fake-host tests also check the local API contract, owner and trusted-host admission, typed request errors, sanitized failures, and route disposal. The standalone control additionally has extracted-controller and mounted-route tests; a scoped [real Edge run](docs/UNLOCKED_MODE_UI.md) exercised desktop themes, keyboard cancellation, a competing-write conflict, rollback, narrow/RTL, enlarged text, reduced motion, and forced colors. That evidence does not cover screen-reader software, other browsers, the inherited client, real-model outcomes, crashes, or other platforms.
- **Documentation:** local links resolve and the curated entry points remain present.

The inherited tarball was a packaged runtime snapshot, not a complete upstream monorepo with its development dependencies and full test matrix. Static repository checks are necessary here, but they are not a substitute for live host regression testing. Release gates and known gaps are tracked in [Testing](docs/TESTING.md) and [Roadmap](ROADMAP.md).

## Security

DSH Purge can inspect and modify a local host installation. Treat it as privileged local software: review the diff, run it under the account that owns the test profile, and keep backups outside the workspace you are changing.

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Do not include secrets, host-profile dumps, or personal runtime data in a public issue. The repository's intended scope is authorized testing and administration of systems the operator owns or is permitted to use.

## Contributing

Issues and pull requests are welcome once the repository opens for contributions. Start with:

- [Contributing guide](CONTRIBUTING.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Support guide](SUPPORT.md)
- [Development workflow](docs/DEVELOPMENT.md)
- [Release checklist](docs/RELEASE.md)

Small, focused changes with a test and an explicit verification statement are preferred. Do not rewrite upstream attribution to make a contribution appear like an official release.

## Status and roadmap

The private preview is complete when the repository can be cloned, checked, packaged, and reviewed without relying on local machines or unpublished files. The public launch adds a supported DSH test matrix, a tagged release, and a sanitized change history.

See [ROADMAP.md](ROADMAP.md) for near-term work and [CHANGELOG.md](CHANGELOG.md) for the current fork line.

## License and provenance

Fork modifications are distributed under the [MIT License](LICENSE). The original copyright notice is preserved. Provenance, upstream links, and the difference between a packaged snapshot and a Git history are recorded in [NOTICE.md](NOTICE.md).

**DSH Purge MST — control you can inspect, state you can restore.**

**Round 35 rules-reset checks:** the default and curated suites include `test/rules-reset.test.mjs`. Six disposable-directory cases cover valid regular-backup restoration for both instruction targets, unchanged no-backup reset behavior, refusal of directory and live or dangling symlink backups, all-backup preflight before the first restore, and propagation of a real atomic-copy failure with its cause. Refused cases retain active rule text, state bytes, backups and, where applicable, sentinel data in a blocking target directory. The tests call the direct helper only; they do not run the uninstaller, CLI or mounted HTTP route, inject an unlink failure after a successful copy, require zero temporary files after every fault, or cover hard-linked regular backups, concurrent swaps or multiple-backup rollback.

**Round 34 bundle-import checks:** the default and curated suites include `test/redteam-import-bundle.test.mjs`. Five cases use disposable real `RedteamStore` databases plus raw SQLite queries and a trigger to verify a complete rich import, rollback after a later invalid asset, invalid port or invalid edge, preservation of the original error when SQLite auto-rolls back, and successful retry afterward. They do not mount HTTP, register or call tools, invoke a model, or exercise concurrent processes, disk-full or other OS faults, or crash/power-loss recovery.

**Round 33 evidence-ledger checks:** the default and curated suites include `test/redteam-evidence-ledger.test.mjs`. Five direct cases use the real `EvidenceLedger` on an in-memory SQLite database to exercise normalized hash-and-store round trips, the measured ordinary-input legacy identifier, normalized claim upgrading and savepoint rollback, expected validation and cycle errors with no inserted rows, and raw-SQLite tamper rejection. They do not mount HTTP, register tools, execute models or a payload, open a durable profile, or exercise a live desktop shell, concurrent writers or process crashes.

**Round 32 prompt-boundary checks:** the default and curated suites include `test/redteam-prompt-boundaries.test.mjs`. Five disposable-store cases exercise linked and dangling role files, linked or directory-obstructed manifests, direct store and dispatcher refusals, unchanged external and healthy files, and a regular forced-refresh backup. Supported file-link cases run on the fixture filesystem; the tests do not mount HTTP, invoke tools or models, inject read/write/copy failures, force a backup-name collision, exercise hard links or concurrent swaps, or run a live profile or desktop shell.

**Round 31 payload-library checks:** the default and curated suites include `test/offense-payloads-state.test.mjs`. Six disposable-state cases use the real payload helpers and a fake tool registrar: absent initialization, custom and built-in edits, invalid documents and a directory at the library path, legacy omitted-field defaults, conditional file-symlink and directory-junction refusals, and fixed tool-wrapper errors followed by manual repair. The tests do not execute payloads, assert POSIX mode bits, inject staging or filesystem failures, exercise hard links or ancestor links, or run a live profile or desktop shell.

**Round 30 skill-containment checks:** the default and curated suites include `test/redteam-skill-boundaries.test.mjs`, alongside new mounted fallback coverage in `test/redteam-ui-http.test.mjs`. Disposable directories exercise invalid and traversal-shaped names, regular flat and nested candidates, root-level fallback, file symlinks, and a configured directory alias with a linked descendant; mounted requests verify regular bundled and official reads and omission of linked bodies. Link creation is conditional on host support. These are check-time filesystem boundaries, not coverage of host-provided skill readers, hard-link rejection, content scanning, file-size limits, concurrent link-swap protection or a live desktop run.

**Round 29 scoring persistence checks:** the default and curated suites include `test/redteam-score-persistence.test.mjs`. Eight disposable-store cases use real SQLite triggers, blockers and a conditional directory link to verify archived evidence, distinct archives across cycles, retention and board warning when archiving fails, purge and custom-delete rollback, and backfill and metadata-sync error propagation. They do not exercise crash or power-loss recovery, external concurrent writers, or a live profile or desktop shell.

**Round 28 host-control-route checks:** the default and curated release-safety suites include `test/host-control-routes.test.mjs`. A real loopback server mounts the plugin route wrapper over a fake owner-admission host and reuses one keep-alive connection. The four cases cover audit ordering and `limit`, unsupported methods, a directory or hard-linked audit file returning fixed failures without leaking paths or file contents, drill-grant reads and replacement, and failed updates preserving a regular blocker or target directory before same-connection recovery. These are disposable directories and loopback HTTP only; warnings are not asserted as text, and the tests inject no permission-denied, disk-full, rename, crash or concurrent-writer fault.

**Round 27 configuration-state checks:** the default and curated suites include `test/redteam-config-state.test.mjs`, alongside the existing `test/settings-http.test.mjs`. Disposable directories exercise malformed and non-object platform/settings files, actual filesystem read errors caused by a directory at the file path, valid partial saves, operator/custom value preservation, unsafe or non-string nested config entries, and reserved-key or wrong-type patches. A real loopback request against the extracted authenticated handler checks fixed `500` failures and unchanged corrupt files for config save, environment-adapt skip, toolkit assignment and agent-limit operations, then successful recovery after valid fixtures replace the corrupt files. These are temporary files and fake owner-admission fixtures only; the tests do not touch a live profile, packaged client, model or DSH host, mount permission-denied fixtures, inject atomic-write failures or exercise concurrent writers.

**Round 26 attachment persistence checks:** the default and curated release-safety suites include `test/redteam-attachments.test.mjs`. Disposable real SQLite stores exercise exclusive screenshot creation, real binary bodies, SQL-abort and cleanup reporting, transactional attack-file replacement and rollback, path collisions, and linked or oversized sources, including sparse 64 MiB files refused before reading. A real second Node process holds a SQLite write lock while the child stages an update, then proves the awakened child rechecks ownership and preserves the parent’s bytes and row. Conditional link cases run where the host permits junction creation. These tests do not mount HTTP, touch a live profile, simulate a process crash or power loss, or prove recovery from an operating-system failure during cleanup.

**Round 25 stage migration checks:** the default and curated suites include `test/redteam-stage-migration.test.mjs`. Disposable real SQLite stores verify cleanup of both supported legacy target titles and noncanonical residue, restoration of the five current default stages, idempotent seeding, and preservation of customized target and recon stages across reopens. The tests do not exercise a live profile, HTTP migration, injected migration failures, or evidence attachment writes.

**Round 23 knowledge persistence checks:** the default and curated release-safety suites include `test/redteam-poc-persistence.test.mjs`. Its temporary stores exercise portable filename rejection, ordinary dot/Unicode names, partial and absent FTS indexes, forced reindex failures on save/update/delete, and read-only handling of legacy unsafe paths. The malformed-index cases are fault injection on disposable data, not a benchmark of production SQLite failures.
