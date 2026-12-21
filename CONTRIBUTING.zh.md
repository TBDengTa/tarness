# 贡献指南

[English](CONTRIBUTING.md) | 中文

感谢关注 Tarness！本项目由唐博科技维护，遵循 Apache-2.0 协议开源（上游衍生部分继续依 MIT 授权，见 NOTICE 与 THIRD-PARTY-NOTICES）。

## 基本约定

- 提交信息格式：`<type>: <summary>`，type 取 `feat` / `fix` / `docs` / `refactor` / `chore` / `bridge`；
- 所有变更需通过 `pnpm typecheck` 与 `pnpm lint`；
- 涉及 `packages/workbench/bridge` 的改动，需在同一提交中同步更新 `docs/BRIDGE.md` 的契约映射表。

## 上游同步策略

Tarness 内核 fork 自 deepseek-harness（remote 名为 `upstream`）。同步上游时：

```sh
git fetch upstream
git checkout tarness/main
git merge upstream/master   # conflicts concentrate in branding files and packages/workbench/
```

品牌红线：不得在 README、包名、CLI 命令中重新引入 "DeepSeek" / "OMP Studio" 商标；外部依赖 `@deepseek-ai/libreoffice-kit*` 保持原名。

## 行为准则

保持友善、尊重社区。上游社区行为准则同样适用于本项目。