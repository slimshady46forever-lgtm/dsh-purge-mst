# #86 / #87 Restoration of border with #89

Scope of ## 1.6.60

- #86: 1.6.58– 1.6.59 In the missing branch of the target file, the undeclared `detail` was quoted, resulting in the suspension of application. Deletes only the invalid writing of the article; the original missing file/na/party diagnostic and patches remain unchanged and the missing files are not counted as successful.
-#87 / PR#88: Maintenance locks left behind by the process of repairing abnormally and protecting and distributing maintenance, old long missions and installation/rollback failure to resume.
- #89: This time only provides a record of the measurements and diagnostics of the Quarantine Windows,** there is no mechanism to modify the start-up of the replacement assistant without claiming repair #89**.

## Lock and Restore

`maintenance.guard/` is a new version of the cross-reference directory shared by writers and recyclers. Finish the owner file in the only temporary directory and release the non-empty directory at the atom. Recycle only the only file that has confirmed the end of the homeer, and then use non-regression rmdir; even if another process has acquired a new lock, it will not remove its new owner file or remove its directory.

`maintenance.lock` is still being maintained to block the old version maintenance, compatible with the old PID, Pid:nonce, host:pid:nonce records. New records include hostname, PID, creation time and only token. Only recycles when the peer PID has disappeared, or the system process is clearly initiated later than the lock creation. ** The locks are not deleted by “more than 30 minutes” or “heart beats are not updated” **; the old long assignment would not have had a heartbeat. Failed reading, cross-machine recording, invalid PID/content, inability to access process information are kept on site and reported. The PID reuse determination requires a real process start-up time and cannot read only the name of the process.

The same maintenance lock was obtained for the CLI and panel manual clean-up entrances to avoid the clean-up of ongoing backup objects.

At the end of each installation/rollback step, check the attribution before writing the list and configuration, clean-up and failure recovery. Stops the subsequent submission when the lock is dropped or the read lock fails, and does not automatically restore the old checkpoint to the newly written file; saves the restore directory. The off-site installation that has been activated cannot be withdrawn by a JavaScript inspection, and therefore the normal work process is not allowed to be automatically locked.

The user is not advised to remove the lock manually. If attribution is unknown, confirm the corresponding process, locking time, operating record and whether or not to share profile; collect only dissensitized evidence and not ask for a hint, whole profile or voucher.

## Windows #89

Use temporary Electron running time, temporary holder process and false archive on 4090 without initiating, stopping or modifying official DSH:

1. Normal Electron Launcher exits: Existing assistants continue, holder exits successfully move the test archive and backups are consistent.
2. `scripts/check-windows-job-handoff.ps1`: Place Electron in the `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` separation of Job Object, confirming that the assistant also belongs to the Job; after closing the test on Job, the assistant is terminated and remains in condition of waiting for quit and the test archive remains as it is. The performance of failures in the report has been reconstructed.

This proves that a specific process life-cycle mechanism can cause the symptoms,** and that the reporting person ' s DSH must be managed by the same Job**. There is still a need to confirm the start-up mode (normal desktop/manager/job agent), the complete exit mode, and the parent process and Job belonging to the parent before the exit. We can't claim that Windows automatically terminates all offspring just because of paternity.

The script accepts only the isolation under TEMP, Electron, and all that terminates is the test process it set up itself. The official DSH cannot be run, nor can it be used to automatically fix the switch. Failure to repeat satisfaction and retention of evidence.

## Receiving and Inspection

Lock tests include the collapse of real subprocesses, genuine multi-process retraces, controlled staggering, PID reuse, old format, cross/unknown locks, disk writing failure, and read lock failure. Installing/rolling out locks to test the installer using the isolation program and construction failed; complete CLI/pnpm installation, migration, rollback is performed by `scripts/check-install-lifecycle-runtime.mjs` in the quarantine copy. The two are not referred to as complete desktop UI acceptances or test model responses.


### Subsequent Job Object Contrast

The reporter added the measured `0x2000` (termination of the membership process after the last Job handle). Under the same conditions, Windows 11 non-administrator PowerShell 5.1 and real Electron run with 1.6.59 assistant terminated. The modified starter first checks the Job member relationship and submits the one-time assistant to the WMI in Job. Keeps the error with the broker log if the system policy refuses to create it. The assistant is still conditioned on the original package, the operation token and the exit of the same path host.

Use Electron's own file app.asar for a real archive comparison in TEMP. `-ExpectLegacyFailure` validates the old version of the assistant with Job disappears and the original file is complete; the default validates the new version of the assistant survives, awaiting the exit of the individual test host, completes the switch and returns the same SHA256 from the backup. This test does not start the formal desktop window. The upgrade and rollback of the Windows distribution package on the full plugin require separate acceptance.
