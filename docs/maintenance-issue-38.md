# #38: Default predefined diagnostic status

## Root

The statistics of 1.6.30 are tightened to avoid showing success even if necessary files are missing, but missing the actual status of the built-in default preset. #76 When there is no matching target, the core status is still skipped; the old statistics ignore the optional items, and the new statistics will judge it as broken.

## Restoration of Border

Do not add a broad settlewenabcent to #76, do not change the core check or write logic. Only sskipped for selfCheck #76: Reads text-presents/unrestricted/agent.cordis.yml to check the text of a single persona by YaML AST. Do not execute!js, do not parse aliases or read from other home.

- does not contain the target sentence: not needed, excluded only from the required denominator for self-censorship, and statement retained.
- text still has target sentences but the current anchor does not match: keep skipped/broken.
- is unable to read, structure abnormal, dynamic or inherit configuration: unknown does not claim to have been completed and is not recommended for elimination through repeated application or modification of permissions.
- pending/applied/na remains unchanged with other patches. Do not promote all options/skipped as successful.

So core status/diagnose may be different from the original state of selfcheck; selfcheck has more reading static evidence, not ned was not a successful application.

## Test and Maintenance

Node-test/selffcheck.test.mjs covers real default default presets, actual watchstatus, selfCheck aggregations and abnormal boundaries. Both source code and distribution package are tested. The installation path and backup/rollback is unchanged, and this version has no user configuration migration; returning to the old version would restore the old error but would not need to restore or overwrite the user preset file.

On-board validation: MacOS 207/ 212 passes, 5 skips; Windows 209/212 passes, 3 skips (the actual TLS and Electron interface is running). Two-end Electron 44.7.0 and distribution package smoke passed. The ASAR file to test the script is to be deleted after the Electron test subprocess has quit, and the npm.cmd of Windows is started by a fixed command; none of these changes the actual installor or host. Three platforms, CI, add a packing check as a follow-up door release.
