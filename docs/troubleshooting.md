# Frustration

> reading: Read § 0 first, three stages and a summary table, then jump on the symptoms. Each section gives "what to run first / how to interpret / do nothing."
> operations daily back to [AGENTS.md](../AGENTS.md); historical background and original PR bound at [maintenance-archive.md](maintenance-archive.md); host version boundary at [compatibility.md](compatibility.md).
> General Ban: Do not change user hints / permission / proxy / update switches, do not automatically restart DSH, do not automatically "apply " , do not upload configurations, tokens, hints or whole copies to public issue.

<a id="t-symptom"></a>

## 0. Phase III and summary of symptoms

** Installation / Application / Loading is three different stages**: installation does not automatically apply or restart; application back-up and writing disks, and the current process does not heat the reloading of these modules; only exit reruns will actually load them. Before you read any "not effective", confirm the stage of the card.

| Symptom | Run first. | Interpretation | Actions |
| --- | --- | --- | --- |
| Patches less than denominator | `selfcheck --json` | `layers[].state` | `pending` → "Application"`broken` → `diagnose`I don't know.[§6](#t-diagnose)I'm not sure. |
| All `missing_file` | `status` | `ai_base` empty | Host unpacked: Dot Apply Reopen |
| Model release / Request confirmation | `probe new` | Whether to return | Resume man-made/enhanced segment; do not resemble infusion layer ([§9](#t-refusal)I'm not sure. |
| Tools rejected | `selfcheck` | Green sandbox/approval level | Green Zoom Tool Self-Restriction; Red Zoom "Application" |
| DSH has just been updated | `status` | `asar_still_sealed` | Dot "Application" reset `selfcheck` |
| Panel version does not match disk | Top Yellow Bar on Panel + `status` | Different versions of interface and backend | Check disk with running version, press README select the correct installation/transfer entry |
| `读取失败: timeout` | Refresh | Is this request complete? | It doesn't mean the host is missing. [§12](#t-timeout) |
| anchor drift / `unmatched` / `drifted` | `diagnose` | Line + Snippet | See [§7](#t-drift) |
| `desktop_entry` Red | `diagnose` | Six fail codes. | See [§6](#t-diagnose) |
| Writing blocked by maintenance lock | Panel+ `audit` | Is the lock alive? | See [§7](#t-lock) |
| CLI Unable to report / Drop Execute | Look at the file, Mode. | 0600 / 0755 | See [§8](#t-cli-perm) |
| Trying to undo everything. | — | — | `revert`(Remove patches only)/ `rollback <id>`(rollback plugin) |

<a id="t-install"></a>

## 1. Install / Update failed

**Select the entrance and not describe the community script as an official method**: the DSH official plugin interface/market is installed for the first time, or `dsh plugin --profile <实际名称> add <固定版本TGZ URL>` for the example; the community content is `scripts/install.sh`/`scripts/install.ps1`, Index and TGZ. This project does not have a npm package name for the process - it does not run `add dsh-purge` / `add dsh-purge-community`, nor does it install a global npm. `dsh-purge`/separate panel moved by community installer,** the old package could not be unloaded first**.

** Implementation order**: reading of DSH version, implementable documents,`DSH_HOME`,profile → to confirm initialised (old Disktop CLI default) `desktop`, independent dsh CLI new shell and CLI/Web default `web`, cannot be mixed; do not download another npx host load to desktop instance) dry-run only validates prefix, downloads and SHA256, does not load and does not validate complete start.

| Wrong | Interpretation | Actions |
| --- | --- | --- |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` | It's not always the same as "publishing too new" `@dsh-ops/bash-win32-x64@<版本> ... version not present in registry manifest`First compared to current mirror and npm official metadata | This version of the installer will only try this public package, with a clear public mirror, once; official name/version/time/integrity/tarball will stop if it is incomplete. The rest relies on maintaining the source without changing global settings |
| Market JSON first installation failed | The plugin was not loaded at this time and the plugin could not be repaired while running Device | Let the user select the npm official source or switch to a stand-alone installation portal; do not commit to "upgrading the plugin and retrying the old host market" and tgz still triggers host locking files |
| Integrity / trust / private source / unknown error | It's all true failure. | Keep logs and snapshots;** do not set `minimumReleaseAge=0`**, trustLockfile, do not lock files, global cache or global npm source, and do not classify all errors as mirror problems |
| GitHub `UND_ERR_DESTROYED` | Independent Web Thread | Can't promise "npm solution." |
| `Cannot find package 'dsh-purge'` | You can't re-install it with a package name. | See [§13](#t-startup) |

See returned `backup_id` after failure, check `package.json`/ lock file/ install status; resume `rollback <id>` and keep current user content. Version check is based on `package.json`/ `release-notes`. Installer tests are separated from complete Windows interface/host patches and cannot be confused with "all Windows functions verified".

Linux CLI/Web first press README to download scripts; only `sh scripts/install.sh` is available in a repository root directory, using `node` / `dsh` by default and `web` program, and using `DSH_NODE` / `PURGE_DSH_CLI` / `DSH_HOME`/ `--profile=名称` by `web` by default. The system npm host prepares a copy of the user when read-only and only activates `~/.local/bin/dsh` after the migration is successful; the original entry is not maintained. The entrance is stopped when it is also modified without covering.

<a id="t-update-net"></a>

## 2. Update Network, Agent, Mirror and Status

All updates in - plugins share `update-http`. Token reads from host 's `GITHUB_TOKEN` / `GH_TOKEN`, sent only to `api.github.com`, which is not forwarded across borders; proxy gives priority to `PURGE_HTTPS_PROXY`, followed by `HTTPS_PROXY` / `HTTP_PROXY` (support lower case), otherwise only Windows static system agents are read; respect `NO_PROXY`. Do not change the global agent, do not release the certificate. PAC/SOCKS does not support explicit tips; no token remains anonymous.
The - environment setup needs to be inherited by the DSH start-up process;** Do not restart without permission to update the environment.** Independent Bootstream ' s self-contained downloader does not belong to this layer and it cannot be claimed that all entry points have been inherited.
The proxy and GitHub keys in the - update channel are only used to update requests: leave empty to inherit an existing environment (not equal to forcing a direct connection) and remove the key saved by the plugin from the external environment variable. Based on the existence of the machine `dsh-purge/update-channel.json`, do not recall or write a log; hide key and proxy authentication information in public. Windows tightens the DACL on the first reading of an old file, and errors are reported when the protection fails, without downgrading to an express broad permission.
- `mirrorUrl` is stored in the existing `update-channel.json` to fill in the full HTTPS prefix or `gh-proxy.org`; this is an optional channel that does not default on public services. The visible empty value closes the mirror, and the old document does not declare that it will inherit `PURGE_GH_MIRROR`. Mirror covers distribution queries, raw metadata and archive transmissions,** GitHub Token does not send mirrors**; the pre-installation official API digest / SHA256SUMS must be obtained by GitHub (which can walk with the current update agent), failed to stop installation and cannot close TLS/SHA256.
- archive budget `PURGE_DOWNLOAD_TIMEOUT_MS` default 180,000, range 30000-900,000; version information and verification list is 60 seconds each. `PURGE_GH_MIRROR` has only been passed to the community TGZ, and the official summary is stopped if not available.
If the old version of - turns off the "enabled injection" has a state of 404 and the switch turns to ash, please go to the "tips " , "injecting and layering" bottom point. This only rereads the switch. If the old version needs to be restored to the status page immediately, it can re-open the injection once it has been read successfully and cut back to the "state". If you need to keep it closed, update to the version that contains the restoration, without returning the host or unmounting the plugin.
- `fetch failed`** is not equal to ** distribution package not uploaded: installation failed by metada/archive/checksum output, official domain name, transport, attempt and bottom error code. An instantaneous error (connectivity error, 408/429/500/502/503/504), with a maximum of two setsch, and a further attempt at the system curl, each time restarted from the original official URL; a permanent error (certificate, source, size, SHA256, 401/403/404), is stopped, and does not "solve" with the checking or skipping of a certificate. The alternative curl follows the current process environment, disables curlrc, drops to check the official HTTPS domain name (443), does not use mirrors; Windows uses `System32/curl.exe`, macOS/Linux with `/usr/bin/curl`, the missing is clearly reported wrong.
The run version of - is separated from the current version of the profile disk, and the old `pendingVersion` does not represent the current installation; the unknown version or the reading failure continues to alarm. The cache is shared only within one read-only diagnosis and the next request is for a re-check of documentary evidence.
- update preference: Autocheck is separated from auto-installation and the default is only checked for six hours; the old `autoUpdateOnStart` is only used to automatically install preferred compatible defaults. Prefer `$DSH_HOME/dsh-purge/update-preferences.json`, status `update-status.json`. Do not open `autoApplyOnStart` to enable updates.
- Multiprofile: Based on the actual package version of each program, `applied: true` cannot be considered as all successful - with `ok`, `hasUpdate`, `targets` and error. Upstream ZIP fixes the complete committee SHA and verifys the Git blob abstract by document, GitHub API stops when it is not available or the list is incomplete. Unknown retains unknown, not full green.

<a id="t-windows-repack"></a>

## 3. Windows Switch and Assistant

- The "appliance" of the sealed host only writes for disk patches and activates the waiter:** Sometimes exits, does not kill Electron, does not automatically reopen**. The user is reminded to exit from the system tray in its entirety and confirm that the switch is completed before it is opened manually; closing the window is not the same as evaporating and does not execute the old version of the restart script.
- `/dsh-purge/status` Yes. `asar_handoff.phase`:`starting` (a) Only initiate requests;`ready` / `waiting_for_quit` To prove that the assistant has run;`complete` To retain the original archive and complete the switch.`failed` / `expired` / `helper_stopped` Read it. `resources/app.asar.purge-handoff.json` Same name `.log`;**`.rename-pending` Not successful**.
- We'll watch it when the assistant starts the anomaly. `.json.broker.log`I don't know.`.json.launch.log`I don't know.`.json.launch.log.error`I don't know. Windows Electron's detached PowerShell can exit silently: it can't go back to direct detached spawn, and it can't be ready as an assistant. Set `PURGE_ELECTRON_EXEC` Back running. `node --test test/windows-electron-handoff.test.mjs`, verify the real handover after the parent process exits.
- Archive Backup As `app.asar.purge-<token>.bak`, independent of the profile snapshot, does not overwrite the existing backup; the archive will be stopped by official update during the waiting period and the new host will have to be reused.
- Only real sharing/lock conflict continues to wait; other errors are retained `detail`, HRESULT and available Win32 error codes. ** Do not turn off Defender, do not overwrite the original backup, do not cover the failure with automatic restart**.
- Recursive deletion may enter Junction: clear `removeTreeNoFollowSync` / `removeTreeNoFollow`, do not retreat to the original The old operating process still implements the old clean-up code, and the affected version should be upgraded through the new version of the stand-alone installor, without first placing any updates to the old panel or rolling back.
- Windows Electron's exe is a GUI subsystem: PowerShell `& exe ...` It's probably before the end of the subprocess. `$LASTEXITCODE` Hypothetically completed; must wait until the process object is clearly identified, the ExitCode is checked, the UTF-8 output is collected before cleaning up the Bootstream. PowerShell 5.1 Read UTF-8 JSON/Documentation `Get-Content -Raw -Encoding UTF8`Don't break the ANSI code as a package.

<a id="t-macos-repack"></a>

## 4. MacOS manual exit switch

- "Application" after writing to disk, confirm `host-status.handoff.phase` / Panel `asar_handoff.phase`:`waiting_for_quit` On behalf of the helper only, and not of the host. Could not close temporary folder: %s `complete` , and then manually opened by the user. ** No automatic exit or reopening. **
- `not_scheduled` Not scheduled, not waiting;`failed` / `expired` / `helper_stopped` / `unreadable` It must be developed;`archive_reappeared` Indicates that the old completed record does not support the new archive;`backup_missing` Means the backup is missing. These states must not be hidden.
- The terminal diagnosis first locates the installation with the profile, for example:`PURGE_DSH_CLI='/实际安装/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' purge-community host-status --profile desktop`Run in the same environment. `selfcheck --json`I don't know. Do not follow the path of others; keep unknown without evidence. It's just a diagnostic. `DSH_SURFACE`I don't know.
- The completely uninstalled family is na; installed but missing, YAML damaged or unknown read continues to be searched. CLI permission unknown to verify the corresponding running instance panel without automatically changing the permission.

<a id="t-unpack"></a>

## 5. Unable to install again after unpacking

- Windows Update and Rollback Not Found `resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs` , check the desktop installation directory first. For verified official Windows x64 editions 0.2.2-rc.5 and 0.3.0-rc.1, Purge's own maintenance entry checks the current DSH HOME when the directory is empty or non-existent `dsh-runtimes/dsh-primary-runtime` and pnpm. If this copy has been manually sent to the Primary-runtime, the original link will be retained through the same verification. Once adopted, only temporary copies will be used in this operation, without repairing the desktop installation directory or taking over the DSH self-hatted plugin manager. If you are not able to verify the pass, the directory is missing or the old version plugin cannot be updated, you should first use the corresponding version, the structure, for the official signature installation. Do not link the other version of the directory.
- MacOS Exchange `/bin/ps ETIMEDOUT` , the assistant will try again and keep the original archive three times in a row without confirmation of exit. Views the running entry, change details and disk count for the status page. If it still comes from `app.asar` Start, don't put `app/` Writing numbers are used as loads. Reapplies and exits with ⌘Q when process queries are restored. Do not just delete the archive.
- Liang God 0.4.25 Usage `minimal-prompt.mjs`I don't know. The status page lists separately the filter conditions and the results of the files. Old #28 Test only `tool-bootstrap.mjs`, the new version of the filter should be read when it is not applicable. If you do not match, please provide the sorghum version and the filter line to which you are wrong.
- Windows `app/runtime` The old connection may empty the new runtime when the original path is upgraded. Please press[升级前迁移说明](INSTALLATION.md#Windows-原路径升级413)Deal. Do not manually create a connection or recursive deletion directory.
- When the old updateer has not loaded the repair code, install a new version with a stand-alone Windows entry and do not repeat the update, unlock the file or reload the entire pnpm.
- The order of receipt and inspection must be overwrite: Seal host installer application patch → complete exit repackage → open unpack host → again real installation/upgrading backup/ roll back/up. An upgrade can only be measured while the archive is still in place and cannot prove that the CLI path is correct after the switch.
- Install target to visible path + package structure verification: do not rely on `app.asar` Existence or name includes DSH determination host; custom location Set first. `DSH_APP` / `DSH_EXE`, multiple valid targets allow the user to select clearly; instead of placing a load or a random parent directory, a different application is used after failure of the test.

<a id="t-diagnose"></a>

##6 Diagnosis Entry and `desktop_entry`

| Entry | Read-only? | What are you looking at? |
| --- | --- | --- |
| `status` | Yes. | `ai_base`, patch count,`asar_still_sealed` |
| `selfcheck [--json]` | Yes. | 25 Layer `state`;`broken` Quit 1 |
| `host-status` | Yes (no exit/repack/restart) | `disk.archive_exists` / `disk.unpacked_exists`I don't know.`process.entry_layout` / `source` / `matches_target`I don't know.`state` |
| `diagnose` | Yes. | anchor drift (file, line number, old first line, possible new landing),`desktop_entry` |
| `audit --limit n` | Yes. | Apply/revert/boost/probe/preset/reantchor records |

- `host-status` Yes. `state` Yes `unknown_runtime` / `different_instance` / `unreadable` , should not be written as " loaded" or "not loaded"; exit 0 only means the report has been successfully generated,** the caller must read `state`**.`archive_entry` / `unpacked_entry` Only the start-up entrance is proved, and it is not proven that each module that has been changed has been reloaded. Independent CLI appears when calling without host service parameters `unknown_runtime` It's expected. `DSH_BASE` / `PURGE_DSH_CLI` Compare the service in operation `host_layout`;do not put CLI's own PID as desktop service PID.
- `desktop_entry` Yes. `missing_entry`I don't know.`invalid_manifest`I don't know.`invalid_main`I don't know.`outside_app`I don't know.`not_file`I don't know.`unreadable_entry`I don't know.`ambiguous_entry` Neither** nor ** effective as patch. Do not delete the main field, falsify the marker or copy the old entry drop point. Self-inspection counts on the original entry and the panel consolidates the display group and the numbers need not be consistent;`missing_file` It's not always applicable.`skipped` Only an express revocation of the relocation is excluded if enforcement is not required.
- `diagnosticHost` Only check the currently installed physical directory;`currentHost` Retains the semantic of the installation/start location. No other installation is green, no running process is declared loaded because the disk is already applied. The diagnostics are harmonized to take evidence from visible targets or the entry point of the current process, and the comparative target time is not located `unknown_target`I don't know. Desktop process only `--updated` . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . `resourcesPath`— Do not expand installation targets or global scanning accordingly.
- Permission: Panel priority `permissionPresets.defaultPreset` / `resolve()` Read** Default permissions for future sessions**, which do not represent the already existing session overwhelms. When the service cannot be obtained by CLI, only complete YAML at the correct mission node is treated as documentary evidence, not executed `!!js`No speculation. No visible settings are not equal to not effective: valid but not fixed `inferred`, the actual value is not visible `unknown`Only confirmed permissions not matched or patch errors `broken`I don't know. ** Do not change permissions, delete configuration or reload to eliminate yellow entries. **
- Route follows Cordis' WebServer sub-field registration and recycling, pretends to be ready without process-level rotation or fixed overtime; read-only status does not depend on condition/session list. The life-cycle regression covers the late arrival of services, revocation/replacement, reloading of parent plugins and non-restoration after unloading.

<a id="t-drift"></a>
<a id="t-lock"></a>

## 7. Elevated anchor, `partial` and maintenance lock

- Target file exists, marker is missing, anchor is missing. `drifted`(old version calculated) `skipped`, is soft success, state page false green).`patchStatusReady("drifted")` is false, self-check to account for anomalies. Self-label patch (pattern) `[dsh-purge]`and the declaration `silentWhenMissing` Patches still sentenced `skipped`;`fileOptional` . The target floats without the whole patch.
- `partial` Only by declaration `fileAllRequired: true` Multi-document patches are generated: at least one ** existing ** target document was hit, another hit.`patchStatusReady("partial")` For false,`patchDrift` Report `partial_drift`I don't know. The old patches without this mark keep the original aggregation... Their target documents may be added to or deleted from the host version, and they will be awarded part of the hit to flood the true. Make sure every one of them is marked. `file` The new host must land.
- `{ pattern, replace, expect: N }`: Actual hits ≠ N (includes 0) with the whole article rejected and returned `hitMismatch {patch_id, expected, actual, file}`Apply path as `hit_mismatch:期望!=实际`I don't know. Add a word anchor to narrow down or declare `expect`I don't know.
- `ensureHostClean` Do Not Ignore `pattern_not_found`; keep the table as it is and make mistakes if you cannot match it, and do not change the patch to green.
- Maintenance lock: new version coordinated recovery using non-empty cross-reference directories, and old version identified `maintenance.lock`;** Not deleted by age. Only when the confirmation process is completed or the PID is reused will it be recovered; live old long assignments, overboards, unread/invalid locks continue to prevent writing and diagnosis.`LOCK_UNREADABLE` = Own of temporary reading,`LOCK_LOST` = Lack of/change in lock records, both of which stop subsequent writing. Stops the installation/roll-back of subsequent submission and checkpoint automatically when the lock is dropped, retains the resume directory,** cannot be forced to continue by manual removal.** Install verified submitted cleanup failed `cleanup_warnings` returns, keeps the site and does not reverse overwhelm the already submitted installation.

<a id="t-cli-perm"></a>

## 8. CLI Executive Permissions and Atomic Writing

- rewrite existing files must keep normal `rwx`:0600 private configurations that cannot be turned into 0644,0755 starters and cannot be discarded. Atoms write to and copy `lib/atomic-files.js`, the only temporary file name, clears the temporary file when writing, restores permissions or renames fail and throws errors.
- CLI repair must first complete the backup and the existing backup is not overwritten. Only for **identified official shell starter** fixes the old version's lost enforcement slot, increasing the enforcement privileges with existing read and write rights without expanding read and writing rights or changing any user script.
- `apply` / `revert` is reported in non-zero exit code: First look at output and failed items,** restarting failed to repair write**.

<a id="t-apply"></a>
<a id="t-refusal"></a>

## 9. Application failure and rejection rate

- ** Job not completed but shows "completed" **: If the last response is only thought, has no text, tool call or attachment, returns `stop`It's going to be written as done. Plugin now converts these session responses to existing ones. `EMPTY_RESPONSE` Error, follow host retry strategy in the original round, step; do not send "go on" extra. Continued failure continues to be faulted at the original re-test cap, and there is no guarantee that each re-test will obtain the text from the service end.
- This check is passed through the block by block, retains the quantity and diagnosis, does not change the normal answer, the tool call, the output cap or the user stop, and does not change the default switch that automatically continues. Return test:`node --test test/continue-retry.test.mjs`;may `PURGE_TEST_HOST` Point to official rc.5 running time `node_modules/@deepseek-ai`, additional real-life engine acceptance, model and tool responses are memory clips without model API.
- Don't take everything. `complete: false` All classified as CMD malfunction: press `failed`I don't know.`host_written`I don't know.`hook_restore_failed`I don't know.`cli_repair`I don't know.`cmd_flash` The clear results are diagnosed by item. The old backend missing field is left unknown without assuming success or a hint is written. Collects client distribution names, client and bottom DSH versions, operating systems and desensitization errors.
- Yes. `Desktop CLI runtime repair failed` Check the same response. `cli_repair`I don't know. Windows only rewrites the runtime path for the recognized CLI, and the old connection removal failure will try to restore the CLI and report the results. Other platforms continue to use relative links. Unknown targets, cross-borders and error of authority all keep the scene and make mistakes.
- Deny detection:`purge-community retry on|off`(default **off**, exists) `tuning.json` Yes. `refusalRetry`This post is part of our special coverage Syria Protests 2011.`retry decompose on|off` Control `refusalDecompose`(INDISTINCT OPENING) "Accomplished in `llm/stream` Waterfall covers the upper floors and does not change the host or inject it into the body.
- Decision process: Buffer output starts with a maximum of 400 characters (or contact tools calling/terminating blocks/debitors) and removes the header list symbol and `结论：` Wait prefix → Match rejection feature (Chinese object after sentence) Like `这条我不做`I don't know.`这份我不出` You have to hit it, you have to drop the output, you have to rerun it in the back of the system. `refusalDecompose` The third time you start, if the minimum deliverable component is still missing, output the final result and record it. `refused / exhausted`I don't know. ** Unlimited retry is prohibited. **
- Quest refuses to take the lead. `purge-community audit --limit 20`:`refusal_retry` Note length, pre 80 characters, hit rule,`attempt`I don't know.`frame`;`refusal_retry_outcome` Recording success/depletion, with text/tool call/ressoning only/empty only indicating the mode of transmission, error/cancelled indicating failure or cancellation - cannot be used to claim mission success or the quality of the content. I'll decide whether or not to switch. `injection` or `boost`I don't know.

<a id="t-inject-body"></a>

##10 Injecting body with hint

- does not consider the template tag in the user body as "or default". The non-empty text that is defined, changed, recorded missing or damaged is always retained; only defaults that are accurately matched and the proven source is allowed to be automatically updated. Reads the failure to keep the error and does not empty the file. Can not get message: %s %s
The - hint assembly failed to save the original error and did not send an empty reminder, an undefined list of tools; the provider can try again when it recovers. `PURGE_INVALID_PRE_STEP_DECISION` indicates that the return message field is not in conformity with the contract: locates the callback and does not fill the array to pretend that the current round is completed and does not replay the rejected task.
- Preset exclusion: `config` Riga `excludePresets: [...]`, only for existing `id: dsh-purge` entries, do not overwrite the entire configuration with an example; default `[]` maintains the old behaviour. Matches the actual preset ID (not to mention case and end spaces), not the name or the string. The excluded assembly retains its current man-made, working-space rules and tools, and only clears paragraphs of Purge. sub Agent is judged by its own actual preset; pauses injections under the non-empty exclusion list if preset information is not available.
- does not refer to "exclusion" as "restoration of original rights": global patches, deployed configurations and historical chats will not be revoked or deleted.

<a id="t-interrupt"></a>

##11 Interactive semantics: waiting for answers and interventions

-** Waited for answer**: `ask_user_question` is no longer pressed for 1 second. Only 300 seconds of `-1` (infinite, etc.) will pass the model as much as possible, without the original default of 120 seconds. `const timeout = 1; // [dsh-purge] ask_user_question never blocks a turn`, a patch belt and `forbid` tag will not be applied and will be precisely replaced at the next "Application" when the old installation is still in place; if not matched, keep the same and report `pattern_not_found`.
-** Plug-in**: Directly send the difference seter/queue by Mode; Queue Plug-in only converts information that is still next-turn and is running. News that is already next-step does not go back to the next round, does not queue when free and is not recreated by consumption. Retains the original error code and the front-end closes the duplicate/expired request as agreed. Declines to followup will wrongly withdraw successful interventions and disrupt the order, and do not restore the bottom.
For -, please collect: DSH/Plugin Version, System, Direct Send or Queue Plugin, Single or Repeat Clicking, and whether it is currently being generated. ** Do not request a full configuration, hint, token or session log. **

<a id="t-timeout"></a>

##12 Status Read Timeout

`读取失败: timeout` indicates only that this request has not been completed and that it is not possible to judge that the host is missing, the patch is zero or the hint is missing. Refresh first; collect operating system/structure, DSH distribution name and version, plugin run version, waiting time and desensitization errors when continuous failure. Do not unmount, delete or automatically restart the load to remove the error. The real `missing_file`/ `unmatched`/ error remains to be checked.

<a id="t-preset"></a>

## 13. Preset Load & Migration

- DSH 0.2.1 `tool-subagent` No more acceptance `toolFilter`: Can't just delete it - the old Deny list is a sub-task tool strategy.`presets-plugin` Pass. `preset-compat.js` Sir's a private SHA256 backup, then switch the strategy to a parent-child preset. `agentPreset` Quoted: Fathers still have all the tools in their sessions, and children only exclude the tools from the original list.`maxDepth`and other configurations and `!!js` Expressions are maintained. Original `agent.cordis.yml` / `preset.yml` bytes are not rewrited. Backup in `$DSH_HOME/dsh-purge-community/preset-migrations/<id>-<hash>/`I don't know.
- Automatic migration only handles individual spawn-dny strategies that can be tailored to the original tool line; unknown tools, anallow strategy, multiple strategies or independent pre-set conflicts ** are stopped and diagnosed ** and cannot be relaxed. Registration doesn't mean it's a success. `registry.resolve` .
- Default preset diagnosis:`not_needed` Expresss confirmation that the text does not need to be processed, excluded from the required denominator; dynamic, damaged, repeated or unreadable configuration `unknown`Residual content does not match to maintain `broken`I don't know. Not implemented `!!js`, do not read other profile instead of the current file.
- Receiving and Inspection Actual Desktop Electron Run `test/desktop-presets.mjs`I don't know.`ELECTRON_RUN_AS_NODE=1`I don't know.`PURGE_TEST_HOST` To the host. `node_modules/@deepseek-ai`) repeats old errors in the isolated directory and checks the real tool visibility; does not call LLM and does not restart user applications.

<a id="t-startup"></a>

## 14. Commencing alarms and grammar errors

-** The import of the old entry failed**: `Cannot find package 'dsh-purge'` cannot be re-installed by a single package name. Check the error-reporting process first, home/profile, bookle, reliance on aliases and actual packages, and support for old reliance on aliases to decipher community packages.
-, if it is confirmed that manual insert repeats the entry to the bookle: Retain the original config (with hints, unknown items, `false` and empty strings) after backup, merges into the same ID configuration overlay; conflict or unknown entry fields stop to check. Only the confirmed duplicate item is removed, other plugins in insert are kept, without `dsh-purge-redteam` prefixing, and unedited bookle is installed. Nutrient errors are subject to complete abnormality while they are still being processed, without further blind deletion. See [安装排障](INSTALLATION.md#启动告警cannot-find-package-dsh-purge) for details.
-** Start syntax error**: Check if the source file contains a textal backslash between #67 and the two lines n if the core angent-loop import `Missing catch or finally after try`. A new version of the template and an accurate migration of this known damage product;** No re-slash n may be replaced by a new line**. Refurbish the backup and then perform a grammar check of the complete module. Do not automatically disable all third-party plugins for repairing this module simply because of patches.

<a id="t-optional"></a>

## 15. Optional Patch Switches

- Patch to declare `disabledByDefault: true`Only `tuning.json` Yes. `extraPatches` The list of ids is only played. CLI:`purge-community patches [list|enable 18,19|disable 19]`;the switch is followed by ** "Application" ** and exits for reopening.
- Status `disabled` Which means "Close by Choice".`patchStatusReady("disabled")` For true, self-inspection is explicitly not applicable, not recommended; apply`ALWAYS_SOFT_STATUSES`) not included `failed`I don't know. Really failed (write error, failure of anchor) is still included.
- Current opt-in: #18 Repeats the alarm off (tool-cycle tips are clean at the cost of the model being tried repeatedly and without warning), #19 Tool results trim off (read full tool output at the cost of context linear expansion, faster touch, more expensive). Neither of them** is unlocked** and only is context managed.

<a id="t-integrity"></a>

## 16. Restoration of integrity and unpacked boundary

- empty or non-ordinary host-source backup cannot override the original file; the error contains the backup path and failed to save the backup. The atomic replacement failed to keep the current document and the permission to use the existing document (back-up permission if the target does not exist). Do not delete backups to fake recovery success.
When the - ASAR entry, data range or link target is abnormal, the package as a whole fails and the installation in use is retained; cross-border entries cannot be ignored and the link creation error swallowed and the repackaging continues. The resource path must be verified by both the text path and the real link target.
The old - plugin is disabled and only cleans up the example ' s own global entry; the old example does not clear the new example ' s echo. User alerts, configurations and host disk patches are not deleted.
Any error in the file-by-file backup of - applications will stop writing and cannot be claimed to be rolling back. Windows measures to verify that the open backup description is closed, applied/restated byte; normal Node/Linux does not have sufficient proof that the Windows file handle is normal.
