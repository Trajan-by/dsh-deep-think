# Contributing

Thanks for taking the time to improve `dsh-deep-think`!

## Getting started

1. Fork and clone the repository.
2. The plugin has **no runtime or dev dependencies**; Node.js 20+ is enough.
3. Run the project checks:

   ```bash
   npm run check   # syntax, JSON/YAML/XML validation, packaging checks
   npm test        # node --test
   npm run ci      # check + test
   ```

## Project layout

| Path | Purpose |
| ---- | ------- |
| `index.js` | Host plugin: `/deep-think/api/ping`, `/translate`, `/history` |
| `client.js` | Browser plugin: live dock card, turn-tail review, styles |
| `cordis.patch.yml` | Bundle manifest that registers the plugin row |
| `test/` | Zero-dependency tests using `node:test` and `node:vm` |
| `scripts/check.mjs` | Packaging and format validation |
| `docs/preview.svg` | Interface preview used in the README |

## Reporting bugs

Use the bug report issue form. Include the plugin version, DSH version, OS,
reproduction steps, expected vs. actual behavior, and relevant console output.
**Redact tokens, API keys, private paths, and session content.**

## Pull requests

- Keep changes focused and backwards compatible; existing behavior and public
  routes must keep working.
- Add or update tests for behavior changes and run `npm run ci` locally.
- Do not add runtime dependencies unless clearly justified.
- Update `CHANGELOG.md` under `## [Unreleased]` (or the upcoming version) for
  user-visible changes.
- Use clear, imperative commit messages (e.g. `fix: reject truncated
  translation cache entries`).
- Screenshots in issues/PRs must be anonymized (no real workspace names or
  chat contents).

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development tips

- Client changes are hot-reloaded by DSH's client module watcher when the
  plugin is loaded from a linked directory; reload the page if needed.
- Host changes require restarting DSH or reloading the profile bundle.
- All API routes are same-origin and unauthenticated by DSH's local server
  policy; do not add endpoints that expose environment variables, files, or
  credentials.
