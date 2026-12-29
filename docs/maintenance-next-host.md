# NEXT Host Family (`dsh-desktop-next`)

This article explains why the third-party desktop shell **DSH NEXT** needs an independent host family, how to determine the identity, and which path to take for package replacement and recovery.
and its boundaries with the official `@deepseek-ai/dsh-desktop-host` family.

## 1. Why separate?

The distribution package for DSH NEXT is `dsh-desktop-next` (current observation version `2.0.19-next`), which:

- does not have `@deepseek-ai/dsh-desktop-host` package;
- places the DSH component in the application root `node_modules/@deepseek-ai`, without the official prefix of `dsh/node_modules/`;
- does not have an official `resources/runtime/cli/bin/dsh` set of CLI Sim;
The - entrance is `lib/host.js` / `lib/main.js` with the application root, `process.argv[1]` does not point to scripts in a package environment.

It cannot therefore be directly covered by the "official patch + official identity determination": official `QUALIFIED_HOST_VERSIONS`
The article-by-barrel return and the failure semantic of `repairOfficialCliAfterUnpack` do not apply to this shell.

## 2. Identity determination (package evidence only)

`lib/next-host.js`:

| Enter | Conclusions |
|---|---|
| `resources/app/package.json` Yes. `name === "dsh-desktop-next"` and `main` Existence | Recognize `kind: "next"` |
| `resources/app.asar/package.json` Idem (asar-aware fs readable under Electron) | Ibid. |
| Only by the same name.`resources` empty | Reject |
| `resources/app` Electron Application | Reject |
| There's an archive but... `package.json` No, NEXT. | Reject |

** Do not look at exe filenames. ** The list of names (`dsh next`, `deepseek harness`, etc.) is used only for tips and sorting.
Not to take part in the legitimacy determination -- otherwise any one of the same names exe would be treated as a "hostage to wash."

Example ## 3. Parsing (no more global `findAiBase` back)

`lib/instance.js#resolveInstance()` is the only entry, the order of resolution:

1. `DSH_BASE`(Exact)
2. `PURGE_DSH_CLI`(Exact; documents do not exist or are not available) `@deepseek-ai/dsh` Direct error in package)
3. Access to the current process itself`argv[1]` / `process.resourcesPath` / Electron `app.getAppPath()`I'm not sure.

** Not scanned `DSH_HOME`, npm prefix, shim directory or other installation. Return when pointing at the wrong instance
`{ resolved: false, host: "", reason: ... }`, the panel shows " unpositioned " as it is, instead of taking the top of another installation.

`/dsh-purge/status` and `/dsh-purge/selfcheck` to this entry; `gatherState({ aiBase: "" })`
On the core level is the "Final Empty Target", which does not trigger the discovery logic.

### Partially Unpacked

`diagnosticHost()` is only reported when the candidate list** is really available** (including `dsh-agent-instructions/lib`).
The incomplete copies of the `app.asar.unpacked` packages will not be considered host, but will return to the "expected path" of this installation
`resources/app/node_modules/@deepseek-ai`, `compatibility()`, `no-host`.

##4 Change and Restore

NEXT shares the original language with the official, but restores the semantics to be independently validated within the ethnic group:

```
extractAsarToSide(asar, resources/app)   → resources/app.dshpurge-next
overlayAsarUnpacked(asar, next)          → 原生 .node 覆盖进旁路目录
commitExtractedDir(app, next)            → app → app.dshpurge-prev；next → app
```

- The last time I interrupted. `.dshpurge-next` Discarded before the next unpacking without contaminating the new catalogue;
- Failed to submit (cross volume) `EXDEV`) will: keep old `app`, keep new directories, write
  `app.dshpurge-recover.json`(Incl. `error` / `prev` / `prevRestored`) may be retried;
- Only left. `.dshpurge-prev` I don't know.`newestPreservedDir()` + `restoreSealedExtract()` To put back old directories;
- Change last step. `renameAsarAside()` Save the archive as `app.asar.bak`;Windows swapped by handoff
Assistant changed name `app.asar.purge-<uuid>.bak` And record it. `archive_sha256`(consistent with actual back-up Hashi).

## 5. CLI Restoration: `notApplicable` instead of `ok: true`

`repairOfficialCliAfterUnpack()` returns:

```js
{ ok: false, notApplicable: true, status: "not_applicable", reason: "next_family_has_no_runtime_cli" }
```

`ok` maintains `false`: We did not repair or verify. If the presence of `runtime/cli/bin/dsh` is unexpected,
returns `status: "unsupported_family"` and presses failed.

Release decision to `lib/apply-gate.js#cliRepairBlocksApply()`:

| `cliRepair` | Behaviour |
|---|---|
| `ok: true` | Let go! |
| `notApplicable: true` | Release (not applicable explicitly) |
| `ok: false` Other | Intercept, keep the archive. |
| No conclusion. | Intercept. |

This way the officially constructed `not_official` refuses to keep the path as it is, NEXT will not trade for release by falsifying success.

##6 Relationship to official patches

- NEXT** Do not enter** `QUALIFIED_HOST_VERSIONS`; `NEXT_FAMILY.qualified === false`.
- patches continue to come from the same `ALL_PATCHES`, but each anchor hits/disperses are reported on an article-by-article basis and do not conclude that “the whole family has returned”.
- (0.2.1-rc.2 inner layer) results: 61/69 written successfully; `#82/#83/#84` due to `lib/main.js` for NEXT
Unlike the official, `drifted` is expected.

##7 Test

`test/desktop-next-host.test.mjs` (`node --test test/desktop-next-host.test.mjs`, 12 cases) covers:

- Identity: NEXT package evidence accepted; misname / missing `main` / naked exe/ other Electron application rejected
- official bundled-host identity return (without community influence)
- `resolveInstance`: Visible Selector First, Fingerprint Unfaulted, `PURGE_DSH_CLI` Unfaulted
-Z`diagnosticHost`: Return to Expected Path on Partial Unpackage
- CLI Restoration Conclusions and Relocking Matrix
- swap: Unpacking/overlay/ Residual Clearing/Submitting Old Directory
- Failed to submit: `recover.json`, Old Directory Still, New Directory Retain
- Breakback: Restore from `.dshpurge-prev`
- archive renamed to keep backup
- Patch Failed to write: Status Visible Failed, Original and Backup Scrollable, Restore Retry

## 8. Uncovered

- NEXT Regenerated After Update `app.asar`: a rerun is required (not automated return)
- Real OS level occupation (soft/indexer) `EXDEV` Instead of infusion.
- macOS handoff

## 9. Compatibility commitments

1. officially constructed identity determination, `not_official` rejection path, `app.asar` reservation unchanged;
2. does not add a channel “identify the host only by file name”;
The 3. panel status reflects only** the example of the process** and does not show the unpositioned.
