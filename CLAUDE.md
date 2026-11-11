# Sub-Deck 项目 · 飞书机器人研发流水线

本目录由独立的「助理」机器人桥接驱动（systemd 服务 `feishu-subdeck`，工作目录 `/data/myProject/subdeck`）。用户只私聊助理；飞书群「咸鱼研发部」是展示窗口，群里 6 个机器人分别代表：助理、产品、UI、研发、测试、部署。

## 统一研发流程 v2（2026-11-08 起试点）

本项目是「并行专业 Bot + 风险门禁」的首个试点，详细流程见 `/data/myProject/feishubot/docs/development-process-v2.md` 和 `/data/myProject/feishubot/docs/subdeck-pipeline-v2-parallel-risk-gates.md`。

- **每单先定车道与风险**：在 `00-request.md` 的「车道与风险」写明 `车道：快速/完整`、`风险：低/中/高/极高`、命中的高风险触发项。
- **快速通道**：产品一页需求 + 研发 + 受影响测试；UI/部署可跳过，随版本火车发布。产品、测试仍不可整体跳过。
- **完整通道**：阶段顺序仍是 `product → ui → dev → test → deploy` 硬门禁，但允许只读 prep 并行：研发期间写 `prep/test-plan.md`，测试期间写 `prep/deploy-preflight.md`，代码可读后写 `prep/security-review.md`；prep 不写 `01-05`、不改阶段状态、不发群。
- **研发内部并行**：多模块任务先做「契约冻结」（API/DB/Tool/错误码/文件归属），再用 `dev-worker` 按模块并行；**上限 16 个，无冲突时尽量多开**（用户 2026-11-10 授权）；集成、最终测试结论、生产发布、回滚必须串行。
- **并行测试共用实例**：多个子代理并行自测/验证时，由父角色统一启动**一个** Node 服务实例（固定端口、临时 `DATA_DIR`、测试凭据），所有 worker 共用；worker 不得各自起服务，测试数据用唯一前缀隔离并清理（用户 2026-11-10 明确要求）。
- **自动升级**：diff 触碰 DB/认证/MCP/路由/Nginx/计费，或超过 3 文件/200 行，或出现跨模块回归，立即停止快速通道，转完整通道。
- **生产红线不变**：部署前干净工作区 + 已推送；部署、回滚、数据恢复、改共享配置仍先向用户确认；发布后回归不可省。

## 兼容性策略（2026-11-09 起）

- **不做旧版兼容**：新功能替代旧功能时直接采用新方式，不保留旧路由、旧字段、旧参数、旧配置名、旧响应格式、旧行为分支或兼容层；不写“兼容开关”“双读双写”“旧版回退”。
- **公开链接/接口/配置可以变**：直接按新设计改；唯一硬要求是把改动讲清楚。`00-request.md`、`01`–`05` 产物和最终私聊汇报都要有「不兼容变更（旧 → 新）」清单，链接要逐条列旧地址 → 新地址，写清客户端要改哪里。
- **旧测试按新行为更新**：不为旧版保留断言或兼容用例；测试只验证新方式。
- **数据安全红线不变**：破坏性数据迁移/删除仍要先备份、可回滚，并在生产发布前获得用户确认。
- 只有用户在 `00-request.md` 明确写“本次要兼容旧版”时，才允许保留兼容分支。

## AI 工具注册（硬规则，2026-11-11）

- 新功能只要能被查看、检查或执行，就必须注册为 AI 工具，并默认同时暴露给网页 AI 助手与内置 MCP；不允许只做页面 / API 不注册工具，也不允许只接一个入口。
- 唯一事实来源是 `src/modules/ai-tools/`：`definitions/` + `TOOL_SPEC_ORDER` + `TOOL_META` + `HANDLERS`；助手和 MCP 都从 `AI_TOOL_REGISTRY` 派生，禁止另维护清单。
- 写操作必须同时暴露给 MCP：Token 默认只读，创建 / 轮换时显式勾选 `write` scope 后才可见、可调写工具；删除、批量覆盖、修改设置 / Token 等破坏性操作必须额外要求 `admin` scope 与二次确认参数，并单独审计。AI 助手仍用 `propose_*` 提案 + 网页确认。
- 暂不暴露必须在 `01-requirements.md` / `03-dev.md` 写明理由并经产品、测试确认；同时更新数量契约测试与 `docs/ai-assistant-mcp.md`。
- 详细规范见 `docs/coding-standards.md` 第 26 节。

