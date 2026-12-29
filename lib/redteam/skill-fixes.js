/**
 * Skill-fix copy (zero dependencies, pure ESM)
 *
 * Purpose: feeds the console "Skill library" tab  -  every **unavailable** skill must tell the user right away "how to fix it", 
 * rather than only reporting"what is missing".`skill-availability.js` makes the verdict (missing env var / missing tool / unfilled placeholder / shadowed by a same-named skill), 
 * This file turns each verdict class into executable steps:
 *   · `TOOL_FIXES`    -  per-tool install methods (in step with `scripts/redteam-setup.sh` stay consistent: anything auto-installable is left to that script)
 *   · `SKILL_FIXES`   -  per-skill extra fix steps (FOFA_KEY, VPS address, browser extension...)
 *   · `toolNameOfPath` / `fixesForIssue`   -  turning "some path does not exist"verdicts like this into concrete advice
 *
 * Copy rules: one sentence that says plainly "what this is / how to top it up", wrap every command in backticks, invent no URLs or version numbers, 
 * Body text uses no markdown emphasis (the panel renders plain text).`fixesForIssue()` the advice produced per verdict branch is **single-line**
 * (does not collapse when rendered as a list item); falling back to `SKILL_FIXES` may contain newlines  -  skill copy allows 1–3 lines.
 */

/** One-click repair entry that ships with the repository (tool downloads, FOFA_KEY/VPS and the FOFA_KEY/VPS guidance all live in this one scriptthe script). */
const SETUP = 'bash $DSH_HOME/redteam/setup.sh --yes'

/** Fallback advice for whenwhat is missingyou have no idea what is missing. */
const GENERIC_FIX = 'By User' + SETUP + '`Completion tools and configurations (soft, etc., can run repeatedly; missing downloads, damaged removes weights),'
  + 'Changed `$DSH_HOME/.env` and restarted `dsh web` only became effective; it was still impossible to re-install the redteam plugin once more.'

/** What the toolkit attachment actually installs. Do notwrite"missing: runwrite it as ”something is missing, so fetch it from the attachment”and unpack it". */
const TOOLKIT_TARBALL = 'Upstream releasing `dsh-redteam-mode-<version>-toolkit.tar.gz` assets of dsh-redteam-mode (currently only README, several skills md and redteam-setup.sh, excluding binary or scripts below)'

/* ── Per-tool repair recipes ───────────────────────────────────────────────────────────── */

const FRP_FIX = {
  what: 'frp Intranet penetration: `frps` runs service-ends on VPS, `frpc` runs client-ends on target (two binarys in the same release package)',
  install: 'run `' + SETUP + '` , which unpacks `frpc` + `frps` 到 `$DSH HOME/redteam/toolkit/frp/`;'
    + 'Take `frp_<version>_linux_amd64.tar.gz` manually from GitHub releases of fadier/frp when scripts are not covered, release `frpc`/`frps` into the same directory and `chmod +x`',
}

const LIGOLO_FIX = {
  what: 'ligolo-ng TUN Tun tunnel (`proxy` server + `agent` target), chisel/frp alternative channel, needs root to build virtual network Cut.',
  install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/ligolo/proxy` 与 `.../ligolo/agent ’ ;'
    + 'Or get `proxy_*_linux_amd64.tar.gz` / `agent_*_linux_amd64.tar.gz` from nitHub removes `proxy_*_linux_amd64.tar.gz` / `agent_*_linux_amd64.tar.gz` from nitcha30/ ligolo-ng, and press the name above and place `toolkit/ligolo/` and `chmod +x`',
}

