# Compatible Matrix and Host Version Border

> responded to a question: ** On this host, this plugin can do, cannot do, and what conclusions have not been proved. **
> returns [AGENTS.md](../AGENTS.md) on a daily basis; the barrier returns [troubleshooting.md](troubleshooting.md); the original adaptation is recorded in [maintenance-archive.md](maintenance-archive.md).

<a id="c-matrix"></a>

## 1. Compatible Matrix (based on `dsh.compatibility` for `package.json`)

| Item | Value |
| --- | --- |
| Plugin Version | `dsh-purge-community` 1.7.33 |
| Scope of declaration | `dsh.compatibility.dsh = ">=0.2.1-rc.1 <0.3.0"` |
| profile | `desktop`I don't know.`web` |
| Issue-by-State field | `dsh.compatibility.dshReleases` |

| Host issues | Status | Based / Comment |
| --- | --- | --- |
| 0.3.0-rc.1 | `compatible` | Start with the source code that contains #407 and the session fit. The official MacOS arm64, Windows x64 installation packages are certified as complete summaries and are tested for unpacking, application, reuse and roll-back in the quarantine catalogue. 1.7.28 The distribution package does not include the two repairs. |
| 0.2.2-rc.3 | `compatible` | Official rc.3 Segregated Copy 74 Patches (the 14 permission patch has been removed from this branch) / Second application of thallium etc.; real Host Loader preset registration passed. ** Windows rc.3 Unrecovered patches. ** |
| 0.2.2-rc.2 | `compatible` | Previous Validation |
| 0.2.2-rc.1 | `compatible` | Still not fully fit: six old patches #14/#17/#60/#62/#67/#74 remain unchanged (see below) [§2](#c-boundary)I'm not sure. |
| 0.2.2-alpha.2 | `unknown` | Without a declaration, cannot be written incompatible |
| 0.2.1-rc.5 | `compatible` | Author ' s statement, bases and limitations [DSH Store 说明](DSH-STORE.md) |
| 0.2.1-rc.3 / rc.2 / rc.1 | `compatible` | Same batch validation |
| 0.2.1-rc.4 | `unknown` | Undeclared |
| Other 0.2.x | Allow application, but `selfcheck` Mark "Unverified" | Look first. `diagnose`Don't "write the disc" as it is. |
| 0.3.0 and above / < 0.2.1-rc.1 | Not within the scope of the declaration | Do not extrapolate an additional article from README's range or adjacent version |

### 0.3.0-rc.1 Upgrade border

The - desktopend "Unscheduled Repackaging" only indicates that there are currently no scheduled swaps. If unchecking fails, save the relative path and original archive in the error. The new signature file must be consistent with the verified archive header, path and complete SHA256.
- starts and continues to wait for host step to provide proof of login. The host has self-cleaned the excess Cookie, and #91 shows that it is not applicable and maintains port isolation.
-#40 Keeps the full preset user paragraphs. #55 Updates submitted hints through a new session projection. #87 Restores lost user hints after assembly, #88 check the cut-off by full text and ignores line breaks. #72 Only old paragraph text is processed and not applicable in the new version. The new edition may still put the update in history, and Purge's own update is processed by #55. #58 Move to Session Storage Module with History Cache.
The - acceptance does not overwrite the real account request, official profile or graphical desktop exit to restart. Other structures, as well as subsequent advance versions, need to be independently validated.

**Reading rules**: DSH Store and `dsh.compatibility`, which read only root of market index, do not use README 's scope, adjacent version or 'others say it can be written in precise `compatible`. The market index is published to read `manifest.dsh.compatibility.dsh`, and the undeclared version retains the original limit; a new index will read the new scope without the need to unload the plugin, change the user compatibility exemption or restart the application.

<a id="c-boundary"></a>

## 2. Boundary: 0.1.5 / 0.2.0 / 0.2.1 / 0.2.2-rc.x

