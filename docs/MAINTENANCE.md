# maintenance, migration and recovery

Current version **1.7.33**. The package name `dsh-purge-community` is the only source of official GitHub Releases in this repository; the internal Cordis ID `dsh-purge`, HTTP `/dsh-purge/*` and user data directories are maintained. The main installation step is harmonized with the mirror failure decision tree [安装指南](INSTALLATION.md); [AGENTS.md](../AGENTS.md) is Agent's instructions.

## distribution number

The new official version is based on `主版本.次版本.补丁号` and none of the three numbers is added to the lead zero. For example, `1.7.1` and `1.7.11` are both valid.

This project limits the new patch to 0-99. When `.99` is reached, the next release will enable the new sub-version line, with the patch number zero. This agreement is only for new distributions; published `1.6.100` and `1.6.101` keep their original version, label and historical identity.

## GitHub Release text

Release process using `docs/releases/<版本>.md`. `# <版本>` is the first line, followed by several highlights of changes that can be observed by the user, the operations needed for the upgrade and the remaining limitations. Detailed diagnostics, test records and subsequent updates are referenced in links. The whole body is up to 8 KiB, `npm run check:docs` is verified when submitted and issued. The `release-notes.md` of the repository root directory is used to access the cumulative history.

## Compatibility and Operational Boundaries

The host's target has been validated as Desktop 0.2.1-rc.1/ rc.2. Stop writing when the host layout is missing; other versions are marked unverified, and the component versions are not consistent but reported. Compatibility is not a guarantee that “all patches are in force” and is checked article by article using selfcheck/diagnose. Installer support Windows entry does not equal the full Windows patch/UI accepted.

Install/update, apply host patches, restart is an independent action. Backup before installation, before application of host patch; not automatically applied or restarted as a result of installation. Update check and auto-installation are set separately, and default check to switch and install switches are kept.

##.

Path `$DSH_HOME/dsh-purge-community/backups/<id>/manifest.json`. The completeness list contains SHA256 and original profile, Purge bundles; large document content is located to reset `objects/`. Default to keep the last 5 copies of a 7-day, 200-MB ceiling, with current operating snapshots protected. Maintenance locks prevent simultaneous hairing; the abnormal exit lock first confirms that there is no maintenance process and cannot be deleted blindly.

Contains package.json/cordis.pact.yml/pnpm-lock.yaml, Purge state, prompt-inject.md, rules. No additional independent voucher, session or Qwen library/model will be scanned. Profile itself may contain private connection information,** not to disclose the entire backup**.

## failed to recover

Download/validation failed to enter migration; snapshot before installation after migration begins. Copies the package to a persistent pkgs directory to avoid file: relies on pointing to a temporary download. Failed to return backup ID; old package.json only recovers when there is no other depend and changes are made, without declaring that the entire node modules/lock file has returned atoms. Check the actual status and roll back.

Roll back first to verify the snapshot, backup the current status, install the snapshot code with the current instance DSH CLI, restore the Purge enabler only, and keep the current hints, rules and other plugin configurations. To retrieve user content, select manually by file from the snapshot; do not overwrite the profile. The failed original lock file of the installation can be checked and new changes in the other plugins cannot be covered.

```sh
purge-community backup
purge-community rollback <backup-id>
# 已装插件无法加载时，用另行校验过的发行包 CLI：
# 设置 PURGE_DSH_CLI / DSH_HOME / DSH_PROFILE 后执行
node package/bin/community.js rollback <backup-id>
```

Programe does not exist/ stops when there are multiple and unspecified options. Web/Headless uses current service CLI only; see [实例定位](WEB-MAINTENANCE.md). Do not scan and wrongly operate other desktop installations.

## Mirror & Update

The independent transporter only performs a scoped official source retest for an error in the explicit public package missing version of issue #7. Official metadata are incomplete, private/unknown sources, real release time/integrity/trust failure. The installation failed log maintains the original error, without a lock, without a global cache, without closing the check and without a global change of source. The DSH market is loaded with a plugin before it is installed, with the choice of an official source or an independent entry.

## release constraints

Synchronizes the current version of the document.json, release-notes, README.md, README.zh-CN.md, English Guide, AGENTS.md, maintenance and installation. `npm run check:docs` check Chinese copy conformity and key installed boundaries. CI run function/package return and three operating systems installer tests, with the Windows entrance running PowerShell 5.1/7; and, after adoption, tag issue tgz, stabilize alias, SHA256. Market index follows the official list. Real host acceptance and simulation tests are reported separately and the unknown platform is not written as validated.

