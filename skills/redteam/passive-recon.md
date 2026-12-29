---
name: passive-recon
description: "Passive information gathering: no contact with target hosts, public data sources only"
whenToUse: "When you need to collect intelligence on target assets without exposing yourself"
role: recon
enabled: true
---



## Data sources
- Certificate Transparency logs (crt.sh): `curl -s "https://crt.sh/?q=%25.<domain>&output=json" | jq -r '.[].name_value' | sort -u`
- DNS records: `dig +short <domain> A/AAAA/MX/TXT/NS`
- whois: registrant, netblock, ASN
- Search engines and code hosting platforms: leaked subdomains, keys, internal addresses
- Public port-mapping datasets (Shodan/Censys/FOFA and similar; an authorized API is required)

## Persistence requirements
Call redteam_asset_upsert for every finding, with provenance fixed to `passive`; `tool` records the specific data source.
