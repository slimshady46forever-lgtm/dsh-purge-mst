# Support

DSH Purge MST is a private-preview, community-maintained fork. Support is best-effort and happens through the repository issue tracker once it is available to you.

## Before opening an issue

1. Confirm the package version from `package.json` and the DeepSeek Harness version you are using.
2. Run `npm run check` on the exact commit.
3. Reproduce with a disposable profile if the problem involves host patches.
4. Remove tokens, account identifiers, personal paths, and runtime dumps from logs.

## Where to ask

| Topic | Where |
|---|---|
| Reproducible fork defect | Open a bug report in this repository when private issues are enabled |
| Documentation gap or typo | Open a documentation issue or submit a focused pull request |
| Feature proposal | Use the feature request template and describe the operator problem first |
| Security vulnerability | Follow [SECURITY.md](SECURITY.md); do not open a public issue |
| Unmodified upstream behavior | Check the upstream project first, then note whether the fork changes that surface |

## What to include

- Fork version, host version, operating system, and Node.js version
- Minimal reproduction and expected versus actual result
- Whether a backup or rollback was attempted
- Relevant redacted output from `npm run validate` or the plugin status surface

Never attach a real `.env`, key file, ASAR archive containing private material, or a full DSH profile without reviewing it first.
