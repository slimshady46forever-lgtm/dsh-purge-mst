# Development guide

## What kind of repository this is

This is a **runtime package plus repository-quality tooling**, not the complete upstream monorepo. `lib/`, `bin/`, `client.js`, and the bundled assets are the inherited product surface. The root documentation, `scripts/check-syntax.mjs`, `scripts/validate-fork.mjs`, `scripts/pack-local.mjs`, `test/`, `.github/`, and the curated docs are fork-maintainer additions.

Two rules follow from that shape:

1. Do not assume an inherited script is a supported development entrypoint just because it is present.
2. Do not run host-mutating code merely to check that a documentation change is valid.

## Requirements

- Node.js 18 or newer; Node.js 22 is the CI baseline.
- npm capable of installing a lockfile.
- Git.
- A disposable DeepSeek Harness profile only for explicit live-host work.

## First setup

```bash
git clone https://github.com/slimshady46forever-lgtm/dsh-purge-mst.git
cd dsh-purge-mst
npm ci --ignore-scripts
npm run check
```

The repository uses only a small development dependency set. `--ignore-scripts` prevents package lifecycle scripts during dependency installation; the plugin itself is not being installed by these commands.

To inspect what a package would contain without publishing:

```bash
npm run pack:local
```

The tarball is written under `dist/`, which is ignored. It is unsigned and intended only for reviewed local testing. Delete it when finished.

## Command reference

| Command | What it does | What it does not do |
|---|---|---|
| `npm run validate` | Checks manifest identity, export targets, required docs, relative links, and JavaScript syntax | Does not prove a host is compatible |
| `npm run check:syntax` | Parses maintained `.js`, `.mjs`, and `.cjs` files with `node --check` | Does not execute or import runtime modules |
| `npm test` | Runs repository, local-patch, and release-safety tests | Does not patch or restart DSH |
| `npm run check` | Runs validation followed by tests | No network publish or host mutation |
| `npm run pack:local` | Creates an ignored tarball and prints its SHA-256 | No publish, install, or signature |
| `npm run embed-prompt` | Inherited prompt embedding utility; writes generated runtime prompt content when intentionally invoked | Not part of read-only validation |
| `npm run diagnose` | Inherited diagnostic CLI; may inspect a local host profile | Not run by CI or the default checks |

Other files in `scripts/` and `bin/` belong to the inherited runtime/installer line. They may expect an upstream monorepo, a particular host version, or a real profile. Review the source and use a disposable fixture before invoking them.

## Making a change

### Documentation

Edit the curated root guide or the relevant file in `docs/`. Leave `docs/reference/` untouched unless you are recording a new provenance artifact; it is historical evidence. Run:

```bash
npm run validate
```

Review Mermaid blocks, tables, and badge rendering in GitHub preview. Link validation covers local relative paths, not external URLs.

### Repository tooling

Keep scripts dependency-light and offline by default. A validation script must not download tools, call GitHub, install into DSH, or publish. Tests that need temporary files should use the operating-system temp directory and clean up afterward.

### Runtime behavior

Runtime changes have a higher bar:

- locate the smallest affected function and state why the inherited behavior is insufficient;
- identify filesystem, profile, archive, or network boundaries touched;
- add a focused behavior test or a clearly marked source pin where extraction is unsafe;
- document rollback and host-range impact;
- record whether a live test was actually performed. Do not turn a planned test into a verified claim.

The current JSON/YAML files should keep final newlines and predictable indentation. Do not reformat inherited runtime files wholesale; it obscures which lines this fork owns.

## Testing approach

The default suite uses Node's built-in test runner. Repository and release tests read files and parse the workflow with the pinned `yaml` dependency. Local-patch tests extract small helper functions into a `node:vm` context with explicit mocks:

- `sessionOwner`: package ownership and `0.3.x` version routing;
- `matchesUnpackedSource`: sidecar existence, type, size, and digest equality;
- `healVersionDrift`, `hostReadyForVersionDriftHeal`, and `hostCleanEnoughToKeep`: stamp mutation only after the desktop surface is not sealed and the complete patch report has no pending or unmatched rows. The drift tests also pin non-placeholder revision priority and a non-empty refreshed placeholder when the old stamp and installed revision carry no usable SHA.

