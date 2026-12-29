---
name: asset-correlation
description: "Asset correlation: graph the domain-to-IP-to-C-segment-to-certificate-to-service chain"
whenToUse: "At the close of the reconnaissance phase, when an asset relationship view is needed"
role: recon
enabled: true
---

## Correlation rules
- Domain resolution -> `resolves` edge (domain -> asset)
- C-segment ownership -> `contains` edge (segment -> asset)
- Port open -> `exposes` edge (asset -> port)
- Certificate SAN sharing -> `shares_cert` edge

## Persistence requirements
Write into the edge table through redteam_asset_link; duplicate relationships are idempotent.
