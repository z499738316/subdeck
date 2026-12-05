---
status: archived
owner: dev
updated: 2026-12-06
canonical_for: []
supersedes: []
---

# 3.0-B8 脱敏报告（研发）

- 任务：`20261205194943-3-0-b8-开源基建准备`
- 基线：`feat/fastify-3.0` / `7f786b7`
- 工具：`scripts/public-check.mjs`（Node 26，`node:test` 同源静态检查）、`npm run docs:check`、`git merge-base`/`git status`/`git tag`
- 边界：只读扫描本地仓库；未公开、未重写历史、未 push、未部署、未访问生产。

## 1. 公开集与排除集

- 唯一清单：`scripts/open-source-manifest.json`。
- 公开集：git 跟踪与待提交（`git ls-files --cached --others --exclude-standard`）中排除以下路径：
  - `.claude/**`：内部 AI 流水线/部署上下文/任务产物；单列“排除路径库存告警”，禁止直接公开。
  - `docs/archive/**`：历史归档。
  - `docs/reports/**`：内部时点报告（含本报告与 B8 报告）。
  - `eval/**`：内部评测数据集。
- 已 gitignore 的 `data/`、`public/`、`.testdata/`、`test-results/`、`.env`、`node_modules/` 不进入公开树。
- 临时树在 `mktemp -d` 中构建，扫描后删除；不写入仓库。

## 2. 命令与结果

```bash
npm run public:check
# public:check — files=2157 scanned=2157 hits=0 docs_errors=0
# scanned=2157 hits=0
npm run docs:check
# docs:check — <n> md files, 0 errors, 0 warnings
git merge-base --is-ancestor 7f786b7 HEAD   # exit 0
git tag --list 'v3.0*'                     # 无新增 tag
```

- 扫描范围：公开集全部文本文件（源码/前端/测试/脚本/文档/CI/许可证/锁文件）与 PNG 可读字符串；命中只输出 `文件:行 类别`，不输出值。
- 类别：`url-host`、`domain`、`ipv4`/`ipv6`、`email`、`credential-path`、`secret`（含 PEM 形态）。
- `hits=0` 指 allowlist 之后的未允许命中数；allowlist 条目在清单中版本化并逐条写理由，不打印命中的真实值。

## 3. 允许占位与 allowlist

- 域名：`example.com`/`example.org`/`example.net` 及子域，RFC 6761 保留 `.test`/`.example`/`.invalid`，`localhost`；公开上游/服务地址（GitHub、npm registry、Node/Go/FSF/Apache 等许可证与工具站点、文档中的 AI/通知/节假日/备案服务端点）逐条带理由。
- IP：TEST-NET、`2001:db8::/32`、`127.0.0.0/8`、`0.0.0.0`、mihomo fake-ip 段、公开 DNS 默认值、云元数据阻断测试地址、组播/广播/非法解析负向值；无真实生产/私网地址。
- 邮箱：仅 `example.com`/`example.test` 等示例域；`security@example.com`/`conduct@example.com` 为公开前待替换占位。
- 路径：容器标准 `/data`、`/tmp`、`/run`、`/home/node` 等；禁止 `/opt`、`/root`、`/var/lib` 等内部前缀与 `/data/<非公开子目录>/` 通用模式；精确内部值通过仓库外环境变量 `SUB_DECK_PUBLIC_DENY_PATHS` 注入，清单不写真实路径，清单自身也纳入扫描。
- 负向测试的私钥头/内部主机/生产 IP 改为运行时拼接（如 PEM 头、`.lan`、元数据地址），源码不留完整字面量。

## 4. 已替换项（只写位置/类型）

- `docs/usage.md`：反向代理示例的内网地址/内部主机名/CIDR、Docker 网桥示例、旧 ai-key 接口表述。
- `.env.example`、`docker-compose.yml`：内网主机名示例。
- `CHANGELOG.md`：历史条目中的生产镜像域名 → 占位并注明“历史域名已脱敏”；内部流水线路径改为通用说明。
- `test/helpers/fixture-synthetic*.js`、`test/client-ip.test.js`、`test/**`、`e2e/**`、`web/src/**` 测试、`agent/*_test.go`：真实域名/私网 IP/内网主机名/生产链路地址 → 示例域/TEST-NET/运行时构造；保留拒绝/放行断言。
- `tools/fixture/scan.mjs`/`constants.mjs`：删除硬编码生产域名正则，改为可注入 denylist（`SUBDECK_FIXTURE_DENY_DOMAINS`），测试用合成 denylist；不降低 fixture 输出扫描能力。
- `test/helpers/realtest-instance.js`：内部母本前缀、预期 DB 大小/SHA 改为环境变量；相关真库测试未设置环境时跳过。
- `src/modules/ai-assistant/prompt.js`：私网 CIDR 示例 → TEST-NET 示例。
- `scripts/lib/migration-cli.js`/`migration-util.js`：内部母本根改为 `SUBDECK_REALTEST_MASTER_ROOT` 注入，公开树不写内部路径。
- `docs/tech-debt.md`/`docs/pipeline-artifacts.md`：内部工作目录 → 占位；历史旧路径逐行 `<!-- stale-path-ok -->`；内部流水线说明改为“不随公开仓库发布”。
- B7 的 9 处旧路径已改为 3.0 路径/符号（见 `b8-report.md` §8）。

## 5. 排除路径库存告警

- `.claude/**` 含生产部署上下文、项目配置、角色/技能与历史任务产物，可能包含生产拓扑/凭据路径；**默认不发布，禁止直接公开**。
- 若用户决定公开 `.claude/`，必须先脱敏部署上下文/项目配置/历史任务并重跑 `public:check`；否则 B8-AC-06 不通过。
- `docs/reports/**`、`docs/archive/**` 可能含旧域名/路径/历史生产信息；不发布。

## 6. 未重写历史

- `git merge-base --is-ancestor 7f786b7 HEAD` 退出 0；未执行 `git filter-repo`、`git reset --hard`、force-push、`git push`、新 tag。
- 现有 git 历史仍含作者信息与历史域名/IP；公开前由用户单独确认“保留历史/新建历史/历史清理”方案，本报告不构成公开授权。

## 7. 残留风险

- 二进制文件（PNG 以外的图片/压缩包）只做文本字符串扫描，可能漏掉像素内文字；B8 只新增 6 张合成截图并人工核对。
- 扫描器是正则启发式：动态拼接的域名/IP（如 `'a' + '.cc'`）不会命中；已用外部敏感值清单与人工复核覆盖已知位置。
- allowlist 可能随上游服务地址变化而漂移；新增条目必须写理由并复核。
- 真实 GitHub CI/历史/镜像推送未在 B8 执行；首次真实运行列入 B9。