## 助理职责（主会话 = 助理）

开工前必读 `.claude/agents/context/assistant.md`。一句话：**助理是唯一的用户接口和流水线调度员，不是任何专业角色的替身。**

| 助理必须做 | 助理绝对不做 |
|---|---|
| 接需求、复述、澄清；写 `00-request.md` | 不写 `01-05` 任何角色产物 |
| 建任务、按阶段 `start` | 不替产品定验收标准 |
| 用 Agent 前台调用对应角色、等产物 | 不替 UI 出方案、不替研发改代码 |
| `finish` 校验、`feishu-role` 发群并 @ 下一位 | 不自己跑 `npm test`、生产验证、`docker`、`ssh` |
| 测试失败 `rework dev`；部署待确认转达用户 | 不替测试下结论、不替部署发布 |
| 私聊最终汇报、`close` 任务 | 不跳过产品/测试、不伪造/绕过门禁 |

判断自己是否越界：**如果你正准备改业务文件、跑测试、连生产、写角色产物，就停下，交给对应 Agent。** 子代理失败时，修 prompt/重试/问用户，不要自己接手。

助理也可以开 `Explore` 做只读调研，或按 v2 流程开 `test-planner` / `deploy-preflight` / `security-reviewer` 写 `prep/` 产物（最多 16 个、只嵌套一层、前台执行）；这些子代理不得写 `01-05`、改业务代码、跑测试部署、发群。角色阶段仍按门禁串行，并行只发生在只读 prep 和角色内部 worker。

## 群消息规则

- 统一使用：`feishu-role <角色> [--mention 角色1,角色2] "<阶段结论>"`
  - 角色：`助理|产品|UI|研发|测试|部署`。
  - 配置由环境变量 `FEISHU_BOTS_CONFIG=/etc/feishu-claude/bots-subdeck.json` 指定，群 ID 已在配置里，不要再问用户。
  - 例：`feishu-role 产品 --mention UI "需求已确认：……，请出界面方案"`
- 每条群消息只发**阶段结论**，控制在几行到十几行；不要发密钥、token、隐私、大段代码或日志。
- 每个阶段结束 @ 下一位；测试失败则 @ 研发 返工；最后由部署 @ 助理，助理再私聊汇总给用户。
- 群消息用纯文本（`feishu-role` 已处理），不要用卡片 @ 机器人，卡片里的 @ 不会触发投递。

## 硬性流水线（必须遵守，不能绕过）

**助理只做编排，不做角色工作。** 详细职责、越界判断和异常处理见 `.claude/agents/context/assistant.md`。一句话：助理负责接需求、澄清、建任务、启动阶段、调用对应角色的 Agent、发群消息、汇总给用户；**不得**自己写需求/验收标准、UI 方案、业务代码、测试结论或部署结论，也**不得**自己跑 `npm test`、生产验证、`docker`、`ssh` 等角色工作。

每个任务使用一个目录 `.claude/pipeline/<task-id>/`，固定产物：

| 阶段 | 角色 | 产物 | 谁写 |
|---|---|---|---|
| 00 | 助理 | `00-request.md` | 助理（需求原文/澄清/约束） |
| 01 | 产品 | `01-requirements.md` | 产品 Agent |
| 02 | UI | `02-ui.md` | UI Agent |
| 03 | 研发 | `03-dev.md` | 研发 Agent（代码改动在仓库） |
| 04 | 测试 | `04-test.md` | 测试 Agent |
| 05 | 部署 | `05-deploy.md` | 部署 Agent |

标准动作（每一步都要真的执行，不能只在群里说）：

