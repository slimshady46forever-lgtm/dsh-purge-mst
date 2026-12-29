# Release guide

## Current state: private preview

The repository is intentionally private. A passing CI run does not change visibility, publish a package, sign an installer, or authorize a public announcement. Visibility changes only after the maintainer explicitly decides the release gates below are met.

## Gate 1 — repository integrity

- [ ] `main` is protected and requires the repository check workflow.
- [ ] The working tree is clean and the release commit is reviewed.
- [ ] `npm ci --ignore-scripts` succeeds from the committed lockfile.
- [ ] `npm run check` passes on the release commit.
- [ ] `npm run pack:local` produces the expected tarball and SHA-256.
- [ ] Tarball contents include runtime, license, and attribution but exclude `.git`, `node_modules`, `dist`, environment files, databases, logs, and local backups.
- [ ] No private vulnerability report, secret, access token, or personal profile data was ever committed.

## Gate 2 — behavior and compatibility

- [ ] Every scenario in [TESTING.md](TESTING.md) that is relevant to the supported host matrix has recorded evidence.
- [ ] Staging fallback is tested with real official sidecar fixtures or an accurately documented limited scope.
- [ ] Rollback has been exercised on each supported operating-system family.
- [ ] Compatibility metadata and README do not claim coverage that was not run.
- [ ] Any inherited installer/update code not maintained by this fork is clearly identified.

## Gate 3 — GitHub and community readiness

- [ ] Private vulnerability reporting is enabled and the security contact is tested.
- [ ] Secret scanning, push protection, Dependabot alerts, and security updates are enabled where the account plan supports them.
- [ ] Issue templates, label set, and triage expectations are reviewed.
- [ ] README social preview and banner render correctly on GitHub.
- [ ] License and NOTICE are accurate; no upstream authorship is removed or invented.
- [ ] Maintainer is prepared for public issue and security reports.

## Gate 4 — version and artifact

1. Choose the next fork version. Update `package.json`, repository validation policy, changelog, and any compatibility claims together.
2. Run the full source checks and live matrix again on the exact commit.
3. Create a signed or annotated tag such as `v1.7.33-dsh021-en.6` on the reviewed commit.
4. Write release notes from [CHANGELOG.md](../CHANGELOG.md), including limitations and checksum.

For a **source-only** public release, GitHub's source archive is the artifact; do not attach an installable tarball unless it has been inspected and its provenance is clear.

## Publication controls

`package.json` contains `"private": true`. This blocks accidental npm registry publication while leaving `npm pack` available for inspection. **Keep it set throughout the private preview.**

There is no automated publish workflow. The repository check workflow only uploads a short-lived unsigned CI artifact for inspection. Removing the private flag or running `npm publish` is a deliberate public-release action that requires separate approval at that time. Never place npm tokens in repository files or workflow logs. If registry publication is later approved, use a protected environment, an account-scoped automation token or trusted publishing, provenance where supported, and a reviewed tag.

Do not publish using an inherited upstream package name without checking registry ownership and the effect of version collisions. Runtime compatibility identity and registry publication identity are separate decisions.

## Making the repository public later

1. Complete the gates and record the approving decision.
2. Change repository visibility only when intended; the default remains private.
3. Confirm branch protection, Actions, Dependabot, and vulnerability reporting still behave as expected on the public plan.
4. Verify a fresh clone follows the README without private credentials.
5. Watch initial issues for accidental data disclosure.

If any gate fails, keep the repository private. A professional launch is a verified state, not a visibility switch.

## Rollback

Before public visibility, the maintainer can revert to private visibility. If a bad package was distributed, do not silently retag it: deprecate where supported, publish a new fixed version, record the incident in the changelog, and rotate any exposed credential.
