# 生产环境事实与部署手册

> 开工入口：`AGENTS.md` → `docs/README.md` → `context/shared.md` → 本文件。生产地址、目录、凭据只在本文件维护，其他文档不复制。

## 独立部署能力

部署角色可在 AI 主机独立完成：本地测试 → `docker build/push` → `ssh gow-deploy` 备份 → 发布 → 公网冒烟 → 必要时回滚。所需主机、端口、目录、镜像与回滚方式都在本文件；执行时只读取 `/root/.config/subdeck/deploy.env` 并获得用户确认。AI 主机有 Docker 但没有 compose 插件，compose 命令只能通过 SSH 在部署机执行。

## 生产拓扑（已核实 2026-11-05，发布前以实际为准）

| 项 | 值 |
| --- | --- |
| 部署主机 | `172.16.200.3`，SSH 端口 `4022`，用户 `root`，仅密钥 |
| SSH 别名 | `gow-deploy`（优先 `ssh -o BatchMode=yes gow-deploy`） |
| 部署目录 | `/data/docker-compose/subdeck` |
| Nginx / Nginx UI | `/data/docker-compose/nginx`；`https://nginx.gow.cc/` |
| 站点 | `https://subdeck.gow.cc/` |
| 容器 / 端口 | `subdeck` / `8787` |
| 镜像 | `docker.gow.cc/subdeck:<package.json version>` |
| 数据挂载 | `./data:/data`、`./substore-data:/data/substore`、`./proxy:/run/subdeck-proxy` |
| 健康检查 | `GET /health` → `{"status":"ok","version":"..."}` |
| 备份 | `backup-<时间戳>/`，含 `data/`（必须含 `secret.key`）与 `substore-data/` |
| 凭据 | `/root/.config/subdeck/deploy.env`（600），变量 `SUBDECK_*`/`NGINX_*`/`DOCKER_REGISTRY_*` |

凭据只在执行时读取：`set -a; . /root/.config/subdeck/deploy.env; set +a`。禁止 `cat`/`env`/`set -x`/`echo` 密码或私钥；Docker 登录用 `--password-stdin`；不读取/打印 `~/.ssh` 私钥内容。

## 发布流程

0. **前置**：测试明确“通过、可部署”；工作区干净且 HEAD 与 `origin/main` 一致（`git status --short` 为空，`git fetch origin main` 后比较）；记录发布 commit、版本与上一个镜像 tag；用户已确认发布。未满足即停止。
1. **只读预检**：`npm test`；`git status/rev-parse`；`curl /health` 记录线上版本；`ssh gow-deploy 'cd ... && docker compose ps && grep -n "image:" docker-compose.yml && ls -dt backup-* | head -3'`。
2. **构建推送**（AI 主机）：`docker build -t docker.gow.cc/subdeck:$VERSION .` → `docker push`；记录 digest。未登录时用 `deploy.env` + `--password-stdin`。
3. **备份**（写，先确认）：`docker compose stop` → 创建 `backup-<时间戳>/` → 复制 `data/`、`substore-data/` → `docker compose start`；确认含 `secret.key`，失败即停止。
4. **发布**（写，先确认）：按 compose 的 `image:` 分支更新版本（tag、`latest` 或 `.env` 版本变量），`docker compose up -d --wait`；不用 `down` 做日常升级。
5. **冒烟**：`/health` 200 且版本匹配、首页 200、容器 healthy；失败立即回滚，不在生产反复试。
6. **回滚**：镜像回滚到上一个 tag；数据回滚只在确认新版本破坏数据时做，会丢失备份后的写入，必须先让用户确认。保留至少最近 3 个版本，不自动删旧备份。

## 备份演练分级（唯一完整口径）

- 档位由产品在 `01-requirements.md` 按 diff 内容判定并写明依据；判不准一律按 L1。`05-deploy.md` 记录档位、依据与结果。
- L1 全量演练（隔离拉起新实例）：涉及 db/schema、启动链路、依赖 major 升级、容器基础镜像变更的版本；发布前全量演练，观察窗口 5 分钟。
- L2 精简演练（跳过隔离拉起）：纯代码搬移/工具链/文档/前端资产类版本；必做在线备份 + 备份副本 `integrity_check` + 四表行数 + schema 计数，跳过隔离拉起的理由与风险写进 05；观察窗口 2 分钟。
- 用户可要求把任一 L2 升为 L1；L2 期间出现启动/数据异常立即按 L1 处理。

## 变更控制与打回

- 只读检查可直接做；`docker push/login`、`compose stop/start/up/down`、改 compose/`.env`、打 tag、备份/恢复、改 Nginx、删除数据，必须先说明“命令 + 影响 + 回滚方式”并获明确同意。
- Nginx 只在确需时改对应站点；改完 `nginx -t` 再 reload，不动其他站点/证书/共享网络。
- 子代理不能直接与用户对话；待确认命令和风险写进返回给助理的消息。
- 上游结论不可信时：测试结论与构建/冒烟不符→打回测试；实现与结论不符→打回研发；UI 关键路径不可用→打回 UI；需求无法验收→打回产品。先回滚止损，再打回。
- `05-deploy.md` 记录版本、digest、备份、命令分支、冒烟、不兼容变更（旧→新）、回滚版本与「prep 引用与差异」。群消息只发：版本、目标、验证结果、回滚方式。
