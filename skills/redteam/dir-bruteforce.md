---
name: dir-bruteforce
description: "Directory and file brute force: admin entry points, backup files, config leaks, source code and VCS exposure (ffuf/feroxbuster/dirsearch/gobuster)"
whenToUse: "Web liveness is confirmed but fingerprints give no direct Nday lead; hidden paths are needed such as admin panels, backups, configs, source code, upload points"
role: vuln-scan
enabled: true
---

# Directory and file brute force (the main entry-point finder)

**In real engagements most entry points are not reached through a CVE but found by directory brute force**: admin panels at `/admin`, backups such as `www.zip`, configs such as `.env`,
source code at `.git/`, API docs at `swagger-ui.html`, upload points, debug pages, actuator/druid consoles.
This skill covers the four tools already provisioned locally - **do not use only one of them**; their wordlists and decision logic differ and they complement each other.

## Local tools

| Tool | Path | Version | Characteristics |
| --- | --- | --- | --- |
| **feroxbuster** | `/usr/bin/feroxbuster` | 2.13.1 | Rust; best recursive brute force, follows directory depth automatically, **first choice** |
| **ffuf** | `/usr/bin/ffuf` | 2.1.0-dev | Fastest and most flexible; supports multiple wordlists / vhost / parameter fuzzing |
| **dirsearch** | `$DSH_HOME/redteam/toolkit/dirsearch/dirsearch` | v0.5.0 | Python. `setup.sh` does not download it; place it at that path yourself |
| **gobuster** | `/usr/bin/gobuster` | - | Lightweight and stable; dir/dns/vhost modes |

## 1. feroxbuster (first choice: recursion plus automatic filtering)

```bash
feroxbuster -u https://target.example.com \
  -w /usr/share/seclists/Discovery/Web-Content/raft-large-directories.txt \
  -x php,asp,aspx,jsp,html,js,zip,tar.gz,bak,sql,txt,xml,json,config \
  -d 3 -t 30 --rate-limit 80 --timeout 10 \
  --filter-status 404 --filter-size 0 \
  -o runs/ferox-target.txt --json -o runs/ferox-target.json
```

Key points: keep `-d 3` (recursion depth) modest; `--rate-limit` lets the server breathe; the `-x` suffix list must include **backup and config** types.

## 2. ffuf (fastest, multiple wordlists / vhost / parameters)

```bash
# Directories and files (two rounds: directories first, then suffixes on the directories that hit)
ffuf -u https://target/FUZZ -w /usr/share/seclists/Discovery/Web-Content/raft-medium-directories.txt \
  -mc 200,204,301,302,307,401,403,500 -fc 404 -t 40 -rate 80 -timeout 10 \
  -o runs/ffuf-dir.json -of json

# Sensitive files (backups/configs/source/keys)
ffuf -u https://target/FUZZ -w /usr/share/seclists/Discovery/Web-Content/quickhits.txt \
  -mc all -fc 404 -t 40 -o runs/ffuf-quick.json -of json

# vhost discovery (multiple sites on one IP; edge assets often surface here)
ffuf -u https://target/ -H "Host: FUZZ.example.com" \
  -w /usr/share/seclists/Discovery/DNS/subdomains-top1million-20000.txt \
  -fs 0 -mc all -t 50 -o runs/ffuf-vhost.json -of json
```

## 3. dirsearch (thorough wordlists, good for gap filling)

```bash
$DSH_HOME/redteam/toolkit/dirsearch/dirsearch \
  -u https://target.example.com -e php,asp,aspx,jsp,zip,bak,txt,sql,json \
  --random-agent -t 30 --delay 0.1 --exclude-status 404 \
  -r -R 3 --format json -o runs/dirsearch-target.json
```

## 4. gobuster (lightweight fallback)

```bash
gobuster dir -u https://target -w /usr/share/seclists/Discovery/Web-Content/common.txt \
  -x php,asp,aspx,jsp,zip,bak -t 30 -k -o runs/gobuster-target.txt
```

