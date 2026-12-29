# 1.6.48: Custom body protection and installation aliases

## #72: Text attribution cannot be assumed by keyword

In the old version, as long as the text contains three template tags at the same time, it will be considered as the default value of the plug-in, and even `customized: true` will be ignored. The save can be successful, but subsequent synchronization or applications may replace the customized content with default values.

This version harmonizes the determination of the synchronisation, application and default installation path:

- expressly saves a custom content reservation; retaining a template tag does not change attribution.
- has no state records, state damage or manual editing to confirm source non-empty body retention.
The current default for -, as well as the old default for `customized: false` and the exact match between the text fingerprints and the record, is still updated to the original logic.
- stops writing and returns errors when it is reading the text, and does not treat errors as empty files.
- 'Recovering Default 'is still a visible operation, without changing the injection location, reinforcement, host patch or existing switch.

The body of the old version that has been overridden cannot automatically extrapolate recovery. View the user's own saved manuscripts or in-house backups, restore only the confirmed body text and not restore the entire configuration to cover subsequent changes. Do not require the user to upload a private tip in the open issue. It is not possible to confirm the old default of the source that will be retained; indeed, if a new default is to be used, the default is restored by the user ' s visible choice.

###74: Dependencyname separated from package identity

Supports `node_modules/dsh-purge-community` and the actual `package.json.name` is `dsh-purge-community` alias `node_modules/dsh-purge`. Checks only the currently clearly selected project and gives priority to its use as a bundle; does not replace the disk version with the old version of the running process and does not scan other applications or global installation.

The package is missing, identity/version inconsistent, unreadable, multiple different enabled copies are still wrong. Both different copies remain ambiguous when they are not explicitly selected. True upstream `dsh-purge` does not pretend to be a community version. The definition of the third dependency is outside the scope of this automatic migration support and cannot eliminate errors by deleting dependent or falsified versions.

The YAML solver resolves from the real physical path of the verified package to overwrite the pnpm isolation dependent layout. Backup records both the dependent and the actual package names; roll back with the original dependent name to install and restore the corresponding bundle and known configuration references, and keep the hints, other settings and additions after backup. The old backup format continues to be readable.

Auto-installation will stop when the old version has `reconciliationError`, so it cannot wait for it to upgrade itself. Use a new version of the stand-alone installation to upgrade in situ without the need to unload, unlock or empty a file. Upon installation, the user arranges a manual restart; the current process remains the old code. Roll back to 1.6.47 or earlier will also bring back the body of the old version with the defect of judgement, and retaining the file when the rollback is completed is not equal to having new protection after reloading the old version.

## Authentication Method and Boundary

- `test/prompt-preservation.test.mjs`: Save, start synchronisation, application, old default migration, state loss/damage, manual editing, visible recovery default, reading failure.
- `test/installed-package.test.mjs`: Standard/alias, pnpm physical path resolution, multiple copies, missing selected entry, package identity error and aliases backup.
- `scripts/check-alias-install-runtime.mjs`: Use a Visible Mac CLI or an unrun Windows test copy with a brand-new home, real DSH CLI/pnpm installs two names for automatic upgrade, manual snapshot roll-back, reupgrading, installation failure recovery, rollback failure and bytes reconciliation of user data. Mac inheritance systems are written in sandboxes and are forbidden to write to official applications and user DSH data.
- CI's `scripts/check-npm-alias-runtime.mjs` re-enacts the same scene on the independent official npm host and does not use production.

These tests do not activate desktop applications, do not automatically apply host patches, do not call models and do not validate installation through representation for all model behaviour.

Actual records before ## release

A copy of Mac ' s isolation from Windows 11,4090 used Electron 44.7.0 / Node 24.21.0, completed 1.6.47 ## 1.6.48 in official DSH CLI/pnpm, both of which were restored through upgrade, rollback, reupgrading, installation failure, rollback failure recovery and by-word retention. Windows access to the npm official source encountered a connection reset and overtime, and then completed the real installation using the existing Cache; this does not mean that the machine ' s online download link has been restored and the agent has not been modified.

Local complete returns 360 items: 348 skips and 0 fails by passing, 12 by applying only to other platforms; UI, document, client build-up consistency and smoke go through. The cloud runs three additional platform installers and official npm host testing, with final status as per PR#75 inspection log.
