# Notice

> **Disclaimer**
>
> Vipercode is an open-source network client. It is not affiliated with OpenCode. The default
> presets are community-provided and users are responsible for complying with the Terms of
> Service of any API they connect to.
>
> Vipercode ships no provider endpoint, credential, or account. Provider entries come from a
> local file you can edit, a community template bundled as a convenience, or a community registry
> you choose to load; none is a built-in feature, an endorsement, or a permission to use any
> service. The app never signs in on your behalf.

Vipercode is a modified distribution of the OpenCode desktop application. That derivation is
a licensing fact recorded below and required by the MIT License; it is not an affiliation,
sponsorship, endorsement, or approval by OpenCode or its maintainers.

- This project: https://github.com/rajwardhanspimple/ViperCode
- Upstream project: https://github.com/anomalyco/opencode
- Upstream license: MIT
- Upstream copyright: Copyright (c) 2025 opencode

This distribution is licensed under the MIT License. The full text, including both the
upstream and the Vipercode copyright lines, is in [LICENSE](./LICENSE). That file is not
modified by the build and is redistributed with every binary release, as the MIT License
requires.

## What changed from upstream

| Area | Change |
| --- | --- |
| Product identity | Name, application id, icons, splash, wordmark, and visible strings are Vipercode. |
| Design | Four-lane desktop shell, owl mark, own colour tokens and the `vipercode` theme. |
| Egress | Multi-lane egress manager with health checks and rotation, surfaced in the UI. |
| Providers | No provider is configured or selected at launch. Provider endpoints are community data: a shipped template entry, a local file, or a registry URL the user supplies. Nothing is applied until the user presses Use. |
| Branding | No provider domain is compiled into the client; external links point at this project's repository. |
| Updates | The packaged Windows build points its update feed at this repository's releases. Builds packaged without `VIPERCODE_UPDATE_REPO` write no feed. |
| Engines | The bundled CLI engine is consumed from the upstream published package at build time. |

## Engine binary

The application runs an engine binary that is built and published by the upstream project
(`@opencode/cli-*` on npm). It is downloaded during the build rather than committed to this
repository, so every release records the exact engine version it shipped with in
`packages/desktop/resources/opencode-cli.version`.

## Third-party components

The desktop application bundles Chromium and Electron (MIT), and the dependency licenses that
apply to the upstream tree continue to apply here. The in-app About screen carries the
third-party notices dialog.