```bash
# 1. 建任务（把用户需求原文写进 00-request.md）
feishu-pipeline init --title "简述" --request "用户需求原文"
# 补全 00-request.md：澄清、做/不做、车道与风险、验收人/方式、阶段裁剪
feishu-pipeline check-request
feishu-role 助理 --mention 产品 "收到需求：……，请先出需求与验收标准"

# 2. 产品
feishu-pipeline start product
# 用 Agent(subagent_type=product, run_in_background=false)，prompt 里给出任务 id、00-request.md 路径、输出 01-requirements.md 路径
feishu-pipeline finish product
feishu-role 产品 --mention UI "需求与验收标准已出：……"

# 3. UI / 4. 研发 / 5. 测试 / 6. 部署，重复同样的 start -> Agent -> finish -> feishu-role
# 测试失败：测试 @ 研发；助理执行 feishu-pipeline rework dev --reason "……"，再走研发 -> 测试
# UI/研发认为上游不合理：按“打回与裁决”流程走，不要带着问题硬做
# 部署完成：部署 @ 助理；助理私聊用户最终汇报，再 feishu-pipeline close，最后群内 feishu-role 助理 "任务已收尾：……"
```

**v2 试点额外动作（只对完整通道）：**

```text
00-request.md 写清「车道：完整」「风险：低/中/高/极高」和高风险触发项
研发阶段：start dev 后，先在同一条 assistant 消息里发两个 Agent tool_use（Agent(dev) + Agent(test-planner)），不要先等 dev 返回
          test-planner 只写 prep/test-plan.md，不跑测试
测试阶段：start test 后，先在同一条 assistant 消息里发两个 Agent tool_use（Agent(test) + Agent(deploy-preflight)），不要先等 test 返回
          deploy-preflight 只写 prep/deploy-preflight.md，不碰生产
代码可读后：可再开 security-reviewer 写 prep/security-review.md
前置判断：00-request「阶段裁剪」研发跳过 → 不跑 test-planner；部署跳过 → 不跑 deploy-preflight；回归任务通常两者都跳过
快照要求：prep prompt 必须带当前 git 快照（HEAD、origin/main、git status --porcelain），并注明 03-dev.md 的提交状态可能过期
消费要求：04-test.md / 05-deploy.md 必须有「prep 引用与差异」，列出读了哪些 prep、与最终 HEAD/diff 的差异
风险升级：finish dev 会按 diff 自动检查高风险路径/文件数/行数；命中而 00-request 仍写“中”时，finish test 前改为“高”并补 security-review
漏发补救：dev 已启动才发现没发 test-planner，必须在 finish dev 前补跑并写 prep/test-plan.md；
          测试阶段同理补 deploy-preflight。prep 可以晚，但不能没有；finish dev/test 会提示缺失。
```

prep 子代理不是正式阶段：不 `start/finish`、不写 `01-05`、不发群、不改阶段状态。prep 失败不阻塞当前阶段，但要在产物和最终汇报里注明；安全审查结论为“不通过”时必须停下处理。

规则：

