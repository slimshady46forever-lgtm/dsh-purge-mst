# 1.6.62 Maintenance of records

## rc.5 Evidence

- Source:`https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-0.2.1-rc.5-mac-arm64.zip`(nightly feed, 2026-10-29).
- Method: withdrawal `app.asar` + `app.asar.unpacked`Yeah. `@deepseek-ai` All the trees run. `patchDrift`:`checked 82 / drifted 0`;`optionalDrift` Only #76 (preset text not to be processed);`missing` Third-party targets only.
- Desktop Shell: Set app directory into `Resources/app` #45/#46/#82/#83/#84 is then fully applicable.
- Border: Source-level zero drift + real replacement verification; running-time behaviour still requires the user to update and run `selfcheck`/`diagnose` Confirm.

## #107 Basis of judgement

- `lib/identity.js` only retains `<|im_start|>system:`; `<|im_end|>` only appears in the deleted branch of `stripChatmlTags`.
- host tree `@deepseek-ai/*` Retrieval: `im_start`, `im_end`, `project_instructions` are all 0 locations.
The - reporter log `anchorApplied=false 653/653`, `policy=fallback` is consistent with the "host has no ChatML anchor"
- Rules: Retain envelopes; remove unilateral labels; close `<project_instructions>` remains unchanged.

## #91 / #92 Source

`lib/core.js` from PR #113; two patches and `client-connection` target; copies of a duplicate and replacement version of the PR are not used.
