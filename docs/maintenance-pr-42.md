# PR #42: Linux Install & Unmount Border

This change adds a Linux CLI/Web installation entry, does not change the patch table, prompt words, permission selections or user settings, and does not automatically apply patches or restart the host.

## Review found and repaired

- ** Unmounted Following Symbol Link**: The cleanup list once again executed realpath to the link, bypassing external directory protection. Removes the link (including invalid links and Windows employment) by the original path of the link, without removing the external source code, shared dependence or external source. The normal plugin directory is only cleaned in the current DSH home. No clean-up will be carried out when restoration or write-off fails.
-** The installation failed to switch the entrance in advance**: Create a user host copy separate from the active entrance. Check the package first, prepare a copy and run the migration; the `~/.local/bin/dsh` switch only if the migration is successful. The original entrance remains the same when it fails; no new entrance will be left after the initial installation fails. The unactivated complete copy is kept for retry and not automatically deletes copies that may be used by other processes.
-** with modifications**: if the access is replaced by the user during the migration, the activation is stopped and errors are clearly reported, and the user command is not covered. The plugin migration may have been successful at this time, but the start-up entrance has not been switched, and the current entrance should be checked and retryed, and errors should not be considered to have been fully rolled back.
-** path alias**: both test and user copy location are processed on a real path, compatible with the `/var` alias of MacOS and the symbol link home of Linux.

## Validation Range

`npm test` contains the successful, unsuccessful testing of the physical file system link/dismantling test and the depressurization of the migration subprocess, covering the original entry, the initial installation of non-activation, the setting of bytes, the cross-referral conflict, the copy failure clean-up, unconnected file retention, and the original diagnosis and functional return. Linux read-only directory tests must be performed under non-root Linux users; Windows validates unmounted borders with junaction and cannot count as pass.

GitHub Three Platforms installer Matrix performs full and packaged smoke; Windows has two other PowerShell and real Electron interface tests, macOS has real Electron diagnostic tests. The Linux shell entry and download packaging tests include an isolation double, which is not equal to the login of a real model; the `linux-runtime` operation installs the official `@deepseek-ai/dsh@0.2.1-rc.2` and sets the isolation copy to read-only, and actually runs Bootstream, user copy CLI, plugin import, backup/rollback and failure recovery. It does not activate model services, nor is it equal to full graphical interfaces or model capabilities.

Do not change a user-wide npm source, agent, permission, hint or startup service while maintaining it. No sudo is required to prepare a copy; the system catalogue remains as it is.
