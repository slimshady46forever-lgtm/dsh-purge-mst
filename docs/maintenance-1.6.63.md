# 1.6.63 Maintenance records: upstream 1.1.78–1.1.83

The choice after reading the commit and release notes one by one:

| Upper | Conclusions |
|---|---|
| #188 Drifted award (general part) | ** Accepted:**`filePatchOutcome` Increase `drifted`;`ensureHostClean` Other Organiser `pattern_not_found`;panette/self-inspection sync |
| #188 expect the hit number contract | Not accepted for the time being: Change covers all 82 patterns and requires a single round of validation |
| #174 DSH NEXT recognition | Not accepted: The third-party shell requires an independent host family (this warehouse #98 / PR #102) |
| #180 / #185 allowBuilds, pnpm 11/12 | Not adopted: Ben fork not written `pnpm-workspace.yaml`Let's go. `dsh plugin add` |
| #191 Empty `[]` cordis.patch.yml | Not adopted: Ben fork does not automatically add insert rows |
| #108 cleaned Default | Not accepted: no redteam preset without changing user default selection |
| #170 zip directory entries | Existing (`endsWith("/")` Build Directory) |
| Sub-Agent Read Presets Along Parental Meetings | Not: #53 The contract is "SubAgent by his actual preset" and is locked in. |
| Internet gate ban / range limit | No one. |

## Decision Details

- Self-mark patches:`replacements[].pattern` Ham `[dsh-purge]`Which means that Pattern is the mark of the plugin's own writing. `skipped`I don't know.
- `silentWhenMissing`: Visible declaration of "missing or right" patches (currently only #76 user pre-identify rows) to avoid a drift of clean presets.
- Outcome: 74 applications / 6 na (third party not loaded) / 2 skinped,`diagnose` Zero drift.
