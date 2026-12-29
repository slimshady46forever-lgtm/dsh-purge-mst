---
name: nuclei-scan
description: "nuclei template-driven vulnerability scanning: 13,000+ templates covering CVEs, exposures, misconfigurations and default logins; the main Nday and 1day detection method"
whenToUse: "In the vulnerability-discovery phase, once a live asset list exists, for bulk Nday/1day detection; or when a component version is known and you want to confirm quickly whether a ready-made template exists"
role: vuln-scan
enabled: true
---

# nuclei (template-driven vulnerability detection)

`nuclei` is the **workhorse** of the vulnerability-discovery phase: one command covers CVEs, exposures, misconfigurations, default credentials and unauthenticated access.
The template library is already provisioned locally (paths below) - **do not go online hunting for POCs again**.

## Local binary and templates

| Item | Value |
| --- | --- |
| Binary | `/usr/bin/nuclei` (v3.11.1) |
| Template library | `~/.local/nuclei-templates` (**13,742 templates**) |
| Template version | v10.4.9 (updated 2026-09-18) |
| Configuration | `~/.config/nuclei/config.yaml`, `.templates-config.json` |

Template distribution (cite by class in the report): `http/` 11,364 (of which `http/cves` 4,320, `http/misconfiguration` 981,
`http/vulnerabilities` 961, `http/exposures` 707, `http/default-logins` 307), `cloud/` 663, `file/` 447,
`network/` 282, `dast/` 251.

**Updating templates**: `nuclei -update-templates` (no more than once a week; after updating run `-tl` first to confirm nothing broke).

## Basic usage

```bash
# 1) Fast check of a single target (see what would match first, without actually firing)
nuclei -u https://target.example.com -severity critical,high,medium -rl 30 -c 15

# 2) Bulk: live URL list exported from the asset database
nuclei -l runs/alive-urls.txt -severity critical,high -rl 50 -c 25 \
  -jsonl -o runs/nuclei-$(date +%m%d-%H%M).jsonl

# 3) Specific templates (known component version -> precise strike, high hit rate, low noise)
nuclei -u http://target:8080 -t http/cves/2021/CVE-2021-44228.yaml
nuclei -u http://target -t http/exposures/ -t http/default-logins/

# 4) By tags in bulk
nuclei -l runs/alive-urls.txt -tags seeyon,weaver,panel,exposure -rl 20

# 5) Only list which templates would run (no packets sent; assess coverage first)
nuclei -l runs/alive-urls.txt -tags cve -tl
```

## Key parameters (common in this scenario)

| Parameter | Effect | Recommendation |
| --- | --- | --- |
| `-rl` | Requests per second cap | 30-50 on the internet side; drop to 5 once a WAF notices you |
| `-c` | Concurrent templates | 15-25; higher will knock over small sites |
| `-severity` | Run only the given severities | A drill only cares about `critical,high` (medium/low score nothing) |
| `-tags` / `-t` | Template selection | Prefer these when you have fingerprint leads; do not fire everything |
| `-jsonl -o` | Structured output | **must land in `runs/`**; the report cites it |
| `-proxy` | Go through a proxy | For noise reduction use `cn-proxy-pool`; **intranet targets go through the suo5 tunnel with `-proxy socks5://127.0.0.1:1080`** |
| `-H` | Custom header | Carry Cookie/Token to test authenticated functionality |
| `-duc` | Disable the template update check | Saves time in bulk runs |
| `-stats -si 30` | Progress output | Watch progress on long runs |

## Working with the knowledge base (look it up first, never duplicate work)

Before starting, run `redteam_poc_search` (by CVE / component / version / body characteristic) - it queries two layers at once: **the local POC knowledge base + the local nuclei template library**.
If it hits, use `redteam_poc_get` for the full text or run `nuclei -t <template>` directly; only search the internet when both layers miss, and hand-roll last.

Backfill validated new templates/EXPs with `redteam_poc_add` (with `category` + `engagement` + `asset_target` + `verified` + `verified_note`, sanitized of this engagement's target details).

## Noise reduction and self-preservation (important)

1. **The default ignore file already excludes dangerous tags**: `~/.config/nuclei/.nuclei-ignore` ignores `dos`, `local`, `fuzz`, `bruteforce`, `txt-service` by default -
   **do not remove these ignores to "scan more thoroughly"**; DoS templates take production systems down and destroy the drill outright.
2. **Probe before firing**: run one pass with `-severity critical,high` first; after hits, drill into the specific findings. Do not fire everything at once.
3. **WAF/blocking handling**: when blocked, first drop `-rl` to 5 and add `--delay 1s`, rotate the UA (`-H "User-Agent: ..."`),
   and if needed switch egress with the `cn-proxy-pool` skill; **after more than 3 cumulative blocks on the same target abandon it immediately** (`redteam_asset_test` status=abandoned + blocked=true) and move to the next target.
4. **Keep production systems out of business peak hours**: templates for scheduled/batch jobs (e.g. those triggering sync or index rebuilds) should be validated on test/pre-production assets first.

## Output and persistence (mandatory)

Persist immediately after the run; **do not save it all up for the end**:

1. Read `runs/nuclei-*.jsonl` and call `redteam_vuln_add` per row:
   - `title` (template name + match point), `severity`, `cve` (the template's `classification.cve-id`), `target` (**with the port**),
     `evidence` (match output/response characteristics/matched-at), `confidence=confirmed` (a nuclei match is confirmation of presence at the response layer),
     `gained` (what it yields), `agent=vuln-scan`.
2. **Pair every confirmed vulnerability with one `redteam_http_evidence_add`**: request line + Host + key request headers + response summary (the template's `curl-command` field can be used directly).
3. `redteam_chain_add` for each key action: `stage_code=recon` or `internet`,
   `tool` holds **the literal command text** (e.g. `nuclei -l runs/alive-urls.txt -severity critical,high -rl 50 -jsonl -o runs/nuclei-0918.jsonl`),
   `result` holds the output summary (e.g. `3 hits: CVE-2023-xxxx (critical) ...`).
4. Right after testing an asset, write back with `redteam_asset_test`: `status` (testing/tested/no_surface/blocked), `test` (append-style conclusion), `surface` (what remains testable).
5. **Only record surfaces that can score**: information disclosure, version exposure, CORS/CSRF, SSL and response-header issues unrelated to scoring get **at most one exclusion line**; do not dig deeper and do not rerun.

## Common pitfalls

| Symptom | Cause | Handling |
| --- | --- | --- |
| No hits at all | Target is not HTTP, or templates are ignored | Add `-tl` to see which templates actually ran; confirm protocol `-t http/` vs `network/` |
| Lots of `could not resolve` | Dead links in the URL list | Filter liveness first with `pd-httpx`: `pd-httpx -l all.txt -o alive-urls.txt -silent` |
| A pile of low/info hits | severity not restricted | For a drill add `-severity critical,high,medium` |
| Target knocked offline | Concurrency too high / dos templates ran | Lower `-rl`/`-c`; confirm the ignore file was not modified |
| Intranet targets unreachable | Not going through the tunnel | Add `-proxy socks5://127.0.0.1:<suo5 port>` (skill `suo5-tunnel`) |
