# install or relocate Purge from the plugin market

`https://kingcharleslzy-ai.github.io/dsh-purge/index.json`, search `dsh-purge-community`, check that the author is `kingcharleslzy-ai`. If it enters the third-party market, the version given and the source of the installation are checked. When the card is obsolete or cannot be searched, the above index can be added directly. [安装窗口填写示例](INSTALLATION.md#install-addresses)

## How third-party markets follow steady distribution

-** docking DSH index**: For each refreshing, match the full package name `dsh-purge-community` with `repository.url` from the above index `plugins`. Select a stable version of the target host compatible with `source.url`, complete `source.commit` and `engines` recorded in the same article**. There are other plugins in the directory, which cannot be used as a community version.
-** Display TGZ Install button**: Read tag from [GitHub 最新稳定发行](https://github.com/kingcharleslzy-ai/dsh-purge/releases/latest) when refreshing, select TGZ with the same version number in the distribution, and give its full download address to DSH. Use the corresponding tag when the user specifies the version. Long-term admission is requested to link to the distribution page or to re-convey it when refreshing; a copy of a README version of the command is installed as a permanent entry.
-** Retain replicable installation source**: pass fixed version TGZ or fixed submission to DSH. Write `releases/latest/download/…` directly into the profile will leave a floating dependency, and pnpm may re-request it when later offline installation of other plugins. [已有浮动依赖的迁移说明](INSTALLATION.md#旧-profile-的浮动下载地址阻塞其他插件164)

## is loaded with old versions: move directly without unmounting

The market tip “dsh-purge installed” does not represent that the community version is already installed. Both packages follow the same entry ID, force the simultaneous use of conflict. Please use [README 的 macOS / Windows 安装入口](../README.md); it will verify the source with SHA256, back up and move to the current profile. ** Do not unmount, delete or empty the DSH HOME first. **

1. confirms target DSH, data catalogue and profile. Runs the `--dry-run` (Windows `-DryRun`) check for the installer; paths are not only specified. Do not copy the directories of other users.
2. removes dry-run for migration. Other installation operations need to be completed earlier; no chats need to stop or automatically restart DSH.
The 3. installer retains a hint, rules, updated preferences, privileges, other plugins and old package files. Toggle only the Purge bookle and the recognized old package `name` references, and the configuration values and notes remain.
4. successfully recorded `backup_id`. User-friendly exit manually to restart and check loaded versions; installation, application of host patches, restart are three independent actions, the latter two are not automatically executed.

### Agent, you have to be careful.

- 官方宿主 CLI 的安装规则一致，但第三方市场可能增加目录筛选、重复安装保护、来源转换和加载验证。市场网页列出插件，不等于其 `index.json` 包含该插件。
- 缺少 npm 发布不等于没有安装包。独立索引是 <https://kingcharleslzy-ai.github.io/dsh-purge/index.json>，Git 版本固定完整提交 SHA。第三方索引遗漏应修生成器，不能伪造 npm 元数据或降低完整性校验。
- 迁移仅识别 `dsh-purge`、redteam、presets、store、ui 的标准入口。手动 `insert`、未知 ID、动态包名、错误 YAML 保持失败并恢复依赖；报告具体入口冲突，不能删参数或盲目禁用来消除错误。
- `migrated_references` 是实际改写的包引用数量。0 不代表失败：没有显式旧包覆盖时无需改配置。成功后还需检查启用列表只有社区包、配置合成无重复 ID、用户配置值仍在。
- 回滚使用 `purge-community rollback <backup_id>`，恢复旧包入口并保留当前配置值。配置被并发修改、迁移记录损坏、恢复失败应明确报告并保留恢复目录；不能把备份存在当作回滚成功。
- 失败时只索取脱敏的市场名/版本、DSH 版本、系统、安装来源和错误码；不要收集完整提示词、密钥、配置或备份。

## Tests and Borders

`scripts/check-market-migration-runtime.mjs <官方CLI> <旧版tgz> <候选tgz>` creates a whole new quarantine home, executes real installation, configuration synthesis, rollback, reupgrading and failure recovery, and inspects private content sentry. It does not start host or run plugin apply, does not represent a complete model behavior test. Mac and Windows both need to run.

The third-party dsh-market migration tips are to be issued by its maintainer in combination with the community index generator. Our new version of the stand-alone installation can be used first for migration; it cannot be claimed that the update of Purge can alter the market interdiction logic that has not been loaded.