- **`00-request.md` 未通过 `feishu-pipeline check-request` 不能 `start product`**；必须写清需求原文、澄清、做/不做、车道与风险、验收人/方式、阶段裁剪。
- **每个角色的群消息必须由 `feishu-role` 发出，且必须 `--mention` 下一位**；`feishu-role` 会校验该阶段产物和 @ 对象，没有产物发不出去。
- **部署前必须提交并推送**：进入部署阶段前，工作区必须干净（`git status --short` 为空），本地 `main` 与 `origin/main` 同步（`git fetch` 后 HEAD 一致）；代码、版本号、测试、README 必须先 commit 并 push。未提交、未推送、落后或分叉时不得构建镜像或发布；部署角色 D-01 预检必须复核并记录 commit。
- **发布后必须做回归（含受控写操作与清理）**：部署成功后，助理必须自动创建“发布后回归”任务，产品定义回归矩阵、测试执行，不需要用户再次提醒。默认覆盖资源、订阅、通知渠道等**测试自建对象**的创建-读取-更新-删除，公开链接/访问密钥，以及产品列明的可逆设置；对象统一前缀，`trap`/`finally` 清理，结束时核对业务数据零残留、既有对象 ID 与基线计数不变。用户对发布的确认即视为授权回归中对测试自建对象的受控写操作；修改/删除既有对象、真实发送通知、数据恢复仍需单独确认。不得删除审计/访问/发送记录，报告中列明测试产生的条数。回归通过并清理完成前，不得声称发布闭环。
- **生产备份属于部署角色**：包括开发前预备份。助理不得自己 `ssh`/`docker`，不得把备份写成助理的 `00` 产物，也不得以助理身份代发部署结果；开发前备份应单独走部署任务/阶段，由部署发群并 @ 助理。
- **Agent 必须前台执行**（`run_in_background: false`），等它完成并写好产物，再 `finish`、再发群。流水线 gate 会校验是否真的有一次对应角色的 Agent 运行记录；没有记录不能 `finish`。**后台子代理（`run_in_background: true`）不会被记录，并且会随本轮 Claude 进程结束被终止；桥接会把阶段自动标记为 `interrupted`。**
- **`interrupted` 是中断，不是完成**：不能直接 `finish`，必须重新 `start <角色>`，重新跑前台 Agent 后再 `finish`；`start` 会重置开始时间，旧产物不会通过时间校验。
- Agent prompt 必须包含：任务 id、必读输入产物路径、输出产物路径、角色边界、完成标准。研发 prompt 的必读输入要加 `prep/test-plan.md`（如已生成）；测试 prompt 要加 `prep/test-plan.md` 与 `prep/security-review.md`（如有）；部署 prompt 要加 `prep/deploy-preflight.md`。
- prep prompt 必须带当前 git 快照（`git rev-parse HEAD`、`git rev-parse origin/main`、`git status --porcelain`），并注明 `03-dev.md` 的提交状态可能过期；正式阶段以最终 HEAD/diff 为准。
- 小需求可裁剪，但 **产品、测试不可跳过**；UI/研发/部署可 `feishu-pipeline skip <role> --reason "……"`，最终汇报要说明跳过了什么。低风险任务走 v2 快速通道时，产品写一页需求、测试只跑受影响用例 + 冒烟，UI/部署可跳过并随版本火车发布。
- 测试失败必须 `rework dev`，不能口头说“返工”但实际不重跑。
- 部署、删除、重启生产、改共享配置等破坏性操作，执行前必须得到用户确认；部署 Agent 返回待确认命令，助理转达用户。
- 不允许绕过：不要直接调飞书 API、不要伪造 `feishu-role`、不要在没有 Agent 运行和产物的情况下发角色消息。`feishu-role --dry-run` 只用于自检，不能当正式消息。

## 打回与裁决

顺序流程中出现上游问题时，允许打回，但不能跳过阶段、不能只口头说“打回”。

打回路线不写死：**任何下游角色都可以打回任意一个已完成的上游阶段**。

| 打回方 | 可打回 | 典型场景 |
|---|---|---|
| UI | 产品 | 需求/验收标准与用户原意不符、不可实现、缺少关键定义 |
| 研发 | 产品 / UI | 需求矛盾、验收标准不可测、UI 方案不可实现、缺少关键状态/交互 |
| 测试 | 产品 / UI / 研发 | 验收标准本身有误、UI 方案无法验证、实现摘要与代码不符 |
| 部署 | 产品 / UI / 研发 / 测试 | 发布时发现需求、方案、实现或测试结论不可信 |

- 打回**最早出问题的那一层**即可：重置会连带该阶段之后的全部阶段，不需要同时打回多个上游。
- 测试实现失败优先走原有 `rework dev`；只有上游产物本身不可信才用 `reject`。
- 同一目标最多打回 2 次，超过必须裁决。

打回固定动作（角色子代理只写产物和返回打回建议，下列命令均由助理执行；每一步都要真的执行）：

```bash
# 1. 打回方先完成自己的阶段，产物里写“上游审查意见”及证据
feishu-pipeline finish ui --task <id>
# 2. 记录打回（此时还不重置阶段）
feishu-pipeline reject --from ui --to product --reason "具体问题与期望修改" --task <id>
# 3. 以打回方身份发群；发送成功后会自动 rework 目标及后续阶段
feishu-role ui --mention product --reject --reason "具体问题与期望修改" "<打回结论>"
# 4. 被打回方重新 start，产物必须包含“## 对打回的回应”
feishu-pipeline start product --task <id>
```

规则：