export const TOOL_FIXES = {
  /* ── setup. sh downloads into toolkit/ the binaries under toolkit/ ── */
  fscan: {
    what: 'Intranet all-in-one scan (liveness/ports/service ID/28 weak-password classes/unauthorized/high-risk vulns, v2.2.1)',
    install: 'run `' + SETUP + '` , which tops up `$DSH HOME/redteam/toolkit/fscan/fscan ’ ;'
      + 'When only down to `fscan.zip` is unpressured, manually depresses `fscan` binary and `chmod +x`; scripts are still not completed downloading the corresponding platform binary (with `fscan_windows_x64.exe`, `fscan_linux_arm64`) from shad1ng/ fscan GitHub returns',
  },
  gogo: {
    what: 'Intranet mapping and fingerprint engine (v2.15.0, active+passive fingerprints, key-info extraction, nuclei template POCs)',
    install: 'setup. sh to gogo only, not automatically download (upstream asset name irregular): run ’' + SETUP + '`See the tip,'
      + 'Then you can take the binary from the platform, the main program. `$DSH_HOME/redteam/toolkit/gogo/gogo`,Windows/arm64 variant()`gogo_windows_amd64.exe`I don’t know.`gogo_linux_arm64`) Same directory, all `chmod +x`',
  },
  suo5: {
    what: 'suo5: core intranet breakout tool that builds a SOCKS5 tunnel over WebShell/HTTP (v2.2.0, static Go, no dependencies)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/suo5/suo5-linux-amd64 ’ ;'
      + 'Or take `suo5-linux-amd64` from zema1/ suo5 GitHub releases to this path and `chmod +x`',
  },
  chisel: {
    what: 'chisel HTTP tunnel (server and client are the same binary, v1.12.0)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/chisel/chisel`;'
      + '`chisel_<version>_linux_amd64.gz`, `gunzip`, or `chmod +x` after taking `chisel_<version>_linux_amd64.gz` from GitHubrera/chisel',
  },
  frp: FRP_FIX,
  frpc: FRP_FIX,
  frps: FRP_FIX,
  subfinder: {
    what: 'Passive subdomain enumeration (ProjectDiscovery, v2.16.0, multi-source aggregation)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/subfinder/subfinder ’ ;'
      + 'Or take it from GitHub reports `subfinder_<version>_linux_amd64.zip` Unpressure and put it in. `chmod +x`',
  },
  dnsx: {
    what: 'Bulk DNS resolution/bruteforce/wildcard filtering (ProjectDiscovery, v1.3.1)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/dnsx/dnsx ’ ;'
      + 'Or from GitHub reports `dnsx_<version>_linux_amd64.zip` Unpressure and put it in. `chmod +x`',
  },
  naabu: {
    what: 'High-speed port scanning (Project Discovery, v2.6.1; SYN requires root, non root plus `-scan-type c`)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/naabu/naabu ’ ;'
      + 'Or from GitHub reports `naabu_<version>_linux_amd64.zip` Unpressure and put it in. `chmod +x`',
  },
  httpx: {
    what: 'HTTP survivability/title/state code/technical anchor detection (ProjectDiscovery, v1.12.0; `/usr/bin/httpx` is the CLI of the Python httpx library, not this)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/httpx/httpx ’ ;'
      + 'or remove `httpx_<version>_linux_amd64.zip` depressures from GitHub releases of project description/httpx and insert `chmod +x`;'
      + 'In the command line, support the call of packaged script `pd-httpx` (see entry `pd-httpx`)',
  },
  ksubdomain: {
    what: 'Stateless subdomain bruteforce (knownsec ksubdomain v0.7, faster than dnsx bruteforce, needs root to send packets)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/ksubdomain/ksubdomain ’ ;'
      + 'Or put in the `chmod +x` when the linux version of the compression package is removed from the GitHub releases of knownec/ ksubdomain',
  },
  ligolo: LIGOLO_FIX,
  'ligolo-proxy': LIGOLO_FIX,
  'ligolo-agent': LIGOLO_FIX,
  gowitness: {
    what: 'Bulk web page screenshots for evidence (sensepost/gowitness)',
    install: 'run `' + SETUP + '` , which installs into `$DH HOME/redteam/toolkit/gowitness/gowits’;'
      + 'Or get `gowitness-<version>-linux-amd64` and `chmod +x` from GitHub releases of sensipost/gowitness - '
      + 'note the download must be complete (a truncated binary is present with correct permissions yet prints nothing)',
  },
  oneforall: {
    what: 'OneForAll subdomain collects family barrels (v.0.4.5, source code + `.venv`, slow but full)',
    install: 'run `' + SETUP + '` , which drops the source into `$DSH_HOME/redteam/toolkit/oneforall/OneForAll-0.4.5/` and build  `.venv ’ dependency;'
      + 'Cannot load main line without prejudice - replace with `subfinder` + `ksubdomain`',
  },
  vps: {
    what: 'VPS login (`REDTEAM_VPS_HOST` / `REDTEAM_VPS_KEY`) and transit script `vps.sh`: rebound Shell, payload delivery, landing of tunnel exit End',
    install: 'run `' + SETUP + '` prompts for the VPS address and private key path; put the key at `$DH HOME/redteam/toolkit/vps/id rsa` 并 `chmod600` (connectivity) '
      + '`ssh -i $DSH_HOME/redteam/toolkit/vps/id_rsa -o BatchMode=yes <user>@<ip> \'echo ok\'` to verify);'
      + 'Script `$DSH_HOME/redteam/toolkit/vps/vps.sh` is not attached to the toolbox: write the executionable script (at least `serve <port>` and `exec`) by the sub-command of the skill `vps-reverse-shell` and `chmod +x`',
  },
  'nuclei-templates': {
    what: 'Nuclei Template Library (13000+ Template, `nuclei -t` and `redteam_poc_search` relying on it)',
    install: 'run `' + SETUP + '` , which installs to `~/.local/nuclei-templates`; you can also run it separately `nuclei-update-templates` (not more than once a week);'
      + 'The number of templates is less than 1000. `nuclei -tl` Make sure the template library is not broken.',
  },

  /* ── Skillsreference, setup. sh does not download it, but setup. sh does not download, and the toolkit attachmentdoes not carry either ── */
  dirsearch: {
    what: 'Directory/file bruteforce (Python, v0.5.0; thorough wordlists, friendly reports, bundled runtime)',
    install: 'Not on the download list for setup.sh: fetch source package from GitHub releases in maurosoria/dirsearch, to `$DSH_HOME/redteam/toolkit/dirsearch/` '
      + '(Ensure that `toolkit/dirsearch/dirsearch` is enforceable, `chmod +x`); temporarily available on top of `feroxbuster`/ `ffuf`/ `gobuster`',
  },
  behinder: {
    what: 'Ice Scorpion v4.1 Client + Encrypted Horse Template (`toolkit/Behinder/server/*.jsp|php|aspx`, WebShell Delivery Main)',
    install: 'setup.sh does not download it, ' + TOOLKIT_TARBALL + 'I don’t know. (a) Take its own client to the Scorpion Page and place it on `toolkit/Behinder/`;'
      + 'Just keep `toolkit/Behinder/server/` seven templates in position when horse templates are required (no GUI can also be created with `sed` for key); `java -jar` is required, so the machine needs Java',
  },
  godzilla: {
    what: 'Godzilla v4.0.1 Client (`godzilla.jar`, GUI Generate JSP/PHP/ASPX fully encrypted payload)',
    install: 'setup.sh does not download it, ' + TOOLKIT_TARBALL + 'I don’t know. Take `godzilla.jar` to the Gosra Page and put it on `toolkit/Godzilla/`;'
      + 'Start requires Java (`apt install openjdk-17-jre`) with graphic session (`DISPLAY=:10.0`)',
  },
  antsword: {
    what: 'China AntSword (Loader + Source Directory, first start to select Source Catalogue `antSword-2.1.16`)',
    install: 'setup.sh does not download it, ' + TOOLKIT_TARBALL + 'I don’t know. Go to the AntSword official repository to fetch Loader and Source Directory, to `toolkit/AntSword/` ('
      + '`toolkit/AntSword/AntSword-Loader-v4.0.3-linux-x64/AntSword` enforceable)',
  },
  netexec: {
    what: 'Netexec (nxc) Intranet horizontal/quicking tool (`toolkit/netexec/`, also `apt install netexec` on Kali)',
    install: '`apt install netexec`; version of the machine toolbox in `$DSH_HOME/redteam/toolkit/netexec/`'
      + 'Missing from ' + TOOLKIT_TARBALL + ' Undo, or use `pipx install netexec` as official document',
  },

  /* ── Skillsappear in skills, setup. sh local scripts and binaries that setup. sh ignoresthe script/binaries ── */
  'pd-httpx': {
    what: 'Package Script (`~/.local/bin/pd-httpx`) for ProjectDiscovery httpx - Avoid Collapse with the CLI of the Python httpx Library',
    install: 'Run first.' + SETUP + '` , which installs `$DH HOME/redteam/toolkit/httpx/httpx`, re-established packaged scripts and empowered:'
      + '`printf \'#!/usr/bin/env bash\\nexec "\${DSH_HOME:-$HOME/.dsh}/redteam/toolkit/httpx/httpx" "$@"\\n\' > ~/.local/bin/pd-httpx && chmod +x ~/.local/bin/pd-httpx`',
  },
  'kimi-chrome': {
    what: 'Start the boot script (`~/.local/bin/kimi-chrome`) of the browser that can be driven by Kimi WebBridge Extension',
    install: 'First load browser: `apt install google-chrome-stable` (or `apt install chromium`); then build `~/.local/bin/kimi-chrome`:'
      + 'By default `exec /usr/bin/google-chrome --no-first-run --no-default-browser-check "$@"`, `KIMI_BROWSER=chromium` was replaced by `/usr/bin/chromium`,'
      + 'Start with `systemctl start kimi-webbridge` rounded up the daemon, last `chmod +x ~/.local/bin/kimi-chrome`',
  },
  'kimi-webbridge': {
    what: 'Kimi WebBridge Local daemon (systemd service `kimi-webbridge`, listening `127.0.0.1:10086`, skills driven by real browser)',
    install: 'The daemon is in `~/.kimi-webbridge/bin/kimi-webbridge`, managed by `/etc/systemd/system/kimi-webbridge.service`:'
      + 'Reload `sudo systemctl enable --now kimi-webbridge` and confirm `"running": true` with `~/.kimi-webbridge/bin/kimi-webbridge status`;'
      + 'Browser extensions are automatically installed by enterprise policy from the Chrome Application Shop (ID `fldmhceldgbpfpkbgopacenieobmligc`), Chrome 137+ Do not decompress Load',
  },
  chromium: {
    what: 'Chromium Browser (headless DOM / screenshot / generation of PDF zero-dependent scheme, `/usr/bin/chromium`)',
    install: '`apt install chromium` (possibly `google-chrome-stable`); usage: `/usr/bin/chromium --headless=new --no-sandbox --dump-dom <url>`'
      + '`--screenshot=runs/shot.png`',
  },
  'playwright-cli': {
    what: 'Playwright CLI (autonomy of browsers when clicking/waiting/multi-label, `npx --yes @playwright/cli@latest`)',
    install: '`npx --yes @playwright/cli@latest`; browser missing `npx playwright install chromium`;'
      + 'always add `--browser chromium`(the default chrome channel reports `Chromium distribution \'chrome\' is not found`)',
  },

  /* ── System tools (setup. sh only checks, install with apt when missing apt) ── */
  nmap: {
    what: 'Port/service/script scanning (ships with Kali, the workhorse for active scanning)',
    install: '`apt install nmap`; SYN Scan (`-sS`) requires `sudo`, using `-sT` when not authorized',
  },
  masscan: {
    what: 'Ultra-fast port scanning (sweeps big ranges, very noisy)',
    install: '`apt install masscan`; package need root, always limit `--rate` and mandate',
  },
  nuclei: {
    what: 'Template-composed bug scan (Nday/1day to detect main power, machine in `/usr/bin/nuclei`I’m not sure.',
    install: '`apt install nuclei`; also fill up the template library: `nuclei -update-templates` (team in `~/.local/nuclei-templates`)',
  },
  sqlmap: {
    what: 'SQL injection detection and exploitation',
    install: '`apt install sqlmap`',
  },
  ffuf: {
    what: 'Web fuzz / directory bruteforce (fastest and most flexible; multiple wordlists, vhost, parameter fuzz)',
    install: '`apt install ffuf`',
  },
  feroxbuster: {
    what: 'Recursive directory bruteforce (Rust, follows directory depth automatically, the go-to for directory brute)',
    install: '`apt install feroxbuster`',
  },
  gobuster: {
    what: 'Lightweight directory/DNS/vhost bruteforce (dir/dns/vhost modes)',
    install: '`apt install gobuster`',
  },
  hydra: {
    what: 'Online weak-password bruteforce (50+ protocols: SSH/FTP/RDP/SMB/MySQL/MSSQL/Web forms)',
    install: '`apt install hydra`',
  },
  john: {
    what: 'John the Ripper offline hash cracking (CPU route, good for small wordlists/rules)',
    install: '`apt install john`;Dictionary missing first `apt install wordlists` Again. `gunzip /usr/share/wordlists/rockyou.txt.gz`',
  },
  hashcat: {
    what: 'hashcat offline hash/password cracking (GPU first; CPU is very slow)',
    install: '`apt install hashcat`; first `hashcat --identify hashes.txt` confirmation mode number (e.g. NTLM `-m 1000`, Kerberast `-m 13100`)',
  },
  wpscan: {
    what: 'WordPress vulnerability and user enumeration scanning',
    install: '`apt install wpscan`;tip `wpscan --update` if gap is required',
  },
  nikto: {
    what: 'Web server configuration and known-issue scanning',
    install: '`apt install nikto`',
  },
  whatweb: {
    what: 'Web fingerprinting (CMS/framework/middleware/version)',
    install: '`apt install whatweb`',
  },
  amass: {
    what: 'Subdomain enumeration and asset mapping (OWASP Amass)',
    install: '`apt install amass`; Passive mode `amass enum -passive -d <domain>`',
  },
  theharvester: {
    what: 'Public-source email/subdomain/host collection (theHarvester)',
    install: '`apt install theharvester`',
  },
  msfconsole: {
    what: 'Metasploit framework (`exploit/multi/handler` receiving rebound Shell, `web_delivery` delivery load)',
    install: '`apt install metasploit-framework` (provided `msfconsole`); first-time `msfdb init`',
  },
  searchsploit: {
    what: 'Local Exploit-DB search (find public POCs by component/version)',
    install: '`apt install exploitdb` (provide `searchsploit`); update library with `searchsploit -u`',
  },
  proxychains4: {
    what: 'Proxy one command TCP traffic into the intranet (used with a socks5 tunnel)',
    install: '`apt install proxychains4`; point only `-f` to temporary configurations under `runs/` (e. g. `proxychains4 -f runs/proxychains-1080.conf ...`) without changing `/etc/proxychains4.conf`',
  },
  socat: {
    what: 'Full-TTY reverse-shell listener / port forwarding (steadier than nc, gets you a PTY)',
    install: '`apt install socat`',
  },
  nc: {
    what: 'Netcat: Reacting Shell Listening and Connectivity Test (`nc -lvnp <port>`)',
    install: '`apt install netcat-traditional` (provide `nc`; Debian system `netcat-openbsd` also)',
  },
  tmux: {
    what: 'Session persistence: listeners and tunnels must run inside tmux, or an SSH drop loses them',
    install: '`apt install tmux`; Usage: `tmux new -s handler`, `tmux a -t handler`',
  },
  impacket: {
    what: 'Impacket protocol package (PtH/ PsExec/ WMI/DCOM/ Kerberos/ Documented Repository, Kali with 61 `impacket-*` commands)',
    install: '`apt install python3-impacket`; common command `impacket-wmiexec` / `impacket-psexec` / `impacket-secretsdump` / `impacket-GetNPUsers`',
  },
  enum4linux: {
    what: 'SMB/AD environment enumeration (users, shares, groups, password policy)',
    install: '`apt install enum4linux` (new edition plus `enum4linux-ng`)',
  },
  'redis-cli': {
    what: 'Redis client (read-only probing and webshell writing against unauthorized Redis)',
    install: '`apt install redis-tools` (provided `redis-cli`)',
  },
  mysql: {
    what: 'MySQL/MariaDB client (pull data from unauthorized/weak-password MySQL)',
    install: '`apt install default-mysql-client` (Kali top `mariadb-client`)',
  },
}

