# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-23

First public release. This release consolidates and stabilizes the plugin's
0.2.x–0.6.x feature line.

### Added

- Live deep-think card above the composer while a turn is running, showing the
  current reasoning streamed from the model, with automatic Chinese translation
  and a segmented Chinese / Original toggle.
- Per-turn review row at the end of every finished turn ("已深度思考（用时 N 秒）"),
  expandable to read that turn's reasoning at any time. Reasoning is taken from
  the live chat snapshot and falls back to the host session log through
  `GET /deep-think/api/history`.
- Host translation endpoint `POST /deep-think/api/translate` and health check
  `GET /deep-think/api/ping`. Translation uses the session's default model
  with thinking disabled for low latency, rejects truncated results, and
  caches completed translations in `$DSH_HOME/deep-think/translations.json`.
- Zero-dependency test suite (`node --test`, 52 tests covering the host and the
  client), `npm run check` project validation, and GitHub Actions CI on
  Node.js 20 and 22.
- Visual merge with `dsh-progress-caption`'s progress strip: when the strip is
  rendered directly below the thinking card, both share one rounded card.

### Changed

- The live card closes automatically when the turn finishes instead of staying
  above the composer; the finished turn's reasoning lives in the turn tail.
- UI aligned with DSH's default design tokens (neutral surfaces, radius,
  typography, focus rings, reduced-motion handling) and adapted for narrow and
  mobile viewports.
- Package metadata: MIT license, repository/homepage/bugs fields, and `main` /
  `exports` now point at the existing `./index.js`.

### Fixed

- Finished turns lost their reasoning in snapshots because settled assistant
  nodes are emitted as `kind: "assistant"` with top-level `blocks`; reasoning
  extraction now handles both settled and streaming nodes.
- Truncated translations (`finish.kind === "max-tokens"`) are no longer cached;
  only fully completed (`stop`) responses are accepted.
- History retrieval is defensive against missing persistence services, open
  failures, and malformed event payloads.

### Removed

- AI turn summary feature and the separate history popover; both are replaced
  by the per-turn review row at the end of each turn.

[1.0.0]: https://github.com/Trajan-by/dsh-deep-think/releases/tag/v1.0.0
