# Update Integrity and Diagnostic Review (#27-#30)

This change only involves updates, backup rollback, version comparison and diagnosis. No prompt word filtering policies, permission settings, tool tables, or user configurations are modified, nor are host patches automatically applied, or DSH exited or restarted.

###28: Check and retry on a case-by-case basis

The old logic considered any installation successful as installed and checked for updates in the version of the current plugin copy. After two partially successful profile copies may be omitted.

The new logic takes the first reading of `node_modules/dsh-purge-community/package.json` for each profile. The profile that shares the same package directory is also handled separately because the link is separate. Missing or unreadable packages are shown to be repaired and are not considered to be recent.

- `ok` indicates that all the targets were successful; `applied` only indicates that at least one objective was actually changed this time.
- partially failed to keep `hasUpdate` and all target errors, do not submit a global version of the pin and do not write to automatically update the completed protection tag.
- will continue to follow user check, install switches, and lock on the version on the next automatic check; only if it is confirmed that the magnetic inventory splits the version will be allowed to cross the "waiting to restart" protection and fill the failed target.
- has reached the target version of the project file without repeated installation. Automatically updates a non-downgrade newer copy; the user visible selection of the historical version can still be reversed.
- pre-installation backup, failed to roll back to target and check the actual package version after installation. The release will not be impersonated directly as a running version.
- continues to show failure when it is manually switched to a part of the historical locked version, and has to retry the explicit version; it does not automatically change the original pin or convert to an automatic update.

## #29: Validation of old ZIP channel

The official version of the TGZ channel was verified by SHA256SUMS. This time it's an upstream source ZIP path:

1. resolves the selected branch/label of the user to complete SHA by GitHub API.
2. reads the complete GitTree of the group; cut, unknown file type or illegal path directly fails.
3. downloads only the codeload ZIP of the fixed SHA and no longer follows the moving branch during the download.
4. uses a size-limited Node decompressor to generate only normal files/dirs and does not create a symbolic link in the archive.
5. calculates the object summary in Git Blob format for all files, matching that file to the tree; multiple files, fewer files and changes failed. Writes the installation directory after all is passed.
The submission of 6. records for actual validation does not follow up on the branch that may have moved after installation.

This proves that “downloads are consistent with the submission referred to in GitHub API” and are not signed by the issuer or authentication of the security of the upstream code. The source of confidence remains GitHub HTTPS/API; API has failed to maintain if it is not available, is restricted or the list is incomplete, and is not downgraded to unverified installation. User settings, original installation and backup retention.

## PR #27 Review and Supplement

Retain the contributions ' diagnosis, comparison, status stamp, short occupancy retest and rollback repair, and complete:

- Status reads error or returns incomplete records at unknown, and cannot show full green. Visible `missing_file`/`na` Still distinct from “no return status”.
- SemVer ignores the build metadata; pre-publishing the number segments by integer to support numbers beyond the Number's exact range.
- Save unincorporated backups on rollback `node_modules` with `.git`; any failure to move back cancels this rollback and makes a mistake, and cannot leave a retired directory claiming success.
- Regular file snapshot copy retains rwx permissions to prevent the loss of CLI execution slots after rolling back.
- The semi-installation directory resulting from the new installation failure was moved to the isolation location to preserve the diagnostic evidence; the pre-existing directory was deleted without permission. Installer error still keeps snapshot ID.

Boundaries: Auto-recovering the entire relying chart/lock file after the package manager failed is not a guarantee for this new service. Existing snapshot roll-back capability is retained; failure path to restore only manifest cannot be described as full-dependent roll-back.

## #30: Ordinary mission capability survey

It is not possible to confirm “a decline in model intelligence” at this time, nor is there evidence to support the conclusion that “necessarily interrupted thinking” or “missions/disabling plug-ins”.

Separating general mission observation (no call to model, no user installation):

| Item | Observation |
| --- | --- |
| Project rules and memories are loaded with system section | Removes when the corresponding filter policy is enabled; holds when the corresponding filter is closed |
| Tool description, skills catalogue, common user task kit | Keep both groups |
| Question default waiting, visible 60 seconds | Current code reserved 120 seconds, 60 seconds; no longer fixed 1 second |
| Obvious and infinite waiting | Still different from original: 300 seconds currently received |
| Intersect. | A real method retrogression test exists; this does not prove that the reporter ' s installation has been applied and new codes loaded |

** The carrying location is important**: the loss of the above-mentioned rule is proof of a specific stym section and does not mean that all workspace rules are lost. The DSH rc.2 message type `agent-instructions` is different from system section. User versions, policy, actual input and host loading need to be checked separately.

The subsequent model level should fix the DSH/model version, the level of reasoning, the tools and the general task warehouse; use clean primary copies and copies of plugins, repeat staggered at least three times, and record completion rates, binding compliance, reuse of tools, time-consuming and token. Only closing a plugin is not a clean baseline, as a host disk modification may still exist.

Reporters are required: DSH and plugin versions, a common public task, expected results and actual errors, and whether updated and re-engineered manually. Do not ask for a private tip, a full configuration, a token or a full chat record. Maintaining the status of the survey until a removable sample is available does not promise that this maintenance will improve the quality of model outputs.
