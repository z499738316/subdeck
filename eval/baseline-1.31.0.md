# Sub-Deck 1.31.0 P0 源站评测基线

- 报告日期：2026-11-08
- 数据集版本：`1.31.0-p0`（`eval/dataset-1.31.0.json`）
- 代码 commit：`faa2e9297c4b2cb3d010e49f91c48fb6476abfe7`（1.31.0 改动尚未提交，工作区包含本轮修改）
- 模型：`n/a`
- Token：`n/a`
- 结论：**首个基线，对比 N/A**。本轮没有真实站点 live 结果，也没有模型级评测结果；离线 fixture 只验证工具链路，不代表站点可用。

## 1. 数据集

- 共 20 条：视频 10 条、小说 10 条。
- 全部为 `status=candidate`、`baseline=unknown`；没有标记为 `verified`。
- 标签覆盖：`standard-cms`、`custom-api`、`js-render`、`anti-scrape`、`mobile`。
- 其中 4 条带离线 fixture 映射：`video-01`、`video-10`、`novel-01`、`novel-07`；其余 16 条只进入候选集，未离线覆盖。
- 数据集是待验证清单，不代表这些站点存在公开采集接口或可用书源规则。

## 2. 离线 fixture 基线

命令：

```bash
npm run eval:offline
npm run eval:offline -- --json
```

运行方式：进程内替换 `fetch`，只响应 `https://93.184.216.34/eval/...` 的 fixture 路由；不访问外网。fixture 清单见 `eval/fixtures/offline-1.31.0.json`。

基线结果（2026-11-08，commit `faa2e92`，数据集 `1.31.0-p0`）：

| 指标 | 结果 |
|---|---|
| fixture 用例 | 4 个（视频 2、小说 2） |
| 执行 / 通过 / 失败 / 跳过 | 4 / 4 / 0 / 0 |
| 成功率 | 100.0%（4/4，跳过不计入分母） |
| 分阶段通过率 | search 4/4，detail 4/4，play 2/2，toc 2/2，content 2/2 |
| 工具选择 | `test_tvbox_site` 2/2，`test_legado_book_source` 2/2 |
| 轮次 | 4（单工具调用，不代表模型轮次） |
| 端到端耗时 | 约 33ms（fixture 进程内响应，不含网络） |
| Token | `n/a`（未运行模型） |
| 数据集覆盖 | 4/20 条有离线 fixture，16 条未覆盖 |

## 3. live 模式

命令：

```bash
npm run eval:live
npm run eval:live -- --allow-live
```

- `npm run eval:live` 默认不执行，输出 `not_run`，不发起网络请求。
- `--allow-live` 只对数据集条目中提供了 `live.api`（视频）或 `live.bookSource`（小说）的条目执行 `test_tvbox_site` / `test_legado_book_source`。
- 当前 20 条均为候选，没有 `live` 配置，因此本轮 live 结果为 `skipped`（未提供可用接口/规则），分母为 0，成功率 `n/a`。
- 不可达、反爬、需登录按 `unreachable` / `skipped` 记录，不计入成功率分母；不会伪造通过。
- 模型级评测未运行：`model.status=not_run`、`token=n/a`；需要用户提供模型 Key 与费用确认后再补。

## 4. 与旧能力回归

- 旧 19 个 AI 工具回归：`test/ai-tools.test.js` 19/19 通过，失败数 0。
- 全量：`npm test` 最终 952/952 通过（含 D9 新增 7 个测试与测试返工新增 2 个回归测试）；中途一次命中既有 `book-source-checks` 时序抖动与 `book-source-checks-api` SQLite 锁抖动，单独重跑通过，详见 `03-dev.md` §7.4。

## 5. 缺口与已知限制

1. 20 条均为候选清单，未做真实站点 live 验证；不能声称任何站点可用。
2. 离线 fixture 只覆盖 2 个视频链路与 2 个小说链路，且内容是合成数据，不代表真实 HTML/JSON/反爬行为。
3. JS 渲染、验证码、登录、频控、移动端差异均未被 fixture 覆盖，需要 live 或人工验证。
4. 没有模型 Key，模型级工具选择准确率、token 消耗与生成源通过率均为 `not_run` / `n/a`。
5. 标签是候选覆盖意图，不是经过 live 确认的站点事实。
6. 下一次运行请使用同一数据集版本与同一命令；新增真实接口/书源后再补 live 基线，并明确写「首个基线，对比 N/A」之后的对比口径。
