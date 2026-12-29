##52: Independent installer download failed

## Evidence and Root Border

The reporter was able to download the raw installation script using curl, but only saw `fetch failed` after `Downloading Purge Community 1.6.38...`. 1.6.38 Release, archive and SHA256 lists all exist; the maintenance end actually downloads and checks SHA256 and Electron dry-run successfully. Therefore, there is no evidence to conclude that the distribution attachment is missing, and it cannot be concluded that the reporter is an agent, a certificate, or a timeout based solely on this line of error reporting.

The identified code deficiencies are: independent bootstream uses a one-time Node fitch, which does not provide a back-up transfer; the top layer shows only error.message and discards the Cause/Aggression connection error. Curl can be different from Node/Electron Fetch's agent and certificate processing. The repair of the update-http plugin did not cover the independent entrance.

Rehabilitation of ## 1.6.39

- maintains a bootstream self-inflicted, using only the Node built-in module and not relying on packages that have not yet been installed.
- downloads up to two setsch each, and then a system curl; only an identified instant network error or HTTP 408/429/500/502/503/504 retry. Every time you restart from the original official address, the expired signature is not re-directed again.
- metadata/checksum total budget is 60 seconds each; archive default 180 seconds, following the `PURGE_DOWNLOAD_TIMEOUT_MS` range of 30000-900,000. Fetch each jump of up to 20 seconds, all try again to share the total budget.
The - system curl uses a fixed path, does not read curlrc without shell, does not jump automatically. Each jump check HTTPS, 443, no URL vouchers and a white list of official domain names; response headers and text have a maximum size. Curl stdout separates the HTTP header from the binary body to support interm responses; some failed elements are not used.
- maintains TLS verification for all channels. Visible `CURL_CA_BUNDLE` is passed as `--cacert` to curl, compatible with Windows Schannel; no certificate or change system trust library will be installed. Fetch expressly stops when a certificate error is reported and does not bypass the error with a back-up channel.
The - source, certificate, size, permanent HTTP error, and SHA256 did not match. The download still requires checking SHA256, archive path, package name/version/storage identity before entering the original migration.
- log output status/host/transport/attempt/code, recurs to expand the number of errors for cause and AggregateError. Original error/stderr, proxy URL, signed URL, token not output.

## Network and Set Borders

This fix does not modify system agents, Clash, DSH settings, protocol, user alerts, presets or original functions; no automatic application/restart. Curl only inherits the process environment and the system default trust library, which does not guarantee that Windows/macOS GUI proxy, PAC or plugins will be used exclusively `PURGE_HTTPS_PROXY`And no mirrors. If the current environment is not accessible to both routes, the network is not automatically altered by a clear error.

The system curl missing report CURL UNAVAILABLE. Downloading or verification failed has not yet entered the migration and does not require rolling back, locking files or deconfiguring. `--dry-run`/`-DryRun` continues to verify downloads and does not install.

## Retrometry and what needs to be added to reporting

1. re-download master's install.sh/install.ps1 to avoid using the old entrance; run dry-run.
2., if successful, remove dry-run and install it as you wish; reopen DSH manually when new versions need to be loaded.
If 3. fails, provide OS/DSH version, failed `[download]` / `Release download failed` rows, indicate whether the same distribution attachment can be downloaded from the browser and whether the terminal succeeds the agent (yes/no, no, no address or voucher).
4. is concerned that `stage=metadata` (API), `archive` (GitHub/CDN), `checksum` (checklist); 403/404 should not be generalized to overtime. The new edition of the journal is used to confirm the specific web roots of the reporter and does not claim to have been reproduced in his machine.

## Test

- `test/bootstrap-download.test.mjs`: Number of retests, alternative channels, source/port/certification rejection, error layer and dissensitisation, cut-off and limit, budget, SHA256 failed without installation and setting up.
- `test/bootstrap-curl.test.mjs`: Local real TLS + CONNECT agent, binary download of real system curl, interim response, detaching source intercept, curlrc rejected without load, hyper-response, overtime, invalid certificate. Test agent only injects test subprocesses and does not write system agent or certificate library.
- `scripts/check-bootstrap-download-runtime.mjs [版本]`: Download real official Release in the selection Node/Electron and check the summary; run the default path and only fitch into network error, and file and list download by real curl. Use one-time project to block access to installation.
The rest of the - features, privileges, backup, rollback and host back-up. Downloading results cannot replace a full DSH GUI or model capability test.

Local acceptance (2026-10-21): macOS full 269, pass 257, skip 12 environments/platforms; Windows 11 live fulls 269, pass 246, skip 23. Adds a real curl/TLS example to execute pass at both ends, without skipping. Both ends use Electron 44.7.0 to actually download 1.6.38 official archives and lists, the default path and the curl path following the failed injection of metch are maintained through SHA256; isolation program settings. With Electron's diagnosis passed, MacOS completes the manual repackage/rollback in a single Electron copy, without restarting the user DSH. The official npm host installation/rollback of the three full platforms is performed separately by PR CI and is not mixed with the above download acceptance.
