# DSH Purge Offense Kit

Version `1.7.33-dsh021-en.3` (Offense Kit 2.0.0) adds an English-only offensive security toolkit to
the DSH Purge Red Team preset. The kit is registered by
`dsh-purge-community/redteam/tools`; no separate preset row is required.

## Execution backend: WSL2 Kali only

Every network-facing operation runs inside the `kali-linux` WSL2 distro as
`OFFENSE_WSL_USER` (default `root` for raw sockets and source-port access):
target hostname resolution, TCP/UDP scanning, HTTP/HTTPS, Scapy capture and
forging, Nmap and Metasploit. Windows is the DSH control and packaging layer
only. There is no Windows socket, Npcap, `nmap.exe`, `python.exe` or native
msfconsole fallback. The kit's pure payload arithmetic stays on the DSH host.

The Python backends and specs are read through `/mnt/<drive>/...`; output files
are written through the same drvfs mount and returned to DSH as Windows paths.
The kit augments the Kali `RLIMIT_NOFILE` soft limit when needed so the
scanner can use the requested concurrency. `source_ips` are Kali-assigned
addresses, not Windows interface addresses.

Defaults: `OFFENSE_WSL_DISTRO=kali-linux`, `OFFENSE_WSL_USER=root`. On the
installed Kali Everything environment this provides nmap 7.991, masscan 1.3.2,
tshark 4.6.10, Metasploit 6.5.9-dev and Python 3.14.10 with Scapy 2.8.0.

## Target policy

The Offense Kit applies no target-side restrictions:

- No host allowlist or denylist.
- No private, loopback, link-local, multicast or reserved-range exclusions.
- No hostname, TLD, bank, exchange or region blocklist.
- IPv4/IPv6 literals, CIDR ranges, IP ranges, shorthand final-octet ranges,
  hostnames (all A/AAAA records) and URLs are accepted.
- The drill console authorization is always open in this build
  (`lib/drill-grant.js` returns `granted: true`).
- Kali-side port scanning covers the complete TCP and UDP port spaces
  (1-65535) with caller-controlled concurrency and timing.

The operator remains responsible for choosing targets and for the traffic the
plugin sends.

## Tools registered in Red Team mode

There are 21 `offense_*` tools.

### Status and target expansion

| Tool | Purpose |
| --- | --- |
| `offense_status` | Show the WSL2 backend, Kali hostname/kernel, Kali interfaces and source IPs, and probe Kali's Nmap, Masscan, tshark, Python/Scapy and Metasploit. |
| `offense_target_expand` | Expand unrestricted targets. Hostnames are resolved by Kali's resolver. `limit: 0` streams every address in the supplied ranges. |

### Kali-side port scanning

| Tool | Purpose |
| --- | --- |
| `offense_portscan` | Asyncio Python TCP connect and connected UDP probe scanner running inside WSL2 Kali. Default port specification is `1-65535`; `protocols: "both"` scans TCP and UDP. |

Key parameters: `timeout_ms`, `concurrency` (1-65535), `delay_ms`, `jitter_ms`,
`max_rate`, `retries`, `source_ips`, `rotate_source`, `udp_payload` (text or
`hex:...`), `record_all`, `max_results`, `output_file`.

TCP results are `open`, `closed`, `filtered`, `open|filtered` or `error`.
UDP results are `open` when a response arrives and `open|filtered` on timeout.
Every interesting result is appended to a JSONL file under
`$DSH_HOME/redteam/offense-kit/scans/`.

### Editable exploit payload library

| Tool | Purpose |
| --- | --- |
| `offense_payload_list` | List/search built-in and custom payloads. |
| `offense_payload_get` | Read one payload template. |
| `offense_payload_render` | Substitute `{{variables}}` and apply encoding transforms. |
| `offense_payload_combine` | Combine library entries and inline fragments into polyglots or multi-stage payloads. |
| `offense_payload_save` | Create custom entries or override built-ins. |
| `offense_payload_delete` | Delete custom entries or hide built-ins. |
| `offense_payload_generate` | Generate cyclic/De Bruijn patterns, NOP sleds, random filler, return addresses and bad-character-filtered binary buffers. |
| `offense_payload_offset` | Find the cyclic-pattern offset of an overwritten value for crash triage. |

Twenty-five built-ins cover SQL injection (boolean, UNION, time-based, error,
auth bypass), XSS (script, image error, SVG, URI, polyglot), command injection
(POSIX and Windows), SSTI, path traversal (POSIX and Windows), XXE, SSRF, open
redirect, format strings, buffer-overflow markers and NoSQL operator injection.
Overrides and custom entries live in
`$DSH_HOME/redteam/offense-kit/payloads/library.json`.

Transforms: `url`, `url_double`, `html`, `js_unicode`, `hex`, `hex_escaped`,
`base64`, `upper`, `lower`, `alternate_case`, `reverse`, `sql_ws`,
`space_to_tab`, `newline`, `crlf`, `null_byte`, `utf16le_hex`,
`overlong_slash`, `unicode_dots`.

### Deep packet inspection and packet manipulation

