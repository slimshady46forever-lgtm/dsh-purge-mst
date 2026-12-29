##40: Desktop archive entry inconsistent with disk diagnostic target

## Reverted Roots

The panel status of 1.6.31 was checked by `gatherState → findAiBase` to find the actual directory, and the self-test was
`currentHost → normalizeHostBase` is located from the current startup script. Electron from
When `Resources/app.asar/dsh/.../dsh-desktop-host/lib/index.js` starts, the latter gets the archive root.
Patch checker's `isFile` explicitly excludes paths within `.asar/`, thus reporting required targets there as
`missing_file`, even if there is already a corresponding file for `Resources/app/dsh/...` in the same installation.

The real Electron 44.7.0 temporary archive has been reproduced: the same test file, the actual directory is `applied`,
Archive path is `missing_file`. This proves the existence of a code defect, which does not mean that it has been confirmed on the basis of a reporter's cut-off.
Every red item for reasons. #40 DSH version, start-up mode, target path and layout details still need to be added.

Treatment of ## 1.6.32

- adds read-only `diagnosticHost` to the panel status, self-check, diagnose and CLI diagnose.
- only resolves the selected archive entry to the actual directory under the same Resources: Priority `app`
Second, `app.asar.unpacked`. Existing but incomplete/unreadable priority directories do not switch to a healthier directory.
- visible physical path maintains the target; returns unknown when no evidence of start-up or visible instance is available, without scanning other installations.
- `currentHost`, installation, application, patch table, migration, hint and permission logic remain unchanged.
- original patch details use the same disk target as the stratification self-inspection; panel merge group still differs from the original entry count
#76 The pre-reading application judgement is also retained and cannot be imposed on the two numbers.
- `app.asar` continues to report layout problems when ZXQXZ still exists; missing documents, failures, unknowns, and permission mismatches are not hidden.
Disk has been applied to not prove that the current process has been loaded.

## Authentication

`npm run test:electron` Add a real ASAR scene and register with Cordis
Status/selfcheck/diagnose HTTP handler Use neutral diagnostic kits and do not call models.
Checks also for genuine missing entries, sealed archive and active configuration differences in permissions are still misreported, and ad hoc tips/profile bytes remain unchanged.
`test/instance.test.mjs` covers two physical directories, partial directories, unpacked, permission denied,
Visible objectives and no evidence of cases. The original default preset, unknown/failed priority and npm nested directory test continues.

CI runs real Electron diagnostics in MacOS and Windows; installation and packing tests continue on three platforms.
The real desktop UI, the reporter's MacOS 15 installation and current process loading state are not replaced by these tests.

## Checking and Rolling Back Border

First collect the exact DSH version, installation/starter and whether DSH has just been updated to check status.ai base,
Selfcheck. host, host-status disk/process field and error entry. Share presensitive user names,
personal directory name;do not upload hints, vouchers, full configuration or whole backup.

Do not just erase permissions, delete archives or reapply all patches. If you need a complete user exit, explain why.
Cannot restart automatically. The fix does not migrate user data; the rollback plugin will restore old diagnostic behaviour and should not restore old user settings.

Windows CI set of Node tests for fixed `--test-concurrency=2` to avoid multiple test files starting simultaneously
The cold start competition for PowerShell. Back in GitHub Runner 12 seconds waiting for time, another
PowerShell takes about 26 seconds for example; the same source code is in 4090 and is fully passed. Only limit the simultaneous distribution of tests, test lists,
The assertion, the production assistant's timeout and failure check remained unchanged.

## 1.6.35: Sources of independence and treatment added by the reporter

The reporter added MacOS 15.7.4, official Desktop 0.2.1-rc.2 nightly, independent Homebrew CLI and live disk evidence. 1.6.32 The target division has disappeared; the remaining archives remain the official original and not the fake red. The MacOS HTTP apply did not arrange to wait for the exit of the assistant like Windows, so the "tip restart" did not guarantee the switch.

Now MacOS apply arranges an independent CJS assistant to run an off-site temporary directory, using a real disk fs, waiting for all processes in the selected `.app/Contents` to exit (exclude the assistant itself). Backup takes a hard link to the file system and checks inode, equipment and SHA-256, then removes the original entry; never overwhelms existing backups. Wait to verify the archive identity and then recheck the main entrance and the known runtime link after you quit. The originals are stopped and the originals are kept without automatic right-of-handing, lock-in, archive update or unpacking.

- `handoff`: `not_scheduled`, `starting/ready/waiting_for_quit/moving`, `complete`, `failed/expired/helper_stopped/unreadable`, etc. Waiting for a maximum of 30 minutes; unknown old locks are not seized. The old completed record encountered a new archive returning `archive_reappeared`; the backup disappeared returning `backup_missing`.
- `disk` and `process` remain independent: repackaging completes not proving that the code for the next operation is loaded; the issue/ permission for independent CLI remains unknown.
The - Desktop shell path is analyzed from a visible target Resourcees, the terminal itself is Web/ Node no longer causing #83 false missing; no other installation replacement is sought when the target file is really missing.
The - #71 family test limits the current DSH HOME: local preset, profile packages, fallback packages and dependency statements. No family talent na; installation remains missing, YAML damage is unmatched and reading or parse dependence is unknown. Do not change the patch or the original processing function.

### User Operations and Dissensitization Diagnosis

Upgrade plugin first; "Application" at desktop panel point, see "waiting full exit" and ** **Q**. The assistant does not automatically open DSH. Check the same verified installation path at the end:

```sh
PURGE_DSH_CLI='/实际安装/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community host-status --profile desktop
PURGE_DSH_CLI='/实际安装/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community selfcheck --json --profile desktop
```

No additional DSH SURFACE needs to be set for shell diagnosis; the example path is not used as a real path. Naked CLI with no clear target continues to report unknown, is the right border. `handoff.phase=complete` is manually opened and rescaled on the panel. Feedback requires only plugins/DSH/macOS version, handoff.case/detail, disk/process and the remaining red items, path desensitization, and no reminder/key/full configuration.

### Failed and Roll Back

1. is usually still in the original archive when it is not completed. Check first if you still have the same installation process, unpack access/runtime and current directory write permissions; do not directly remove lock/archive or change global permissions. After the assistant failed/expired, the original problem was resolved and re-applied by the user; the unknown old lock was manually identified as belonging.
2. is finished and opens the anomaly at the following time, after which the user has fully exited. Check status records ** Same installation** backup path and archive sha256; original app.asar must not exist, backup must exist and Hashi matches, then backup to app.asar. If a new archive is available, it is not covered; there is a conflict of diagnostic versions. Open manually after recovery.
3. plugin rolls back with an established snapshot process; no old hint, profile, permission or library data is returned. The host archive recovery is executed separately from the plugin rollback.

Add Actual Authentication for ###

`test/macos-handoff.test.mjs` runs a genuine independent process that covers manual exit waiting, repeat requests, backup, archive updates, bad entrance/runtime, timeout, bad records, old locks, start failure and old completion records.
`scripts/check-macos-handoff.mjs` uses an independent **Electron.app 44.7.0** copy actually started from ASAR, then applied with test application self-quat, confirming the assistant's survival, backup, and not automatically re-opening, and re-enacting second-time confirmation access to `Resources/app`; quarantine settings remain the same.
This does not mean that the reporter's signature, permissions and nightly construction were verified, and he still needs to be rewarded by the steps described above. The Windows helper code has not been changed and continues to run Windows Electron and complete installation/rollback testing.
