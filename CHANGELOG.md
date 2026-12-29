# Changelog

All notable changes to this fork line are recorded here. The project follows a base-version-plus-custom-line convention rather than standard semantic-version ordering.

## Unreleased — private preview foundation

No public release has been published.

### Added

- Repository identity for **DSH Purge MST**, an independent English-localized fork of the packaged dsh-purge Community source.
- Polished English README with banner, capability overview, architecture, operator boundaries, and development quickstart.
- Contribution guide, code of conduct, support guide, security policy, vulnerability-report handling, and private-preview release checklist.
- Architecture, security model, fork notes, development guide, and verification guide under `docs/`.
- Archived packaged upstream instructions and manifest under `docs/reference/` for provenance.
- Offline manifest/export/documentation validator and JavaScript syntax sweep.
- Node.js tests for repository invariants, release safety, and isolated behavior of the fork-specific helpers.
- Read-only GitHub Actions checks on Ubuntu and Windows, plus grouped Dependabot updates.
- Local inspection packaging script that prints a SHA-256 checksum and never publishes.

### Changed

- Root package metadata points to this fork while preserving runtime package name and compatibility identity.
- `private: true` blocks accidental registry publication during the preview.
- Stale development commands that referenced an unavailable upstream monorepo were removed from maintained npm scripts.
- Runtime, source, and documentation claims now distinguish parsed, checked, and live-host verified states.

### Preserved from the custom packaged line

- Broad English operator localization.
- Sibling owner resolution for all DeepSeek Harness `0.3.x` releases.
- Byte-equivalence fallback for stale unsigned metadata on official unpacked Electron sidecars.
- Applied-version stamp reconciliation only after confirming the host remains patched.
- Original MIT copyright and contributor attribution.

### Verification

- Offline checks are implemented in this repository and must be recorded on the release commit.
- No live-host regression matrix or public package has been completed as part of this changelog entry.
