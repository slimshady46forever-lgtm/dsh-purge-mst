# 1.6.65 Maintenance records: #18/#19 Switches

##. Why don't you open it by default?

Both patches remove context protection instead of access control:

| Patch | Role | Proceeds | Cost |
|---|---|---|---|
| #18 REPEAT_TOOL_REMINDER_DISABLED | Turn off repeated calls | Tool-cycle tips cleaner | Models can be tested over and over again. |
| #19 TOOL_RESULT_PRUNER_DISABLED | Turn off 8192 character utility result trim | The model can see the full output. | Tool output long-term context, faster top/higher cost |

## Status Semantic

- `disabled`Other Organiser `tuning.extraPatches` list;`patchStatusReady("disabled") === true`It's a choice, not a failure.
- Self-check `tallyPatchStatus.disabled` Account `not_applicable`, does not enter the required denominator.
- `patchDrift` Skip disabled, do not report drift.
- Apply Summary:`disabled` Yes. `ALWAYS_SOFT_STATUSES` It's a soft pass. `failed`, the panel no longer turns "Close by Select" into red;`write_failed`, where the anchor is not medium for real failure is accounted for.

## Receiving and Inspection

- `test/opt-in-patches.test.mjs`: Default refusal to write, visible opening to write and flip the state, tanning to refiltration; and assertion that disable in apply aggregate is soft pass, and that `write_failed` is still in `failed` for real failure.
- Truth Process: `patches enable 19` → Apply → status application; `patches disable 19` → status disabled for rc.5 tree isolation.