Only those helpers are evaluated, not the surrounding modules. Real temporary-directory tests separately exercise the actual stamp writers and fault injection without patching a host. Another test holds the real cooperative reapply guard in a second Node process and verifies busy/release behavior. A further suite mounts the real plugin request wrapper over a fake host to check the three host-write routes' process contention, fixed busy/unavailable replies, and error sanitization. It also drives the shared JSON reader through mounted routes and the outer community handler with malformed, oversized, and valid non-object bodies over real HTTP sockets. The oversized apply case uses a keep-alive client and confirms the same connection and the next guarded request remain usable when the drain finishes within budget. Separate real loopback tests deliberately leave a flooded or stalled oversized request unfinished; for `/apply`, Unlocked Mode, and Boost they require `413`, server `Connection: close`, observed socket teardown, and a later usable operation after the shared guard is released. A raw-socket regression writes a complete four-MiB upload and a valid second request together; it verifies that the pipelined save never changes state, and the test was confirmed to fail with the route-entry gate removed. Unit cases check that an abandoned drain marks its socket before the reply is staged, while an in-budget drain does not; handler-level entry checks use one marked socket for the outer community, rules, and skills/skill routes and an unmarked control to show admission is otherwise reached. A real loopback fallback test deliberately discards the reader's `too_large` outcome and calls the ordinary JSON writer on that marked socket: the partial-upload client receives `500` with `Connection: close`, and its next request through the same keep-alive agent completes on a different server socket. `test/http-body.test.mjs` also covers finite draining without coercion, budget boundaries, timeout with a late iterator rejection, fractional limits below one, bounded response linger, accepted/rejected close headers, persistent late-error handling on fake responders, and a `--expose-gc` child that checks WeakRefs while the reader is still awaiting its stalled drain rather than after it returns. The uninstall/restart response projections are checked as pure functions, and `http-response` plus the host-write suite use fake responders to check single-write JSON delivery, suppressed writes after commit or disconnect, and uninstall scheduling failures after the result is committed. The Unlocked Mode and Boost suites inject stream errors and throwing post-overflow objects to pin their reader precedence. `test/http-request-order.test.mjs` exercises the per-socket wrapper directly with EventEmitter response/socket fixtures: ownership handoff, disconnect and closing marks while queued, immediate result and rejection propagation, release on response settlement even when earlier work continues, nested bypass, independent and bypassed sockets, and connection destruction after sixteen waiters. `test/redteam-ui-http.test.mjs` mounts the real default red-team handler and plugin wrappers with a fake host: it checks exact and rejected authorities, owner admission, media types, fixed input and unexpected-error replies, normal workbench/business results, marked-socket gating over loopback, accepted terminal `413`, and red-team-to-red-team pipelined `413` gating. The host-write suite's real raw-socket fixtures mount both red-team and main plugin wrappers and cover cross-route same-socket ordering: they include a deliberately held earlier red-team `200` followed by a later red-team `413`, and a slow unwrapped host-owned response followed by a plugin upload that must not reach admission during the host reply. That host-first admission assertion was observed failing on a temporary ordering bypass; both responses still arrived on local stock Node v26.13.1, so local reply-loss under bypass is not claimed. The original plugin-to-plugin raw piping lost the first reply before any ordering helper existed; a fast-`413` regression confirms the skipped successor. The cumulative body-receive deadline is covered by injected stalled/trickled iterators, monotonic timer normalization and tightening, late rejection handling, cleanup, and a `--expose-gc` child that checks retained input becomes collectible after timeout. Real mounted main-plugin and default red-team cases plus dedicated Unlocked Mode and Boost loopback tests require a fixed terminal `408 request_timeout` for an incomplete body, no applicable state change, and a later successful fresh request; the adapter fixtures use complete otherwise-valid edits so the unchanged state is meaningful. These timeout fixtures use short programmatic seams where noted, while main and default red-team use their installed default. Mounted cases do not represent a native desktop shell, real proxy, host-handler ordering, all Node implementations, or a live workbench mutation. Those tests do not exercise a live host repair, restart, or uninstall, nor do they measure throughput under a hostile client or every proxy implementation. The red-team failure tests use temporary stores, mounted HTTP against a damaged temporary knowledge database, stub-fetch probe results, and temporary files with the real production knowledge schema for POC paths. They cover reviewed validation compatibility, hidden native markers in thrown and returned fields, fixed configuration/list/statistics errors, score-hint fallback, the fixed attack-file read marker, external POC reads, supported symlinks, traversal updates and sibling-prefix deletion. They do not test arbitrary non-regular targets, JSON-schema validation on POC save, concurrent filesystem races, a live workbench mutation, or every inherited return path. The dispatcher `onFailure` callback gets the original Error for trusted local diagnostics; only the HTTP adapter emits a code-shaped warning. `test/redteam-knowledge.test.mjs` uses temporary SQLite stores and the mounted API for the fresh POC lifecycle, empty-file initialization, compatible legacy migration, incompatible-schema refusal, statistics grouping, and a fresh child with FTS5 disabled. More detail and gaps are in [TESTING.md](TESTING.md). Round 19 adds real mounted fallback-skill checks for path-like names, outside and internal file links, catalog omission and unchanged valid bundled reads, plus a temporary-home direct-import test using a directory alias into `$DSH_HOME/skills` (conditional on link support) and a successful separate external import. These are filesystem check-time cases, not a race harness, host-owned skill-reader test or live host mutation. The newly registered `test/skills-import-guard.test.mjs` is part of the default suite and the curated release-safety list includes `lib/skills.js`. Round 20 extends that suite with direct `importFileTree()` cases: valid nested, Unicode, interior-double-dot and dotfile names plus an empty asset and a non-empty base64 binary asset round-trip; traversal, rooted and drive paths, ADS colons, controls, wildcard/Windows-illegal characters, reserved devices, trailing dots or spaces and empty/current-dot names fail before staging with plain fixed `Invalid folder path`; canonical duplicate and file/directory-conflict orders fail with that message while a pre-installed sentinel skill remains unchanged; and, on a case-insensitive filesystem, exclusive-staging alias collisions keep the installed sentinel unchanged. The real host-write suite also mounts `/dsh-purge/skills` over loopback: a tree with a valid first entry and a wildcard-invalid later entry returns fixed HTTP `500 skills_request_failed` without raw path or message, a status request confirms the first entry was not installed, and a subsequent portable tree imports with HTTP `200`. These are temporary-home and loopback route tests, not a concurrent rename harness, a case-sensitive-host exercise or a live host-profile change.