/* ── Per-skill repair recipes ───────────────────────────────────────────────────────────── */

export const SKILL_FIXES = {
  'active-scan': 'Scanner: `apt install nmap masscan`; `toolkit/naabu/naabu` Run without ’' + SETUP + '`.'
    + 'SYN scanning for non-root naabu plus `-scan-type c`, nmap/masscan must require `sudo`; the target is within its mandate before the sweep.',

  'asset-correlation': 'Pure repository/connectivity skills, without relying on external tools or reading environmental variables; not normally available is the missing skill files or older plugin versions -- '
    + 'Restart `dsh web` after re-installing the redteam plugin to confirm that the `redteam_asset_link` tool is available.',

  'browser-automation': 'Browsers: `apt install chromium` (or `google-chrome-stable`); Playwright route `npx playwright install chromium`.'
    + 'always add `--browser chromium`(the default chrome channel reports `Chromium distribution \'chrome\' is not found`).',

  'chisel-tunnel': 'Supplementary binary `toolkit/chisel/chisel`: Run ’' + SETUP + '`.\n'
    + 'The tunnel ends with a VPS: Confirm. `$DSH_HOME/.env` In there. `REDTEAM_VPS_HOST` / `REDTEAM_VPS_USER` / `REDTEAM_VPS_KEY`I don’t know.'
    + 'Before command `set -a; . "$DSH_HOME/.env"; set +a`;refining `.env` Must be restarted. `dsh web`The security team remember to release the tunnel port.',

  'cn-proxy-pool': 'Only `curl`/ `python3` (deficient for `apt install curl`); not available for multiple skill files missing - restarting `dsh web` after re-installing plugins.'
    + 'The proxy is assigned to `-proxy` / `-x` / `--proxy` only on a single command and does not move the system agent or `/etc/proxychains4.conf`.',

  'credential-attack': '`apt install hydra hashcat john`;dictionaries `sudo apt install wordlists` Back `gunzip /usr/share/wordlists/rockyou.txt.gz`I don’t know.'
    + '`hashcat` is slow, priority little dictionary + rule (`-r /usr/share/hashcat/rules/best64.rule`) when it does not have GPU.',

  'dir-bruteforce': '`apt install feroxbuster ffuf gobuster`; `toolkit/dirsearch/dirsearch` is not in the download list for setup.sh - '
    + 'Gets the source code from maurorosoria/dirsearch to `$DSH_HOME/redteam/toolkit/dirsearch/` and assures implementation.',

  'fofa-recon': 'set `FOFA_KEY`: sign in at <https://fofa.info> → profile → API Key.\n'
    + '(a) Write in `$DSH_HOME/.env` (`FOFA_KEY=your-key`, `chmod 600`) or temporary `export FOFA_KEY=...`, and restart `dsh web` until this process becomes effective;'
    + 'Custom `curl -s "https://fofa.info/api/v1/info/my?key=$FOFA_KEY"` To return `"error":false`I don’t know.\n'
    + 'Or run by the user' + SETUP + '` (script and on-site verification).',

  'frp-tunnel': '`toolkit/frp/frps`, `toolkit/frp/frpc`: Run' + SETUP + '` (two binary at a time).\n'
    + 'VPS side to `REDTEAM_VPS_HOST` / `REDTEAM_VPS_KEY` (`$DSH_HOME/.env`) command to pre-`set -a; . "$DSH_HOME/.env"; set +a`,'
    + 'Change to restart `dsh web` and release frps listening ports in cloud security.',

  'fscan-intranet': '`toolkit/fscan/fscan`: Run ’' + SETUP + '`; if you only got `fscan.zip`, unpack `fscan` 并 `Chmod+x`.\n'
    + '`<YOUR_VPS_IP>` is a placeholder in the technical body: restarting `dsh web` after `$DSH_HOME/.env` writes `REDTEAM_VPS_HOST=<real IP>`, which is not the only source of information.'
    + 'or edit `$DSH_HOME/skills/fscan-intranet.md` to change `<YOUR_VPS_IP>` to a real address (load service: VPS to run `vps.sh serve 9100`).',

  'gogo-intranet': '`gogo` setup.sh does not automatically download: binary from platform from chainreactors/gogo GitHub releases'
    + 'Put `$DSH_HOME/redteam/toolkit/gogo/gogo`(Windows/arm64 variant in directory) and `chmod +x`I don’t know.\n'
    + 'The `<YOUR_VPS_IP>` placeholder fills it out by `fscan-intranet`: `.env` writes in `REDTEAM_VPS_HOST` and restarts `dsh web`,'
    + 'or directly edit `$DSH_HOME/skills/gogo-intranet.md` replacement placeholder.',

  'kimi-webbridge': 'Browser Extension + Launcher two things: Extensions are automatically installed by enterprise strategy from the Chrome application store (ID `fldmhceldgbpfpkbgopacenieobmligc`), which is an example of how to use the use of technology to create a new technology.'
    + 'Chome 137+ Move! `--load-extension`;No, Chrome/Chromium first `apt install chromium` Or pretend. `google-chrome-stable`I don’t know.\n'
    + 'Builder `~/.local/bin/kimi-chrome` (default `/usr/bin/google-chrome`, `KIMI_BROWSER=chromium` cut Chromium) and `chmod +x`;'
    + 'daemon `sudo systemctl enable --now kimi-webbridge` Pull up.\n'
    + '`curl -s http://127.0.0.1:10086/status` Lee. `extension_connected` Yes `false` , start with the browser (`kimi-chrome`Check again.',

  'lateral-movement': '`apt install python3-impacket enum4linux smbclient` (Kali with 61 `/usr/bin/impacket-*`; offline deciphered `apt install hashcat`.'
    + 'All the commands of the Intranet target are tunneled: `proxychains4 -f runs/proxychains-<port>.conf ...`, do not change the system `proxychains` configuration.',

  'nuclei-scan': '`apt install nuclei`; templates library `~/.local/nuclei-templates` If you don’t, `nuclei -update-templates`Run!' + SETUP + '`As well as.'
    + 'Update `nuclei -tl` to confirm that the template library is not broken and that the number of templates is less than 1000.',

  'passive-recon': '`curl` / `dig` / `jq`: `apt install curl dnsutils jq`; this skill does not require any API key.'
    + 'Not normally available is the missing skills file or the old plugin version - restarting `dsh web` after re-installing the plugin.',

  'recon-pipeline': 'One completion toolbox: Run ’' + SETUP + '`(subfinder / dnsx / naabu / httpx / ksubdomain is all in).\n'
    + '`~/.local/bin/pd-httpx` means a packaged script for `toolkit/httpx/httpx`, which is rebuilt on `TOOL_FIXES["pd-httpx"]` if it is missing;'
    + 'OneForAll failing to install does not block the main path; use subfinder + ksubdomain instead.',

  'redteam-setup': 'Environment script in `$DSH_HOME/redteam/setup.sh`; no file description is npm version to download from GitHub Releaase '
    + '`dsh-redteam-mode-<version>-toolkit.tar.gz`, when depressed, the user executes its own README step.\n'
    + 'After completing the `FOFA_KEY` and VPS, restart `dsh web` and write the tag: `mkdir -p "$DSH_HOME/redteam" && date -Is > "$DSH_HOME/redteam/.setup-complete"`, and finally run another `redteam_preflight` review.',

  'shell-handler': 'This machine listening tool:`apt install netcat-traditional socat tmux`MSF route plus `apt install metasploit-framework`I’m not sure.\n'
    + 'VPS variable read from `$DSH_HOME/.env`: `set -a; . "$DSH_HOME/.env"; set +a` before command; run without `REDTEAM_VPS_HOST`' + SETUP + '`Additional,'
    + 'Changed `.env` Must be restarted. `dsh web`I don’t know. The listening is always played in the tmux, so SSH is not separated from the session.',

  'suo5-tunnel': '`toolkit/suo5/suo5-linux-amd64`: Run ’' + SETUP + '`(or take the same-named binary from zema1/suo5 GitHub releases) and `Chmod+x`.\n'
    + 'Re-launching of `dsh web` after tunnel exit/transit dependent VPS: `$DSH_HOME/.env` with `REDTEAM_VPS_HOST` / `REDTEAM_VPS_KEY`;'
    + 'WebShell at the tunnel entrance must be a scorpion/goslama (see skills `webshell-toolkit`), otherwise the user cannot be reused.',

  'unauth-exploit': 'Load client:`apt install redis-tools default-mysql-client python3-impacket`(MSSQL) `impacket-mssqlclient`I’m not sure.\n'
    + 'Intranet targets need tunnels: `apt install proxychains4` followed by `-f runs/proxychains-<port>.conf`, or build socks 5 with skills `suo5-tunnel`;'
    + 'The `REDTEAM_VPS_HOST` step of not relying on VPS when it is fit will be ruled out.',

  'vps-reverse-shell': 'Fill VPS: Run ’' + SETUP + '` , which prompts for `REDTEAM_VPS_HOST`(()`User@host`) and  `REDTEAM_VPS_KEY`(private key path, default `US$DSH HOME/redteam/toolkit/vps/id rsa`).\n'
    + 'You can also write manually. `$DSH_HOME/.env` Restart After `dsh web`, or edit directly `$DSH_HOME/skills/vps-reverse-shell.md`Put `<YOUR_VPS_IP>` / `<VPS_HOSTNAME>` Change to real address.\n'
    + 'the private key must be `chmod 600`, connectivity is checked with `ssh -i $DSH_HOME/redteam/toolkit/vps/id_rsa -o BatchMode=yes <user>@<ip> \'echo ok\'` to verify; open 22 and 9000-9999 in the security group.',

  'web-fingerprint': '`~/.local/bin/pd-httpx` is rebuilt by `TOOL_FIXES["pd-httpx"]` if it is missing (it is exec `toolkit/httpx/httpx`);'
    + '`nuclei` is missing on `apt install nuclei`, and the technology recognition template library is filled with `nuclei -update-templates`.',

  'webshell-toolkit': '`toolkit/Behinder`, `toolkit/Godzilla`, `toolkit/AntSword` is not in setup.sh' + TOOLKIT_TARBALL + ': '
    + 'fetch them from their own release pages and put them in the matching directories.\n'
    + 'GUI needs Java to meet with graphics: `java -version` confirmation (for `apt install openjdk-17-jre`), `DISPLAY=:10.0`;'
    + 'When no GUI is available, the ice scorpion horse (the template is in `toolkit/Behinder/server/`) is generated directly by `sed`.',
}

