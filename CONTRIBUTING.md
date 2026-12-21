# Contributing

English | [中文](CONTRIBUTING.zh.md)

Thanks for your interest in Tarness! The project is maintained by Tangbo Technology and released under Apache-2.0 (upstream-derived parts remain under the MIT license; see NOTICE and THIRD-PARTY-NOTICES).

## Basics

- Commit messages follow `<type>: <summary>`, where type is `feat`, `fix`, `docs`, `refactor`, `chore` or `bridge`.
- All changes must pass `pnpm typecheck` and `pnpm lint`.
- Changes to `packages/workbench/bridge` must update the contract mapping table in `docs/BRIDGE.md` in the same change.

## Upstream sync

Tarness's kernel is forked from deepseek-harness (remote `upstream`). To sync:

```sh
git fetch upstream
git checkout tarness/main
git merge upstream/master   # conflicts concentrate in branding files and packages/workbench/
```

Brand rule: never reintroduce the "DeepSeek" or "OMP Studio" trademarks into the README, package names or CLI commands; external dependencies such as `@deepseek-ai/libreoffice-kit*` keep their original names.

## Code of conduct

Be friendly and respectful. The upstream community code of conduct also applies to this project.