For the Round 22 version-panel boundary, `test/redteam-update-http.test.mjs` mounts the real authenticated handler on loopback and supplies only the explicit `updateDeps` test seam. Its registry and GitHub functions are local stubs, and `updateApply` cases use throwing traps to prove those dependencies are never invoked. No real package manager, installer, network lookup, or process restart is exercised by this suite.

For the Round 23 knowledge-persistence boundary, `test/redteam-poc-persistence.test.mjs` opens real `RedteamStore` instances only on disposable temporary roots and closes every SQLite handle before cleanup. It covers filename rejection before directory/body creation, accepted ordinary dot/Unicode/device-like names such as `CONSOLE.txt`, stale and absent optional indexes, forced errors from a deliberately malformed existing index during save/update/delete, restoration of old bytes and metadata, and metadata-only handling of a legacy unsafe stored path. The malformed-index cases replace only a temporary test database's optional table; no real knowledge base, network service, process manager, or package-manager updater is touched. The suite is included in both the default runner and the curated release-safety source list.

For the Round 24 role prompt-state boundary, `test/redteam-prompt-state.test.mjs` creates real `RedteamStore` profiles only under disposable temporary roots, closes them through test cleanup, and invokes exported store methods and `dispatch()` directly. It snapshots the prompt directory to prove rejected save/reset inputs change no files, checks valid edits and default restoration for all six built-in roles, retains omitted/null reset and null/undefined content compatibility, and corrupts only the temporary `.defaults.json` to exercise canonical read/write recovery, including prototype/constructor keys without prototype pollution. A customized prompt with an invalid manifest fingerprint remains byte-for-byte intact and classified as user-authored after refresh. It is included in the default runner and curated release-safety list. It mounts no HTTP socket, drives no desktop client, injects no manifest-write failure and runs no concurrent writers.

