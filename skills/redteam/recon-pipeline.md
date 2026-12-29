---
name: recon-pipeline
description: "ProjectDiscovery reconnaissance pipeline: subfinder->dnsx->naabu->httpx->katana in one pass to map a domain's asset surface"
whenToUse: "In the reconnaissance phase, once you have a domain or organization name, systematically expand subdomains -> resolution -> ports -> liveness -> pages and endpoints"
role: recon
enabled: true
---

# External reconnaissance pipeline (ProjectDiscovery)

Turning "one domain" into "a list of live assets with titles, technology stacks and ports" is the standard move in the reconnaissance phase.
The four tools have a **fixed order**: enumerate subdomains first -> then resolve -> then probe ports -> then judge liveness -> finally harvest pages and endpoints.

## Local tools

| Tool | Path | Version | Role |
| --- | --- | --- | --- |
| subfinder | `$DSH_HOME/redteam/toolkit/subfinder/subfinder` | v2.16.0 | Passive subdomain enumeration (multi-source aggregation) |
| dnsx | `$DSH_HOME/redteam/toolkit/dnsx/dnsx` | v1.3.1 | Bulk resolution, DNS brute force, wildcard filtering |
| naabu | `$DSH_HOME/redteam/toolkit/naabu/naabu` | v2.6.1 | High-speed port scanning (SYN needs root, otherwise `-scan-type c`) |
| httpx | `$DSH_HOME/redteam/toolkit/httpx/httpx` (wrapper `~/.local/bin/pd-httpx`) | v1.12.0 | HTTP liveness / title / tech stack / status code |
| katana | NOT INSTALLED (use the `browser-automation` skill if crawling is needed) | - | Crawler that harvests pages and endpoints |
| ksubdomain | `$DSH_HOME/redteam/toolkit/ksubdomain/ksubdomain` | v0.7 | Stateless subdomain brute force (faster than dnsx brute force) |
| OneForAll | `$DSH_HOME/redteam/toolkit/oneforall/OneForAll-0.4.5/` (source tree, needs `.venv`) | v0.4.5 | All-in-one subdomain collection (big wordlists, slow but thorough) |

> WARNING: **`/usr/bin/httpx` is the CLI of the Python httpx library, not ProjectDiscovery's** - you must use `pd-httpx` or the absolute path.

## Standard pipeline

```bash
mkdir -p runs
TK=$DSH_HOME/redteam/toolkit
D=example.com

# (1) Subdomain enumeration (passive, multi-source)
$TK/subfinder/subfinder -d $D -all -silent -o runs/subfinder-$D.txt
# Extra: stateless brute force (when wordlists are available)
# $TK/ksubdomain/ksubdomain -d $D -f /usr/share/seclists/Discovery/DNS/subdomains-top1million-20000.txt

# (2) Wildcard filtering + resolution liveness (dnsx removes wildcard noise; this step matters)
cat runs/subfinder-$D.txt | $TK/dnsx/dnsx -silent -a -resp -o runs/dnsx-$D.txt
awk '{print $1}' runs/dnsx-$D.txt | sort -u > runs/alive-domains-$D.txt

# (3) Port scanning (top100 first for a quick pass, then all ports on live hosts)
$TK/naabu/naabu -l runs/alive-domains-$D.txt -top-ports 100 -silent -o runs/naabu-$D.txt
# All ports (slow; only once the scope is confirmed): -p - -rate 1000

# (4) HTTP liveness and fingerprinting (title/status code/tech stack/server)
$TK/httpx/httpx -l runs/alive-domains-$D.txt -ports 80,443,8080,8443,8000,8888,9000 \
  -title -status-code -tech-detect -web-server -follow-redirects -silent \
  -json -o runs/httpx-$D.jsonl

# (5) Consolidate into an asset inventory (the URL list feeds directory brute force / vulnerability scanning)
python3 - <<'PY'
import json
out=set()
for line in open('runs/httpx-'+'$D'+'.jsonl'):
    try: j=json.loads(line)
    except: continue
    if j.get('url'): out.add(j['url'])
open('runs/alive-urls.txt','w').write('\n'.join(sorted(out)))
print('alive URLs:', len(out))
PY
```

## Single-command cheatsheet (when you do not want the full pipeline)

```bash
# Subdomains only
$TK/subfinder/subfinder -d example.com -all -silent

# Live URLs only (domain list already available)
pd-httpx -l domains.txt -silent -o alive.txt

# Ports only (single IP, all ports)
nmap -sS -p- --min-rate 1000 -T4 1.2.3.4 -oX runs/nmap-1.2.3.4.xml   # skill active-scan
$TK/naabu/naabu -host 1.2.3.4 -p - -rate 1000 -silent
```

## Division of labour with other skills

| Scenario | Use |
| --- | --- |
| Organization name/domain -> internet asset surface (including unfiled and same-entity assets) | **`fofa-recon`** (cyberspace mapping, finds the most) |
| Domain -> subdomains -> liveness -> fingerprint | **this skill** (pipeline, standardized) |
| No contact with the target (purely passive) | `passive-recon` (crt.sh/dig/whois) |
| Large intranet netblocks | `gogo-intranet` (**do not use this skill against an intranet**) |
| SPA/JS-rendered pages, endpoint inventory | `browser-automation` / `kimi-webbridge` |
| Ports/service versions on live hosts | `active-scan` (nmap/masscan) |

**Recommended order**: `fofa-recon` to lay out the surface (full asset picture of the organization) -> this skill to run the pipeline per domain (liveness and fingerprints) -> `active-scan` to pin versions on the important IPs.

## Discipline

1. **Only test targets inside the authorized scope**: naabu all-port scans and ksubdomain brute force are both **active** actions; confirm scope first.
2. **Rate limiting**: start at `naabu -rate 1000`; `subfinder` without `-all` and with passive sources only stays quieter (and burns less quota).
3. **Wildcards**: `dnsx` filters them; if the results contain many random subdomains on the same IP, the target has wildcard resolution - switch to `-wd` or change the brute-force wordlist.
4. **API keys (optional enhancement)**: configuring `~/.config/subfinder/provider-config.yaml` lets `subfinder` use
   Shodan/Censys/VirusTotal and similar sources (**the user must supply the keys**, see the `redteam-setup` skill); the free sources work without keys.

## Output and persistence (mandatory)

1. **One `redteam_asset_add` per item**: `target` (domain/IP), `names` (domains), `ports` (with `url=host`, `title`, `product=server`),
   `provenance=passive` (subfinder/dnsx stage) or `active` (naabu/httpx active probing), `tool` (the specific tool name).
2. **Auto-create the C-segment per /24** (`redteam_asset_add` already does this) -> use `redteam_asset_link` to create the
   `resolves` (domain->IP) and `contains` (C-segment->IP) relations and form the graph (skill `asset-correlation`).
3. `redteam_chain_add` for each stage: `stage_code=recon`, `tool` holds the literal command text, `result` holds a count summary
   (e.g. `subfinder hit 42 subdomains -> dnsx alive 31 -> naabu 87 open ports -> httpx 19 live sites`).
4. **Flag edge assets explicitly**: test/pre-production environments (test/dev/uat/pre/staging), legacy systems, non-standard ports,
   and sites on the same C-segment/IP but not under the registered entity - put these in `note`; they are the high-priority targets during asset triage.
5. **Give the commander numbers**: subdomain count / live IP count / open port count / live site count / how many of those are high priority.