## Windows swap and offline recovery (issue #10)

1.6.26 No further scheduled exit from the backstage or kill the desktop shell swap. The user point application assistant waits for all DSH processes with the installation path to exit, saves the only original archive backup, validates SHA256 and then stops; the user opens it. Other installations in operation are not affected. The official replacement archive during the waiting period will be faulted and the new archive will be kept and the new version will have to be re-applied.

The diagnosis is in `resources/app.asar.purge-handoff.json` and `.json.log`. `starting` is not ready, `waiting_for_quit` is not complete, disk patches are not currently loaded. The helper is not confirmed, finished early or overtime, and the host keeps running. Do not just delete the pending tags announce fixes, do not disable anti-virus software, adjust permissions globally or modify host crash tips to hide errors.

See also `.json.broker.log`, `.json.launch.log`, `.json.launch.log.error` for start-up error. The live machine found that Electron's detached PowerShell would exit 0 without executing scripts, and started the independent assistant with a short broker. The success of a broker does not mean that a handshake is a success; ultimately, the status document prevails. Maintenance of the return must provide real Electron and verify that the assistant survives after the start-up process has been withdrawn until the repackage has been completed.

The assistant is never complete: first keep the log, exit the DSH from the system tray and confirm that the task manager does not have a process** of this installation path**. When this application was successful,`resources/app/package.json` Independent PowerShell General `resources/app.asar` ** Retain name as new time stamp `.bak`, and then manually open DSH. This is bypassed by an invalid handover process, not a rewrite patch. Keep the original and stop if the document is still occupied/authorised; do not delete app.asar or kill all Electron. This step cannot be placed in a new archive that has just been replaced by an official update.

Return to the original host: Check the status file `backup` with `archive_sha256`, verify the original archive back-up with `Get-FileHash -Algorithm SHA256` and confirm that there is no cross-official version after the complete exit. Keeps the current unpacking directory and the existing archive, then copys the original backup back to `resources/app.asar`, and opens it manually. This process does not restore the profile and does not overwrite current hints, rules or other plugin settings. Plugin version rolls back using the previous `rollback <id>`, with no confusion between the two rollbacks.

## Primary Settings Interface with #42 Migration (issue #9)

A new version of the original `describe` / `replace` host only sets up an update event and does not create a hybrid API. A precise old version of the injected version of lgacy shim will be removed at the next "Application" and will take effect after reopening with a manual exit. The user ' s entry config, settlings.yaml/imported/legal files are kept; this fix will not be the silent consolidation of data stored with history written in error. If the other plugins have previously written the data into an old document, the backup is then selectively migrated by the user. Unknown third party rewrite shim to stop application and keep the original file, backup and diagnosis.

Missing pnpm path after ##

1.6.9 Upon pre-publication, it is discovered that Windows relative junaction is misdirected with the startup directory. 1.6.26 Refix the link to the current instance before installation, using absolute targets, and the old error link is renamed to be retained. If the old updateer has reported that pnpm.mjs does not exist, a stand-alone installation entrance is used to fix 1.6.26; do not delete the app/runtime directory or manually empty the lock file. Keeps the original archive when it is not available before the repackaging.

## command rename, interface 404 and self-check Yellow Division (1.6.26)

The author of #12 has corrected the original presumption that the actual stop point is `/rewind` rename, not inactive contact. The new version retains the original holder of the order and continues to provide the Purge function through a standby order. No other plugins need to be unloaded or process-level queries added.

#15 Conveys the original value of the file with the valid value. The new version separates `inferred`, `unknown` from `broken`; the panel question mark presents the evidence and scope. CLI does not execute configuration expression, but does not guess current instance by scanning another installation. See AGENTS § 16; do not automatically modify user privileges.
## Preset Migration and Roll Back (1.6.26)

`tool-subagent: toolFilter is no longer supported` is a pre-activated compatibility problem that cannot be replaced by permission self-checking or "YAML Can Parse" for acceptance. The new version converts the expressed old spawn dany policy into a raw-child preset before registration, and the original user files remain intact. Backup is at `$DSH_HOME/dsh-purge-community/preset-migrations/`, each with a SHA256 list; stop when backup privileges are lacking or a snapshot is corrupted.

