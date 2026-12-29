# PR#33: Embedded host location and self-check statistics

Two layouts are supported: the component is located directly at `@deepseek-ai/`, or at `@deepseek-ai/dsh/node_modules/@deepseek-ai/`. Users can specify the outer scope, `dsh` package directory or component root.

## entrance separated from component

- `currentHost()` preserves the historical semantic of the installation root; the installation cannot be changed to find the root of the CLI for the purpose of reading the component version.
- `normalizeHostBase()` only detects the selected directory and two fixed sub-paths without scanning PATH, global npm, other Disktop or user directories.
- self-inspect for the resolution of visible paths, `DSH_BASE`, `PURGE_DSH_CLI` and running argv using the same components.
- installs CLI to support the outer layer scope, the package directory and the embedded component root of the package; check the package name and the bin path, and cannot search any further up.
- n nudity CLI does not provide information on instances to keep unknown. Please specify either `DSH_BASE` or `PURGE_DSH_CLI`. The results of another installation cannot be counted to the current instance.

## Statistical calibration

Self-inspection counts on the original patch entry; the panel has a combined display group, so the numbers do not guarantee the same. The failure cannot be hidden in order to make the numbers equal.

- `applied` / `already`: Confirmed.
- `na`I don't know.`off`: explicitly not applicable or closed; not included in the applicable entry denominator.
- `skipped`: Only `settleWhenAbsent` Make it clear that no relocation is required; the rest skip the diagnosis.
- `missing_file`: Only when metadata are marked as optional shall be excluded; necessary missing targets remain in the denominator and alert, including entries that are not included in the already named layer.
- Unknown status and reading failure cannot be converted to success.

All interpretations affect diagnosis only. Host patches, hint policies, tool registration, user privileges and update preferences remain unchanged.

## Authentication

Adds a new return to the original PR where the CLI position failed, the required file is missing and all is shown to be completed and then verified for repair. Covers three paths, argv/CLI entrance, multi-installed co-existence, wrong path, limited detection, true self-check count, unknown and skipping.

Windows Liver executes distribution installation, candidate upgrades, backup roll-backs, reupgrading, and the restoration of installation failure, using the new isolation directory and profile. Use real Electron/Cordis to verify the entry, command, tool, hint section and route registration and release. The isolation test does not start or restart the user DSH, does not modify the agent.

The candidate test package uses the `1.6.30-pr33.1` logo, which is used only to isolate acceptances and not for official distribution. Formal restoration followed 1.6.30 release, PR#33 merged.


Results: MacOS Full Test 205 (200 passes, 5 skips), Windows 11 / Node 22.23.2, Full Test 205 (201 passes, 4 skips); Electron 44.7.0 passes. The official npm `@deepseek-ai/dsh@0.2.1-rc.2` real nest installation completes the installation, rollback and failure recovery under three root directories. npm version DSH requires an enforceable pnpm; testing only adds a directory of isolation tools to the test process PATH without modifying the system PATH.

Revertable real CLI test entry is `scripts/verify-rollback-runtime.mjs <baseline.tgz> <candidate.tgz>`. Initialize a new empty project with the target DSH CLI, then provide `PURGE_TEST_HOME` / `PURGE_TEST_PROFILE` and `PURGE_DSH_CLI`. When verifying the embedded layout, point `PURGE_TEST_HOST_BASE` at the outer `@deepseek-ai` directory installed in isolation from npm and cancel `PURGE_DSH_CLI`, the script will be maintained with the outer layer, the package root and the component root, respectively. Do not specify home/profile for daily use.
