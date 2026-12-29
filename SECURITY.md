# Security Policy

## Supported versions

DSH Purge MST is a private preview. Security fixes are applied to the current English fork line only.

| Version | Security support |
|---|---|
| `1.7.33-dsh021-en.5` and subsequent `en.x` builds on this line | Best-effort, current preview |
| Earlier upstream packages and unrelated mirrors | Not maintained here |

## Report a vulnerability privately

**Do not open a public issue for a vulnerability or include live secrets in any report.**

Use GitHub's private vulnerability reporting for `slimshady46forever-lgtm/dsh-purge-mst` when available. If that channel is not visible, contact the maintainer through GitHub and ask for a private reporting path without disclosing technical details in public.

Please include:

- affected fork version, host version, operating system, and Node.js version;
- the security boundary that is crossed and the impact;
- minimal reproduction steps or a proof of concept;
- whether the issue is inherited from upstream or introduced by this fork;
- a suggested fix or mitigation if you have one.

The maintainer will acknowledge a complete report when practical, coordinate a fix and disclosure window, and credit reporters who want attribution. This preview has no bug bounty.

## Scope

### In scope

- Patch staging or rollback logic that can modify, replace, or delete files outside its intended profile boundary.
- Archive or update verification that accepts a file it should reject.
- Credential disclosure from repository files, logs, build output, or local bridge responses.
- A local service or bridge exposed more broadly than intended without a clear warning.
- Supply-chain or release-process weaknesses in this repository.
- Documentation that teaches an unsafe procedure likely to cause a host compromise.

### Usually out of scope

- Behavior that requires a host already compromised by another local administrator or malware.
- The upstream project's unrelated systems when this repository does not modify or distribute that code.
- Vulnerabilities in DeepSeek Harness itself with no fork-specific impact; report those to the appropriate upstream channel.
- The intentional capability of authorized local operators to modify their own test profile.
- Dependency advisories with no reachable path in the packaged code; include a concrete path if you believe one exists.

## Safe research expectations

Test only systems you own or are explicitly authorized to use. Use disposable profiles and minimal data. Stop when you have demonstrated impact; do not pivot into unrelated accounts, services, or networks. Give the maintainer a reasonable opportunity to remediate before public disclosure.

See [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md) for assets, trust boundaries, and operator responsibilities.
