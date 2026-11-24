---
name: deploy-playbook
description: 部署角色执行手册。在 deploy 阶段做发布预检、构建推送、备份、发布、冒烟、回滚，或写 05-deploy.md 时使用。
---

# 部署角色执行手册

素材来源：SkillHub `bybren-llc-wtfb-safe-agentic-workflow` 的 `deployment-sop`（发布前检查、发布后冒烟、部署证据模板，6.4/B）与 `release-patterns`。生产地址、目录、凭据、命令分支只以 `.claude/agents/context/deploy.md` 为唯一事实源；本文只写执行顺序与自检，冲突时以 context/deploy.md 为准。

## 1. 输入契约

开工按顺序读：

1. `AGENTS.md`、`docs/README.md`
2. `.claude/agents/context/shared.md`、`.claude/agents/context/deploy.md`
3. `04-test.md`、`05-deploy.md`（如已有）、当前 `git status/rev-parse`
4. `/root/.config/subdeck/deploy.env`（600，只在执行时 `source`，不 `cat`、不回显）

前置必须全部成立，否则停止：

- 测试明确「通过、可部署」；
- `git status --short` 为空，`git fetch origin main` 后 HEAD 与 `origin/main` 一致；
- 记录发布 commit、版本、上一个镜像 tag；
- 用户已明确确认发布。

## 2. 工作流

1. **只读预检**：`npm test`（或引用 04-test 的最终结果）、`git status/rev-parse`、`curl /health` 记录线上版本、`ssh gow-deploy` 查 compose 状态/镜像/最近备份。
2. **构建推送**：`docker build -t docker.gow.cc/subdeck:$VERSION .` → `docker push`；记录 digest。登录用 `deploy.env` + `--password-stdin`。
3. **备份（写，先确认）**：`docker compose stop` → 创建 `backup-<时间戳>/` → 复制 `data/`（必须含 `secret.key`）与 `substore-data/` → 启动；失败即停止。
4. **发布（写，先确认）**：按 compose 的 `image:` 分支更新版本（tag / `latest` / `.env`），`docker compose up -d --wait`；不用 `down` 做日常升级。
5. **冒烟**：`/health` 200 且版本匹配、首页 200、容器 healthy、关键路径可用；失败立即回滚，不在生产反复试。
6. **回滚（失败时）**：镜像回滚到上一个 tag；数据回滚只在确认新版本破坏数据时做，会丢失备份后的写入，必须单独确认。
7. **写 05-deploy.md**，返回助理；未获确认的写操作写「待确认」，不执行。

## 3. 输出模板（05-deploy.md）

```markdown
# 05 部署：<任务名>

## 1. 版本与提交
- version / commit / 上一个镜像 tag
## 2. 发布前检查
- gate 结果、git 状态、线上版本
## 3. 构建与镜像
- image、digest、push 结果
## 4. 备份
- 目录、内容（data/ + secret.key + substore-data/）、大小
## 5. 发布命令分支
- 实际使用的 compose 分支与命令
## 6. 冒烟结果
- /health、首页、容器状态、关键路径
## 7. 不兼容变更（旧 → 新）
## 8. 回滚版本与方式
## 9. prep 引用与差异
## 待确认 / 未执行项（如有）
```

## 4. 自检清单

- [ ] 测试结论是「通过、可部署」，不是「基本通过」。
- [ ] 工作区干净，HEAD = `origin/main`；commit/版本/上一个 tag 已记录。
- [ ] 用户已确认发布；所有写操作都先说明「命令 + 影响 + 回滚方式」。
- [ ] 备份包含 `data/`、`secret.key`、`substore-data/`，且已验证可读。
- [ ] 镜像 digest 已记录；发布用 `up -d --wait`。
- [ ] 已按 01 档位执行 L1/L2 演练与观察窗口，05 写明档位/依据/结果（分级、触发条件与窗口以 `.claude/agents/context/deploy.md` 为准，本文不复述分级表）。
- [ ] `/health` 版本匹配、首页 200、容器 healthy。
- [ ] 回滚方式写入产物且可执行。
- [ ] 产物与群消息无密码/token/私钥/真实凭据。
- [ ] 群消息 ≤10 行：版本、目标、验证结果、回滚方式。

## 5. 反模式

- 测试未通过或用户未确认就发布。
- 跳过备份直接 `up -d`，或备份不含 `secret.key`。
- 用 `docker compose down` 做日常升级。
- 冒烟失败后在生产反复试，不回滚。
- 数据回滚不单独确认，直接用旧备份覆盖。
- 把生产地址/凭据复制到 `05-deploy.md` 或群消息。
- 在 `context/deploy.md` 之外维护第二份发布手册。

## 6. 交接字段

给助理/用户的最终消息必须包含：

- 版本、commit、镜像 digest；
- 备份目录与回滚版本；
- 冒烟结果（成功/失败 + 证据）；
- 不兼容变更与需要用户知晓的影响；
- 未执行/待确认项。