Do not use `preset install --force` to overwrite custom files to remove the red box, and do not only delete `toolFilter`. The parent session tool is complete, and the child session still excludes the original tool, depth, set-up and set-up. Only a single spawn list is supported at this stage, and unknown tools/agentPreset/allow/multi-strategy need to be designed separately and cannot be automatically guessed.

Execute `test/desktop-presets.mjs` using the current Desktop's real Electron, overwrite original error recurrence, real father/son Agent directory, double load, unmount and backup bytes verification. This test creates a blank Agent in the isolation home without sending model requests. The code rolls back to undo the run-off and does not need to overwrite the user file; reloading the old version also encounters the old arguments of the new host. Do not automatically restart user applications.


## 1.6.26 Permission to resume and read-only diagnosis

[#20](https://github.com/kingcharleslzy-ai/dsh-purge/issues/20) has been repaired for the loss of the executing position. CLI backup failed to stop writing; old backup is kept. Backroll starters need to restore the content to normal rwx privileges at the same time, and cannot copy text only. Backup is the same directory `.dsh-purge.bak`; if the backup is from a corrupted version, it cannot be assumed that it has the correct execution position. Do not apply cchmod as a whole, or apply host patches or restart applications to fix the starter.

[#19](https://github.com/kingcharleslzy-ai/dsh-purge/issues/19) keeps queuing. Use `purge-community host-status` or status interface `host_layout` to check the disk layout and current service entry, respectively. The magnetic inventory in app.asar is not sufficient to prove that the current service is loaded from the archive; nor is the archive removed from the archive sufficient to prove that the old process has been reloaded. The Web/CLI path differs from the Desktop path and should be preserved and cross-referenced to the evidence of the specific case; do not remove the archive directly, overwrite old backups or restart repeatedly to "lost".

This time only adjusts the general file operation, CLI error reporting and read-only diagnosis; no changes have been made to the host patch, repacking assistant, hint or permission policy. See [1.6.26](releases/1.6.26.md) for full validation.

## 1.6.29: Rollback and Network

The panel rolls back through archive installation and validates the new process load, failing to restore the pre-cycle dependency map. The update agent only works on plugin requests and does not modify the system; token is sent only to GitHub API. Environmental variables are to be inherited by the actual host process. The old version is corrupted and the new version of the release package that can be verified is restored through the independent access; user settings or global caches are not deleted. Restrictions and methods of measurement are found in [维护说明](maintenance-issues-34-35.md).

## 1.6.39: Slow Net Update and Audit Owner

The archive budget is based on `PURGE_DOWNLOAD_TIMEOUT_MS` (default 180,000, range 30000-90000); the option `PURGE_GH_MIRROR` only transmits community TGZ, and the official summary is stopped if not available. Packaging root home needs to clearly serve UID/GID; do not expand permission or change global agency. For complete steps, variables and test boundaries see [维护说明](maintenance-issues-44-47.md). Do not restart automatically.

The independent installer downloads and screens the network [#52 维护说明](maintenance-issue-52.md), so do not misjudge the network failure as installation damage or request a user profile.

## 1.6.41: Update status check

Runn version is separated from current programme disk version; old pending Version does not represent current installation. Unknown versions or reading failures continue to alarm and installation failures will not be masked by successful inspection. When the old version is stuck, install a new version manually and re-open it manually; do not delete settings, update switches or restart automatically. For more details. [状态迁移与测试说明](maintenance-update-state.md)I don't know.

## Update Channel Network and Windows Document Protection (1.6.67 / #122)

The proxy detection, network transmission, HTTP authentication/restriction, and documentary access are reported separately. An instantaneous error is only limited to retrying, and an error in authentication of a certificate, source or summary cannot be hidden. Windows moves ACL on the first reading of old documents; saves a temporary directory and file before writing, and the atomic replacement failed to keep the old file. Do not close the protection, expand general user privileges or modify the global agent. The test methodology and the environment for which the reporter has yet to be identified are [详细说明](update-channel-122.md).

## 1.6.75 Install layout, mirror and market

1.6.75 The release is authorized after the maintainer has knowledge of the Windows physical limitations. Repair range, real running evidence and Windows Defender blocking access to [#130/#132/#137 验收记录](update-layout-130-132-137.md). Cannot replace Windows with a component test or a pnpm version query for full installation, migration, rollback. Do not automatically restart, cache or modify protection.