For the Round 25 stage-migration boundary, `test/redteam-stage-migration.test.mjs` uses real `RedteamStore` and SQLite files only under disposable temporary roots. Legacy rows for the original Chinese target title and inherited English localized title, retired codes, and an unknown residue code are injected into a closed temporary store; reopening verifies the five exact default codes and idempotent seeding. A separate store customizes the target name/goal and recon name, then reopens twice with injected unknown residue and verifies those custom fields survive. Test cleanup closes SQLite handles before removing temporary directories. The suite is registered in both the default runner and curated release-safety source list. It mounts no HTTP or desktop client, touches no live profile, and injects no migration failure, crash, or concurrent writer.

For the Round 26 attachment-persistence boundary, `test/redteam-attachments.test.mjs` opens real `RedteamStore` profiles only beneath disposable temporary roots and closes every SQLite handle before cleanup. Its eight cases exercise brand-new screenshot files with actual PNG/JPEG-like binary bodies and metadata, duplicate supplied names and case aliases, an orphan, rejected inserts through real SQLite `BEFORE INSERT` triggers, a rejected `DELETE` through a `BEFORE DELETE` trigger, post-commit shared/missing/failing cleanup, attack-file UPSERT and rollback through real `BEFORE INSERT`/`BEFORE UPDATE` triggers, and slug collisions across raw targets. A real child Node process imports the same store module and waits on its own SQLite connection while the parent holds `BEGIN IMMEDIATE` over an existing destination; the child stages its hidden attack file before blocking, then awakes after the parent commits a colliding row, rechecks ownership in its serialized mutation and rejects without changing the parent bytes or row. The suite also checks `8 MiB` plus one byte for text, base64 and source paths, uses sparse 64 MiB files to cross the path-size guard without allocating that buffer, verifies hard-linked destinations are replaced without mutating the outside link and refuses linked source paths; junction cases return early only if the host refuses their creation. It is registered in both the default runner and curated release-safety list. No HTTP socket, desktop client, live profile, real external fault injection, forced process kill or crash/power-loss recovery is exercised.

For the Round 27 configuration-state boundary, `test/redteam-config-state.test.mjs` writes only inside disposable temporary directories and mounts a real Node HTTP server using the extracted `createRedteamApiHandler()` with a controlled owner-admission fixture. Its seven top-level cases check invalid JSON, truncated JSON, `null`, arrays, strings and numbers in both files; real filesystem read errors from a directory placed at the configuration or settings path; and direct plus dispatcher writers. Valid fixtures verify that partial platform edits preserve unrelated fields, custom tool paths, environment spacing and adapt flags, while toolkit assignment and numeric settings normalization still work. Wrong-shape and reserved-key patches must return fixed branded direct errors and leave bytes unchanged without polluting `Object.prototype`. A legacy-shaped valid config with unsafe or non-string nested `tools`/`env` entries is read without those entries and rewritten without them, while supported strings survive. Over loopback, the fixed authenticated handler returns an identical generic `500` body with `cache-control: no-store` and no fixture paths or embedded secrets for four corrupt-file operations; repairing the fixtures then yields successful config and agent-limit saves. The suite closes its server and removes temporary trees through test cleanup and is registered in both the default runner and curated release-safety list. It does not touch a live profile or desktop client, emulate a permission denial, inject an atomic-write or disk-full failure, or exercise concurrent writers or crash recovery.