/* ── Internal helpers ─────────────────────────────────────────────────────────────── */

/** Common extensions (`fscan_windows_x64.exe`, `vps.sh`, `godzilla.jar` ...). */
const EXT_RE = /\.(exe|zip|tar\.gz|tgz|gz|bz2|xz|jar|sh|py|bin|txt|md|json)$/i
/** Platform suffixessuffix (`_windows_x64`, `-linux-amd64`, `_darwin_arm64` ...). */
const PLATFORM_RE = /[-_](windows|win32|win64|win|linux|darwin|macos|osx|freebsd)[-_][a-z0-9_.]+$/
/** Architecture suffixessuffix (bare `_amd64` / `-arm64`). */
const ARCH_RE = /[-_](amd64|x86_64|x64|arm64|aarch64|arm|386|i386|i686|mips[a-z0-9]*)$/

/**
 * Clean a binary/directory name down to a tool name: strip the extension, strip platform and arch suffixes, lowercase.
 * after cleaning, no ASCII letter remains (e.g. `manifest.md`, pure symbols) return null  -  that is not a tool name.
 */
function cleanToolName(raw) {
  let out = String(raw == null ? '' : raw).trim()
  if (out === '') return null
  out = out.replace(EXT_RE, '')
  let prev = ''
  while (out !== '' && out !== prev) {
    prev = out
    out = out.replace(PLATFORM_RE, '').replace(ARCH_RE, '')
  }
  out = out.toLowerCase()
  return /[a-z]/.test(out) ? out : null
}