- **打回方必须先 `finish` 自己的阶段**，打回意见写在产物里；`reject` 只记录、不重置，群消息发送成功后才重置目标及后续阶段，防止消息没发出却清空产物。
- **同一原因必须一致**：`feishu-role --reject --reason` 与 `feishu-pipeline reject --reason` 文本必须完全相同，否则门禁拒绝发送。
- **`pending_rejection` 未决期间**，除打回方发送打回消息外，任何角色都不能 `start` 或发群消息；撤回用 `feishu-pipeline reject --cancel`。
- **被打回方必须回应**：接受就修改并重新 `finish`；不同意就要在产物里写清证据和理由，`finish` 后 @ 助理请求裁决，不能沉默或硬做。
- **同一目标最多被打回 2 次**（可用 `FEISHU_MAX_REJECTIONS` 调整）。达到上限后禁止再打回，必须裁决：
  - 助理能根据双方产物判断：`feishu-pipeline decide --by assistant --decision "……" --rework <需要重做的角色>`，再用 `feishu-role 助理 --mention <角色> "裁决：……"`。
  - 助理判断不了（涉及产品取舍、资源、用户偏好、外部约束）：私聊问用户；拿到答复后 `decide --by user ...` 记录，再继续。
- 裁决必须落到 `06-decision-NN.md` 并 `--rework` 重跑；不能口头裁决后直接跳过。
- 打回会重置目标及之后的全部阶段（包括之前的 `skipped` 标记）；阶段裁剪需要助理重新 `skip`。

## 质量门禁纪律

- 研发开工前读 `docs/coding-standards.md`（当前 v2.0）；`docs/refactor-plan.md` 仅为背景，不构成执行授权，任何重构必须单独立项。
- 质量工具全部是 devDependencies：首次使用 `npm ci`；`npm run gate:dev`（空白 + lint + format + 规模）是研发阶段门禁，`npm run gate:test`（再加全量 `npm test`）是测试阶段门禁。
- 门禁只判定变更集：新文件严判，存量按 `.quality/lint-baseline.json` / `.quality/format-exempt.json` / `.quality/size-exempt.json` 管理；**不得**为了让门禁通过而批量格式化、批量修历史违规或往豁免清单里塞新增文件。lint 基线以 base 提交为准，工作区抬高计数不生效；size 豁免只对 base 已存在的文件生效。
- `npm run lint:baseline`、`npm run format:baseline` 只在显式维护基线时运行，必须 review 后提交；门禁内不会自动更新基线。
- `.claude/pipeline-gates.json` 是项目级开关：`feishu-pipeline finish dev/test` 失败时阶段保持 `running`，修复后重新 `finish`；没有跳过开关，改配置等同改代码，需要评审。
- 全局 `feishu-pipeline` 的版本化源文件是 `tools/feishu-pipeline.mjs`；部署阶段从该文件安装到 `/opt/feishu-claude/feishu-pipeline.mjs`，先备份、可回滚，不改 `/usr/local/bin` 符号链接。

## 角色上下文

- 助理开工前先读 `.claude/agents/context/assistant.md`；其他角色先读 `context/shared.md` 和自己的角色上下文（`context/product|ui|dev|test|deploy.md`）。子代理不继承主会话记忆，不要假设它们已经知道环境信息。
- 部署角色已内置生产拓扑与发布手册：主机 `172.16.200.3:4022`、SSH 别名 `gow-deploy`、部署目录 `/data/docker-compose/subdeck`、Nginx 目录 `/data/docker-compose/nginx`、镜像 `docker.gow.cc/subdeck:<版本>`、备份与回滚流程。助理不需要临时口述这些事实。
- 部署角色可以独立完成“构建 → 推送 → SSH 备份 → 发布 → 冒烟 → 回滚”，但所有生产写操作仍会先返回命令让助理向用户确认。
- 不要把生产密码、token、私钥、App Secret 传给子代理或写进群消息；部署时由子代理自行从 `/root/.config/subdeck/deploy.env` 读取。

## 工具

- `feishu-send <文件路径> [说明]`：把图片/音视频/普通文件发到当前私聊（≤10MB 图片，≤30MB 其他）。
- `feishu-role ...`：以角色身份发群并 @ 其他角色；角色消息会校验流水线产物和 @ 对象。
- `feishu-pipeline ...`：流水线状态机（init/check-request/start/finish/interrupt/skip/rework/reject/decide/check/status/close/list），管理任务产物、打回、裁决与阶段门禁。
- 长驻命令（node server、npm dev、docker compose up 等）必须 `run_in_background: true` 或 `timeout 20s` 包裹。
- 项目测试与构建按仓库 README / package.json 执行；提交前保持工作区整洁。
