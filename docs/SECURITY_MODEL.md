# Security model

## Purpose

This document describes why DSH Purge and Drill should be treated as privileged local tooling. It is a practical operating model, not a formal certification or a claim that every inherited feature has been independently audited.

## Assets

1. **Host integrity.** The installed DeepSeek Harness runtime and its user profile.
2. **Operator data.** Prompts, rules, presets, session configuration, Drill records, and saved reports.
3. **Local credentials.** Tokens or keys available to the same operating-system account, even when the plugin does not use them directly.
4. **Availability.** A failed patch, extraction, restart, or rollback can leave the host unusable until restored.
5. **Provenance.** Users need to know which upstream or fork code they actually ran.

## Trust boundaries

| Boundary | What crosses it | Required posture |
|---|---|---|
| Browser UI to local host bridge | Operator clicks, profile settings, status reads, and task actions | Bind to loopback by default. Do not expose an unauthenticated bridge to a LAN or public interface. Treat browser extensions and other local users as part of the threat model. |
| Plugin to host installation | Patch decisions, staged files, backups, and restart requests | Run as the profile owner. Verify before replacing a live path. Keep a recovery copy. Test new host versions in a disposable profile first. |
| Archive or update to filesystem | ASAR entries, native sidecars, package code, or update payloads | Validate sizes, digests, entry types, and paths before promotion. A stale-header fallback must require an independent trusted comparison. |
| Model or prompt content to local tooling | Instructions, preset text, skill material, and tool inputs | Treat imported prompts and presets as untrusted data. Review what a profile enables. Model output is not an operating-system privilege boundary. |
| Drill workbench to network targets | Requests, sessions, and collected evidence | Use only on networks and assets you are authorized to test. Scope presets and destination controls before launch. Evidence can contain sensitive target data. |
| Repository to public release | Source, tests, docs, lockfile, and package artifacts | Keep secrets and runtime state out of Git. Use CI, review the staged diff, and tag an audited commit. |

## Privileges and isolation

The plugin runs inside the operator's DSH process or alongside it with that user's filesystem privileges. It is **not** a sandbox. The inherited Drill workbench can generate operational plans and interact with third-party tooling; it does not create authorization to access any host, account, or network.

Installing into a test profile is a convenience, not a security boundary. For stronger separation, use a dedicated operating-system account, container, or virtual machine with only the minimum directories and network reachability required for the test.

## Controls present in the fork line

- Patch work is staged before a live directory is replaced.
- Staged archives are checked against their complete manifest, directory types, links, regressions, and digests.
- Signed entries use their signed-file digests rather than trusting the local archive header.
- The unpacked-native fallback compares a staged file byte-for-byte with the official sidecar of the same package.
- Applied-version drift is reconciled only when the host still shows the managed patches as applied.
- Runtime databases, logs, archives, environment files, and keys are excluded from version control.
- CI uses a lockfile, installs with lifecycle scripts disabled, requests read-only repository permission, and uploads only short-lived unsigned inspection packages.
- Plugin HTTP routes, including the default-mounted red-team API, reject connections already marked as closing before authentication or work. Plugin-owned handlers on one HTTP/1.1 socket also wait in response order: a queued handler begins after the preceding queued response settles and its own response acquires the socket, including while an earlier slow host-owned reply still owns that connection. It does not continue after a terminal connection-close reply has taken ownership. Each socket retains at most `16` waiting requests; a further request destroys that connection without running, which can drop the active response too but does not affect other sockets. This bounded per-socket ordering itself does not establish an overall deadline, cancel running work, or reorder host-owned handlers or HTTP/2 streams. The shared JSON reader separately applies a cumulative body-receive deadline to its own reads. Owner authentication is still required; it is not replaced by same-origin or loopback checks.
- The shared browser authority fence rejects untrusted Host names, opaque or non-HTTP(S) Origin values, cross-site fetch metadata, and mismatched Origin authorities. A loopback Host no longer exempts a caller from Origin checks or permits an HTTP/HTTPS scheme mismatch with the actual socket. Explicit trusted proxy hostnames retain HTTP(S) compatibility.
- Shared JSON readers in the main plugin, default red-team API, Unlocked Mode, and Boost enforce a cumulative default `10,000 ms` body-receive deadline from collection start, not reset by progress. Expiry before a complete within-limit body releases retained input, marks the connection closing, and returns fixed `408 request_timeout` with `Connection: close` before parsing or state changes. An overflow recorded early may tighten the remaining time to the smaller drain budget but never extends the original deadline; recorded overflow keeps `413` precedence on later expiry.
- The red-team API requires `application/json`, caps collected input at `8 MiB`, uses bounded post-overflow draining and that cumulative deadline, and returns fixed HTTP shapes for unreadable/malformed/timed-out input and unexpected failures. The authenticated operation dispatcher uses explicit `RedteamPublicError` class identity for deliberate public validation failures so their reviewed messages and HTTP `200` shapes survive. Unexpected thrown failures return fixed `redteam_operation_failed` text; the dispatcher's optional local `onFailure` callback may receive the original error for diagnostics, while the HTTP adapter emits only a code-shaped warning. Returned failure fields are mapped separately: unavailable configuration/statistics, per-session probe notes, chain-score fallback hints and attack-file read content no longer serialize native messages. POC prototype reads, imports, updates and cleanup use path-containment and existing-symlink checks without deleting an external sibling-prefix target; the save/update path is not a schema validator, may initialize the store first, and is not atomic against filesystem races. This is not blanket redaction: controlled validation text, stored reports/evidence, caller-supplied identifiers and trusted local error logs may still contain detail. A reviewed throw explicitly wrapped as public is a trust decision. POC knowledge migration is additive for verified-compatible tables: a preflight checks an existing SQLite POC table before any DDL, index or full-text statement, the fixed initial schema creates the declared table and indexes, and compatible legacy tables gain only missing late-added columns. A table missing required base columns fails closed without schema changes. Neither an incompatible table nor an unreadable database is dropped or rewritten to force success. These are schema-compatibility checks, not integrity authentication or a substitute for protecting and backing up the data directory.
- In the workbench's filesystem fallback for bundled skills, path-like names and existing symbolic links or junctions are refused before `skillRead` opens a file, and the fallback catalog omits linked Markdown entries. Invalid, linked and missing names retain the ordinary controlled missing-skill reply. This is not a policy for a host-provided skill reader or non-Markdown resources. For direct profile imports, real-path overlap detection now resolves directory aliases using the filesystem module and rejects a symlink or junction into `$DSH_HOME/skills` before the guarded delete-then-copy sequence. These are check-time filesystem boundaries, not atomic sandboxing against concurrent races.
- Folder-tree imports through the mounted main-plugin `/dsh-purge/skills` and `/dsh-purge/skill` branches validate every supplied path and decode the whole bounded tree before creating a staging directory. The shared archive-name rules plus rejection of `< > " | ? *` accept ordinary interior dots and refuse traversal, absolute/drive syntax, colons, controls, trailing dots or spaces, reserved device names and empty paths. Direct `importFileTree()` callers receive plain `Error("Invalid folder path")`. Canonical duplicate names and file/parent conflicts are refused before staging; exclusive writes beneath the temporary tree map supported filesystem name collisions, including case-only aliases on case-insensitive filesystems, to the same message. Over HTTP, plain validation failures and native I/O failures map through `sendRouteFailure()` to fixed `500 skills_request_failed` and a code-shaped warning rather than direct error text or a path. This is a name/path and staging contract for this branch, not content scanning, sandboxing, `importFromPath()` coverage, or protection against an external concurrent filesystem race.

