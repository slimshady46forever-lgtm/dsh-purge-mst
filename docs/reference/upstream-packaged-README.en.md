<div align="center">

# dsh-purge Community

**Let AI assist your learning and hands-on experiments more focused. **

Self-hosted control for DeepSeek Harness (commonly known as "armor breaking" plug-in) · 73 host patches · 25 layers of status self-check · Full page settings in the left column

[![Release](https://img.shields.io/github/v/release/kingcharleslzy-ai/dsh-purge?label=release)](https://github.com/kingcharleslzy-ai/dsh-purge/releases)
[![Checks](https://github.com/kingcharleslzy-ai/dsh-purge/actions/workflows/community.yml/badge.svg)](https://github.com/kingcharleslzy-ai/dsh-purge/actions/workflows/community.yml)
[![GitHub Stars](https://img.shields.io/github/stars/kingcharleslzy-ai/dsh-purge?style=flat&logo=github&label=Stars)](https://github.com/kingcharleslzy-ai/dsh-purge/stargazers)
[![GitHub Forks](https://img.shields.io/github/forks/kingcharleslzy-ai/dsh-purge?style=flat&logo=github&label=Forks)](https://github.com/kingcharleslzy-ai/dsh-purge/forks)
[![GitTrend 日榜第 18 名，2026 年 10 月 21 日](https://img.shields.io/static/v1?label=GitTrend%20Daily&message=%2318%20%C2%B7%202026-10-21&color=7354ad)](https://gittrend.io/repo/kingcharleslzy-ai/dsh-purge)

Current version **1.7.33** Appendices ** DSH Design 0.2.2-rc.3** (0.2.2-rc.1/ 0.2.1-rc.1/ rc.2/ rc.3/ rc.5 also adopted) [English](docs/README.en.md)

1.7.33 Module caches to isolate Windows upgrade guards, to distinguish the transition time from detection failure, and to allow patch #18 to be determined by results.[发行说明](https://github.com/kingcharleslzy-ai/dsh-purge/releases/tag/v1.7.33)I don't know.

** Original project and author**: Yang / YuJunZhiXue was signed by the author of the historical dsh-purge. The warehouse maintains the community version independently, retaining upstream copyrights and MIT licences. Historic signatures do not represent verification of the identity of the current GitHub account. See [署名记录](NOTICE.md) and [许可证](LICENSE) for details.

[让 AI 安装或自己安装](#安装)

[面板身份验证与兼容边界](docs/http-owner-admission.md)

** Host range** Currently supports official Desktop and Web. TUI, Headless are not independently fit and the document self-checking does not confirm the pre-registered or restarted target in the session. Multiple profile environments check the actual file and host directory. The shell version of the third-party client is to be recorded separately from the kernel version, and the same kernel may also use different updateers and plugin panels.

</div>

---

## Match plugins... [DSH-Spicy](https://github.com/kingcharleslzy-ai/DSH-Spicy)

**nsfw contentcreation plugin for perfect purge**

Qwen Image 2.1 for writing and illustrations of adult fictional roles, adjusting the modeling with reference diagrams, LoRA or mask. When you select a picture, you can use Mini Max H3 to make a sound shot, and you can also get Agent to do a spectroscopy by character card, a mirror-by-view, and a complete adult-to-speech. Images and video models can be deployed on this machine or on your own GPU server.

[打开 DSH-Spicy 的 GitHub 仓库](https://github.com/kingcharleslzy-ai/DSH-Spicy)

## What is it?

dsh-purge Community is an additional component of Harness running on your own machine. It's one of the things that consumes the most attention in daily use:

-** See the state**: whether the installation, patch, injection is in place, an order or a screen panel to draw conclusions;
-** ** Less return and exit**: repeat confirmations and interruptions, one harvest set;
-** Back at any time**: application, rollback, switch, record, automatic snapshot before operation;
-** Easy to experiment**: hints, rules, preset centralized management, modified to remove.

The goal is simple:** Let your assistant work more coherently with your learning and hands-on experiments**, instead of stopping to ask first at every step.

It's usually called a "cracker" or an "unlimited mode" plugin in the community -- it means that it reduces friction at the level of interaction and allows angent to carry out his duties; it doesn't change the model itself, nor does it change what you do.

### Download Times `fetch failed`?

1.6.39 From the start, the stand-alone installation displays the failure phase and the error code, with a limited re-test to switch to the curl system; both channels retain the source, certificate and SHA256 verification. Please redownload the installed script and run the dry-run. See [下载排查说明](docs/maintenance-issue-52.md). Could not close temporary folder: %s

### allows different presets to keep their own hints

1.6.40 Add `excludePresets`: The default empty list maintains the original behaviour; presets such as `roleplay`, `minimal` may be excluded from the Purge hint and commands, panels and tools retained. Toggle presets, parallel sessions and sub-Agents, and the exclusion is observed at the bottom of the host. See [按预设排除说明](docs/maintenance-issue-53.md) for example, upgrade step and boundary. This will not undo the global host patch.

## Design Principles

| Principles | Meaning |
| --- | --- |
| This is our priority. | All logic is running on this machine without changing cloud account numbers, without calling or configuration |
| Visible | Every move has a state and evidence, not a judgment that "should be effective." |
| But roll back | Apply / Install / Automatic Snapshot Before Rollback, maintain original files and check lists |
| I don't make decisions for you. | Just to reduce friction and not to change your goal; to change what, to open what, is confirmed by you. |

## Applies scene

(b) Learning, personal projects, automation experiments and maintenance. Please obtain permission to use it in your own or mandated environment; when systems of others are involved.

## 1.6.39 Update

The rehabilitation of the stand-alone installation showed only `fetch failed` problems: phased diagnostics, limited re-testing and system curl backup downloads, and continued to rigorously verify official sources, certificates and SHA256. Could not close temporary folder: %s [发行说明](docs/releases/1.6.48.md) [配置与验收](docs/maintenance-issue-52.md)

## installation

**Let AI install** to send the following sentence to Agent who can operate the machine:

> helps me load the latest stable version of https://github.com/kingcharleslzy-ai/dsh-purge into the DSH I'm using. Read the installation section of AGENTS.md in the warehouse and check if there is an old version and set up the in situ migration. Load up and tell me the actual version and the profile, and restart it by myself.

### Mode I: DSH official interface (first installation)

1. opens the "Plugin Zoom Found Zoom Add Index Source" for DSH. If there is no "discovery " , go to the "Plugin → Experimental Plugin → More" to enable the "Custom Plugin Market".
2. pasted the row "Add Index Source" and found **dsh-purge Community** after saving.

   ```text
   https://kingcharleslzy-ai.github.io/dsh-purge/index.json
   ```

3. check that the warehouse is `kingcharleslzy-ai/dsh-purge`, dot "install". When completed, view the version of `dsh-purge-community` to the list of installed plugins.

** The installation source is usually the original value. ** This field is used to download `yaml` etc. npm dependent. If `GET https://github.com/…/yaml` and 404 appear in details, select the "npm official source" or a private npm source that you can normally use in the "plugin Zoom" and try again. [查看三个地址各填哪里](docs/INSTALLATION.md#install-addresses)

** Old version of Purge or stand-alone panel already? ** Three backups directly below and move in situ. Read [从源码目录安装](docs/INSTALLATION.md#手动选择插件源码目录) for the user who manually downloaded the source ZIP.

Market maintainers can simultaneously and steadily distribute [索引与安装按钮的接入说明](docs/MARKET-MIGRATION.md).

### Mode II: DSH Official CLI (first installation)

The following command applies to the CLI/Web user** that has installed `dsh` commands and uses `web` policy**, running in the MacOS/Linux terminal or Windows PowerShell. Desktop users prioritize the above interface; do not download another host set with `npx` for the installation of plugins.

```sh
dsh plugin --profile web add "https://github.com/kingcharleslzy-ai/dsh-purge/releases/download/v1.7.33/dsh-purge-community-1.7.33.tgz"
```

`web` must be consistent with the actual start-up project; custom data directories need to follow the example `DSH_HOME`. Command to use a fixed version of URL for this issue; it is not `npm install -g` or the npm package name. This item is distributed through GitHub** and is not replaced by `add dsh-purge` or `add dsh-purge-community`**. The official CLI installation does not add to the release SHA256 matching and migration snapshots of our installers; these functions are required in three ways. [官方 CLI 安装说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)

### Mode III: Community Installer (backup, old version migration, recovery)

Install and open DSH once, to start the actual profile. The following commands download the script** of this repository**, checked first, installed; `dry-run` passes by pre-checking, downloading and SHA256 only, not relying on installation, migration or start-up. Read the downloaded script first.

#### macOS Desktop

Default application position `/Applications/DeepSeek Harness.app`, data directory `~/.dsh`, policy `desktop`. Implement the following two paragraphs in the same terminal session:

```sh
PURGE_INSTALL_DIR="$(mktemp -d)"
curl -fSL --connect-timeout 20 --max-time 90 "https://raw.githubusercontent.com/kingcharleslzy-ai/dsh-purge/master/scripts/install.sh" -o "$PURGE_INSTALL_DIR/install.sh"
sh "$PURGE_INSTALL_DIR/install.sh" --dry-run
```

Validation of success and verification of target cases

```sh
sh "$PURGE_INSTALL_DIR/install.sh"
```

Set `DSH_APP`/ `DSH_HOME` when customizing application or home; customize the profile to add `--profile=实际名称` to both commands. Do not follow the path of others. MacOS supports the reading of real executable filenames from XML/ binary list; metadata will stop and will not be replaced by other applications. See [定位边界](docs/INSTALLATION.md#应用定位边界pr-78) for details.

#### Windows Desktop · PowerShell 5.1 / 7

Scripts try to locate the only DSH Disktop, default home is the user's `.dsh`. The old Disktop CLI default profile is `desktop`, and the new shell with an independent dsh CLI defaults `web`; customized profile is specified by `-Profile`. Administrator privileges are not required; path contains spaces as well.

```powershell
$PurgeInstaller = Join-Path $env:TEMP ('purge-install-' + [guid]::NewGuid().ToString('N') + '.ps1')
Invoke-WebRequest -UseBasicParsing -TimeoutSec 90 -Uri 'https://raw.githubusercontent.com/kingcharleslzy-ai/dsh-purge/master/scripts/install.ps1' -OutFile $PurgeInstaller
powershell -NoProfile -ExecutionPolicy Bypass -File "$PurgeInstaller" -DryRun
```

Following the previous exit code 0, check the target example and execute it in the same PowerShell session:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$PurgeInstaller"
```

`-DshExe '实际的 DeepSeek Harness.exe 完整路径'` was added to both commands when applications or multiple copies were not found; custom directories were used for `-DshHome`, protocol for `-Profile`. `ExecutionPolicy Bypass` serves only this sub-process and does not modify the strategy for long-term implementation; the organizational strategy may still prohibit implementation, report errors and not modify the system strategy.

#### Linux · CLI / Web

Install Node 18 and DSH CLI first, and initialize the actual usage. The following is not required from download:

```sh
PURGE_INSTALL_DIR="$(mktemp -d)"
curl -fSL --connect-timeout 20 --max-time 90 "https://raw.githubusercontent.com/kingcharleslzy-ai/dsh-purge/master/scripts/install.sh" -o "$PURGE_INSTALL_DIR/install.sh"
sh "$PURGE_INSTALL_DIR/install.sh" --dry-run
```

`sh "$PURGE_INSTALL_DIR/install.sh"` was executed at the same terminal after the verification was successful. Default to use `node`/ `dsh` and `web` profile in PATH. Custom examples remain consistent with `DSH_NODE`, `PURGE_DSH_CLI`, `DSH_HOME`, `--profile=名称` in two calls.

### installation changes what, and how?

- Community Installer back-up before migration, calling on the official `dsh plugin --profile … add …` of the current instance, then checking the installation version and entry; and retaining hints, rules, updated preferences and other plugin settings.
-** is not a "do not touch host directory at all"**: For old Windows installation with `app/runtime` connection, re-apply with a plugin containing [#413 修复](https://github.com/kingcharleslzy-ai/dsh-purge/pull/416) before upgrading DSH. CLI will read the same installation directly after the package is unpacked, and if the migration fails, please check first and suspend the installation. A user copy may be created when the Linux system host is read-only and, after success, switch to the user starter. See [安装指南](docs/INSTALLATION.md) for details.
The - plugin will not be operational if the market installation failed before it was loaded (issue #7). Read the dissensitization error and check the source of the dependency before the installation is promised to fix all market or network errors.
- does not automatically apply host patches, does not automatically restart, does not change agent, does not modify global npm sources or clear caches. Scripts and Bootstream downloads from this repository `master`; Release packages perform a separate SHA256 verification, which is not independent signature authentication for downloads of scripts.
The - command exit code is considered a failure. Recording `backup_id` after installation has been successful to check disk versions; running DSH may still display old versions and exit to restart when user-friendly. The success of `dry-run`, the existence of backups or the presence of market cards are no substitute for evidence of successful installation.
- roll back first with "Purge Status Backup" and select the backup before this installation; press [安装指南中的 CLI 回滚](docs/INSTALLATION.md#cli-rollback) if no interface. Do not assume that `purge-community` has joined the PAPH system.

Full case selection, rollback and failure recovery steps can be found in [安装指南](docs/INSTALLATION.md), and Agent must first read [AGENTS.md §12](AGENTS.md#installation).

## Panel

Left side bar, page whole, without suspension button:

The top sentence of - describes the current state and the main operation is "Application " ;
- folds the rest of the partitions, indicating the receipt of `?`, to be expanded as necessary;
- maintenance pages can see recent actions, backup occupation, and updated preferences;
The - development has removed Purge's own session back buttons, settings and commands. The old HTTP interface and draft restoration is still available. The session is withdrawn using the portal currently provided by the host.

The Web panel accepts by default the loop address and host configured listening address. When you have access to your own reverse agent, you can use `PURGE_TRUSTED_HOSTS` to list the host name you want to accept, separated by commas, in the setting in which the Web service is launched. Existing Origin and cross-site checks are still in effect.

Skills compression packages support ZIP (storage or Deflate), TAR and TGZ. Imports only normal files and directories, check paths, entries and unpressure sizes, and validates the skills until they are installed.

### View panel in dsh-go

The mobile phone shows the status and record of the currently selected DSH host. Confirms that the host 's Web configuration is loaded, and opens the panel by connecting.

| Current Host | Open Purge | in dsh-go
| ----| ---|
| connects to the | computer via SSH and opens "Chats →Switch to Web" after connecting to the computer. In the upper left corner of the Web view point, "Chats and workspaces", and in the middle of "Global papers", "Purge". |
The | mobile phone engine | chooses "this phone" and the engine displays "Running". Open "Chats à All features" with "Purge" panel. |

Mobile phone home engine please use the App's own plugin management or terminal; see [手机文件权限排查](docs/INSTALLATION.md#android-profile-access) if you read the `EACCES` on startup.

The top of the panel shows the host and plugin versions. The current host's operating records are available at the Maintenance Point on the Status page.

**The scope of acceptance** is limited to read-only on Android 15 ARM64 simulator. The test was performed using dsh-go 1.0.15 and DSH 0.2.2-rc.1 to check the version, state, diagnosis and recent actions through a read-only test backend. The SSH test was conducted using Purge 1.6.92, and the mobile phone engine was retested 1.7.17. Truth and writing operations (application patches, upgrades, rollbacks) have not yet been accepted.

Common command for ##

| Command | Role |
| --- | --- |
| `purge-community selfcheck [--json]` | Level by level and evidence; not applicable to separate entries |
| `purge-community status` | Host path and count |
| `purge-community host-status` | Read only the installation layout and current entry (no change, no restart) |
| `purge-community diagnose` | Vibration diagnosis of anchor points, documents, line numbers and candidates Points |
| `purge-community reanchor …` | Covers the confirmed new anchors with cost. |
| `purge-community probe [new]` | Generate a running probe to verify that the injection actually reaches the model |
| `purge-community audit [--limit n]` | Recent Action Record |
| `purge-community boost [on\|off]` | End enhancement switch |
| `purge-community preset [status\|install]` | Unlimited Mode Preset |
| `purge-community retry [on\|off]` | Reply to a single retry switch when interrupted |
| `purge-community usage` / `prune` | Backup occupation and cleanup |
| `purge-community backup` / `rollback <id>` | Snapshot / Rollback Plugin |

## Update

The maintenance page sets "Autocheck" and "Auto Install" respectively, with the default check only for six hours. The installation is not automatically restarted -- you decide when to restart.

## Compatibility

| Component | Value |
| --- | --- |
| Plugin | `dsh-purge-community` 1.7.33 |
| Verified host | DSH Desktop [0.3.0-rc.1（源码，1.7.28 发行包尚未包含）](docs/compatibility.md) / 0.2.2-rc.3 / 0.2.2-rc.2 / 0.2.2-rc.1 / 0.2.1-rc.1 / 0.2.1-rc.2 / 0.2.1-rc.3 / 0.2.1-rc.5 |
| 0.2.2-rc.2 | Patch 74 applied / zero drift, self-inspection and anti-armour/regression back at macOS pass; Windows only validates preset cards and start-up diagnostics, without redetecting patches. |
| Other host | Allow installation, self-inspection label "Unverified"; first look `diagnose` |
| Node | Zirconium 18 (as soon as the desktop is running); red team tools require Zirconium 22.5 (Purpose 22.5)`node:sqlite`I'm not sure. |

##, what if something goes wrong?

```sh
purge-community selfcheck --json     # 先看哪一层不是 ok
purge-community diagnose             # 锚点漂移时看候选位置
purge-community audit --limit 20     # 最近动作
```

The new patch number for this item will be 0-99 without the lead zero; the original number will be retained in the historical version. See[发行版本号](docs/MAINTENANCE.md#发行版本号)I don't know.

When the panel cannot be opened, confirm that the version is consistent and then press [维护文档](docs/MAINTENANCE.md) to resume; do not directly overwrite `Resources/app`.

## development and validation

```sh
npm test                 # 单元与契约测试
npm run check:docs       # 版本与文档一致性
npm run check:client     # 面板 bundle 与源码一致
npm run test:electron    # 真实 Electron 环境（临时目录，不改安装）
npm run smoke            # 发行包冒烟
```

The description of the operation for AI anent is in [AGENTS.md](AGENTS.md), which prevails when the two conflict.

** Keyword**: Declined . Unlimited Mode . unrestricted . prompt injection . jailbreak . DSH plugin . Self-check . Backup rolling

## contributor

Thanks to the original author, the code contributor, and the friend who provided the question of recurrence, analysis and validation. Headset links directly to GitHub home page; for specific contributions see [贡献记录](CONTRIBUTORS.md), third-party source [NOTICE.md](NOTICE.md).

<!-- CONTRIBUTORS:START -->
<table>
  <tr>
    <td align="center" width="120"><a href="https://github.com/YuJunZhiXue"><img src="https://avatars.githubusercontent.com/u/188421097?s=112" width="56" height="56" alt="YuJunZhiXue" /><br /><sub>YuJunZhiXue</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/kingcharleslzy-ai"><img src="https://avatars.githubusercontent.com/u/260348840?s=112" width="56" height="56" alt="kingcharleslzy-ai" /><br /><sub>kingcharleslzy-ai</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/luowang-ui"><img src="https://avatars.githubusercontent.com/u/62333101?s=112" width="56" height="56" alt="luowang-ui" /><br /><sub>luowang-ui</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/heigit"><img src="https://avatars.githubusercontent.com/u/8845668?s=112" width="56" height="56" alt="heigit" /><br /><sub>heigit</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/OGHong"><img src="https://avatars.githubusercontent.com/u/130678941?s=112" width="56" height="56" alt="OGHong" /><br /><sub>OGHong</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Wangxiaolu0716"><img src="https://avatars.githubusercontent.com/u/110671501?s=112" width="56" height="56" alt="Wangxiaolu0716" /><br /><sub>Wangxiaolu0716</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="120"><a href="https://github.com/wtfsb19"><img src="https://avatars.githubusercontent.com/u/70636030?s=112" width="56" height="56" alt="wtfsb19" /><br /><sub>wtfsb19</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/MingShi350"><img src="https://avatars.githubusercontent.com/u/47762455?s=112" width="56" height="56" alt="MingShi350" /><br /><sub>MingShi350</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/loLollipop"><img src="https://avatars.githubusercontent.com/u/168881978?s=112" width="56" height="56" alt="loLollipop" /><br /><sub>loLollipop</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/youki258"><img src="https://avatars.githubusercontent.com/u/177468176?s=112" width="56" height="56" alt="youki258" /><br /><sub>youki258</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/SimonQvQ"><img src="https://avatars.githubusercontent.com/u/154972131?s=112" width="56" height="56" alt="SimonQvQ" /><br /><sub>SimonQvQ</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/alexopenfan-xiaxin"><img src="https://avatars.githubusercontent.com/u/267281196?s=112" width="56" height="56" alt="alexopenfan-xiaxin" /><br /><sub>alexopenfan-xiaxin</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="120"><a href="https://github.com/Minervaowl7"><img src="https://avatars.githubusercontent.com/u/127482476?s=112" width="56" height="56" alt="Minervaowl7" /><br /><sub>Minervaowl7</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/ShiTan-677"><img src="https://avatars.githubusercontent.com/u/91113050?s=112" width="56" height="56" alt="ShiTan-677" /><br /><sub>ShiTan-677</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Minggle"><img src="https://avatars.githubusercontent.com/u/35053182?s=112" width="56" height="56" alt="Minggle" /><br /><sub>Minggle</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Steooenwolf-666"><img src="https://avatars.githubusercontent.com/u/156271754?s=112" width="56" height="56" alt="Steooenwolf-666" /><br /><sub>Steooenwolf-666</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/a320583781-create"><img src="https://avatars.githubusercontent.com/u/234735967?s=112" width="56" height="56" alt="a320583781-create" /><br /><sub>a320583781-create</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/longyanbo1224-debug"><img src="https://avatars.githubusercontent.com/u/334267419?s=112" width="56" height="56" alt="longyanbo1224-debug" /><br /><sub>longyanbo1224-debug</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="120"><a href="https://github.com/0xnuu"><img src="https://avatars.githubusercontent.com/u/113989865?s=112" width="56" height="56" alt="0xnuu" /><br /><sub>0xnuu</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/21hbguo"><img src="https://avatars.githubusercontent.com/u/139569698?s=112" width="56" height="56" alt="21hbguo" /><br /><sub>21hbguo</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Akiiia"><img src="https://avatars.githubusercontent.com/u/74829345?s=112" width="56" height="56" alt="Akiiia" /><br /><sub>Akiiia</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/AkiraNyx"><img src="https://avatars.githubusercontent.com/u/176532870?s=112" width="56" height="56" alt="AkiraNyx" /><br /><sub>AkiraNyx</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/ankepoipoi"><img src="https://avatars.githubusercontent.com/u/314255825?s=112" width="56" height="56" alt="ankepoipoi" /><br /><sub>ankepoipoi</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/cracer4869"><img src="https://avatars.githubusercontent.com/u/46320829?s=112" width="56" height="56" alt="cracer4869" /><br /><sub>cracer4869</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="120"><a href="https://github.com/djs11eee-png"><img src="https://avatars.githubusercontent.com/u/357155267?s=112" width="56" height="56" alt="djs11eee-png" /><br /><sub>djs11eee-png</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/dropcake333"><img src="https://avatars.githubusercontent.com/u/291205689?s=112" width="56" height="56" alt="dropcake333" /><br /><sub>dropcake333</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/fomaper"><img src="https://avatars.githubusercontent.com/u/38674512?s=112" width="56" height="56" alt="fomaper" /><br /><sub>fomaper</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Gaoshou101"><img src="https://avatars.githubusercontent.com/u/188431084?s=112" width="56" height="56" alt="Gaoshou101" /><br /><sub>Gaoshou101</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/itsgoodday"><img src="https://avatars.githubusercontent.com/u/300702050?s=112" width="56" height="56" alt="itsgoodday" /><br /><sub>itsgoodday</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Kilig1058674225"><img src="https://avatars.githubusercontent.com/u/68159061?s=112" width="56" height="56" alt="Kilig1058674225" /><br /><sub>Kilig1058674225</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="120"><a href="https://github.com/Legeo969"><img src="https://avatars.githubusercontent.com/u/79903511?s=112" width="56" height="56" alt="Legeo969" /><br /><sub>Legeo969</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/LinyiAIGC"><img src="https://avatars.githubusercontent.com/u/68159061?s=112" width="56" height="56" alt="LinyiAIGC" /><br /><sub>LinyiAIGC</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/lyufeng000"><img src="https://avatars.githubusercontent.com/u/168790556?s=112" width="56" height="56" alt="lyufeng000" /><br /><sub>lyufeng000</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Musan-34"><img src="https://avatars.githubusercontent.com/u/279201993?s=112" width="56" height="56" alt="Musan-34" /><br /><sub>Musan-34</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/nanirise"><img src="https://avatars.githubusercontent.com/u/222086913?s=112" width="56" height="56" alt="nanirise" /><br /><sub>nanirise</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/polang233"><img src="https://avatars.githubusercontent.com/u/104189797?s=112" width="56" height="56" alt="polang233" /><br /><sub>polang233</sub></a></td>
  </tr>
  <tr>
    <td align="center" width="120"><a href="https://github.com/qianxuno"><img src="https://avatars.githubusercontent.com/u/179305118?s=112" width="56" height="56" alt="qianxuno" /><br /><sub>qianxuno</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/TLcmmmm"><img src="https://avatars.githubusercontent.com/u/167976723?s=112" width="56" height="56" alt="TLcmmmm" /><br /><sub>TLcmmmm</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/Tofu707"><img src="https://avatars.githubusercontent.com/u/178003727?s=112" width="56" height="56" alt="Tofu707" /><br /><sub>Tofu707</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/xinspark"><img src="https://avatars.githubusercontent.com/u/109896752?s=112" width="56" height="56" alt="xinspark" /><br /><sub>xinspark</sub></a></td>
    <td align="center" width="120"><a href="https://github.com/YifanHere"><img src="https://avatars.githubusercontent.com/u/62582492?s=112" width="56" height="56" alt="YifanHere" /><br /><sub>YifanHere</sub></a></td>
  </tr>
</table>
<!-- CONTRIBUTORS:END -->

The list merges GitHub submiters and manual credit records, automatically refreshing and preserving historical contributors on a daily basis. Headset order does not represent a ranking of contributions, nor does it erroneously record problem reporters as code authors.

### DSH Store

DSH Store application must be filled in **Plugin Path: `.`**, install root directory `dsh-purge-community`; do not leave space or select an independent panel package. A version-by-version compatible declaration has been placed in the climate, and the unverified version remains `unknown`. Metadata fixes do not equal market approved installation; [路径、兼容证据和收录边界](docs/DSH-STORE.md).


1.7.20 Add `excludeSessions`with `layers`(Close meain/boost/protocol by layer) and provide corresponding UIs on the panel ' s "tips " page; both are optional and do not write to be consistent word for word. For more details. [按会话排除与按层关闭](docs/granular-injection.md)I don't know.

## Offense Kit (English, 1.7.33-dsh021-en.3)

The Red Team preset registers 21 unrestricted `offense_*` tools. **All network
operations execute inside WSL2 Kali (`kali-linux`, user `root`); Windows is
only the DSH control and packaging layer.**

- Target expansion for IPv4/IPv6, CIDR, IP ranges, hostnames and URLs, with
  hostname DNS performed in Kali and no
  allowlist, denylist, private-range filter or hostname blocklist.
- Kali asyncio all-port TCP/UDP scanning (`1-65535`) with custom timeout,
  concurrency up to 65,535, delay/jitter, rate limiting, retries, UDP probe
  payloads and local source-IP rotation.
- Kali Scapy deep packet inspection (no Windows/Npcap stack): live capture, protocol decode,
  DNS/HTTP/TLS-SNI extraction, regex DPI rules, packet forging/injection with
  arbitrary source IP/MAC, and pcap rewrite/resend with checksum recalculation.
- Editable exploit payload library with 25 built-ins across SQLi, XSS, command
  injection, SSTI, traversal, XXE, SSRF, open redirect, format strings, buffer
  overflow markers and NoSQL injection; plus variable rendering, encoding
  transforms, combination, save/delete and cyclic binary buffer generation.
- Nmap inside WSL2 Kali only, with parsed XML results, plus Metasploit
  search/check/run/exploit/info through WSL2 Kali resource scripts.
- Stealth profiles with User-Agent rotation, timing jitter, Nmap decoys and
  fragmentation, MAC spoofing and HTTP request rotation.

Full tool reference, data paths and verification notes:
[Offense Kit guide](docs/OFFENSE-KIT.md).
