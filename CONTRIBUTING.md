# Contributing to DSH Purge MST

Thank you for helping improve the fork. The project favors small, reviewable changes that preserve upstream provenance and make host operations safer.

## Ground rules

- Be specific and respectful. Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- Open an issue before a large refactor or new host-writing capability.
- Keep unrelated formatting changes out of behavioral pull requests.
- Preserve copyright, license, and upstream attribution.
- Never include live credentials, personal profile data, or generated host backups in a commit.

## Development flow

```bash
npm ci --ignore-scripts
npm run check
```

For a runtime change, explain which host surface it touches and how rollback behaves. For a documentation-only change, run `npm run validate` and inspect links and rendering.

## Pull request expectations

1. Explain the operator problem and the smallest acceptable change.
2. Add or update a test when behavior or a release invariant changes.
3. State the exact checks you ran and their results.
4. Separate verified behavior from assumptions that still need a live host test.
5. Keep generated tarballs, dependency directories, and runtime state out of the branch.

## Commit and branch conventions

Short imperative subjects are preferred, for example `fix: validate staged sidecar files`. Branches may use `feat/`, `fix/`, `docs/`, or `chore/` prefixes.

## Localization

English is the maintained operator language for this line. When changing user-facing copy, keep warnings and recovery steps explicit. Do not remove a technical identifier merely because it looks untranslated.

## Upstream changes

If you port a fix from upstream, include the upstream reference and preserve the original license. Do not claim authorship of imported work. The archived files in `docs/reference/` are provenance material, not a second development tree.
