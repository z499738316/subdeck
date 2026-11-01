# Sub-Store 前端扩展

ConfigDeck 在 [Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End) 的基础上追加了一层独立扩展。方向是 **Sub-Store 作为主界面，ConfigDeck 作为它的功能面板**：

- 只有一个对外入口：访问 ConfigDeck 的 `8787`，登录后同一地址直接显示带扩展的 Sub-Store，没有重定向，也不附加 `cd_app` 等参数；未登录时同一地址显示登录页。
- 扩展在 Sub-Store 原生侧栏「订阅 / 文件 / 同步 / 归档 / 我的」之后追加「工作台」分组：资源列表、聚合配置、AI 助手、设置、退出登录。
- 点击这些菜单时，ConfigDeck 从同源 `/deck/` 以 `cd_embed=1` 内容模式嵌入 Sub-Store 的内容区，Sub-Store 侧栏与移动端 tabbar 保持不动，所以看起来仍是同一个应用。点击「AI 助手」会在面板中打开全屏 AI 对话界面，不需要先进入资源编辑器。
- 未登录访问任意文档地址时，ConfigDeck 在该地址原地返回登录页；登录成功后刷新同一地址进入 Sub-Store。登录统一由 ConfigDeck 处理。
- 移动端在底部 tabbar 增加「工作台」入口，点开是底部弹层，再从弹层打开 ConfigDeck 面板。
- Sub-Store 切换明暗主题时，扩展读取它的 CSS 变量并同步给 ConfigDeck iframe；退出登录由 ConfigDeck 处理，完成后回到登录页。

扩展**不修改任何上游源文件**。上游源码照常构建，构建完成后由 `extension/inject.mjs` 把下面两个文件复制进 `dist`，并在 `dist/index.html` 中追加 `<link>` 与 `<script>`：

```
extension/configdeck-extension.js
extension/configdeck-extension.css
```

因此后续升级 Sub-Store 前端时，只需要切换上游提交并重新构建，不会产生源码合并冲突。

## 目录

| 文件 | 作用 |
| --- | --- |
| `extension/configdeck-extension.js` | 全部扩展逻辑：侧栏菜单、内容面板、移动端弹层、主题同步、退出登录 |
| `extension/configdeck-extension.css` | 扩展样式，全部限定在 `.cd-ext-*`，复用 Sub-Store 的 CSS 变量跟随明暗主题 |
| `extension/inject.mjs` | 构建后注入脚本 |
| `serve.mjs` | 本地预览服务，同时代理 `/api`、`/download`、`/share` 到 Sub-Store 后端 |
| `UPSTREAM-LICENSE` | 上游 GPL-3.0 许可证 |

## 构建

```bash
git clone https://github.com/sub-store-org/Sub-Store-Front-End.git
cd Sub-Store-Front-End
git checkout 6d13e7e257b52485d6835d1bbdbd1fc3f8270dd2
pnpm install --frozen-lockfile

# 让前端以同源 /api 访问后端（ConfigDeck 反向代理会转发）
printf 'VITE_API_URL = "/"\n' > .env.production.local
pnpm build

node /path/to/configdeck/substore-frontend/extension/inject.mjs dist
```

本地预览（需先把 Sub-Store 后端跑在 `127.0.0.1:3100`）：

```bash
SUBSTORE_FRONTEND_DIST=/path/to/Sub-Store-Front-End/dist \
SUBSTORE_FRONTEND_PORT=3102 \
node /path/to/configdeck/substore-frontend/serve.mjs
```

生产环境由 ConfigDeck 镜像构建，并通过内置静态服务托管在 `127.0.0.1:3101`，浏览器只能经 `8787` 的登录校验访问。工作台 iframe 使用同源 `/deck/` 地址；`/deck/?cd_embed=1` 只允许同源 `frame-ancestors`，其他 ConfigDeck 页面仍然返回 `X-Frame-Options: DENY`。

## 页面结构

```
ConfigDeck 8787（唯一入口：登录页 / Sub-Store / 工作台）
  └─ 未登录 ──▶ 原地显示登录页
  └─ 已登录 ──▶ 带扩展的 Sub-Store（服务端代理，同地址）
                  ├─ 原生菜单：订阅 / 文件 / 同步 / 归档 / 我的
                  └─ 工作台菜单
                       └─ iframe：同源 /deck/?cd_embed=1
                            └─ 资源列表 / 聚合配置 / AI 助手 / 设置
```