/**
 * Extract the tool name from a path (returns `null`).
 *   · `.../redteam/toolkit/<tool>/...` → `toolkit/` the first directory segment after (`suo5-linux-amd64` → `suo5`)
 *   · `~/.local/bin/xxx`, `/usr/bin/xxx`, `~/.local/xxx` -> file name
 *   · a bare name (`fscan_windows_x64.exe`, `gogo_linux_arm64`) -> the name after stripping the platform suffix
 *   · any other path (`/usr/share/wordlists/rockyou.txt`, `skills/x.md`) ->  `null`
 */
export function toolNameOfPath(p) {
  if (typeof p !== 'string') return null
  const s = p.trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[, . ; , : ,;:)\]}>) ]]+$/, '')
    .replace(/\\/g, '/')
  if (s === '') return null
  let candidate = null
  const at = s.lastIndexOf('toolkit/')
  if (at !== -1) {
    candidate = s.slice(at + 'toolkit/'.length).split('/').filter((seg) => seg !== '')[0] || null
  } else if (/\/bin\//.test(s) || /(^|\/)\.local\//.test(s)) {
    const segs = s.split('/').filter((seg) => seg !== '')
    candidate = segs.length > 0 ? segs[segs.length - 1] : null
  } else if (!s.includes('/')) {
    candidate = s
  }
  return candidate === null ? null : cleanToolName(candidate)
}