## Wordlists (already on the machine; prefer these)

| Purpose | Path |
| --- | --- |
| Large directory wordlist | `/usr/share/seclists/Discovery/Web-Content/raft-large-directories.txt` |
| Medium directory wordlist | `/usr/share/seclists/Discovery/Web-Content/raft-medium-directories.txt` |
| Common files | `/usr/share/seclists/Discovery/Web-Content/common.txt` |
| Sensitive files (quickhits) | `/usr/share/seclists/Discovery/Web-Content/quickhits.txt` |
| Subdomains (for vhost) | `/usr/share/seclists/Discovery/DNS/subdomains-top1million-20000.txt` |

Wordlist directories: `/usr/share/seclists`, `/usr/share/wordlists`. **When wordlists are missing**, build a small custom list from the
organization-specific terms already collected in `redteam_credential_list` (brand names, pinyin abbreviations) - a targeted list often hits more than a generic large one.

## High-value targets (once hit, follow through to the end)

| Hit | Next step |
| --- | --- |
| `/admin`, `/manage`, `/login`, admin paths | Route to the account/permission line: default or weak passwords (skill `credential-attack`) |
| `.git/`, `.svn/`, `.env`, `config.php.bak`, `www.zip`, `web.rar` | **Source and config leak**: pull them apart for database connection strings, keys, hard-coded accounts -> `redteam_credential_add` |
| `swagger-ui.html`, `/v2/api-docs`, `/openapi.json` | Extract the full endpoint inventory -> unauthenticated-access and IDOR probing (skill `unauth-exploit`) |
| `actuator`, `druid`, `/console`, `/jmx` | Unauthenticated consoles, often a direct path to RCE or the database |
| Upload points, import, backup restore, template/report designers | Hand to the exploit role to chain into getshell |
| `.ssh/`, `id_rsa`, `*.pem`, `*.jks` | Private key leak -> try logging in directly (`ssh -i`) |

## Noise reduction and self-preservation

1. **You must calibrate against soft 404s first**: request a random non-existent path, note the status code and response length, and use them for `--filter-size` / `-fs`.
2. **Rate limiting**: start at `-rate 80` / `--delay 0.1` / `-t 30`; when a WAF blocks you (lots of 403/429) drop to 5-10 req/s.
3. **Do not touch dangerous paths**: do not brute force `/logout`, `/reboot`, `/shutdown`, `/delete*`, `/reset*` and similar state-changing paths;
   exclude them from wordlists too (they cause business outages and score nothing in the drill).
4. **Blocked more than 3 times -> abandon** that asset (`redteam_asset_test` status=abandoned + blocked=true) and move on.
5. **Intranet targets go through a tunnel**: feroxbuster `--proxy socks5://127.0.0.1:1080`, ffuf `-x socks5://127.0.0.1:1080`
   (skill `suo5-tunnel`).

## Output and persistence (mandatory)

1. **A hidden path is not itself a scoring item**, but **every path that yields something must be persisted**:
   - admin panel/upload point/API docs found -> record into the asset's `redteam_asset_test` `surface` (append-style) and hand it to the next vulnerability-discovery/exploitation action;
   - leaked source/config/keys/credentials -> `redteam_credential_add` (`source=config-leak`, `tool` records path and command, `secret_value` holds the plaintext);
   - unauthenticated endpoints/consoles -> `redteam_vuln_add` directly (with `evidence` output) + `redteam_http_evidence_add`.
2. `redteam_chain_add` for each key action: `stage_code=internet` (or `internal`),
   `tool` holds the literal command text (e.g. `feroxbuster -u https://target -w raft-large-directories.txt -x php,zip,bak -d 3 --rate-limit 80`),
   `result` holds the hit summary (e.g. `hit /admin/, /backup/www.zip, /.env`).
3. Immediately write back `status`/`test`/`surface` with `redteam_asset_test` after the run - if you skip the status write, the next operator will certainly rescan.
4. Always keep wordlists and result files under `runs/` (the report must be reproducible).