面板通过 `window.location.origin` 与查询参数拿到父页面信息，不依赖 `document.referrer`（ConfigDeck 默认发送 `Referrer-Policy: no-referrer`）。

## 登录

ConfigDeck 使用管理员账号 + 密码登录。首次打开会引导您设置管理员账号和密码；也可以通过 `ADMIN_PASSWORD` 环境变量直接指定初始密码（账号默认为 `admin`）。登录成功后，同一地址直接显示带扩展的 Sub-Store 界面：

- `8787` 是唯一入口，登录与 Sub-Store 使用同一地址。未登录时文档请求原地返回登录页，`/api`、`/download`、`/share` 请求返回 `401`。
- 登录成功后刷新当前地址，服务端校验会话后代理到 Sub-Store；没有服务端重定向，也不会附加 `cd_app`。
- 管理员账号与密码可在工作台「设置 → 管理员账号与密码」中修改。修改密码会让所有会话立即失效。

## 与 ConfigDeck 的协议

Sub-Store 页面是父页面，ConfigDeck 是同源 iframe。iframe URL 携带：

| 参数 | 说明 |
| --- | --- |
| `cd_embed=1` | 让 ConfigDeck 隐藏自身侧栏与移动顶栏，只渲染内容 |
| `cd_theme` | 首屏主题（`light` / `dark`），避免打开面板时闪烁 |

父页面与被嵌入的 ConfigDeck 同源，`postMessage` 使用 `window.location.origin` 定向发送，不依赖查询参数传递父页面地址。

消息：

| 方向 | 消息 | 说明 |
| --- | --- | --- |
| ConfigDeck → 父页面 | `configdeck:ready` | iframe 的嵌入桥接已挂载，可以接收下方消息 |
| 父页面 → ConfigDeck | `configdeck:theme` | Sub-Store 主题变化，要求 iframe 同步明暗 |
| 父页面 → ConfigDeck | `configdeck:logout` | 点击工作台「退出登录」 |
| 父页面 → ConfigDeck | `configdeck:ai` | 点击工作台「AI 助手」，打开全屏 AI 对话界面 |
| 父页面 → ConfigDeck | `configdeck:close-ai` | 切换工作台页面、关闭面板或按 Esc 时，关闭 AI 界面 |
| ConfigDeck → 父页面 | `configdeck:ai-open` | AI 全屏界面已打开，侧栏「AI 助手」高亮 |
| ConfigDeck → 父页面 | `configdeck:ai-closed` | AI 全屏界面已关闭，恢复对应工作台菜单高亮 |
| ConfigDeck → 父页面 | `configdeck:logged-out` | ConfigDeck 会话已退出，父页面原地刷新回登录页 |

扩展只有在收到 `configdeck:ready` 后才会发送退出登录、打开 AI 与关闭 AI 指令，避免在 iframe 文档尚未完成桥接时丢消息。工作台内部切换菜单只改动 URL hash，属于同文档导航，不会重新加载 iframe，因此握手状态会继续保留；只有真正整页加载（首次打开、主题参数变化等）才需要等待新的 ready。

扩展使用 `window.location.origin` 构造工作台地址 `/deck/`，因此刷新或直接打开入口地址后仍能找到工作台；iframe 与被代理的 Sub-Store 同源，不存在跨站 Cookie 或地址参数问题。

## 升级上游

1. 修改 `docker-compose.yml` 中 `SUBSTORE_FRONTEND_REF` 的默认值，或在 `.env` 中设置新提交。
2. 执行 `docker compose build configdeck && docker compose up -d configdeck`。
3. 打开 `8787` 登录后确认侧栏「工作台」分组、面板、主题同步和移动端入口正常。

扩展依赖的上游结构只有侧栏容器 `.side-bar-wrapper .menu-items`、菜单项 `.menu-item`、移动端 `.tab-bar-wrapper .tabbar` 和 Sub-Store 的 CSS 变量。如果上游调整了这些结构，只需更新 `extension/configdeck-extension.js` 中的挂载逻辑，不影响上游源码。

## 许可证

Sub-Store-Front-End 使用 GPL-3.0。`UPSTREAM-LICENSE` 保留了上游许可证原文。构建时使用上游源代码，源码地址与提交见上；分发镜像时请一并保留本目录与许可证。