For the Round 28 host-control-route boundary, `test/host-control-routes.test.mjs` sets a disposable `DSH_HOME` and mounts the real plugin route wrapper with `installWebServer()` over a fake owner-admission host on a real loopback HTTP server. One keep-alive client with `maxSockets: 1` checks normal audit writes, ordering and `limit`, unsupported methods, a directory or hard-linked `audit.jsonl`, drill-grant reads and valid replacement, and a blocker file or target directory that makes a grant update fail. Failure cases pin the fixed status, code and message, absence of raw paths or file contents in the reply, unchanged blocking content and same-socket recovery after the blocking directory is removed. These are temporary files and fake admission fixtures, not a live profile, packaged desktop UI, permission-denied or disk-full injection, forced rename failure, concurrent-writer test or crash-recovery proof. The suite is registered in both the default runner and curated release-safety source list.

For the Round 29 scoring-persistence boundary, `test/redteam-score-persistence.test.mjs` uses disposable `RedteamStore` roots, real SQLite triggers and a real file or directory where a path is expected. Its eight cases cover exclusive timestamp/random archive names, archived point and hit content with Unicode evidence, idempotent reads and preserved custom points, four successive archive files across purge/seed cycles, archive obstruction with readable legacy-row warning and successful retry, refusal of an external directory junction, delete-trigger rollback with an extra retained archive and retry, a backfill-trigger error, a separate metadata-sync trigger error, and custom-point delete rollback/success/count/builtin guards. It is registered in both the default runner and curated release-safety list. No live host or desktop client is started, and the suite does not inject process crashes, power loss, disk-full faults, external concurrent writers or a failure while deleting hit rows separately from point rows.

For the Round 30 filesystem skill-containment boundary, `test/redteam-skill-boundaries.test.mjs` imports the direct availability helpers over disposable roots. Four top-level cases check forbidden, path-like and non-string names without reading a sibling marker; regular flat, nested and root-level lookup precedence; bundled and official summary filtering when file symlinks are supported while regular entries survive; and a configured directory alias that serves regular lexical paths but refuses a linked descendant. The mounted fallback case in `test/redteam-ui-http.test.mjs` creates a temporary home with regular and linked official entries, then sends authenticated `skillCatalog` and `skillRead` requests through the real default handler. Both suites are registered in the default runner and curated release-safety source list. Link cases emit a diagnostic or return early only when the host refuses that link type, so their exclusion assertions are conditional on support. These are disposable filesystem and loopback fixtures: no host-provided skill service, packaged desktop client, live profile, hard-link rejection, content-size cap, content review, concurrent link swap or forced OS read fault is exercised.

For the Round 31 payload-library persistence boundary, `test/offense-payloads-state.test.mjs` sets `DSH_HOME` to disposable directories, restores it and removes each tree in cleanup, and calls the actual payload helpers and registered offense-tool wrapper. Its six top-level cases (23 tests including subtests) exercise absent initialization, valid custom/built-in edits and hiding, sixteen invalid documents plus a directory at the library path with unchanged bytes and sibling files, legacy omitted-field defaults and reload, and conditional file-symlink and directory-junction attacks. The wrapper uses a fake tool registrar, not a model or executed payload; a corrupt fixture yields fixed JSON error fields for all four payload tools, then a manually repaired library permits a successful save/list. The suite is registered in both the default runner and curated release-safety list. It does not inject a staging/rename/fsync/close failure, assert POSIX mode enforcement, exercise hard links, ancestor links or oversized files, validate every nested payload field, or run a concurrent writer, live profile, desktop client or model.