/** Normalizing aliases: `impacket-wmiexec` commands like this map to `impacket` commands such as impacket-wmiexec map onto this one recipe. */
function canonicalTool(name) {
  const n = String(name || '')
  if (n.startsWith('impacket-')) return 'impacket'
  if (n.startsWith('enum4linux-')) return 'enum4linux'
  return n
}

/** How to obtain each environment variable (do not invent one when unsure, ask the user to fill in the value). */
const ENV_HINTS = {
  FOFA_KEY: 'sign in at <https://fofa.info> → profile → API Key; to self-test `curl -s "https://fofa.info/api/v1/info/my?key=$FOFA_KEY"` returning `"error":false`  counts as valid',
  REDTEAM_VPS_HOST: 'Fill in VPS login address `user@host` (e. g. `export REDTEAM_VPS_HOST=ubuntu@203.0.113.10`)',
  REDTEAM_VPS_USER: 'Fill in VPS login user (default `ubuntu`)',
  REDTEAM_VPS_KEY: 'Fill VPS private key path (default `$DSH_HOME/redteam/toolkit/vps/id_rsa`, permissions must `chmod 600`)',
}

function asArray(v) {
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x.trim() !== '')
  if (typeof v === 'string' && v.trim() !== '') return [v]
  return []
}

/**
 * Turns the `skill-availability.js` verdict into one fix line.
 *
 * @param issue - `{ kind, skill, paths?, env?, placeholder? }`, 
 *   `kind` ∈ `'file-missing' | 'content-missing' | 'env-missing' | 'path-missing' | 'placeholder' | 'shadowed'`.
 *   also accepts `checkSkill()`  extras beyond the `problems` beyond those; field types are loose (string or array both work).
 * @returns one advice line (no newline; commands stay inside backticks). When unsure, fall back to `SKILL_FIXES[skill]`, then fall back to the generic advice.
 */
