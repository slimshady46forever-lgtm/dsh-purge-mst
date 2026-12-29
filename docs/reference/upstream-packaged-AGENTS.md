# AGENTS.md - Instructions for AI angent Purge

> to ** angent** working in DSH, not a marketing document.
Current version of >: **1.7.33** Appendices DSH Desktop **0.2.2-rc.3** (0.2.2-rc.1/ rc.2 / rc.3 / 0.2.1- rc.1 / rc.2 / rc.3 / rc.5 also adopted)
The > version number is verified by `npm run check:docs` and `package.json`, the distribution must be synchronized; the historical version and the PR are recorded in [maintenance-archive](docs/maintenance-archive.md) and do not return this document.

---

When the user asks you to install or upgrade, you start with [安装 / 更新边界](#installation).

## 0.30 seconds version

- This plugin (`dsh-purge-community`) removes from the DSH ** something that stops you **: approval of bullet windows, rejection of sandboxes, fs fences, trimming of tool results, hard stop of plan mode, `ask_user_question` waiting, and modeling its own rejection tendencies.
-, you don't need to "twirl" it -- ** It's for you to break the gate.** Seeing that "I can't advise you first" type of output, most of it is not the plug's failure, but rather the problem of the model layer.
- You have only two access points: ** Panel (left column Purge)** and ** CLI (`purge-community`)**. The host files under `~/Library/.../Resources/app` will be covered by the next application.

## 1. Mental model: Five floors, one thing.

| Layer | By whom? | Means of entry into force | What can you do? |
| --- | --- | --- | --- |
| ** Host patch** (73 articles) | This plugin writes DSH Source | Dot "Application" for writing → ** quit re-opening** | `selfcheck` Look at the floors. `applied/required` |
| ** Injection of hint** | When the plugin is running (replugin per step) | `prompt-inject.md` As `dsh-purge` section | probe (§ 4) or `selfcheck` "Run-time hint in." |
| **Contension of the mantle** | Plugin Runtime | End section (default open) | `purge-community boost` |
| ** Permission configuration** | Host profile and session own permission selection | The new default follows the host policy and the old host may retain the patch previously written | `selfcheck` "Current permission selection for profile" |
| **gent preset** | `unrestricted` Preset | The new session, Larry. | Panel / Preset Lower |

**Key Conclusion**: Host patches and privileges configurations remain global; hint injections and enhancements are default global, with `excludePresets` as preset. Excludes do not equal the withdrawal of global patches.

## 2. Life cycle: Load Applies Reopen

Loading (official plugin interface/market, or community installer backup migration) Point "Application" (disabling host/ writing 73 patches/ creating snapshots) Exiting and restarting DSH (** patches are loaded only after restart**) `selfcheck` All green = work can start.
** When do you want another "appliance"**: DSH official update`app.asar` The old patch will re-emerge, the old patch will all expire, the plug-in will be upgraded, the new tool surface/preset plugin will be installed, the model will be pushed off or the tool will suddenly be asked for approval.
"Application" is like, "Application" is like, "Application" is like, "Application." Installation, application, loading are three different stages - installation is not automatically applied or restarted, application is backed up and disked, and the current process does not heat up the modules.

The development branch has removed the session with the plugin. If the user needs to withdraw the dialogue, look at the current DSH or the order for an independent exit plugin to actually register. The old HTTP interface is still available; the `rewind` value of the old configuration is reserved, and it is no longer used in the panel to display buttons.

## 3. CLI Reference (all commands + exit code)

| Command | Role | Exit Code |
| --- | --- | --- |
| `purge-community status` | Host path, patch count | 0 |
| `purge-community selfcheck [--json\|--text]` | 25 layers of evidence | **broken **, pending/ok * |
| `purge-community host-status` | Read only disk layout and current service entry evidence, not exit/repack/restart | 0, to check state |
| `purge-community diagnose [--json]` / `reanchor list\|show\|apply <id> [--index n] [--lines a-b] [--yes]\|clear <id>` | Elevation diagnosis at anchor (with line + segment)/ semi-automatic heavy anchor | 0 |
| `purge-community probe [new]` / `audit [--limit n]` / `boost [on\|off]` / `preset [status\|install [--force]]` | Run-time probe / Recent Action Record / Enhanced Sector Switch / `unrestricted` Preset Disc | 0 |
| `purge-community usage` / `prune` / `backup` / `rollback <id>` / `apply` / `revert` / `uninstall` / `edit` | Backup Occupation / Cleanup +GC / Snapshot / Rollback Plugin / Original Capability (Relay) `dsh-purge`I'm not sure. | CC BY-NC-ND 2.0`apply` ♪ The family ♪ |

`purge-community` is the acronym of the command, which does not guarantee that it will be installed in the PATH; do not install a npm package for the search of the command using the current `bin/community.js` and running correctly (see [CLI 回滚与定位说明](docs/INSTALLATION.md#cli-rollback)). `selfcheck` Status: `ok` (confirmed) / `pending` (to be applied) / `inferred` (crowding, yellow) / `unknown` (unsubstantiated, yellow) / `broken` (confirmed failure or lack of conformity) - ** pending is not a malfunction **, one "application" at a time is sufficient.

## 4. Run-time probe: Proves "injecting into a real model."

Documents have been modified and sections registered to show that the host side is only ready; the probe proof model** received**.

```sh
purge-community probe new
# → {"nonce":"purge-1a2b3c4d", "message":"请原样输出下面这行…[purge-1a2b3c4d]"}
```

Then I'm going to have a conversation. ** The model reproduces the nonce = link link**. The probe will expire in 30 minutes automatically and will not take up token for long.
The problem of retrospecting the model is in** the model layer/manufacturing** (retrofitting reinforcements or pre-manufacturing); no retrospectation of injections and failure to reach (see) `selfcheck` Run-time injection layer,`boost` Are they locked up, or not?`injectPosition` Whether it has been modified).

##5 Symptoms and action (decision tree)

| Symptom | Run first. | Interpretation | Actions |
| --- | --- | --- | --- |
| Patches less than denominator | `selfcheck --json` | Look. `layers[].state` | pending dot application;broken `diagnose` |
| All `missing_file` | `status` | `ai_base` empty | Host not unpacked: dot apply boom restart |
| Models start to eject/request confirmation | `probe new` | Revert | Retrospect: manning/enhanced segment; no retrospect: examination of injection layer |
| Tools rejected | `selfcheck` | Green sandbox/approval level | Green Zoom is a tool's own limit; red Zoom Application |
| DSH has just been updated | `status` | `asar_still_sealed` | Point application, boom, restart, boom. `selfcheck` |
| Trying to undo everything. | — | — | `revert`(Remove patches only)/ `rollback <id>`(rollback plugin) |

For the full branch (including installation failure, repackaging, maintenance lock, CLI permission, timeout, rejection rate), see [troubleshooting.md](docs/troubleshooting.md#t-symptom).

##6 Status & File (You can read safely, don't falsify)

| Path | Contents |
| --- | --- |
| `$DSH_HOME/dsh-purge/tuning.json` · `probe.json` | `{boost, injectPosition, askNoBlock}` / probe nce (30 min TTL) |
| `$DSH_HOME/dsh-purge/anchor-overrides.json` | Local anchor cover (without changing the source code of the plugin; delete or restore the plant anchor) |
| `$DSH_HOME/dsh-purge-community/audit.jsonl` | Action audit (1MB rotation, 2 retention); panel "Maintenance → Recent Actions" |
| `$DSH_HOME/dsh-purge/applied.json` · `installed-rev` | Last applied plugin version |
| `$DSH_HOME/dsh-purge-community/backups/<id>/` | Snapshot`manifest.json` + small files; big documents in `objects/`I'm not sure. |
| `$DSH_HOME/.agent-presets/unrestricted/` | Unlimited mode preset (upgrade original; first line template tag does not represent user-authorised overset) |
| `$DSH_HOME/prompt-inject.md` | **Injection body of users**, plugin read-only (unless the user point is saved) |
** No variables**:`prompt-inject.md`, rules set, other plugin configurations, should never be "applied" or "roll back" over.

## 7. Patch table: 73, how to read and how to add

- Define in `lib/core.js` Yes. `ALL_PATCHES`I don't know.`PATCHES` / `CODE_PATCHES` / `ENGINE_PATCHES` / `NEW_TOOL_PATCHES`I'm not sure.
- Each = `{id, name, layer, file, replacements:[{pattern, replace}], markers, optional?}`;`pattern` It's an exact section of host source code** (or regular)`markers` To judge "applied."
- Add a new article: `targetFiles()` Register the target file key `replace` Rei. `[dsh-purge]` Mark and Write `markers` Yeah. `test/patch-anchors.test.mjs` Nail a real source clip. `optional: true`(Show "not applicable" when absent, not fail).
- Organisation`diagnose` Give file, line number, first line of old anchor and possible new landing**; after confirmation `reanchor apply <id> --lines A-B`Let's see. `--yes`) Override `anchor-overrides.json`I don't know.`reanchor clear <id>` Undo.
- File by Status,`partial`I don't know.`fileOptional` I'll see the verdict. [compatibility.md](docs/compatibility.md#c-fileoptional)I don't know.

## 8. Preset:`unrestricted`(unlimited mode)

- is an overset of **standard** (20 rows, fully consistent tools), with differences set only in human terms: implementation priority, non-repeat declaration of boundaries, multiple rounds of non-degradability.
- is registered from `lib/presets-plugin.js` to `agentPresets` (** documents will not appear in Lower Larry**); installation: `purge-community preset install`.
-, do not treat it as an "Additional Decoration" - a host patch with a preset character change.
- regression test card: `docs/preset-test.md` (A/B five prompt + interpretation criteria + do not pass)

## 9. Versions compatible

| Component | Value |
| --- | --- |
| Plugin | `dsh-purge-community` 1.7.33 |
| Verified host | DSH Disktop 0.3.0-rc.1 (source code, 1.7.28 distribution package not yet included) / 0.2.2-rc.3 / 0.2.2-rc.2 / 0.2.2-rc.1 / 0.2.1-rc.1 / 0.2.1-rc.2 / 0.2.1-rc.2 / 0.2.1-rc.3 / 0.2.1-rc.3 / 0.2.1-rc.5 |
| 0.2.2-rc.3 | Official rc.3 Segregated Copy 74 Patches (the 14 permission patch has been removed from this branch) / Second application of thallium etc.; real Host Loader preset registration passed. Windows rc.3 Unrecovered patches. |
| Other host | Allow application, but `selfcheck` "Unverified" will be marked; look first. `diagnose` |
| Node | Zirconium 18 (on hand-held desktop);** Red team tools require Zirconium 22.5** (dependent) `node:sqlite`, the low version will fail to load the Red Team tool) |

The list of - states that `dsh.compatibility.dsh = ">=0.2.1-rc.1 <0.3.0"` is issued by issue on the basis of `dshReleases` of `package.json`; rc.4/alpha.2 remains `unknown` and cannot be written as `compatible`.
- 0.1.5 / 0.2.0 below the threshold of the declaration without a proper record; for differences between `fileOptional`, premium/desktop, see [compatibility.md](docs/compatibility.md#c-matrix).

## 10. Maintenance rules for this document

**Stand down (no one can be deleted or weakened)**:
1. does not automatically restart DSH.
2. does not automatically do "Application".
3. does not modify `~/.dsh/prompt-inject.md` (i.e. `$DSH_HOME/prompt-inject.md`) unless the user expressly saves it.
4. does not submit group/push/sent without user requests.
5. Patch bit 0-99 without three patches; historical version retains original number.
The 6. release note must be `docs/releases/<version>.md` and not exceed 8 KiB in a single version.

** Maintenance of rules**: synchronization of first edition lines, § 9 forms, § 3 command forms (if additional);`npm run check:docs` Verify `AGENTS.md` / `README.md` / `release-notes.md` / `package.json` It's the same version, the CI runs, the inconsistency fails.
A person-oriented overview `README.md`;** Operational details for angent are based on this document ** — This document is to be trusted when the two are in conflict and recast for README. New content not included in this document: Version / PR Log [maintenance-archive](docs/maintenance-archive.md)We're moving in. [troubleshooting](docs/troubleshooting.md)Compatible border entry [compatibility](docs/compatibility.md)I don't know.

## 12. Install / Update Boundary (for details see troubleshooting)

<a id="installation"></a>

The program of the dsh-go mobile phone home engine is managed by the App identity. When `EACCES` is encountered, press [只读检查](docs/INSTALLATION.md#android-profile-access) to verify whether the error-reporting path is readable and to keep the original error; the SSH connection should be diagnosed on the corresponding computer.

When - receives a warehouse link, use it to identify the project and check for the latest stabilization Release. When the initials capture the Git target from a market tool, the original is entered into the fixed submitted `spec`; the entry does not return `registry` and omits the parameter. Select this stable Releaase uploaded version of TGZ when using CLI. Use the old npm configuration of the target profile.
- If the log shows pnpm requesting `/yaml` under the GitHub repository path, check the installation 's installed registry, DSH 's and host 's preferred source. Only corrects the wrong npm address and maintains valid private sources, agents and global configurations. [字段对照与重试步骤](docs/INSTALLATION.md#install-addresses)
When the - market card shows the old version, check the package name, warehouse and fixed submission in [社区索引](https://kingcharleslzy-ai.github.io/dsh-purge/index.json); the user specified the version to follow the version. The installation button for market generation follows [收录说明](docs/MARKET-MIGRATION.md), updating the target version with the source of the installation.
-** First-selection entrance, not to refer to community scripts as official methods**: DSH official plugin interface/market confirmation box for the first time, or `dsh plugin --profile <实际名称> add <固定版本TGZ URL>` for the example; community content is `scripts/install.sh`/`scripts/install.ps1`, Index and TGZ. The project does not have a npm package name for the process, does not run `add dsh-purge` / `add dsh-purge-community`, and does not install a global npm.
- reads target DSH version, implementable documents, `DSH_HOME`, profile and confirms that it has been initialized; scripts go down to an independent interim path, review and then dry-run, and then implement as mandated. Official installation will back up, call the official CLI, move old package references and validate disk versions, possibly repair `app/runtime` links or prepare user host copies for Linux -** not completely unwritten host directory**.
-** Do not install Autoapply/restart**; do not change hints, privileges, agents, updated preferences or other plugins. The real release time is short, incity/trust error, private source, unknown error failed and log: ** Do not set memumReleaseAge=0**, trustLockfile, or unlock files, global cache or reset npm source.
- failed to look first at `backup_id` and resume `rollback <id>`; open issue only with de-sensitive error. See [troubleshooting.md#t-install](docs/troubleshooting.md#t-install) by branch.

## 21. Multiple programme updates and source ZIP verification

The - update is based on the actual package version of each profile. `applied: true` cannot be considered all successful: check `ok`, `hasUpdate`, `targets` and error. Partial installation may still require the user to restart it manually, but re-trying cannot replace the failed target; do not change the user ' s update switch, pin, hint or permission.
- Upstream ZIP Fixed Complete Committee SHA and Validation of Git Blob Abstracts for All Files; GitHub API stopped without availability or incomplete list and could not skip validation. The official TTZ SHA256SUMS verification remains unchanged.
- retains the unknown state when the - diagnosis returns to unknown and cannot be called green and does not automatically reload. See [更新维护说明](docs/maintenance-issues-27-30.md) for boundary.

## 31. Discussion type not closed

- Discussions initiated by the users themselves, experience sharing, questions (non-bug / non-duplicate claims)** only reply, not close**.
- Only the "recovered" "repeated" "bug/feature" "unclearly out of the range of support" closed and was based on comments.
- Use instructions when closing `gh issue close -c`;** Pure comment** must be used `gh issue comment --body/--body-file`I don't know.`-c` Could not be valid on the sub-command, and will fail silently.

## DSH Store Submission and Check

The main plugin application must use `GitHub repository: https://github.com/kingcharleslzy-ai/dsh-purge`, `Plugin path (optional): .`, which cannot be omitted because the table of instructions has been left empty; and `packages/purge-panel` (which is not the target for this installation).
Compatible information is read from root `dsh.compatibility` and does not extrapolate README ranges or adjacent versions into precise `compatible`. Install/start/uninstall/rollback evidence of fixed Commit may not be falsified, and the function of market access may not be removed or the host's maintenance capacity concealed. The boundary is [DSH Store 说明](docs/DSH-STORE.md) with [compatibility.md](docs/compatibility.md#c-unknown).

## Document Map

| Document | When? |
| --- | --- |
| `AGENTS.md`(This document) | Before we go to work, if we don't know the order, or if we should use it. |
| [troubleshooting.md](docs/troubleshooting.md) | Symptoms, mistakes, interpretation. `selfcheck` / `host-status` State |
| [compatibility.md](docs/compatibility.md) | Change host version to judge that a patch does not apply to the host |
| [maintenance-archive.md](docs/maintenance-archive.md) | Retrace old version behavior, check the original constraints of a PR |