For the Round 32 role-prompt boundary, `test/redteam-prompt-boundaries.test.mjs` opens real `RedteamStore` profiles only under disposable temporary roots, closes them through cleanup and calls direct store methods plus `dispatch()`. Its five top-level cases place a supported file link at a role file, a dangling role link, a damaged manifest link or a directory at a role or manifest path in the local temporary fixture. Depending on the case, they exercise listing, reading, refresh with force, single or full reset, save, manifest write or dispatcher calls after establishing a customized sibling prompt. Refused calls must be branded public errors with the fixed storage text; the first case also checks that no external marker or path appears in the message or stack. External files, original link targets, healthy prompt bytes and absence of new backups or dangling targets are checked after the calls. Directories do not prevent a healthy sibling from continuing to work after a separate refused reset-all attempt. A separate regular-profile case saves a custom prompt, forces one refresh and checks that exactly one recovery backup contains the previous custom bytes; a second forced refresh leaves the backup count unchanged when content already matches. The suite is registered in both the default runner and curated release-safety list. It does not mount HTTP, invoke model tools, execute a model, inject filesystem read/write/copy failures, deterministically force a backup-name collision, exercise hard links or ancestor links, assert POSIX mode bits, or test live profiles, desktop clients, concurrent swaps/writers or crash recovery.

For the Round 33 evidence-ledger integrity boundary, `test/redteam-evidence-ledger.test.mjs` constructs the real `EvidenceLedger` around a fresh Node `DatabaseSync(':memory:')` and closes it in test cleanup. Its five top-level cases feed special JSON values through parameters/result/limitations, compare a measured ordinary-input identifier from the previous implementation, exercise normalized claim upgrading and SQLite savepoint rollback, assert expected rejection and no-row outcomes for malformed metadata including a sparse supporting-ID array and the returned error text for a thrown getter, and tamper a stored result with raw SQL. It is registered in both the default runner and curated release-safety list. These are direct ledger checks only: no HTTP handler, registered tool wrapper, model, durable profile directory, desktop host, concurrent writer or injected process crash/OS fault is exercised.

For the Round 34 bundle-import boundary, `test/redteam-import-bundle.test.mjs` opens real `RedteamStore` databases only under disposable temporary roots, opens a second `DatabaseSync` handle to query rows and install a trigger, and closes all handles before removing the tree. Its five top-level cases exercise a populated scan with segment, asset, names, port, service, fingerprint, observations, explicit and automatic edges, counts and stats; a second asset missing `ip`; an unconvertible port value; an invalid explicit edge; and a persistent `BEFORE INSERT` trigger that uses `RAISE(ROLLBACK, ...)`. Failure cases assert that the nine relational tables it counts (`scan_run`, `segment`, `asset`, `asset_name`, `port`, `service`, `fingerprint`, `observation`, `edge`) are empty and that the original error survives. The invalid-edge case also retries through `dispatch()`, and the invalid-port and trigger cases retry directly on the same store. It is registered in both the default runner and curated release-safety list. No mounted HTTP route or registered tool wrapper is invoked; there is no test for `asset_fts`, nested caller transactions, concurrent processes, disk-full or crash/power-loss recovery.

## Live-host testing

A live test requires a separate, deliberate runbook:

1. Use a disposable operating-system account or isolated VM.
2. Record the DSH build, Node.js version, operating system, and package revision.
3. Back up the profile and confirm the backup can be restored.
4. Enable one surface at a time and capture results before proceeding.
5. Restore the clean state and verify that rollback works.

Do not point a development checkout at an existing production profile. The preview repository has no automated host-mutating test suite.

## Dependency updates

`package-lock.json` is committed. Routine updates should change one dependency line, regenerate the lockfile without lifecycle scripts, and run the complete check suite. The runtime has a single direct dependency (`yaml`); the inherited development dependency and Qt/Electron-style integration packages are not installed by the checks unless declared in the manifest.

```bash
npm install --package-lock-only --ignore-scripts
npm ci --ignore-scripts
npm run check
```

Dependabot proposes grouped updates. Review changelogs and the lockfile diff before merging.

## Repository hygiene

Never commit:

- `node_modules/`, `dist/`, or tarballs;
- a real `.env`, key, token, certificate, or host backup;
- SQLite databases, Drill ledgers, logs, or personal prompt profiles;
- local editor state or machine-specific absolute paths in maintained docs.

`.gitignore` is a guard, not permission to stage files blindly. Before committing, inspect `git status --short` and `git diff --cached --stat`. Keep the repository private until every item in [RELEASE.md](RELEASE.md) is satisfied.
