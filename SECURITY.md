# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 1.x     | ✅        |
| < 1.0   | ❌        |

## Reporting a vulnerability

Please report security issues **privately** through GitHub's
[private vulnerability reporting](https://github.com/Trajan-by/dsh-deep-think/security/advisories/new)
(the "Report a vulnerability" button on the repository's Security tab).
Do not open a public issue for exploitable problems.

Helpful reports include:

- the plugin version (`GET /deep-think/api/ping` or `package.json`),
- the DSH version and platform,
- minimal reproduction steps,
- impact and any suggested fix.

Please redact tokens, API keys, session logs, and personal paths before
posting. This project has no bug bounty program; reports are handled on a best
effort basis. The maintainer will acknowledge valid reports and coordinate
disclosure through the GitHub advisory.

## Scope

In scope: code in this repository (`index.js`, `client.js`, patch manifest,
packaging and CI files). Out of scope: vulnerabilities in DeepSeek Harness
itself, the model providers, or third-party plugins — report those to their
respective maintainers.

## Data handling

The plugin stores only derived translation cache entries under
`$DSH_HOME/deep-think/`. The client stores the Chinese/Original display
preference in `localStorage` under `dsh-deep-think:mode`. No credentials are
read, stored, or transmitted by this plugin.
