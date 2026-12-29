---
name: active-scan
description: "Active port and service scanning (nmap/masscan), strictly within the authorized scope"
whenToUse: "When you need to confirm asset liveness and open ports"
role: recon
enabled: true
---

## Pre-checks
1. Confirm the target CIDR is inside the authorized scope.
2. Confirm the current time window allows active scanning.

## Commands
- Fast liveness: `nmap -sn <cidr>`
- All ports (rate-limited): `nmap -sS -p- --min-rate 1000 -T4 <target> -oX runs/nmap-full.xml`
- Service versions: `nmap -sV -sC -p <ports> <target> -oX runs/nmap-svc.xml`

## Tools already provisioned locally (absolute paths; prefer them over hand-rolling commands)
| Purpose | Command |
| --- | --- |
| Port scanning | `nmap` / `masscan` / `~/.dsh/redteam/toolkit/naabu/naabu` (SYN needs root, otherwise add `-scan-type c`) |
| Intranet comprehensive scan | `~/.dsh/redteam/toolkit/fscan/fscan` (skill fscan-intranet) |
| Intranet mapping / fingerprinting | `~/.dsh/redteam/toolkit/gogo/gogo` (skill gogo-intranet) |
| HTTP probing (ProjectDiscovery) | `~/.local/bin/pd-httpx` (**note: `/usr/bin/httpx` is the CLI of the Python httpx library, not this one**) |
| Subdomain / resolution | `~/.dsh/redteam/toolkit/subfinder/subfinder`, `~/.dsh/redteam/toolkit/dnsx/dnsx` |
| POC scanning | `nuclei` (templates are already in `~/.local/nuclei-templates`) |
| Directory brute force | `ffuf`, `~/.dsh/redteam/toolkit/dirsearch/dirsearch` |
| Tunnels | `~/.dsh/redteam/toolkit/suo5/suo5-linux-amd64`, `toolkit/chisel/chisel`, `toolkit/frp/{frpc,frps}` |
| Full inventory | the inventory `.md` docs under `~/.dsh/redteam/toolkit/` |

`setup.sh` does not download dirsearch. The inventory `.md` docs are documentation only; a missing copy does not mean the scanner is not installed. Windows and ARM builds are not part of the install script either.

## Persistence requirements
provenance = `active`, tool = `nmap`/`masscan`, and record a scan_run.
