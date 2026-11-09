# 生产环境事实与部署手册

> 本文件只含非敏感事实。密码、token、私钥、App Secret 一律不写在这里；运行时从 `/root/.config/subdeck/deploy.env` 读取，且不得回显。

## 独立部署能力

部署角色可以在 AI 主机上独立完成全流程：本地测试 → `docker build` / `docker push` → `ssh gow-deploy` 备份 → `ssh gow-deploy` 发布 → 公网冒烟 → 必要时回滚。所需的主机、端口、目录、镜像与回滚方式都在本文件里；执行时只需要 `/root/.config/subdeck/deploy.env` 和用户对写操作的确认，不需要主助理临时提供环境信息。AI 主机没有 compose 插件，但所有 compose 命令都通过 SSH 在部署机执行。

## 生产拓扑（已核实，2026-11-05）

| 项 | 值 |
|---|---|
| 部署主机 | `172.16.200.3`，SSH 端口 `4022`，用户 `root`，仅密钥登录 |
| SSH 别名 | `gow-deploy`（`/root/.ssh/config` 已配置，优先用别名） |
| 部署目录 | `/data/docker-compose/subdeck` |
| Nginx / Nginx UI 目录 | `/data/docker-compose/nginx` |
| 站点 | `https://subdeck.gow.cc/` |
| Nginx UI | `https://nginx.gow.cc/` |
| 容器名 | `subdeck`（2026-11-05 用户已从 `sub-deck` 改名；部署前以部署机实际 `docker compose ps` 为准） |
| 容器端口 | `8787`（对外只暴露这一个入口） |
| 镜像仓库 | `docker.gow.cc` |
| 镜像 | `docker.gow.cc/subdeck:<版本>`（版本取 `package.json`） |
| 数据挂载 | `./data:/data`、`./substore-data:/data/substore`、`./proxy:/run/subdeck-proxy` |
| 健康检查 | 容器内 `GET /health`，返回 `{"status":"ok","version":"..."}` |
| 备份约定 | 部署目录下 `backup-<时间戳>/`，包含 `data/` 与 `substore-data/`，必须含 `secret.key` |

AI 主机（`/data/myProject/subdeck`）有 Docker，但**没有 docker compose 插件**；compose 命令只能在部署机执行。

## 凭据

- 唯一来源：`/root/.config/subdeck/deploy.env`（`chmod 600`）。
- 变量：`SUBDECK_DEPLOY_HOST/PORT/USER/KEY`、`SUBDECK_DEPLOY_DIR`、`SUBDECK_URL`、`NGINX_DEPLOY_DIR`、`NGINX_UI_URL/USER/PASSWORD`、`SUBDECK_ADMIN_USER/PASSWORD`、`DOCKER_REGISTRY/USER/PASSWORD`。
- 读取方式：

```bash
set -a
. /root/.config/subdeck/deploy.env
set +a
```

- 禁止：`cat` / `env` / `set -x` / `echo "$XXX_PASSWORD"`；禁止把密钥、密码、token 写进仓库、文档、群消息、日志或命令行参数。Docker 登录用 `--password-stdin`。
- 不要读取或打印 `~/.ssh` 私钥内容；SSH 优先 `ssh -o BatchMode=yes gow-deploy`。需要显式参数时用 `ssh -i "$SUBDECK_DEPLOY_KEY" -p "$SUBDECK_DEPLOY_PORT" "$SUBDECK_DEPLOY_USER@$SUBDECK_DEPLOY_HOST"`，只引用路径，不输出文件内容。

## 发布流程

### 0. 前置条件

- 部署前先读 `prep/deploy-preflight.md`（测试期间由 `deploy-preflight` 写）；预检结论必须绑定最终 commit，commit 变了就重新核实。
- `05-deploy.md` 必须有「prep 引用与差异」小节：记录读了哪些 prep、预检基于哪个 commit、与最终发布 commit 的差异；预检与最终 commit 不一致时，以最终 commit 重新核实并写明。
- 测试角色明确给出“通过、可部署”，并记录版本号 `VERSION`（`package.json`）。
- **代码必须先提交并推送**：`git status --short` 为空；`git fetch origin main` 后 `git rev-parse HEAD` 与 `git rev-parse origin/main` 一致。未提交、未推送、落后或分叉时停止，不得构建或发布。
- 用户已确认本次要发布到生产；未确认前只做只读检查。
- 本项目不做旧版兼容：发布时不保留旧路由/旧配置双跑、不加兼容层；`05-deploy.md` 和发布记录必须列「不兼容变更（旧 → 新）」，尤其是公开链接，并提醒用户更新客户端。

### 1. 只读预检

```bash
cd /data/myProject/subdeck
npm test
node -e "console.log(JSON.parse(require('fs').readFileSync('package.json','utf8')).version)"
git status --short          # 必须为空
git fetch origin main
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"   # 必须一致
git rev-parse --short HEAD   # 记录发布 commit
curl -fsS https://subdeck.gow.cc/health   # 记录当前线上版本
ssh -o BatchMode=yes gow-deploy 'cd /data/docker-compose/subdeck && docker compose ps && grep -n "image:" docker-compose.yml && ls -dt backup-* 2>/dev/null | head -3'
```

最后一条用于确认生产 compose 的 `image:` 写法和最近备份；这是只读操作。若权限受限，把命令交给助理/用户执行，不要绕过。

构建只能使用上述已推送的 commit；若预检后工作区又出现改动，重新提交并推送后才能继续。

### 2. 构建并推送镜像（在 AI 主机）

