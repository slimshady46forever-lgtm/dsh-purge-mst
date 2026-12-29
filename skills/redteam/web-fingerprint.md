---
name: web-fingerprint
description: "Web service fingerprinting: framework, middleware, CMS, component versions"
whenToUse: "An HTTP/HTTPS service has been found and the technology stack must be identified"
role: recon
enabled: true
---

## Method
1. Response headers: `Server`, `X-Powered-By`, `Set-Cookie` characteristics.
2. Page characteristics: favicon hash, static asset paths, error pages, robots.txt.
3. Active probing: the nuclei technology-detection templates `nuclei -u <url> -tags tech`; for HTTP liveness plus a technology summary use `~/.local/bin/pd-httpx -l urls.txt -tech-detect -title -status-code -web-server` (**the ProjectDiscovery build must be pd-httpx; `/usr/bin/httpx` is the CLI of the Python library**).
4. For bulk fingerprinting across large netblocks use the `gogo-intranet` skill (`gogo -i <cidr> -p top2 -v --af`; active fingerprinting requires `-v`).
5. Version comparison: infer product and version from the fingerprint to prepare for vulnerability detection.

## Persistence requirements
Write into the fingerprint table: category (framework/middleware/CMS/component), vendor, product, version, evidence.
