# installation, upgrade and failure check

Current version **1.7.33**. Agent for users and assisted installation. Supported installer environments: Linux CLI/Web; macOS Desktop; PowerShell 5.1/7 for Windows 11. Complete Windows host patch and interface acceptance is separate from installer testing, and it cannot be claimed that all functions are normal just because the installation has passed.

## Before Installing

- confirms the user 's authorization to read the actual DSH version and application path, first opens once to complete the process initialization.
- Default Data Directory `~/.dsh`; Old Disktop CLI Default Profile `desktop`; New Desktop Shell with Independent `@deepseek-ai/dsh` CLI and CLI/Web Default `web`. Different directories/profiles must be clearly specified, and no other example is automatically selected.
- keeps a running job; installation does not stop process or automatically restart. The user restarts manually after the end of the task.
- does not require administrator privileges or global Node/pnpm; Desktop access to the application 's Electron Runtime and CLI. Check the path in case of access and do not recommend blind power.

<a id="android-profile-access"></a>

### dsh-go home phone engine hint EACCES

The cell phone home engine uses Android as an identity rewrite for App. The `root` displayed in the Proot terminal may be a simulated identity. The host Android's real root can write a document that only it can read itself, leading to a successful installation order, and App can't read its `package.json` next time it starts. Use App plugin management, or from this App own terminal operation. When a cell phone connects to a computer via SSH, it is a problem on the computer.

When `EACCES` is encountered, check the error profile at **App's own terminal**. Below is a read-only check of the default web profile, and change the last `web` to the actual name when using other profiles.

```sh
profile="${DSH_HOME:-$HOME/.dsh}/profiles/web"
ls -ldn "$profile" "$profile/package.json" "$profile/node_modules/.bin" "$profile/.plugin-manager"
if [ -r "$profile/package.json" ]; then
  echo '当前身份可读 package.json'
else
  echo '请核对上面的路径、目录遍历权限和文件属主'
fi
```

The number UID displayed by proot may also be mapped, based on the actual reading of the App identity. If the error is `rename`, check whether the parent directory listed in the error allows App to write and go through it. The absence of an optional directory cannot in itself prove that the right is in question. Keeps the original path and error code and avoids the reversion of the entire App data directory.

<a id="install-addresses"></a>

Three addresses in the ## installation window