```bash
cd /data/myProject/subdeck
VERSION=$(node -e "console.log(JSON.parse(require('fs').readFileSync('package.json','utf8')).version)")
docker build -t "docker.gow.cc/subdeck:$VERSION" .
docker push "docker.gow.cc/subdeck:$VERSION"
```

若推送提示未登录，再从 `deploy.env` 读取 `DOCKER_REGISTRY_USER/PASSWORD`，用：

```bash
printf '%s' "$DOCKER_REGISTRY_PASSWORD" | docker login "$DOCKER_REGISTRY" -u "$DOCKER_REGISTRY_USER" --password-stdin
```

推送成功后记录 digest：

```bash
docker inspect --format='{{index .RepoDigests 0}}' "docker.gow.cc/subdeck:$VERSION"
```

### 3. 备份（生产写操作，先确认）

```bash
ssh -o BatchMode=yes gow-deploy 'cd /data/docker-compose/subdeck && docker compose stop && STAMP=$(date +%F-%H%M%S) && mkdir -p "backup-$STAMP" && cp -a data "backup-$STAMP/data" && cp -a substore-data "backup-$STAMP/substore-data" && docker compose start && echo "backup-$STAMP"'
```

要求：备份目录包含 `data/secret.key` 与 `data/subdeck.db`；记录备份目录名。备份失败就停止发布。

### 4. 发布（生产写操作，先确认）

先按第 1 步看到的 `image:` 行选择分支：

**A. compose 固定到版本 tag**（`image: docker.gow.cc/subdeck:<旧版本>`）：

```bash
ssh -o BatchMode=yes gow-deploy 'cd /data/docker-compose/subdeck && docker pull docker.gow.cc/subdeck:<VERSION> && sed -i "s#image: docker.gow.cc/subdeck:.*#image: docker.gow.cc/subdeck:<VERSION>#" docker-compose.yml && docker compose up -d --wait'
```

**B. compose 使用 `subdeck:latest`**：

```bash
ssh -o BatchMode=yes gow-deploy 'docker pull docker.gow.cc/subdeck:<VERSION> && docker tag docker.gow.cc/subdeck:<VERSION> subdeck:latest && cd /data/docker-compose/subdeck && docker compose up -d --wait'
```

**C. compose 用版本变量（如 `${SUBDECK_VERSION}`）**：改部署目录的 `.env` 中的版本变量，再 `docker compose up -d --wait`。

不要用 `docker compose down` 做日常升级；`up -d --wait` 会重建容器并等待健康检查。

### 5. 发布后冒烟

```bash
curl -fsS https://subdeck.gow.cc/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://subdeck.gow.cc/
ssh -o BatchMode=yes gow-deploy 'cd /data/docker-compose/subdeck && docker compose ps'
```

判定：
- `/health` 返回 200 且 `version` 等于 `VERSION`。
- 首页 200。
- 容器状态 running/healthy；`docker compose ps` 无重启循环。
- 失败时立即进入回滚，不要在生产上反复试。

部署成功不等于发布闭环：助理会自动创建“发布后回归”任务，测试角色在生产上对测试自建对象做创建/更新/删除并清理。部署角色保留备份与回滚点，不参与回归的写操作，也不得把本次冒烟当作完整回归。

### 6. 回滚

- **镜像回滚**：把 compose 的 `image:` 改回上一个版本 tag（或把上一个镜像重新 tag 为 `sub-deck:latest`），`docker compose up -d --wait`，再跑冒烟。发布前必须记录上一个版本 tag。
- **数据回滚**：仅在确认新版本破坏数据时使用。`docker compose stop` → 把当前 `data/`、`substore-data/` 移到一边 → 恢复 `backup-<时间戳>/data`、`backup-<时间戳>/substore-data` → `docker compose start`。这会丢失备份之后的写入，必须先让用户确认。
- 不自动删除旧备份；保留至少最近 3 个版本。

## 变更控制

- 只读检查（`docker compose ps`、`grep image`、`docker inspect`、`curl /health`）可以直接做。
- 以下操作必须先向助理/用户说明“命令 + 影响 + 回滚方式”，得到明确同意后再执行：`docker push`、`docker login`、`docker compose stop/start/up/down`、改 compose/`.env`、打 tag、备份/恢复、改 Nginx、删除任何数据。
- Nginx 只在发布确实需要时改，且只改 `subdeck.gow.cc` 对应站点；改完先 `nginx -t`，再 reload。不要动其他站点、证书或共享网络配置。
- 子代理不能直接和用户对话：把待确认命令和风险写进返回给助理的消息，由助理向用户确认。

## 上游审查与打回

发布阶段如果发现上游结论不可信，不要硬着头皮发布：

- 测试结论与构建/冒烟结果不符 → 打回测试；
- 实现与测试结论不符（构建失败、健康检查版本不对） → 打回研发；
- UI 方案导致发布后关键路径不可用 → 打回 UI；
- 需求本身无法验收 → 打回产品。
- 打回最早出问题的那一层；在 `05-deploy.md` 写 `## 上游审查意见`（现象、证据、期望修改），返回摘要建议打回，`finish` / `reject` / `feishu-role` 由助理执行。
- 已经执行了生产写操作才出问题：先按回滚流程止损，再打回；不要用打回代替回滚。
- 同一目标最多 2 次；仍争执就写清证据交给助理裁决。

## 发布记录模板

```
版本：<VERSION>
镜像：docker.gow.cc/subdeck:<VERSION>（digest: ...）
备份：/data/docker-compose/subdeck/backup-<时间戳>
发布：<命令分支 A/B/C>，时间 ...
冒烟：/health version=...，首页 200，容器 healthy
不兼容变更：<链接/接口/配置，旧 → 新；没有就写“无”>
回滚版本：<上一个 tag>
```