| Tool | Purpose |
| --- | --- |
| `offense_packet_interfaces` | List Kali interfaces visible to Scapy with names, IPs, MACs and up state. |
| `offense_packet_capture` | Live packet capture with BPF filter, protocol decode, DNS/HTTP/TLS-SNI extraction, payload previews and regex signature rules. |
| `offense_packet_analyze` | Offline pcap/pcapng/JSONL deep inspection with conversations, protocol counts, extracted artifacts and rule matches. |
| `offense_packet_forge` | Build and send arbitrary packets from templates or explicit Scapy layers. Supports spoofed source IP/MAC, arbitrary payloads, raw L2 frames, dry-run, repeated sends, and `sr`/`sr1` response capture. |
| `offense_packet_rewrite` | Apply literal, hex or regex mutations to captured Raw payloads or layer fields, recompute checksums/lengths, write a new pcap and optionally resend modified packets. |

The bundled `packet_helper.py` uses Kali Scapy over WSL2's Linux packet sockets.
It uses Kali's `lo`, `eth0` and other WSL interfaces; Windows/Npcap interfaces
do not appear. Captured JSONL records retain `raw_b64`, payload previews,
decoded DNS/HTTP/TLS fields and rule hits.

### Nmap

| Tool | Purpose |
| --- | --- |
| `offense_nmap_scan` | Run Nmap connect/SYN/UDP/ACK/FIN/NULL/Xmas scans, service/version detection, OS detection, NSE scripts, raw `extra_args`, and stealth flags. Stores XML and returns parsed host/port/service/script/OS data. |

Nmap always runs as `wsl.exe -d kali-linux -u root -e nmap ...`; Windows
`nmap.exe` is never tried. XML paths are translated to `/mnt/<drive>/...` for
the WSL process. Results carry `execution_backend: "wsl2:kali-linux"` and
`execution.windows_execution: false`.

### Metasploit Framework

| Tool | Purpose |
| --- | --- |
| `offense_msf_search` | Search modules and return parsed module paths plus console output. |
| `offense_msf_run` | Run `check`, `run`, `exploit`, `info` or `options` against a module with datastore options, or execute an arbitrary resource-script body. |

Metasploit is driven through `wsl.exe -d kali-linux -u root -e env MSF_NO_BANNER=1 msfconsole -q -r <resource-file>`.
Resource scripts and cleaned console logs are stored under
`$DSH_HOME/redteam/offense-kit/msf/`. The first cold start can take over two
minutes; later calls on this host were measured at about 17-22 seconds.

### Stealth controls

| Tool | Purpose |
| --- | --- |
| `offense_stealth_profile` | Produce timing directives (T0 paranoid through T5 insane), a custom UA rotation pool, Kali-assigned source IPs and Nmap evasion flags. Automatic source discovery excludes loopback and virtual bridge/veth interfaces. |
| `offense_http_request` | HTTP/HTTPS request executed in Kali with per-hop random User-Agent, optional custom UA pool, jitter, Kali local source selection, headers, body and redirects. |

Stealth controls include:

- Random User-Agent rotation from seven desktop/mobile browser profiles.
- Per-probe delay and random jitter in the Kali scanner and HTTP client.
- Global `max_rate` throttling in the Kali scanner.
- Rotation across locally assigned source IP addresses for TCP/UDP probes and
  HTTP connections. The addresses must exist on local interfaces.
- Nmap `--randomize-hosts`, `--max-rate`, `--scan-delay`, `--max-retries`,
  `-D` decoys, `-f` fragmentation, `--mtu`, `--data-length` and `--spoof-mac`.
- Arbitrary source IP/MAC spoofing in raw Scapy packets.

TCP connect scanning cannot complete a handshake with an arbitrary spoofed
source address. True source-IP spoofing is therefore implemented at the raw
packet layer, while connect-style scans rotate only real local addresses.

## Data directory

All runtime state is kept outside `node_modules`:

```
$DSH_HOME/redteam/offense-kit/
  payloads/library.json
  scans/       Kali scan JSONL, Nmap XML/logs
  captures/    live and decoded capture JSONL, forged/rewritten pcap
  msf/         Metasploit resource scripts and logs
  tmp/         transient helper request files
```

`DSH_HOME` defaults to `~/.dsh`. Environment overrides: `OFFENSE_WSL_DISTRO`
(default `kali-linux`), `OFFENSE_WSL_USER` (default `root`) and
`OFFENSE_WSL_EXE` (default `%SystemRoot%\System32\wsl.exe`).

## Verification performed

The bundled self-test exercised:

- IPv4/IPv6 CIDR expansion, shorthand ranges and full 65,535-port parsing.
- 25-payload library listing, rendering, transforms, combination, save/delete
  persistence and cyclic offset recovery.
- Kali network discovery reports WSL2 kernel and `172.25.225.60` eth0 source.
- TCP open/closed detection and UDP echo-response detection through the
  Kali asyncio backend against loopback listeners inside Kali.
- HTTP probe through Kali against a Kali loopback server, with rotating UA.
- Nmap always executed in Kali against a Kali listener.
- Scapy interface discovery, forged HTTP request creation, offline DPI decode,
  regex rule hits, pcap rewrite with checksum recalculation.
- Live Kali raw ICMP forge, `sr1` echo-reply capture and live Kali Scapy
  capture of echo traffic on `lo`.
- Metasploit search (`http_version` matched
  `auxiliary/scanner/http/http_version`) and module `info`.
- Registration of all 21 tools through the real `@deepseek-ai/dsh-tools`
  `defineTool` schema compiler.

## English-only changes

The new toolkit, its Python helpers and backend, this guide, package description and tool
descriptions are written in English. The English web client remains unchanged
and the Red Team preset names/labels are English. A few pre-existing runtime
regular expressions in the refusal guard/retry subsystem intentionally match
non-English refusal text; they are detection patterns rather than UI strings.
