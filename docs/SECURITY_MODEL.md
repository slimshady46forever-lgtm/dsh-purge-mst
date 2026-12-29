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
- The preview has not been pen-tested as a complete product.

## Reporting

Follow [SECURITY.md](../SECURITY.md). If you are unsure whether an issue crosses a boundary, describe the boundary and impact privately rather than posting an exploit publicly.
