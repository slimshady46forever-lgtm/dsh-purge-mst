# plugin delivery and upgrade acceptance (1.6.27)

## What did you fix this time?

`next-step` for DSH indicates the next consumption of the current round; `next-turn` indicates the next round. Interpolation does not interrupt model requests that have been made, but is consumed at the next border.

Upstream 1.1.69 Public `steer()`, 1.1.71 will be replaced by UI Q interpolation (upstream #121) Ben Fork 1.6.26 resumes the UI branch, but the new downgrading logic confuses two states: the news is already next-step, or the agent no longer runs. Both are deleted and re-added to next-turn.

Thus: after the first intervention is successful, the request is withdrawn; the idle queue [a, b] for a intervention becomes [b, a]. The front end relies on expired requests for no operational gain and may use an unupdated queue projection, so it is not possible to convert these situations into a single followup.

1.6.27 Only primary guards, prompt (mode) diversions, queues case and public seter are restored. Repeat/expired requests to keep the original error code and front-end processing, and messages are not reconstructed or reset. Sending after the suspension of the original round is maintained. Waiting for answers, other patches and user alerts are outside the scope of this change.

## Exact Migration and Status

#90 Overwrite controller and anent-loop:

Original -: The required branch is considered completed after confirmation and is not written.
- Old #85, Queue #86, 1.1.69 Public seter, 1.1.71 Resume Comment, 1.6.26 #90: Reverse only the identified segment.
- used mixed residue: the whole target file must be able to confirm recovery before writing.
- unknown rewrite: not written in part, document not found; first diagnosed, not covering user content.

Moved files with no behavioral #90 comment to avoid the General Host Upgrading Test misreading recovered files into new originals and overwhelming existing backups. Do not add to the duplicate application. The plugin rolls back to the host and restores the action; uses the existing backup process to check the target with Hashi and to maintain the user ' s modified settings. Do not overwrite the current configuration with an old profile.

## Test

- `test/steer-migration.test.mjs`(b) Primary, 1.1.69, 1.1.71, old fork, 1.6.26, mixed state; LF/CRLF, repeated application, unknown rewrite.
- `test/steering-runtime.test.mjs`Implementation of the DSH 0.2.1-rc.2 actual controller, inbox, send and UI steerQueue method; memory services and projection for simulation of duplicate shortcuts, delayed refreshing, turn-state switching, claim, FIFO, editing and deletion.
- `test/steering-files.test.mjs`Physical backup, writing, re-application and restoration in the temporary host directory; the user configuration of the guard remains unchanged.

Old realizations as a negative contrast must be able to repeat failures; new realizations must take place in the same context. The package contains only an open host method and there is no personal session, address, reminder or token. Source with file SHA256 recorded in the folder.

You can use `PURGE_TEST_HOST=/path/to/node_modules/@deepseek-ai node --test test/steering-runtime.test.mjs` to read-only load the machine, move in memory and execute it. Do not start or restart DSH, and do not call the model. This is a function and protocol-level running test and does not pretend to be a complete desktop/model acceptance.

## confirmation list for #25

Reporters are required to provide systems, DSH versions, plugin versions to confirm whether they have been installed and re-opened manually. Distinguishing between direct input box interventions, queue buttons, empty input box shortcuts; indicates whether a single or continuous operation is still generated. If a single operation is still unsuccessful, the minimum normal task recurrence step or dissensitization error code is required, and the entire configuration/log is not required.

This version restores confirmed returns; all possible causes of #25 are not marked as resolved until the reporter has given the above information.