These controls reduce specific failure modes. They do not make automatic updates, imported presets, or generated code safe to run without review.

## Operator responsibilities

1. **Snapshots before mutation.** Back up the profile and record the host version before applying a patch.
2. **Least data.** Do not use a personal daily profile for experiments that may restart or replace host files.
3. **Network discipline.** Keep optional HTTP surfaces on loopback. Use an authenticated tunnel or gateway if remote access is truly required.
4. **Content review.** Inspect presets, skills, imported configuration, and scripts before enabling them.
5. **Evidence hygiene.** Redact credentials before sharing Drill records or logs. Encryption of stored evidence is not assumed.
6. **Rollback rehearsal.** Know how to restore the backup and confirm it works before a production-like change.

## What is not guaranteed

- Every inherited source-file scan or shell operation is not claimed to be path-confined beyond its documented checks.
- All UI states are not claimed to be protected against a hostile co-resident browser extension.
- The fork does not claim formal verification of Electron update formats, Windows job objects, or third-party tooling.
- Repository tests are static/source-level checks unless a test explicitly launches a disposable host fixture.
- Request-boundary tests use mounted handlers with a fake host and loopback sockets. They do not establish behavior of every reverse proxy, native desktop shell origin, host-owned route, HTTP/2 deployment, or hostile co-resident browser extension. The body-receive deadline is cumulative but local to the shared readers: it does not cover time before handler invocation, queue wait, already-running handlers, raw or host-owned routes, native desktop transports, or arbitrary proxies, and it cancels no iterator or running work. Dropping retained chunks prevents parsing or retaining a partial payload; Node or a custom stream may still buffer data in flight. Its per-socket order bound is a waiter cap with deliberate connection destruction on overflow, not an overall request deadline or complete native pipelining guarantee. The workbench failure boundary relies on explicit public branding at each reviewed throw site, a closed set of returned diagnostic projections, and filesystem permissions; it is not a sandbox or a formal guarantee that third-party operations or inherited report content contain no sensitive text. The fallback skill checks resolve real paths and inspect existing components before reading; they do not prevent a concurrent filesystem rename or link swap, cover host-owned skill readers or non-Markdown resources, or turn direct skill import into a transactional filesystem API. Reported skill-boundary tests use temporary files and supported links; the HTTP import route is unchanged.
- The authenticated workbench update action fails closed in the private preview: it returns a fixed refusal without running an install, writing a restart flag, or exiting. Read-only version checks constrain package names and accepted version strings and do not return raw process, registry, network, or filesystem diagnostics. Version status may contact npm or GitHub for a package installation, and an explicit update check still does so for a source-linked profile; only the initial source-linked version status skips that lookup. These checks are not an offline guarantee. The tests use injected lookups and do not validate a live update or the inherited update tooling.
- Workbench POC writes accept only one portable filename component at the direct `RedteamStore` boundary, before creating a new body. Metadata reads and metadata-only updates remain available for inherited rows, but a content rewrite of an unsafe stored basename is refused. Save/update/delete keep row and optional index SQL in the same immediate transaction and roll back handled SQL failures before restoring or removing the staged body as appropriate. Search merges substring candidates even when the optional index is partial or unavailable. These controls do not authenticate untrusted code stored as POC content, protect against hostile local processes, cover crash/power-loss consistency, or extend to every direct filesystem API; SQLite/OS errors may still contain local diagnostics internally and are projected only at the HTTP boundary.

- The preview has not been pen-tested as a complete product.

## Reporting

Follow [SECURITY.md](../SECURITY.md). If you are unsure whether an issue crosses a boundary, describe the boundary and impact privately rather than posting an exploit publicly.
