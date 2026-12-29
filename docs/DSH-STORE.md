# DSH Store: Main plugin path and compatibility statement

This page corresponds to two metadata questions for [DSH Store #1650](https://github.com/AI-Scarlett/DSH-Store/issues/1650). DSH Store is a third-party market whose static recording rules are not an official DSH plugin and are not equivalent to operating acceptances and acceptances.

## Only Installed Target

- Warehouse: `https://github.com/kingcharleslzy-ai/dsh-purge`
-**Plugin Path (optional): `.`**
- Manifest: `package.json`
- Package Name: `dsh-purge-community`
- Bundle: `cordis.patch.yml`

[打开已填写主插件目录的申请表](https://github.com/AI-Scarlett/DSH-Store/issues/new?template=plugin-submission.yml&repository=https%3A%2F%2Fgithub.com%2Fkingcharleslzy-ai%2Fdsh-purge&plugin-path=.). Confirms that the path box remains `.` before sending. The form currently indicates that the root directory is empty, but its `safeRelativeDirectory()` considers the empty value to be automatically discovered; the multi-plugin repository will appear as `SUBMISSION_PACKAGE_AMBIGUOUS`. Only visible `.` means root directory.

`packages/purge-panel` is a reserved stand-alone panel package, not the main plugin installation target. Do not delete it or modify its function to eliminate the perceived ambiguity. Do not use `tree/master` as a reliable root directory selection, it will still return to automatic detection in the current solver.

Meaning of ## compatible declaration

`package.json` uses `dsh.compatibility.dsh`, `profiles`, `dshReleases`; Node.js continues to cover the already existing `engines.node >=18`. There is no new `engines.dsh` installation block or change the existing host position and running behaviour of the plugin.

| DSH Full Version | Statement | Basis and limits |
| --- | --- | --- |
| 0.2.1-rc.1 / rc.2 / rc.3 | compatible | Existing support version and host separation validation; see README compatibility table, maintenance records and CI |
| 0.2.1-rc.4 | unknown | There is no complete evidence for the same version, not extrapolated from the adjacent version |
| 0.2.1-rc.5 | compatible | [1.6.62 宿主源码验证](maintenance-1.6.62.md)with[1.6.63 实机诊断记录](maintenance-1.6.63.md);belonging to the author's host compatible declaration |
| 0.2.2-alpha.2 | unknown | The version validation was not completed and not marked as compatible with the version range hit |

Range describes the target host API distribution line; the precise version status is the market compatibility statement. `compatible` here does not represent the end-to-end acceptance of each platform, all installation methods or all functions. No version-by-version `dshOperations` records are available for this fixed Commit, and the market should continue to keep the installed/start/offload/rolling evidence as unknown and cannot automatically move the old records to the new Commit. Windows Defender testing is a stand-alone installation environment, and metadata cannot be exempted.

## Check and Border

- is a metadata correction, which follows SemVer (currently 1.6.64) from the main branch, does not replace existing Release assets and does not mix unpublished installor candidate applications into the market.
The - market will re-establish the default branch complete Commit; a visible selection of the root directory when submitted. If the source code changes, a new version of the same version needs to be reviewed.
- does not eliminate these two problems as if they were on board. Dependency, privileges, static source code and protected host operations are still subject to review under the original market rules, and failure should preserve specific reasons.
- does not remove functionality, hide permission, forge compatibility or tamper with scanning results for the purpose of market inspection. The main plugin, which contains the host's maintenance capacity, should be disclosed as such; the market's acceptance of such plugins is determined by its rules and the maintainer.

## 2026-10-30 Fixed Source Precheck

Submit `66e6c77a316450da08648458e25da3438e278c46` with DSH Store's own checker and `96e88852ec3532e12a11955088a3c2e1d216364e` for public amendments to perform read-only prechecks:

Leave - empty path: repeat `SUBMISSION_PACKAGE_AMBIGUOUS` for `.` and `packages/purge-panel`.
- Visible `.`: Read root only `package.json` and `cordis.patch.yml`, no longer read panel manifest, and the cataloguing disappears.
- market `inferredCompatibility()` can read the exact version of the statement; rc.4/alpha.2 maintains unknown, rc.5 is compatible, running the operational evidence on a case-by-case basis is empty and not forged.
- complete pre-screening continues at the Bundle stage: `SUBMISSION_PATCH_AMBIGUOUS: Unsupported Patch inline sequence requires review`. This is another threshold, and the first two amendments cannot be described as pre-approved as a whole.

The existing Bundle contains `inject: [systemPrompt, tools]`, the old plugin `disabled` migration entry and the `!!js` path configuration; there is a market for desolators that only accept narrower syntax and operations. Even if a string is quoted, the subsequent syntax/operation is subject to independent review. Keep Bundle as it is, without removing configuration, without reducing functionality, or tampering with market inspectors.
