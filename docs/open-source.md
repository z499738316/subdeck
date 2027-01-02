---
status: current
owner: dev
updated: 2027-01-02
canonical_for: ["open-source"]
supersedes: []
---

# 公开树与脱敏

本页说明 Subdeck 当前版本的公开集、排除集、允许占位与检查命令。公开仓库/历史重写/镜像推送/部署不在本页授权范围内，必须由项目所有者单独确认。

## 唯一清单

- `scripts/open-source-manifest.json` 是公开集的唯一来源：
  - `include` 默认 `**`（git 跟踪与待提交、未被 `.gitignore` 忽略的文件）；
  - `exclude` 当前为内部工具目录、`docs/archive/**`、内部流水线 CLI 与其测试（`tools/feishu-pipeline*.ts`、`scripts/check-pipeline-artifacts.ts`、对应测试），以及根目录阶段产物（`01-requirements.md`、`02-ui.md`、`03-dev.md`、`04-test.md`、`05-deploy.md`）。
- 已 gitignore 的 `data/`、`public/`、`.testdata/`、`test-results/`、`.env`、`node_modules/` 不进入公开树；`public:check` 另对 `data/`、`public/`、`.testdata`、`.env*`（`.env.example` 占位除外）、`secret.key`、数据库/证书/私钥扩展名做显式断言，force-add 也直接失败。
- `npm run public:check` 从 git 文件构建临时树，先跑公开树版 `docs:check` 与导出树测试（5 个结构不变式测试 + 全部读取 docs 的公开测试：`open-source-files`、`fastify-b2-report`、`ai-workbench-mcp-doc`、`dockerfile-vm-bundle`、`english-docs`、`vm-docs-contract`、`i18n-policy`、`api-reference-doc`、`api-reference-drift`、`release-policy`、`plugin-decision`），再扫描全部文本与二进制可读字符串；引用 `docs/archive/**` 的断言在文件缺失时 skip，不得把历史归档加入公开集。末行输出 `scanned=<n> hits=0 export_failures=0` 表示通过；导出树测试失败时末行带 `export_failures=1` 且退出码非 0，不得只看 `hits=0`。
- 清单文件本身也在扫描范围内，不得写入真实内部路径；公开前的精确 denylist 用环境变量 `SUB_DECK_PUBLIC_DENY_PATHS`（JSON 数组，元素为正则字符串或 `{pattern, reason}`）在仓库外注入。
- `.quality/project-profile.json` 是风险路径与健康检查的唯一消费源（测试只读该文件）；内部参考副本不参与测试/脚本/工具消费，避免双份漂移。
- 不直接 `git archive` 导出；`.gitignore` 对 `git archive` 无效，必须走本清单。

## 允许占位

| 类别 | 允许 |
| --- | --- |
| 域名 | `example.com`/`example.org`/`example.net` 及子域；RFC 6761 保留 `.test`/`.example`/`.invalid`；`localhost`；清单中带理由的公开上游/服务地址 |
| IP | TEST-NET `192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`；`2001:db8::/32`；`127.0.0.0/8`；`0.0.0.0`；清单中带理由的公开 DNS/元数据测试地址 |
| 邮箱 | `*@example.com`、`*@example.test` 等示例域；维护者公开联系邮箱 `godofwar@gow.cc` |
| 凭据/路径 | `<token>`、`<强口令>`、`<slug>`、`<仓库外 600 文件>`、容器标准 `/data`、`/tmp`、`/run`、`/home/node` |
| 镜像/仓库 | `z499738316/subdeck`、`https://github.com/z499738316/subdeck` |

禁止：真实生产域名/子域、内网域名（含 `.lan`）、私网地址（10/8、172.16/12、192.168/16、100.64/10）、除清单中维护者公开联系邮箱外的个人/公司邮箱、生产凭据路径（`/opt`、`/root`、`/var/lib` 等前缀与 `/data/<非公开子目录>/`）、真实 slug/公开链接/私钥。

## 扫描口径

- 命中只输出 `文件:行 类别`，不输出命中值；类别包括 `url-host`、`domain`、`ipv4`/`ipv6`、`email`、`credential-path`、`secret`。
- URL host 不按 TLD 放行，并检查无点、下划线与 IDN（punycode）host；含 `|`/`+`/括号的 URL 按 host 判定。裸域名只在非源码文本检查：源码里的 `obj.prop` 误报过多，属登记盲区；源码中的完整 URL/邮箱/IP/密钥/路径仍全量扫描。替代手段：完整 URL 的 host 判定、仓库外 `SUB_DECK_PUBLIC_DENY_PATHS` 注入精确 denylist、公开前人工复核。`hits=0` 只代表当前清单与规则的扫描结果，不是公开安全证明。
- 图片与其它二进制按可读字符串检查高信号类别（URL/邮箱/路径/密钥），不做裸域名/IP 判定；截图必须来自一次性临时实例与合成数据，不得靠像素替换。
- 导出树还会拒绝内部工具目录名与内部流水线 CLI 名出现在非策略声明文件中，防止公开树残留内部引用。
- 负向测试需要“私钥形态/内部主机/生产 IP”时，用运行时拼接构造，不在源码留完整字面量。
- 新增允许 host/IP 必须在清单写理由并复核；不得把真实生产域名/IP 加入 allowlist。

## 已知排除与风险

- `.claude/**` 含内部流水线/部署上下文/任务产物，默认不发布；禁止直接公开。若未来要公开，必须先脱敏部署上下文、项目配置与历史任务并重跑 `public:check`。
- `docs/archive/**` 为历史归档，可能含旧域名/路径；不发布。
- git 历史仍含历史提交作者信息与旧域名/IP；本任务不重写历史。公开前必须由项目所有者确认“全新历史或历史清理”方案；本页不构成公开授权。
- `.testdata/` 脱敏夹具仍为 2.10.2 结构（41 表、无 `schema_migrations`、工具 1.6.0），与当前工具（1.7.0 / 72 表）不匹配；缺生产只读快照源，待用户授权后随批次 5 发布窗口的备份环节由部署角色利用发布前在线备份执行（标准步骤与判定见 `docs/test-data-fixture.md` §2.1），不宣称已验证；当前按 `.gitignore` 排除且被 `public:check` 显式拒绝，不进入公开树，不改变公开授权口径。
- 许可证/第三方通知不完整时不得公开；见 `THIRD_PARTY_NOTICES.md` 与 `licenses/`。
- 供应链：`npm audit --omit=dev --audit-level=high` 既有 5 条公告（1 low / 4 moderate，0 high / 0 critical）已于 2027-01-01 复核，结论为保留且本批不升级（保持登记（不宣称已修）），逐条理由见 `docs/dependency-decisions.md`。

## 公开前命令

```bash
npm run public:check
npm run licenses:check
npm run docs:check
npm audit --omit=dev --audit-level=high
git merge-base --is-ancestor <公开基线> HEAD   # 历史未被重写
```

## 公开决策状态（2026-12-14）

1. 公开树范围：`.claude/**`、`docs/archive/**`、内部流水线 CLI 与测试默认排除。
2. 版权人/组织地址/镜像地址/安全联系：`godofwar` / `https://github.com/z499738316/subdeck` / `z499738316/subdeck` / `godofwar@gow.cc`。
3. CLA/双许可：已确认，按当前 CLA 与 AGPL-3.0-only + 商业双许可文本执行。
4. git 历史：新建单提交公开历史，旧历史不发布。
5. 公开镜像：发布到 Docker Hub `z499738316/subdeck`，支持 `linux/amd64` 与 `linux/arm64`。
