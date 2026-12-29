##79/#77: Run-time link migration and error details

## Reverted malfunction

When the old version created `app/runtime → ../runtime` in the tile directory, and the host layout later became `runtime/<process.arch>/primary-runtime/...`, the old link still survived, but it could not satisfy the CLI's tile load path. 1.6.51 returns `runtime_conflict` for this; earlier tile detection returns `missing_runtime`. This is a reconstructed and verified failure path and does not represent the confirmed reporter's system and directory layout.

The backend application failed with `cli_repair`, leaving only a total error string at the old frontend; specific read-and-write error and restoration was discarded. 1.6.54 Show these white list fields and retain the HTTP error and original failure state without full configuration/tips. HTTP 200, however, uses the same detailed error format for incompletely successful responses.

## Migration and restoration of border

- only migrates old links to the same installed outer layer runtime; the current process structure directory and pnpm loader must be real and parsed in the runtime.
- first renames the old link as the only `.dshpurge-link-*.bak` and then creates a new link. Windows uses absolute Junction, macOS uses relative symbol links.
When - creation/validation fails, a possible new link will be separated and the old link restored; the failure returns `rollback_failed` and the backup position visible. Do not recur to delete the link or any target file.
- Real Directory, other target live links, external structures/loaders, unknown structures, privileges and reading failures are not solved by overwhelming or skipping. Nor can the target be miscalculated as damaged during the inspection.
The - backup is not a successful migration; a successful migration is not a reloading of the host. The plugin does not automatically exit or reopen DSH.

##

Maintenance script `scripts/check-runtime-migration.mjs` can only use a new temporary CLI copy with `.purge-install-test-fixture` tags; Mac copies may not contain the identity `.app` or Info.plist. Parameters are the test copy path and the depressed directory of the released package. You must execute it with a copy of your own Electron under `ELECTRON_RUN_AS_NODE=1`.

Scripts first create smoothing links, execute pnpm, and reset structures using the real link function of the old release package. Failed to validate the old version, the link creation and restoration failed, checking the original link/backup/target content, and executing the new migration and real pnpm. Error injection is used only for the failed branch; the file system and Electron/pnpm is actually executed.

`scripts/check-install-lifecycle-runtime.mjs` then runs: the actual official CLI/pnpm new installation, old package migration, community packs and aliases upgrades, rollbacks and re-upgrading; the injection failed after the actual package manager service, confirming reliance on checklists, lock files, settings and subsequent editing by the user to restore/retain. Installation does not start host service, does not apply host patches, does not test models or preset drops.

This is not the same as the complete desktop UI acceptance and acceptance: the directory changes are manually reconstructed and the host 's automatic upgradeer is not run; the specific client, market click, preset restart of the unverified reporter disappears. The HTTP error returns to the real HTTP service and the real frontend solver, responding to the construction of diagnostic data and not to the official DSH call application interface.

## Collection from Reporters

There is no need to unload the load. Check the running plugin version and DSH distribution name/ version, operating system and architecture first; if the upgrade fails, the path can be desensitive by providing the reason/code/restoration result of this detailed error. Do not ask for hints, complete configurations, keys or environment variables. Pre-set restart disappearance to remain independent to be confirmed, not only because of the total error, but also because the user does not have a point of “application”.
