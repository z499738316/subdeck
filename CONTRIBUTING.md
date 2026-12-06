# 贡献指南

Subdeck（订阅控制台）是自托管应用仓库：`package.json` 中 `private: true`，不以 npm 包形式发布，贡献通过源码合并进入项目。提交前请阅读本页；安全问题见 [SECURITY.md](SECURITY.md)，行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 开发环境

- Node.js 26.13+（最低版本以 `package.json` 的 `engines` 为准）。
- 安装依赖：`npm ci`。
- 运行数据必须放在仓库外，例如 `DATA_DIR=/tmp/subdeck-data`；不要提交 `data/`、`secret.key` 或数据库文件。
- 端到端测试需要浏览器：`npx playwright install chromium`（CI 使用 `--with-deps chromium`）。

## 提交前检查

在仓库根目录执行，全部通过再提交 PR：

```bash
npm run gate:dev        # 提交前门禁：docs/lint/format/contract/build（含 typecheck）/size
npm run build:web       # 生成 public/ 构建产物（npm test 的前置；新克隆必须先跑）
npm test                # 后端单测
npm run test:web        # 前端单测
npm run e2e             # Playwright（调试单文件时使用）
npm run e2e:sharded     # 并行 e2e，与 CI 一致
npm run docs:check      # 文档/链接/过期路径/疑似密钥
npm run licenses:check  # 许可证与第三方声明一致性
npm run public:check    # 公开仓库内容检查
```

## PR 规则

- 小步提交：一个 PR 只做一件事，避免把无关重构和功能混在一起。
- 附测试：PR 模板写清执行的命令与真实结果；修复缺陷时尽量先补失败用例。
- 不含敏感信息：不提交密钥、token、`secret.key`、生产凭据、真实用户数据。
- 不贴生产信息：不把生产 URL、数据库转储、访问日志原文放进 PR、issue 或截图。
- UI 变更：附 390/900/1440 宽、浅色/深色截图，按 [DESIGN.md](DESIGN.md) 的视觉契约。
- 不兼容变更：在 PR 模板写「旧 → 新」，不要默认保留旧行为。

## CLA 签署

本项目接收的贡献按 AGPL-3.0-only 授权，同时通过 [CLA.md](CLA.md) 授权项目方以单独商业许可再许可；这是 README 双许可说明的前提。首次贡献需要在 PR 中完成以下步骤：

1. 阅读 [CLA.md](CLA.md)。
2. 在 PR 描述里勾选 CLA 复选框。
3. 在 PR 评论中回复固定语句：`I have read the CLA and agree to its terms.`

企业贡献者（雇主拥有贡献的知识产权等）请先联系维护者（占位：`security@example.com`，公开前替换），另行签署企业 CLA。

## 文档与提交信息

- 长期文档以 `docs/README.md` 为唯一索引；新增/移动文档同步登记。
- 提交信息说明变更目的与影响；不要 force-push 已评审分支。
