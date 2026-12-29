# #122: Update network and key file privileges

This time only the update channel and credential file processing are modified, and the host patch, prompt word, permission selection or automatic update switch are not modified. No automatic restart of DSH, no changes to system agent, TUN, Defender or whitelist.

## Behaviour

The - Windows static WininET configuration is given priority by the system `reg.exe` read-only; the system Windows PowerShell 5.1 is used to read in UTF-8 when failure, encoding or format is unclear. Successful results cache 30 seconds, failure without cache; not implementing PAC/WPAD. Two Windows assistants use Windows PowerShell 5.1 system modules only within their own sub-processes, avoiding the failure to load commands such as PowerShell 7 module paths, such as Get-Acl; the parent process and the system environment remain unchanged.
- maintains the original visible update agent, environment variable and `NO_PROXY` priority. The proxy detection failed to clearly indicate that HTTP has not been sent and has been changed to the straight chain in silence; the distribution list is downgraded for reasons that are no longer commonly known as GitHub API.
-Z`ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `ETIMEDOUT`, `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH`, twice as many as possible, retreating from 150/300 ms. Redirection and sharing of the re-test budget; detection, transmission and evasion are subject to the total time-out of the original request. If you receive an incomplete text, try again and discard it.
The - HTTP error, authentication failure, certificate error, proxy configuration error, source limit, too large a file and SHA256's lack of match will not be covered by this layer. There is no change in the Atom/Cachel/Archive Alternative Channel policy; token is still sent only to GitHub API.
- Windows `update-channel.json` tightens the old document DACL at first reading without modifying its contents; the new document is first created in a protected temporary directory with a protected DACL and then writes in the explicit and atom replacement. Only the current process users, SYSTEM, Administrators are allowed, without common Users privileges. Passes by means of a sub-process stdin, without command parameters, environment variables or error reporting.
- MacOS/ Linux maintains files `0600` and atom replacements. Behavioural preferences are stored separately from the document; only the check interval is not rewrited token. Empty token expresses a reservation, and visible removal is deleted. Unusual JSON only reported an error in format, not the original.
Cases of - file being occupied, read-only, protection assistant failure to execute clearly failed and old evidence retained. Clears only the precise suspense files and directories of the current round and does not recur to the clearing link target.

## Test Entry

```sh
node --test test/update-http.test.mjs test/update-resilience.test.mjs test/update-secrets.test.mjs test/update-policy.test.mjs test/update-proxy-runtime.test.mjs
# 另行下载的 Electron，不能指向正式 DSH
PURGE_ELECTRON_EXEC=/path/to/isolated/Electron node scripts/check-update-runtime.mjs
# 只读真实 WinINET 与公开 GitHub 发行信息，不输出代理或密钥值
node scripts/check-update-channel-runtime.mjs
```

Windows runs the same Node script after the current test process setting of `PURGE_ELECTRON_EXEC`. TLS testing uses a temporary self-signed CA trust only through sub-process `NODE_EXTRA_CA_CERTS`; does not close TLS verification and does not change system certificates. `PURGE_TEST_TLS_DIR` containing `key.pem` / `cert.pem` was not provided at OpenSSL, otherwise the item clearly skipped and could not be declared accepted.

## Measure range and boundary

- MacOS, HQ Windows 11 4090: Actual Open GitHub requests return to HTTP 200; 4090 3 real `reg.exe` detections of approximately 9-11 ms, which is matched by PowerShell standby reading. It's not all the machine's performance guarantee.
- Two Platforms Segregate Electron 44.7.0: Real HTTPS → CONNECT / SONKS, connection reset, half-routing, time out, heavy-directed isolation and downloading SHA256; Windows True Succession ACL, old file migration, read-only file failure, file occupancy failure and recovery after release. False token with all changes in the temporary directory.
- 4090 also reproduces the actual PowerShell 7.6.5 module path: Old assistant Get-Acl failed to load and correct the sub-process module path successfully; also covers the actual 8.3 short-path and incompatible module automatic return.
- was not updated to confirm the disappearance of the original failure at this time by the reporter Windows 10,19041/Clash TUN fakeIP. Do not therefore declare that their agents, DNS or all network failures have been resolved.
- ACL is an access control, not an encryption; it does not protect a certificate from being read by the same user process, SYSTEM or administrator. Shared service must use the correct running account; do not expand ACL for testing. Read permission check Cache by file identity and metadata, not continuous file monitoring.