-**0.1.5, 0.2.**: below declared lower limit `0.2.1-rc.1`, the warehouse does not have a matching record of the two hosts and is treated as ** unknown**. Don't use the "old host should be simpler" assumption.
-**0.2.1 Series**: `tool-subagent` no longer accepts `toolFilter` - old Deny list is to be transposed to the original birth preset and parent tool `agentPreset` (Mechanisms and conditions for discontinuation are [troubleshooting §13](troubleshooting.md#t-preset)). rc.4 Undeclared; rc.1 / rc.2 / rc.3 / rc.5 Declaration `compatible`.
-**0.2.2-rc.1**: Still incomplete. Six old patches #14/#17/#60/#62/#67/#74 remain defined and not repaired; original round contract test passed, but the anomaly of missing messageages should still be exposed and cannot swallow or discard input. See [诊断记录](maintenance-022-diagnostics.md) for scope of testing and unconfirmed matters.
-**0.2.2-rc.2 / rc.3**: rc.3 is the main validation objective of the current first statement (see [§1](#c-matrix)). Windows on rc.3 has only partially certified -- do not write "Windows Full Pass."
-**0.2.2-alpha.2, rc.4**: `unknown`. `unknown` is not "maybe" but "no proof".
-**NEXT host family**: independent, uncertified. Neither package name recognition nor disk writing success constitutes a complete running compatibility certificate; the full NEXT desktop release compatibility of #102 remains unrecognized.
The - quarantine installation test (which includes the category of `scripts/check-architecture-runtime.mjs` adjusted copy layout) only represents the installation path and does not represent the full acceptance of the model behaviour, the GUI function or the host patch.

<a id="c-kernel-prompt"></a>

## 3. kernel/prompt segment contract

Host press `order` Sorting assembly section, `-1000…10200`;known anchor: persona-prefix `0`Tools `1000–3100`I don't know.`DELIVERABLE` `9000`I don't know.`STRUCTURED_OUTPUT` `9900`I don't know.`WEB_SURFACE` `10100`, persona-suffix `10200`I don't know. Order below 0 before persona - ** Not available `GLOBAL_PROMPT_ORDER + n` Means "tail."**.

| Paragraph | Default order | Annotations |
| --- | --- | --- |
| Boost | `-50000`(Front) | Measured in the same group of 6 open requests: Boost first 0/6 first rejected, 9500 hours 2/6 first rejected (issue #76) |
| Injecting body (tail mode) | `10150` | `inject tail\|both` Impact only in the body, ** do not move ** enhanced paragraph |
| Complete mode injection segment | Before the official section. | `[...dshPurgeSections, ...dshPurgeRest]`Old host has a special move, Pattern. |

- Overwrite Order: `PURGE_BOOST_ORDER` (Environmental Variable) >`$DSH_HOME/dsh-purge/boost-order.json` (`{"order": 9500}`) > Default. A new session will take effect as a result of the change in the document.
- Switch bit: `purge-community inject head|tail|both` (writing `tuning_setting`, effective next round, need not be restarted).
- reordering is part of ** behavioural change**: real machine A/B (same group of easily declined requests, comparing `refusal_retry` to answer pattern) cannot be based solely on the single measured order number.
The contract for - into the body is `$DSH_HOME/prompt-inject.md` (user body, plugin read-only); run-time injection, reinforcement, competency statement, Boost, probe, postPrompt shared a set of presets (`excludePresets`) with host base.

<a id="c-fileoptional"></a>

## 4. `fileOptional`, `partial` and known non-applicability targets

- file-by-file status: `patchStatusDetail().files[id] = [{key, path, status}]`, `status ∈ applied | pending | skipped | unmatched | missing | unreadable`; interface field `patch_files`. `patchStatus` itself still aggregates by patches.
-Z`partial`:** Multi-file patches will only be produced for the declaration of `fileAllRequired: true` by ** meaning "at least one ** existing ** target document is hit, another hit". `patchStatusReady("partial")` is false, `patchDrift` newspaper `partial_drift`, self-check to account for anomalies. Old patches without this mark keep the original aggregate behaviour - the target file adds to or deletes from the host version, and the actual drift will be flooded with partial hit.
- `fileOptional: ["key"]`: This goal** does not carry the act in the new host** and does not participate in the `partial` decision, but the document-by-document appears in `patchStatusDetail().files` and its status is as it is. This must be checked before adding: does the target document really have that logic or is it simply written — it is not clear.
- Current `fileOptional` List and Source:

| Patch | Target key | Basis |
| --- | --- | --- |
| #32 | `harness-dev-context` | `legacyParagraph` Match the constant, change the history passage. |
| #36 | `tool-fs` | Language written by approved patches `Approval is auto-granted.` |
| #62 | `dsh-tools` | rc.3 Leave the judgment alone `types/index.js` |

- #50 ** is not ** optional, but is a mark of "achieved" with an equal price; #76 declares that `silentWhenMissing`, when missing, is sentenced to `skipped` without reporting red.
- drift determination: the target file exists, the marker is not in place, the anchor is not in all measure `drifted` (no more soft success); the self-marked patches and `silentWhenMissing` patches still sentence `skipped`; the `fileOptional` target floats without the whole patch. The whole mechanism and the sorting action are shown in [troubleshooting §7](troubleshooting.md#t-drift).

<a id="c-desktop-web"></a>

## 5. Desktop / Web / premium difference

| Form | Application | The difference must be remembered. |
| --- | --- | --- |
| DSH desktop (Electron, sealed) `app.asar`I'm not sure. | Writing Disk + Start Waiting Assistant, User** Quit * ♪ And then change | No automatic exit/restart;`asar_handoff.phase` The only evidence;`desktop` profile initiated by Electron application, normal `--profile desktop --dump-config` The report was anticipated, could not be judged to be broken, or hand-made "accepted/logged in" records. |
| Desktop version (unpackaged) | Direct Source Directory | We still have to exit to restart before loading;`app/runtime` The link may need to be repaired |
| Web / Independent CLI | Write the source directory, sub-path requests to locate the mount point by actual plugin script path | Root path continues to be compatible with desktop entrance; not for repair of 404 mouth |

- Crosses Surface: Web GUI triggers "Application" also waits for desktop repackaging after exit (`sealedDesktopHandoffAnySurface()` + `runningDesktopPid()`); return `needsDesktopApply` without desktop running, without pretending success. The decision is covered by `planApplyRestartAction()` (sealed / cross-surface / human / plain).
- **premium release**: There is no independent matching record in this warehouse, and there is no corresponding entry in `dshReleases`, which is processed by `unknown`; no premium may be inferred from the README or desktop conclusions.
- Third-party host/desktop: Unverified issues are left to be identified, and official host conclusions cannot be applied for "same as Electron" (#63 third-party host compatibility not confirmed).

<a id="c-unknown"></a>

## 6. Unknown and not applicable (this section is reproduced in the report)

- `unknown` is not equal to: rc.4, alpha.2, premium, NEXT family, third-party desktops are uncertified.
- does not apply (na) only to** the family has not been installed at all**; installed components are missing, YAML is damaged, and reading failure continues.
The issue of the httpServer/webServer contract for - #127 is not integrated - do not add uncertified service aliases and do not use HTTP as a normal startup for consumers.
The complete rollback block for - affected by Windows 4090 remains unresolved (see [发行范围](releases/1.6.70.md)); the "Detainer's Request for Release" cannot be described as a problem that has been repaired, nor is it protected, unwhite list, or complete component testing.
The - disk has been applied The current process has been loaded; installation successful The patch is in effect; the patch is in effect The plating model behaviour has been achieved. These three things are taken separately, not in their place.

Restoration of ### changes to old permissions

The upgrade will compare with the host file and `.dshpurge.bak` in the same directory. When changes to the old version are found, the status check lists the path to be restored. All candidate documents are verified before application or restoration. When original backups are lacking, backups have been modified, old clips are incomplete or independent changes are made on site, the operation reports the path and cause and keeps the site. Please obtain a clean document from the same official host version for processing. Move does not write user permissions options.