| What are you doing? | DSH field | Fill up what? |
| --- | --- | --- |
| Found Plugin in Discovery | Add Index Source | `https://kingcharleslzy-ai.github.io/dsh-purge/index.json` |
| Install directly in Add Plugin | Package name or address | Open[最新稳定发行](https://github.com/kingcharleslzy-ai/dsh-purge/releases/latest)Copy Assets with version numbers `dsh-purge-community-版本号.tgz` Download Link |
| Download plugin dependent (e. g. `yaml`I'm not sure. | Install Source (npm installation) | usually retain original value; common npm source is `https://registry.npmjs.org/`, use private source users to maintain a valid configuration |

DSH already knows which plugin to install from the market card point, and does not need to fill in the "package name or address".

** If `ERR_PNPM_FETCH_404` appears in the log and the requested path is `github.com/…/yaml`**, indicates that pnpm is searching GitHub repository for npm dependence. Even if the warehouse and version of the market card are correct, DSH may still follow the previously selected custom source of the installation window or the preferred source of host configuration.

When retrying, open the "plugin addition plugin", paste the TGZ download link on the "package name or address", expand the "installation source", select "npm official source" or a valid private npm source, and then submit it. If it fails, the host, path and status code of the first failed request is kept for screening and the document is hidden. Git repository or TTZ itself has failed to download the network by the corresponding address.

## upgrade shows application: failed, hint missing module export

If `failed to import` appears in the log when it is upgraded from the old version to 1.7.27 and indicates that there is a shortage of `resolveWithinRoots` or `manualApplyProfileError`, check the status of installation and operation, respectively. `installed=true` and `enabled=true` in the plugin list only state that the package is registered and selected. Even if the new process can import all the portals, the running host may retain the old module.

1. waits for the installation order to end and retains the initial error report. If the installation reports a download, check or write failure, the corresponding error is processed first.
Save task after 2. installation is completed. Quit the corresponding Desktop or stop the Web instance and start again with the same profile. Backstage service will not be restarted if only the page is refreshed.
3. checks the host log for this startup to confirm that there are no duplicate import errors and that the Purge panel can open and read the status. There is no need to re-apply, delete or empty the dependent directory.
4., if the new process still fails, retains the host version, the pre- and post-upgrade plugin version, the installation entrance and the first import error and file location. Do not submit a key or complete configuration.

## Manually Select Plugin Source Directory

Downloads the source code ZIP or clone from GitHub into a directory containing both `package.json` and `package-lock.json` plugins. The following two commands are executed in this directory with Node.js and npm, both of which are successful before DSH selects the directory. The ZIP download external decompression directory may contain a subdirectorial of the same name.

```sh
npm ci --omit=dev --ignore-scripts
node --input-type=module -e "await import('./lib/index.js'); console.log('插件入口加载成功')"
```

Source archive does not contain the running dependencies. If the name is missing `yaml`, check the execution directory and the exit status of npm first. Other module or grammar error should be retained. The package manager is dependent on it when you add TGZ to the official CLI.

## pnpm Source Workspace Web Upgrade and Rollback

Checks the entry, `DSH_HOME` and process of the running process from the start of the workspace. The workspace package should have the name `@deepseek-ai/dsh` and read `bin.dsh` as stated in `package.json`. Link parsing to `apps/cli` is normal layout. Revisions use the package ' s entrance for upgrades and rollbacks.

If the old version refers to the "CLI unable to locate the current DSH instance" in the panel, you can first run the official CLI from** the same workspace** and add a new certified SHA256 distribution package to the current profile. For example, for the rc.2 layout in the report, `node ./apps/cli/lib/bin.js plugin --profile web add ./dsh-purge-community.tgz` is executed in the workspace root directory. Provided that the document is a certified local distribution package and that the current terminal DSH HOME corresponds to the running service; other layouts are replaced by actual bin and profile. The receiving panel is upgraded and rolled back when the user resets the service manually.

## New desktop layout and updated mirrors (1.6.75)

The Windows `DSH Desktop.exe` and the old `DeepSeek Harness.exe` can be candidates; the CLI identity in the package still needs to be checked. The new layout reads the entry from `@deepseek-ai/dsh/package.json` for `bin`, following the same installed `harness-node-entry.mjs`, packaged pnpm and lock-to-starter. Do not install a global pnpm or choose another DSH to bypass 'pnpm. `-DshExe` specifies clearly if you have multiple candidates. Customizes the profile always specified with `-Profile`/ `--profile`, stops without initialization, and does not move user data guess matches.

`sealed_host: true` indicates that the host has been identified in `app.asar` and is not yet a write-off directory. The diagnosis no longer treats it as "no host" and does not refer the virtual archive path to a direct file for writing. Continues to report missing or reading failure when the unpacking directory is corrupted.

The "update channel" for plugins saves optional HTTPS mirror prefixes, such as `https://gh-proxy.org/`. Mirror covers distribution queries, Raw metadata and package transfers; GitHub Token does not send mirrors, including re-direction initiated by mirrors. The proxy and mirror can be used at the same time, affecting only the plugin update request and not changing the system or model agent. Disables after the visible empty mirror; the old configuration does not declare this field to be compatible with `PURGE_GH_MIRROR`.

** Mirrors are not the source of validation**: installation is still required to obtain a summary of the distribution via the GitHub official interface and the official SHA256SUMS, if necessary, for the old issue. It can be connected to GitHub through the current update agent. The official verification stopped when it was not available, the mirror summary was not accepted and the TLS or SHA256 were not closed. The download path for the first installation of the script is separated from the update path in the plugin, and it cannot be claimed that the plugin that has not been installed can read its update settings.

## first distinguish between official entrances and community installers

-**Official mode of DSH**: installation confirmation box for plugin interfaces, or `dsh plugin --profile <实际名称> add <包来源>`. It manages the process of relying on the booklet; third-party markets provide catalogues, and installation actions are still done by the host.
-**Purge Community Installer**: `scripts/install.sh` / `scripts/install.ps1` and Bootstream in this warehouse. It adds Releaase download/SHA256, durable archiving, snapshots, old package migrations and failed recovery outside official CLI, not an official DeepSeek script.
- is optional for the first installation; originally `dsh-purge` was installed or split panels were moved using community installers to avoid duplication of access. Do not unmount or install the same npm package.

Official sources: [CLI 与 bundle](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md), [插件市场](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)

## Copyable Commands and Preconditions

[README 的安装章节](../README.md#安装) gives an official CLI command from MacOS, Windows, Linux and fixed distribution of TGZ from download. They don't need cline this warehouse. Do not post relative path commands in the repository to users who do not have a source directory.

MacOS default request `/Applications/DeepSeek Harness.app`. Custom installation locations are `DSH_APP` (indicated to `.app`), custom data directories are `DSH_HOME`; both calls pass the same `--profile=实际名称`. Windows supports `-DshExe` (the full exe path), `-DshHome`, `-Profile`, `-Version`. The path should not be exclusively stopped and clearly specified, and no other copy can be guessed. The MacOS installer reads XML or binary plist via the system `plutil`, requiring `CFBundleExecutable` to be a valid file name in the package; the missing, damaged, path crossed or symbolized link is reported to be wrong and does not return to the presumed executable. Application for name change can be selected by `DSH_APP`. Apply the identity based on the DSH host package and the CLI file, without the window name or only `app.asar`. This is a layout check and does not represent signature or issuer authentication.

`--dry-run` / `-DryRun` Checks profile, locates CLI, downloads distribution packages and checks SHA256;** does not run pnpm, move, roll back or fully start validation**. Remove the parameter before it is formally installed. Default to read the latest stable Release; to fix this distribution, specify the same published version number (shell parameter) for both calls `--version=`,PowerShell Arguments `-Version`I'm not sure. The entry script and bootstream still come from this warehouse and the version parameters should not be interpreted as fixing all download scripts.

Formally installed check exit code, return version, `backup_id`, target profile dependency/bundle and package entrance; existing processes continue to run old codes and do not amount to installation failure. Keep the process still and reopen and check the run-off version manually when user is easy.

### Linux CLI / Web

Valided on CachyOS x86 64, DSH 0.2.1-rc.2. Run `sh scripts/install.sh --dry-run` in the warehouse, check the source with SHA256 and remove the `--dry-run` installation. By default use `node` / `dsh` and `web` programme in PATH; can set up `DSH_NODE`, `PURGE_DSH_CLI`, `DSH_HOME`, `--profile=名称`, already Linux Electron desktop program is visible with `DSH_APP` and the default program becomes `desktop`.

When the code not issued by this branch is installed, pack and then use `--archive=/绝对路径/包.tgz --sha256=预期摘要`. Local packages also verify package names, versions and warehouse identities; reliance on installation still requires a network or cache. For full command, see [README 的 Linux 安装入口](../README.md#linux--cli--web).

When the system npm directory is unwriteable, the installor retains the original installation, copys the complete host to the user directory, and the plugin is successfully migrated before creating or switching `~/.local/bin/dsh`. Move failed to keep the original entry; no copy is activated for retrying. The entry is stopped by simultaneous modification and does not override the user command. Quits the old service and applies the patch after it is activated; the page refreshing does not switch the entrance. There are unrelated starters that do not overwrite, dry run do not copy host; do not modify `/usr` privileges. After updating the DSH, you need to select the new system CLI to rerun the installation to create a new copy.

## Installer Commitment and Border

1. downloads only from this repository to stabilize GitHub Release, limiting jump sources, download size and waiting time.
2. SHA256 matches only downloaded version packages and does not require stable aliases in the list to be downloaded; duplicate entries or verifications do not match stop.
3. formally installs the unpackage to check the file path, check the package name/version/repository and call the distribution package migrationer. Dry-run did not implement these installation phases after the SHA256 verification.
The 4. migrationer first builds a snapshot and saves the package to DSH CLI after a durable directory, avoiding the next parse to a cleaned temporary file.
The 5. configuration of the existing hints, rules and other plugins is not rewrited; Purge's dependent version and access will be updated, and the file locking file is maintained by the DSH package manager.
6. exit code is a failure and temporary download will clean up and sustain the snapshot. Do not autoapply, do not restart DSH.
When 7. Windows is unpacked, the runtime path of the desktop CLI will be verified and modified, and the old connection verified to the same installation removed. MacOS and Linux continue to use relative links. Other targets or incomplete catalogues of entities report conflicts. The user copy/starter behaviour of the Linux host when read only is shown in the previous section. Do not commit to "Equiprs never write host catalogues".
8. SHA256 corresponds to Release TGZ; entry scripts and Bootstream are downloaded via this warehouse HTTPS Master without an independent signature guarantee.

## Issue #7: Mirror version missing

Log feature: `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, the only failure item is `@dsh-ops/bash-win32-x64@<版本>`, clearly for `version not present in registry manifest`.

npm is available at 0.2.1, npmmirror metadata is missing. This state will change and cannot be assumed permanently to be mirrored without it; each time the installation encounters this error, the official metadata is checked in real time.

Resumes are narrow: read the active source of the current profile; only the scope or default source is specified `https://registry.npmmirror.com/`, and this CLI will only be added when the official response package name, version, release time, SHA512 and the tarball source are complete `--config.@dsh-ops:registry=https://registry.npmjs.org/`Try again. Others rely on the original source; do not write `.npmrc`I don't know. Pnpm still checks its own release time, integrity and confidence strategy, and official packages do not necessarily allow installation.

Private/unknown sources do not retreat; real “publishing time”, integrity/trust errors do not retreat; official queries fail or retry fail, stop and do not continue to speculate.

For the first time, JSON installed a pre-executed DSH package manager and the plugin was not loaded and could not be repaired using the plugin. Select the npm official source to retest in the DSH installation dialogue box, or use this version of the independent installer. The direct switch to tarball may still fail at the host-dependent verification phase. Do not claim that we have modified the official DSH installation.

`HEAD https://github.com/... UND_ERR_DESTROYED` is a GitHub network problem. Keeps the complete dissensitization log to distinguish errors; toggle npm sources does not guarantee the repair of GitHub connection.

## startup alarm: Cannot find package 'dsh-purge'

Host initiates or panels:

```
dsh: warning: 1 entry did not activate
dsh-purge (dsh-purge): failed to import
Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dsh-purge' imported from <profile>
```

This error indicates that the current file cannot interpret an entry reference,** the error cannot be considered a duplicate **. An example of an upstream README historical independent package, if copied, may leave a manual entry pointing to the old package name; failure to rely on uninstalled, link failed, error selected or bookle not enabled may also cause import failure.

Check in the following order and do not unload reload or remove by prename prefix:

1. confirms the error-reporting process DSH, home, process, and the actually enabled bundle. Checks whether the profile depends, the actual package `package.json` and the link target exist. The name of the community package is `dsh-purge-community`; history relies on aliases `dsh-purge`, which are also supported if actually decrypted to the community package,** cannot be deleted by aliases**.
2. backups the `cordis.patch.yml`, `package.json` and the existing lock file before you modify. Keeps a complete error, enter ID, and resolves the path for checking and sharing the log pre-sensitization.
3. only moves this duplicate entry if it is confirmed that the buddle has provided the corresponding entry, profile has manually inserted the same entry. Merge all ** `config` (including hints, unknown fields and visible false/ empty strings)** with the id profile; if there is a conflict with the same name paragraph, the user will first decide which value to keep, and not overwhelm by default. If there are entry fields in the original entry that cannot be confirmed, retain and report without abandoning them.
4. only removes the inserted entry that has been identified as duplicate after checking that the configuration is maintained. A `insert` packaging may have other plugins that must be retained; empty packagings may only be removed if the packaging is empty. `dsh-purge-redteam*` etc. is a legal entry for the bundle,** which cannot be deleted by prefix** and does not modify the bundle source file in the installed package.
If the 5. only exists in a bookle, you can add profile over the same `id` in the profile and no longer add `insert` or `name`. The following are only examples of structures; the actual migration must be based on the full user configuration and not be covered by the following examples:

```yaml
- id: dsh-purge
  config:
    autoUpdateOnStart: false
```

6. checks the configuration of the final valid access, relies on resolution and retention, and it is up to the user to choose when to exit and reopen the DSH and not to restart automatically. In case of continued failure, a complete abnormal distinction between dependency, link, problem or service failure** cannot be identified with a duplicate entry and continues to be deleted**. In case of ambiguity, stop moving and keep backup and on-site.

The installation still refuses to move and retains the configuration when it encounters a manual entry that is not safe to judge; no automatic deletion logic is added here. For a more detailed description of the configuration, see [维护说明](maintenance-issue-53.md).

## failed, backup and rollback

- record failure phase, DSH/plugin version, profile, download source and backup id; hide user name, private address, token.
- download/validation failed to perform the migration and there should be no installation changes. The migration failed to keep a snapshot and the backup cannot be deleted.
- `purge-community backup` Visible Backup; `purge-community rollback <id>` back-roll plugin codes and portals to verify the snapshots and keep current user content. The original lock file is kept in a snapshot for verification and does not blindly cover the new dependence on other plugins.
If - fails to start the plugin, you can use `bin/community.js rollback <id>` of the certified distribution package to match the current CLI/home/profile. See [维护文档](MAINTENANCE.md).
- prohibits generic "rehabilitation" actions: delete all lock files, empty the global cache, close the minimumReleaseAge/trust/integrity, change the global source, automatically restart or reset the host patch.

<a id="cli-rollback"></a>
## CLI Rollback and Command Position

Back rolling restores the already available plugin version of the snapshot, which does not mean unmounting. There is no recoverable Purge package before the initial installation; CLI will clearly report errors; it cannot be written as " one key to return to uninstalled status " . The existing version of the upgrade/relocation snapshot was used to restore the old version.

If you have a panel, give preference to the backup in the "Purge Status Zoom Backup" to confirm the record for this installation. When the panel is not available, run the CLI currently installed in the profile using the following methods. `purge-community` is the bin within the profile, which is not guaranteed in the global PATH;** do not want `npm install -g` to supplement the command**.

CLI/Web (macOS, Linux; `dsh` command already available for Node 18 and this example; red team tools also need Z22.5):

```sh
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_PROFILE="${DSH_PROFILE:-web}"
export PURGE_DSH_CLI="$(command -v dsh)"
node "$DSH_HOME/profiles/$DSH_PROFILE/node_modules/dsh-purge-community/bin/community.js" status
```

`status` returns the `backups` array in the maintenance state. After selecting the actual `id`, replace `status` at the end of the same command with `rollback "实际备份ID"`; do not use the ID of example/ other example. Checking the back-roll version and the bookle, keep the new user configuration after the back-roll; the old process still needs to be restarted manually.

MacOS Desktop (the following examples are used for the installation of an implementable document still called `DeepSeek Harness`; the custom application path first changes `DSH_APP`, and the renamed executable must use the verified name in the application plist and cannot guess another installation):

```sh
export DSH_APP="${DSH_APP:-/Applications/DeepSeek Harness.app}"
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_PROFILE="${DSH_PROFILE:-desktop}"
ELECTRON_RUN_AS_NODE=1 "$DSH_APP/Contents/MacOS/DeepSeek Harness" "$DSH_HOME/profiles/$DSH_PROFILE/node_modules/dsh-purge-community/bin/community.js" status
```

Select the backup for this instance to replace the end of `status` with `rollback "实际备份ID"`. Here you can run maintenance commands using the Electron Node mode, without opening or restarting the DSH window. If the original installation is damaged, download and verify the distribution package by pressing README, unpacking it to the reserved recovery directory and replacing the plugin script path with `bin/community.js`; do not point to another home.

Windows Desktop: First click on the installer's error hint or actual installation position to determine the exe, and then just fill in the first line of the true path. Use a clear process to wait here, no use `& exe` After. `$LASTEXITCODE` Determines that the GUI subsystem has been completed.

```powershell
$DshExe = Read-Host '输入当前 DSH 的 exe 完整路径（不用加引号）'
if (-not (Test-Path -LiteralPath $DshExe -PathType Leaf)) { throw 'DSH exe 不存在' }
$env:DSH_HOME = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$env:DSH_PROFILE = if ($env:DSH_PROFILE) { $env:DSH_PROFILE } else { 'desktop' }
$PurgeCli = Join-Path $env:DSH_HOME "profiles\$env:DSH_PROFILE\node_modules\dsh-purge-community\bin\community.js"
if (-not (Test-Path -LiteralPath $PurgeCli)) { throw '当前 profile 未找到社区版 CLI；按说明使用校验后的恢复包' }
$PurgeLog = Join-Path $env:TEMP ('purge-status-' + [guid]::NewGuid().ToString('N'))
$PreviousElectronMode = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    $p = Start-Process -FilePath $DshExe -ArgumentList @(('"' + $PurgeCli + '"'), 'status') -Wait -PassThru -NoNewWindow -RedirectStandardOutput "$PurgeLog.out" -RedirectStandardError "$PurgeLog.err"
    Get-Content -LiteralPath "$PurgeLog.out", "$PurgeLog.err" -Encoding UTF8
    if ($p.ExitCode -ne 0) { throw "维护命令失败：$($p.ExitCode)" }
} finally { $env:ELECTRON_RUN_AS_NODE = $PreviousElectronMode }
```

Select a backup ID from the output; run the same paragraph after changing `'status'` from `-ArgumentList` to `'rollback', '实际备份ID'`. Only the backup ID of this instance in the output is accepted, without copying the example. CLI damages with the verified recovery package `bin/community.js`, still following the current example exe, home, process. Do not restart instead of user.

## Development and Acceptance

`node --test test/install-registry.test.mjs test/bootstrap-install.test.mjs` covers normal installation, precision error retest, private source, mixed error, official missing metadata, network failure, SHA256 stabilization aliases, temporary path and subprocess. `test/install-windows.ps1` validates entry parameters, path, exit status and environmental recovery in Windows PowerShell 5.1 and PowerShell 7. CI performs installation tests in Linux/macOS/Windows. The migration/rollback of real DSH isolation is recorded separately; none of these tests are a substitute for full Windows DSH UI/host patches.

## Windows returns when history really runs

Official Desktop is a GUI subsystem exe, PowerShell call operator not enough to prove the end of the installation. Installer waits for process to read the actual exit code and UTF-8 output before deleting the temporary script. CI adds a GUI subsystem test to delay reading Bootstream to prevent the recurrence of false success with MODULE NOT FOUND. The .NET compiler is not required for the production installation; the GUI test program is only developed/CI compiled.

The historical version is valid for signing the official Desktop 0.2.1-rc.2 running time, independent application copies, DSH HOME and user-data-dir validate downloads, installation, snapshots, rollbacks and settings in real Windows 11 professional editions (build 26300), PowerShell 5.1/7 returns to pass. This evidence does not represent experience with login, complete UI or all host patches. For more details. [1.6.10 记录](releases/1.6.10.md)I don't know.

1.6.14 Repair of MacOS CLI execution slot loss and increase of read-only host-status. For the current version, see [1.6.14 验收记录](releases/1.6.14.md), do not re-engineer the full interface for the historical Windows desktop acceptance cost version.

## 1.6.29: Rollback and Network

The panel rolls back through archive installation and validates the new process load, failing to restore the pre-cycle dependency map. The update agent only works on plugin requests and does not modify the system; token is sent only to GitHub API. Environmental variables are to be inherited by the actual host process. The old version is corrupted and the new version of the release package that can be verified is restored through the independent access; user settings or global caches are not deleted. Restrictions and methods of measurement are found in [维护说明](maintenance-issues-34-35.md).

## 1.6.39: Slow Net Update and Audit Owner

The archive budget is based on `PURGE_DOWNLOAD_TIMEOUT_MS` (default 180,000, range 30000-90000); the option `PURGE_GH_MIRROR` only transmits community TGZ, and the official summary is stopped if not available. Packaging root home needs to clearly serve UID/GID; do not expand permission or change global agency. For complete steps, variables and test boundaries see [维护说明](maintenance-issues-44-47.md). Do not restart automatically.

###52: Download failure and backup channel

`[download] stage=archive host=github.com transport=fetch attempt=1/3 code=…`. Up to two setch and one system curl; source, certificate and SHA256 will not be relaxed. Redownload the entry script and execute dry-run; save the failure phase and the error code, and do not paste the proxy password, complete environment variable or sign to download URL. For details see [下载诊断](maintenance-issue-52.md).

## 1.6.41: Update status check

Runn version is separated from current programme disk version; old pending Version does not represent current installation. Unknown versions or reading failures continue to alarm and installation failures will not be masked by successful inspection. When the old version is stuck, install a new version manually and re-open it manually; do not delete settings, update switches or restart automatically. For more details. [状态迁移与测试说明](maintenance-update-state.md)I don't know.

<a id="isolated-acceptance"></a>
Isolated acceptance of ## installation orders (2026-10-23)

The PR #78 candidate package added five actual CLI life cycle acceptances: official primarys, community pilots, original migration, community version upgrades and old aliases upgrades; each continues to test roll-backs, re-upgrades, failure recovery and subsequent user changes. See [PR #78 安装完整性记录](pr78-runtime-integrity.md) for a summary of the execution modalities, candidate packages and coverage not covered. These results cannot be a substitute for market interfaces, cold cache downloads or host function acceptances, nor can they eliminate the unresolved target identification problems of the PR.

Maintainer validates the installation protocol for this document with `scripts/check-install-instructions-runtime.mjs`. It requires a visible test run time, an official CLI of the same copy, an old version of the archive, a verified release archive and a test root directory; it does not accept the official application as a macOS test run time.

```sh
node scripts/check-install-instructions-runtime.mjs "$TEST_RUNTIME" "$TEST_DSH_CLI" "$LEGACY_TGZ" "$RELEASE_TGZ" "$TEST_FIXTURE_ROOT"
```

This is** the development acceptance order** and the variable must be the true path of the test resource, not the user installation order. Windows uses an independent Disktop copy, with a `.purge-install-test-fixture` tag for the root directory; testing does not start the desktop window. MacOS first creates a copy of the command line with `node scripts/prepare-install-cli-fixture.mjs "/测试源/Contents"`, then uses the output path. The source should be the ready test host and not the formal application of the package.

MacOS does not copy top-level `Info.plist`, does not create `.app` path, does not start with Finder, `open` or LaunchServices; locally developed signatures with a stand-alone identifier can only be used for newly created tests without modifying the official application or system security policy. Acceptance scripts are forbidden to write to the `/Applications`, default `.dsh`, DSH's Application Support and Log directories through the operating system sandbox, and all installation sub-processes inherit the limit. The DSH of the running user should not be returned with the " read-only when-run " option. If the test is blocked by the system, a copy of the test should be stopped and the isolation properties of the official application cannot be removed, the official application re-marked or the user reloaded.

Actual acceptance: MacOS / Windows 11, Electron 44.7.0, DSH CLI 0.2.1-rc.2, Community Version 1.6.47, Old Package 1.1.71. The two platforms cover official CLI initials, download community installers, dry-run and formal installation, old package migration, snapshot list and roll-back, check the package version, roundle and configurations before and after the migration, and verify the additional user configuration after roll-back retention installation. Use new ones for each scene `DSH_HOME` and can be initialised by CLI `web` Profile; this validates the CLI/Runtime and Installer path carried by Desktop,** does not represent a test of desktop login, market click process or host patch in this round.** Desktop profile for real users is still used `desktop`, do not copy receipt and inspection.

### Applied positioning boundary (PR#78)

`DSH_APP` / `DSH_EXE` is stopped when the target verification specified for `DSH_APP` has failed and will not automatically be replaced with another application. Maintains a parent directory that does not run through the mounted volume, work directory or any parameter; custom installation is requested to provide the actual path. When a visible request is automatically discovered, the known default location and system registration are still available, but multiple valid targets require user selection.

The structure subdirectories are run using the `process.arch` selection of the current execution process, without any cross-structure guess. The CLI after Windows unpacks directly uses `resources/runtime` or its subdirectories under the same installation. The relative links to other platforms point directly to a valid framework subdirectories. There are real directories or links to other valid directories; conflicts are clearly reported and not automatically covered. See [PR #78 验收记录](pr78-runtime-integrity.md) for the scope of measurements and repeat steps.

### Windows original path upgrade (#413)

** Move first, upgrade DSH. ** On the unpacked desktop end with an old version of Purge, update first to the version containing [PR #416](https://github.com/kingcharleslzy-ai/dsh-purge/pull/416), click "Application" once, confirm that the status page has no old connection or migration error, and then exit completely by hint. Updating the plugin file alone does not ensure that the old connection is removed. This should also be checked before manual coverage with an official installation.

The old absolute directory link points to the new directory after the installation moves the old directory. Host Windows x64 Upgrade from 0.2.2-rc.5 to 0.3.0-rc.1 with an official signature installation path to empty a new set of runtimes that retain the old connection, leaving 6200 files and pnpm entrances for both the moving and unconnected groups. This updates the interface in an inoperable application against the updated parameters using the installer.

If the old connection target is abnormal, directory is missing or CLI cannot be identified, keep the wrong path and version and suspend the upgrade. Do not recur to delete the connection. The emptied runtime still needs to be restored with the corresponding version and structure of the official signature installer, and the migration function will not be empty to complete the file.

The floating download address of ### old profile blocked other plugins (#164)

Symptoms are `releases/latest/download` for Pnpm when another plugin is installed. Disables on the plugin page will only change the loading status, and the problem depends on it.

Once a distribution package containing this restoration has been obtained and checked with SHA256 above, `bin/community.js migrate <已校验的本地 tgz 路径>`, which was removed from the package, is used to transport the original file. Keep the original DSH HOME and DSH PROFILE. The migrationr will replace the old floating address identified on this project with a permanent in-house archive and the disabled plugin will continue to be disabled. The migration failure restores the original list; if an error is made, the reported error is retained for diagnostic purposes.

### Windows official desktop update interface (main branch)

After DSH has confirmed the installation of the official desktop update, the community version will look for the handing over assistant in the desktop and web profile, compatible with the two package names `dsh-purge-community` and `dsh-purge`. The normal single file update will first compare SHA512, the target version and the Authenticode publisher of DeepSeek to the official updateer, awaiting the normal exit of the desktop before running the installation. The whole process does not automatically rewrite the updated host.

If the updated version remains unchanged, you can view the last record of `<DSH_HOME>/logs/official-installer/update-*/result.jsonl`. `waiting-for-exit` indicates that the assistant is still waiting for the original desktop process to exit, that `failed` will record the reason for the failure, that `installed` indicates that the installation returned successfully and that the FileVersion of the target EXE meets expectations. Subcontracting and power-driven installation is handled directly by the DSH official updateer.

### workspace speaking rights

The new session follows the permissions chosen by the host and user. Default retention of DSH document fences, subprocess sandboxes and clearance checks related to extension of authority. The previously visible selection of permissions to overwhelm patches is still determined by `tuning.extraPatches`.

Upgrade post-Application, exit normally and open DSH manually. Moves with `.dshpurge.bak` as the baseline next to the host file, repeats the old patch and compares it to the current content, and only withdraws the permission changes that can prove to be a plugin. Keeps other certified patches and user program; does not rewrite the saved permissions selection of history sessions. If you encounter a missing backup, link or unattributable change, look at the path and error in the patch in the details, and keep the file and back up for comparison.

Permissions are subject to simultaneous examination of document tools and command subprocesses. DSH 's Workspace Writing ' also allows the host to clearly specify additional repertoires and temporary platform catalogues to verify the location outside of these directories when crossing the border.
