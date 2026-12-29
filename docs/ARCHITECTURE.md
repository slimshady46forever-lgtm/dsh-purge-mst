# Architecture

## Runtime shape

DSH Purge MST is published to DeepSeek Harness as a Cordis plugin bundle. The package retains the runtime name `dsh-purge-community` so existing host metadata and upgrade paths continue to recognize it.

[`package.json`](../package.json) declares three important surfaces:

- `main` points at `lib/index.js`, the main plugin entry.
- `msdsh.bundle.patch` points at `cordis.patch.yml`, which describes the browser/client contribution.
- `exports` exposes the main entry, `./client`, `./presets-plugin`, and the optional `./redteam*` modules.

The compatibility metadata in the manifest describes the inherited host range and per-release observations. It is useful discovery metadata, not proof that every build in that range passes the same test matrix.

## Component map

### Main plugin and host lifecycle

`lib/index.js` is the package entry. The main runtime is split across modules in `lib/`, including:

- **Host discovery and layout:** `host.js`, `owner-admission.js`, `host-layout.js`, `runtime-layout.js`, `next-host.js`.
- **Path and filesystem safety:** `checked-path.js`, `path-boundary.js`, `atomic-files.js`, `atomic-writers.js`, `remove-tree.js`.
- **Patch and archive work:** `core.js`, `extract-asar.js`, `signed-sidecars.mjs`, `tar-import.js`, `zip-extract.js`, `rollback-transaction.js`.
- **State and recovery:** `patch-state.mjs`, `restore-backup.js`, `reapply.js`, `reapply-lock.js`, `host-write-guard.js`, `http-response.js`, `http-public-errors.js`, `rewind.js`, `selfcheck.js`.
- **Profile features:** `presets.js`, `presets-plugin.js`, `rules.js`, `steering.js`, `skills.js`, `tuning.js`, `continue-retry.js`, `refusal-guard.js`, `refusal-retry.js`.
- **Network and update helpers:** `net-scope.js`, `update-*.js`, `official-update.js`, `update-http.js`, `update-integrity.js`.

These are purpose-oriented groupings; several modules participate in more than one flow. The source files remain the authority for exact call paths.

The request error boundary is deliberately separate from state recovery. `host-write-guard.js` builds fixed refusal and failure payloads for host writes, projects uninstall step status onto safe response fields, and commits an uninstall response before starting cleanup scheduling. `http-response.js` is the shared one-shot JSON writer: it refuses writes after headers were sent or the response or socket ended or was destroyed, and reports whether a write occurred. `http-public-errors.js` maps authenticated operation codes to fixed messages, carries typed input errors for the shared JSON reader, and replaces top-level restart error/note text while retaining the existing protocol flags and handoff status. The reader in `lib/index.js` accepts a JSON object or an empty body, rejects non-object JSON before route logic, discards oversized chunks while draining the request, and reports fixed `400`/`413` codes. The separate bounded Unlocked Mode and Boost readers use the same response helper and give a recorded overflow precedence over a later stream error. Internal cleanup reports and planner objects remain available to the code that owns them; not every successful or diagnostic result is passed through this boundary.

### Operator panel

`client.js` is the browser-side community panel shipped as a prebuilt bundle. `lib/asset-table.js` is generated runtime support for asset delivery, not an editable source bundle. Rebuilding the client is an upstream engineering workflow; this fork does not make the shipped bundle look like a new upstream release.

English localization touches both server-originated text and browser-facing labels. Some protocol keys, CSS identifiers, and technical names remain untranslated intentionally.

### Drill workbench

`lib/redteam/` is an optional, separately exported workbench. Its modules cover schema and presets, server index and settings, tools, scoring, skill availability, report replay, the evidence ledger, and the UI. The server is loaded with the bundle, while its operational capabilities are opt-in through configuration and user action.

Drill data is intended to be profile-local. Treat any exported report or shared preset as sensitive until reviewed.

### Update and installer helpers

The package includes inherited installer and update helpers for several runtime layouts, including Windows-specific handoff behavior. Their presence does not make this fork the publisher of those artifacts. Public releases must use the fork's own reviewed workflow described in [RELEASE.md](RELEASE.md).

## Host patch flow

At a high level, the managed patch flow is:

1. Detect the DSH home, active profile, owning package, and host version.
2. Resolve the relevant anchors and stage the requested changes outside the live directory.
3. Verify the staged archive or tree against expected entries, digests, sizes, and link targets.
4. Preserve the previous host files in a recoverable backup boundary.
5. Promote the staged tree and record applied state.
6. On reapply or restore, inspect that state and restore the saved originals through the rollback path.

The three fork-specific changes affect steps in this lifecycle:

- `sessionOwner` resolves a sibling owner for every `0.3.x` host.
- ASAR verification accepts a native unpacked entry that is byte-identical to the official sidecar when an unsigned header is stale.
- Version-drift repair reconciles the applied stamp only after confirming the host still has the patches.

Read [FORK_NOTES.md](FORK_NOTES.md) for the exact conditions and limitations.

## State and data flow

```mermaid
sequenceDiagram
    actor Operator
    participant UI as Community panel
    participant Plugin as Main plugin
    participant Stage as Staging area
    participant Host as DSH installation
    participant Backup as Profile backup

    Operator->>UI: Inspect status / request managed change
    UI->>Plugin: Local operator action
    Plugin->>Host: Resolve version and anchors
    Plugin->>Stage: Prepare and validate changed files
    alt Validation fails
        Plugin-->>UI: Return diagnostic; live host remains unchanged
    else Validation succeeds
        Plugin->>Backup: Preserve recoverable originals
        Plugin->>Host: Promote staged changes
        Plugin->>Plugin: Record applied state
        Plugin-->>UI: Report result and recovery information
    end
```

Runtime state, logs, archives, and backups should never be committed. The exact profile paths are host-version-dependent; resolve them through the plugin's diagnostics instead of copying a path from an old guide.

## Design principles for this fork

- **Preserve compatibility identity.** Keep the runtime package name, export layout, and provenance clear.
- **Change behavior in small, pinned deltas.** Document each fork-specific branch and test its guard conditions.
- **Separate source confidence from runtime proof.** A parsing test does not prove a host upgrade works.
- **Keep documentation honest.** Archive inherited claims; state new verification explicitly.
- **Prefer reversible operations.** Backups and rollback are part of the feature, not cleanup afterthoughts.
