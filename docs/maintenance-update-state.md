# Update Status Residues and Adjudication to Restart (1.6.41)

## Root

The old scheduler only cleans up at `pendingVersion === runningVersion` to restart the record. Auto-installation 1.6.33 Upgrade directly to 1.6.40, leaving 1.6.33 permanently; the same old record also prevents subsequent automatic installation. A metadata check successfully also hides installation failure tips for `hasUpdate=false`.

##.

- Run Version: The module is fixed when first loaded and does not change during the process.
- disk version: Read from the current profile logic `node_modules/dsh-purge-community/package.json`; do not treat the package in pnpm old store as current installation and do not borrow other profiles.
- is the same: clear old `pendingVersion/restartRequired`; keep `lastPendingVersion`, `pendingResolution`, installation time and failure target records. Even if the low version is loaded back-rolled, the obsolete waiting state can be removed.
- is different: the actual disk version and the running version are shown and continue to await manual restart. Both promotion and rollback apply. Only the multiple profile parts of the same version that are to be loaded will fail; this will not cover another manual rollback.
- version is unknown, package identity error, missing or unreadable: clearly displays a status check error and suspends automatic installation. They may not be regarded as “recovered” or as hiding old records.
The - installation failed to keep separate from the check failed; no successful network check, no new version or restart per se can prove that the failed target has been repaired. Successful installation re-test to clear installation errors.

Starts and autochecks the migration; the maintenance page GET returns only the view calculated by the same rule, without setting or installation. Automatically check/install switches, check spacing, hints, rules, privileges and other plugins. Do not automatically apply patches or restarts.

Users of ## already stuck in the old version

The old process cannot get a new scheduler on its own. Manually install an official version 1.6.41 (or stand-alone installation) using the maintenance page; do not switch for updates and do not delete the entire status directory. The installation will still require the user to exit and reopen the DSH once. Old records are automatically checked and processed after the new version is loaded. Always update the switch automatically when rolling back; if you want to stay on the old version for a long time, use the available version lock options.

## Return entrance

- `test/update-status.test.mjs`: Cross-version, to be restarted, rolling back, reading failure, installation failure and hand-to-hand switch.
- `test/update-policy.test.mjs` / `test/update-recovery.test.mjs`: Independent switches, retrying, multiprofile partially failed and failed.
- panel test: Run/disk version alert, unknown status, network and installation error at the same time; do not trigger installation or restart.
- `scripts/verify-rollback-runtime.mjs`: Resumes by real DSH CLI installation, rollback, re-upgrading and injection failure; retain loaded modules while checking pnpm logical installation path and running version.

Accept and accept only temporary papers. Do not start/exit DSH for the purpose of verifying changes to the user's update-preferences.json, hint, proxy or DSH.
