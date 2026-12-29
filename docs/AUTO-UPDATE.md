# Update Check & Automatic Installation

The maintenance area has two independent switches: `autoCheck` (default true) and `autoInstall` (default false, if the old `autoUpdateOnStart=true` is used, this preference is retained). Check the startup delay of 30 seconds, the interval `intervalHours` is an integer of 1–168 hours, the default is 6.

Turning off checking pauses the installation but does not clear the installation preferences; neither of these items is relevant to `autoApplyOnStart`. The settings are saved in `$DSH_HOME/dsh-purge/update-preferences.json`, and the default values ​​are read without writing the migration file. The old profile, prompt words, other plug-in configurations and channel locks remain unchanged.

Automatically installed only for unlocked community official versions, using SHA256 for verification, backup and installation failed to resume. The network check returns and reads the switch again; it is closed or the plugin is offloaded at this time and installation is not started. The initial installation was not terminated by force and the results were sustained after completion.

`update-status.json` records the time, error, available version and version to be restarted. If the check fails or can only read the expired cache, `hasUpdate` retains the previous confirmation for `null`, `availableVersion`; the reasons for this check are recorded in `error`. If GitHub's latest official release metadata are still available, the version number is shown separately in the reminder; this information does not confirm the installation package. After installation is successful, wait for the user to restart manually and suspend the next automatic installation; the new process removes the mark to restart after loading the corresponding version. The update process is not restarted or the client refreshs the action; the panel clearly indicates a manual restart.

Unknown fields, illegal spacing or damaged preferred files are reported as errors and the defaults are not quietly restored and installed. Failure to do so will continue in the next cycle, but does not pretend to be the latest version. Locking the version does not automatically cross the pin.

Validation includes life-cycle cancellation, request to remove, switch off, partial updating, error information and settings retention. The real distribution package installation/rollback follows the established maintenance test; it is not automatically installed in DSH where the user is working.