export function fixesForIssue(issue) {
  const it = issue && typeof issue === 'object' ? issue : {}
  const kind = typeof it.kind === 'string' ? it.kind : ''
  const skill = typeof it.skill === 'string' ? it.skill : ''
  const skillName = skill === '' ? '<skill name>' : skill
  const skillHint = skill !== '' && Object.prototype.hasOwnProperty.call(SKILL_FIXES, skill) ? SKILL_FIXES[skill] : ''
  const parts = []

  if (kind === 'path-missing') {
    const tools = []
    const seen = new Set()
    for (const p of asArray(it.paths)) {
      const name = toolNameOfPath(p)
      if (name === null) continue
      const canon = canonicalTool(name)
      if (seen.has(canon)) continue          // list each tool only once
      seen.add(canon)
      tools.push({ name, canon, path: p })
    }
    if (tools.length > 0) {
      const items = tools.map(({ name, canon, path }) => {
        const fix = Object.prototype.hasOwnProperty.call(TOOL_FIXES, canon) ? TOOL_FIXES[canon] : null
        if (fix === null) {
          return '`' + name + '`(()' + path + ': This machine doesn’t have this tool. Run' + SETUP + '` Completing;'
            + 'Still missing is the platform binary from the tool’s official release page to this path `chmod +x`'
        }
        return '`' + name + '`(()' + path + '): ' + fix.what + '. Fix: ' + fix.install
      })
      parts.push('' + tools.length + ' A tool, article by article:' + items.join('; '))
      parts.push('If you don’t want it, you run.' + SETUP + '`(Charlie et al.: missing downloads, damaged deletions) and re-inspection.')
    }
  } else if (kind === 'env-missing') {
    const names = asArray(it.env)
    if (names.length > 0) {
      const items = names.map((n) => {
        const hint = Object.prototype.hasOwnProperty.call(ENV_HINTS, n) ? ENV_HINTS[n] : 'the value is up to you'
        return '`' + n + '`: `export ' + n + '= Value' + hint + ')'
      })
      parts.push('missing env vars: ' + items.join('; ') + '.')
      parts.push('Endurance: Write in `$DSH_HOME/.env` (a row of `NAME=value`, with recommendations for `chmod 600`) and have to restart the current `dsh web` process to read it out;'
        + 'Or run by the user' + SETUP + '`(the script prompts and validates on the spot `FOFA KEY ’, VPS-related variables.')
    }
  } else if (kind === 'placeholder') {
    const ph = typeof it.placeholder === 'string' && it.placeholder.trim() !== '' ? it.placeholder.trim() : 'external infrastructure address'
    parts.push('Skill body' + ph + '`Or a placeholder (indicating that the environment is not yet VPS).')
    parts.push('Fill: Run ’' + SETUP + '` , which prompts for `REDTEAM_VPS_HOST`(()`User@host`) and  `REDTEAM_VPS_KEY`(private key path, default `$DSH HOME/redteam/toolkit/vps/id rsa ’ );'
      + 'You can also manually write `$DSH_HOME/.env` and restart `dsh web`, or edit `$DSH HOME/skills/' + skillName + '.md`, replacing the placeholders with real addresses (remember `chmod 600`.')
  } else if (kind === 'shadowed') {
    parts.push('Skills are covered by the same name version: `' + skillName + '`There is another (more well-equipped) skill of the same name in other skills,'
      + 'but the incomplete copy that comes first in the current skill-root order is the one that loads.')
    parts.push('(a) Reform: Root the skill that has been configured at the top of the skills root order (plugin/skill catalogue set-up reordered), re-opening `dsh web` for re-examination;'
      + 'if you do not need the other copy, delete it or rename it so it cannot shadow again.')
  } else if (kind === 'file-stale') {
    parts.push('The file path recorded by the skill does not exist on this machine (the skill body still loads, so calls are unaffected): that path was resolved on another machine last time, so on a new machine it is guaranteed dead.')
    parts.push('Reform: Re-launch once `dsh web` (the `$DSH_HOME/redteam/skills` where the plug-in starts to synchronize the skills of the package to the machine);'
      + 'If this machine `DSH_HOME` does not correspond to the directory actually used by the host (replaced in a non-default directory), point `DSH_HOME` to the one that the host actually uses to restart.')
  } else if (kind === 'file-missing') {
    parts.push('Skills files do not exist: re-install the redteam plugin (or hang the skills catalogue back to the skills root) to cover the skills files, and then restart `dsh web` for another medical examination.')
    parts.push('If you put your own skills, confirm that the document is rooted in the skills and that the file name corresponds to the skills name (`<skill-name>.md`).')
  } else if (kind === 'content-missing') {
    parts.push('skill body unreadable (metadata only, so availability cannot be judged): reinstall the redteam plugin to restore the skill files; '
      + 'If a source of remote skills is identified, re-raise the source and restart `dsh web`.')
    parts.push('Just make sure you can use it and actually load it once with the `skill` tool' + skillName + '`.')
  }

  if (parts.length === 0) parts.push(skillHint !== '' ? skillHint : GENERIC_FIX)
  return parts.join(' ')
}
