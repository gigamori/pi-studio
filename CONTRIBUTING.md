# Contributing

Thank you for helping. This repository holds the Pi Studio extension for VS Code. The developer
documentation starts at [docs/dev/index.md](docs/dev/index.md), and the contribution rules (commit
messages, which document to update with which change) are in
[docs/dev/contributing.md](docs/dev/contributing.md).

## License of contributions

By opening a pull request you agree that your contribution is licensed under the MIT License,
the same license as this repository (see [LICENSE](LICENSE)).

## How this repository is built

Dependencies come from the registry, and `pnpm-lock.yaml` pins them. Two repositories are built
next to this one, at the commits pinned in `.github/pins.json`:

- [pi-web-ui](https://github.com/gigamori/pi-web-ui), the chat UI components. `package.json`
  refers to it as `file:../pi-web-ui`, and it is built (`npm ci --ignore-scripts` and
  `npm run build`) before `pnpm install`.
- [pi-studio-web-host](https://github.com/gigamori/pi-studio-web-host), the web host that the
  VSIX carries. It is needed for `pnpm package` only.

## Before you open a pull request

Put checkouts of those two repositories next to this one, build pi-web-ui, then run the same
checks as CI from this repository's root (Node.js 24, pnpm as pinned in `packageManager`):

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm package
```

## What to leave to the maintainer

- Do not change `version` in `package.json`. Releases are made by the maintainer.
- Do not change `.github/pins.json`; the maintainer moves the pins after the sibling repositories
  change.
- Avoid changing `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.github/` and `scripts/ci/` unless the
  change is the point of the pull request; say so in the description when it is.

## How pull requests are merged

Pull requests are merged by squash after the `ci-gate` check passes.

## Security issues

Do not open a public issue. See [SECURITY.md](SECURITY.md).
