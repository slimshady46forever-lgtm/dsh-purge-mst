# panel rollback and update network maintenance (1.6.29)

###34: Panel rollback depends

`Maintenance.rollback()` In the past, the snapshot was expanded and handed directly to the DSH installation directory. The package manager wrote `link:`, but the snapshot did not contain `node_modules`. Therefore, the successful installation command does not mean that the plug-in can be loaded. 1.6.28 repairs another old updater directory recovery path, which does not cover panel rollback; its release notes cannot be regarded as this entry has been verified.

Now type the full, fast-checked file tree into `.tgz`, installed through the current instance DSH CLI. When installed, the package name, version, declaration relies on resolution and import to avoid the host module cache masking the lack of dependence. Imports only modules, does not call plugin apply, does not modify host, does not start or restart DSH.

Retains the graph, package.json and lock files of the current cycle before installation; resumes the installation before the start of the current round when failure occurs, and maintains the malfunction directory and backup. If other dependent or profile metadata are detected and changed, automatically overwrite and clearly report recovery incomplete. Post-success clean-up ad hoc reliance on copies; additional space for a current relying map is required during roll-back. Do not overwrite current hints, rules or other plugin settings with old snapshots.

Supporting old schema 1/2 snapshots. There is no alternative to "linking yaml from elsewhere" for relying on resolution, otherwise different versions of reliance may not match. `fs.cpSync` of Windows Node 22's Recursive ZXQQXZ exits on a live link tree, and the temporary graph is copied as a visible, non-referral link.

## #35: Two sets of updated requests harmonized

Community distribution packages are shared with the old update route `lib/update-http.js`. Harmonization of TLS, re-directed white lists, volume limits, overall timeout, authentication and proxy selection. The official package SHA256 and the old ZIP Git test are still required.

- Token: Read ** Host process already available ** `GITHUB_TOKEN`, followed by `GH_TOKEN`. Only HTTPS `api.github.com` is sent for each jump recalculation; no downloading CDN, Atom page or agent CONNECT is sent. No token still supports anonymous requests.
- Agent: `PURGE_HTTPS_PROXY` → `https_proxy` / `HTTPS_PROXY` ZXZ `http_proxy` / `HTTP_PROXY` → Windows Current User Static System Agent `no_proxy` / `NO_PROXY`. Visible empty `PURGE_HTTPS_PROXY` indicates that the request is directly connected. Supports HTTP/HTTPS CONNECT (including proxy authentication) to maintain certificate validation.
- reads only ** of ** Windows `Internet Settings`; does not modify registration form, Clash, system agent, global Node Agent, SSH, user alert or permission. MacOS/Linux uses a visible environment agent; the Linux installation portal is not added to this version.
- PAC/WPAD is not executed; only PACs are set up and no static agents are explicitly advised to use environmental agents. SOCKS has not yet been supported, and the configuration is clearly stated to be wrong, and does not go into direct contact.
The - environment variable must be present in the process environment in which DSH is initiated; the other terminal setting does not change the running desktop process. It is up to the user to decide when to restart manually and not to restart automatically. Do not write token to issue, screenshot, log or public configuration.
- 403 is not always the same as the limit: the amount of the distinction is exhausted, authentication/authorization, 404, connection error, time out. Displays the replacement time when the amount is exhausted. Atom failed to downgrade and to use old lists, which are not referred to as "recognised latest" .
The - stand-alone Bootstream installation, which runs before the plugin is loaded, remains a self-contained downloader; the environmental agent layer in this section applies to the request for an update in the plugin and cannot claim to have been modified by the old host or all the downloading tools.

## acceptance request

1. installs public 1.6.28 in a temporary DSH HOME/profile using real DSH CLI; old panel rolls back to create link and repeats missing dependency.
2. new installer restores damaged links; new panel rolls back old snapshots and upgrades; each step at the new process import entrance.
3. injected a validation failure after the actual installation was completed, confirming package.json, lock file, original version dependency and re-entry.
4. Windows 4090 runs the above processes and auto-tests; does not operate the running DSH when comparing the original settings file with the proxy registry summary.
5. local temporary HTTPS service and CONNECT proxy authentic TLS, proxy authentication, cross-domain token isolation, response limit and overall timeout. Test CA only loads via the test sub-process environment and does not enter the System Certificate Library.
6. keeps the real product, test results and verification records before it is published. Node/Electron import and service registration validation does not equal the full acceptance of the user desktop GUI.

Reusable physical access: `scripts/verify-rollback-runtime.mjs`. Only the new isolation policy, the visible setting of `PURGE_TEST_HOME`, `PURGE_TEST_PROFILE`, `PURGE_DSH_CLI`, is used to upload old and candidate tgz; daily users are prohibited from being used as test kits.
