# #53: Injected with preset quarantine warning

1.6.40 Added `excludePresets`. Default is `[]`, does not change the old configuration behavior.

## Configuration

Backup for current profile `cordis.patch.yml`Other Organiser `id: dsh-purge`I don't know.`name: dsh-purge-community`) Purpose `config` Other Organiser

```yaml
excludePresets: [roleplay, minimal]
```

Do not add duplicate plugin entries and do not overwrite other fields. Use preset ID to ignore case and tail spaces and match them with precision (`roleplay-extra` does not match `roleplay`). Sets back `[]` to restore old injection behaviour.

Starts running with the preset for the current mount, followed by the latest selection of events, projectors and session headers. SubAgent uses its own valid preset; it does not inherit the status of other sessions by sharing the Recent Preset variable. `assemble.excluded unknown=true`; host context/reload should be checked instead of unconditional injection.

## Coverage

- Master Hint, Head/tail/both, Capability Agreements, Boost, Probe, PostPrompt;
- assembly rewrite and host bottoms; option refusalRetry requests sessionId query actualAgent; do not add a hint when a session cannot be identified;
- clears paragraphs of the Purge naming space; the rewrites produced in this version with memory source records are used to restore the original paragraphs that you rewrite/delete/add;
- does not change the user text and does not guess to delete the contents of the historical plain text. Source records are not sustainable and are not sent to the model; the original text left over from the old version, which has lost the source information, should be reassembled and cannot be promised to be erased from the historical chat.

The excluded session retains the man-set, working-space rules, tools and variables provided by the assembly service, and is no longer rewritten by the Purge implementation of the hint identity. Installed global host patches, deployment configurations (e.g. `includeHarnessIdentity`), network/privileges settings and historical chats remain the same. This option is not a session-by-session withdrawal of permission patch, nor does it close the plugin command, panel or tool.

## Upgrade and Roll Back

Install packages only update plugins. The old host #87 no-part bottom call requires a new version of the patch to be applied at the time selected by the user, to be removed and re-opened manually; the current call will be migrated to the current Agent and repeated application will not be inserted again. When not moved, the non-empty exclusion list returns empty without a rounded bottom, and section/assembly, which normally has context, remains preset.

Backup process before changes; Unconfiguration restores `excludePresets: []`. If you have to return the code, use the existing backup/roll command and arrange manual reloading. The additional parameter that the new host brings into will be ignored by the old JS function, and the rollback does not change the original text, library or proxy. Do not automatically restart the DSH that the user is using.

## Test

`test/preset-injection.test.mjs` covers default compatibility, current predetermination, all injections, residual clean-up, downstream content retention, 100-way staggered sessions, subAgent, and old uninvolved LF/CRLF migrations and thoriums.

`scripts/check-preset-runtime.mjs` performs a read-only acceptance of the specified real host and calls its Cordis, SystemPrompt in a temporary profile and after migration step request build code: Standard/minimal/roleplay switch, 60 Road Parallel with SubAgent, Complete preset. Request to stop building before the model is called, without actual payment model, account number or user chat. The script was also added to the official npm host installation/rollback CI of the three platforms.

```sh
PURGE_TEST_HOST=/path/to/isolated/node_modules/@deepseek-ai node scripts/check-preset-runtime.mjs
```

The excluded session does not return to the Purge probe, on which the plug failure cannot be determined; unexcluded presets are used when checking the global injection link.

This test is a definitive injection of boundary and physical host services and is not described as a real model response quality test.
