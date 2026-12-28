# 许可证与第三方组件声明

本文件列出随 Sub-Deck 源代码、前端构建产物或容器镜像分发的第三方组件及其许可证。许可证原文保存在 `licenses/`，并随镜像复制到 `/app/licenses/`；Sub-Store 的许可证在镜像构建时下载并校验 SHA-256。

维护规则：新增/升级依赖后运行 `npm run licenses:check`；该命令按生产依赖闭包与 `web/src` 运行时 import 闭包核对本文件清单，缺条目、许可证不一致或缺少许可证文本都会失败。

说明：`licenses/` 中的 MIT/ISC/BSD 文本使用上游许可证模板，模板里的 `<year> <copyright holders>` 是占位；各第三方组件的版权归其上游作者所有，本文件清单记录组件、版本与 SPDX 许可证标识。Sub-Deck 自身版权行见 `LICENSE`。公开/分发前如需逐组件版权声明，由维护者按上游 NOTICE 补齐。

## Sub-Deck

- 许可证：**GNU Affero General Public License v3.0 only（AGPL-3.0-only）**
- 版权：`Copyright (C) 2026 godofwar`
- 许可证原文：[`LICENSE`](LICENSE)，镜像内同时保存在 `licenses/Sub-Deck-AGPL-3.0.txt`
- 适用范围：本仓库中由 Sub-Deck 项目创作的源代码、样式、脚本与文档
- 对应源码：<https://github.com/z499738316/subdeck>

AGPL-3.0 允许使用、修改和分发本项目。分发修改版时需要保留同一许可证并提供完整的对应源码；如果将修改后的版本作为网络服务提供，还需要按第 13 条向用户提供对应源码。项目按「现状」提供，不附带任何担保。

## Sub-Store

- 项目：<https://github.com/sub-store-org/Sub-Store>
- 使用版本：`2.44.2`
- 发行文件：`sub-store.bundle.js`（官方 GitHub Release 附件）
- SHA-256：`8edbf4b5b47fc68a711790049625df7beac5bd1c8853f52e4d39d8f42dee494a`
- 许可证：AGPL-3.0，原文在镜像构建时下载并校验 SHA-256，保存在 `licenses/Sub-Store-AGPL-3.0.txt`
- 对应源码：<https://github.com/sub-store-org/Sub-Store/tree/2.44.2>

### 使用方式

Sub-Deck 在构建镜像时下载上述固定版本的官方 bundle，校验 SHA-256 后重命名为 `substore/sub-store.bundle.cjs`，作为容器内的子进程运行，仅监听 `127.0.0.1`。上游文件未被修改。订阅、组合订阅与格式转换能力由该组件提供；管理界面由 Sub-Deck 自行实现，本仓库不包含 Sub-Store 前端代码。

Sub-Store 的版权归其上游作者所有，并继续适用其自身许可证。Sub-Deck 的 AGPL-3.0-only 授权不改变该组件的授权与归属。如需对应源码，可从上方的固定版本链接获取。

## VictoriaMetrics

- 项目：<https://github.com/VictoriaMetrics/VictoriaMetrics>
- 使用版本：`v1.158.0`
- 来源：官方多架构镜像 `victoriametrics/victoria-metrics:v1.158.0`（索引 digest `sha256:ba4d76cc1259e3cd11333778b303a9ba3e0929c7d6331888596abb056b31e4af`）
- 发行文件：镜像内 `/victoria-metrics-prod`，构建时原样复制为 `/usr/local/bin/victoria-metrics`
- 许可证：Apache-2.0，原文随镜像保存在 `licenses/Apache-2.0.txt`
- 上游仓库未提供额外的 NOTICE 文件

### 使用方式

Sub-Deck 在构建镜像时从上述固定版本官方镜像复制 VictoriaMetrics 单文件二进制，未修改。容器启动时由 `subdeck-vm-start` 作为第二个进程启动，仅监听 `127.0.0.1:8428`，数据默认写入 `/data/victoriametrics`；`VM_ENABLED=0` 时完全不启动。容器不暴露该端口到宿主机，也不提供公开写入入口。VictoriaMetrics 的版权归其上游作者所有，并继续适用 Apache-2.0 许可证。

## Node.js 与 Alpine 基础镜像

- 项目：<https://nodejs.org/>
- 许可证：MIT，原文见 `licenses/MIT.txt`
- 使用方式：Docker 镜像基于官方 `node:26.15.0-alpine` 构建（索引 digest `sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e`），未修改 Node.js 运行时。
- Alpine 基础镜像及镜像内系统软件包的版权与许可证归各自作者所有，具体文本可从官方镜像和对应上游项目获取。

## 构建期依赖（不随运行 bundle 分发）

以下依赖只在构建/测试阶段使用，不会进入 `public/` 前端 bundle 或运行镜像。它们使用 MPL-2.0；其源码可从 npm 包或上游仓库获取。Sub-Deck 不修改这些组件，也不把它们作为运行时组件分发。

- `lightningcss`：Tailwind CSS v4 构建期 CSS 转换。
- `lightningcss-android-arm64`、`lightningcss-darwin-arm64`、`lightningcss-darwin-x64`、`lightningcss-freebsd-x64`、`lightningcss-linux-arm-gnueabihf`、`lightningcss-linux-arm64-gnu`、`lightningcss-linux-arm64-musl`、`lightningcss-linux-x64-gnu`、`lightningcss-linux-x64-musl`、`lightningcss-win32-arm64-msvc`、`lightningcss-win32-x64-msvc`：`lightningcss` 的平台二进制包，仅构建期使用。
- `@axe-core/playwright`、`axe-core`：e2e 可访问性测试，仅测试期使用。

以上组件不随 bundle 分发；MPL-2.0 的源码获取义务由上游 npm 包/仓库满足。

## 运行时与前端打包组件清单

下表由 `node scripts/check-licenses.ts --write` 生成并按 `npm run licenses:check` 校验。版本取当前 `package-lock.json` 安装结果；许可证标识按 SPDX 表达式原样记录。

<!-- BEGIN LICENSE INVENTORY (generated; keep rows sorted by package name/version) -->
| Package | Version | License |
| --- | --- | --- |
| `@borewit/text-codec` | `1.0.0` | `MIT` |
| `@codemirror/autocomplete` | `6.20.4` | `MIT` |
| `@codemirror/commands` | `6.11.1` | `MIT` |
| `@codemirror/lang-json` | `6.0.2` | `MIT` |
| `@codemirror/lang-xml` | `6.1.0` | `MIT` |
| `@codemirror/lang-yaml` | `6.1.3` | `MIT` |
| `@codemirror/language` | `6.13.1` | `MIT` |
| `@codemirror/merge` | `6.13.0` | `MIT` |
| `@codemirror/search` | `6.7.3` | `MIT` |
| `@codemirror/state` | `6.7.6` | `MIT` |
| `@codemirror/streamparser` | `6.0.0` | `MIT` |
| `@codemirror/view` | `6.43.15` | `MIT` |
| `@fastify/accept-negotiator` | `2.1.3` | `MIT` |
| `@fastify/ajv-compiler` | `4.0.8` | `MIT` |
| `@fastify/busboy` | `3.2.7` | `MIT` |
| `@fastify/cookie` | `11.1.6` | `MIT` |
| `@fastify/cors` | `11.4.3` | `MIT` |
| `@fastify/csrf` | `8.1.1` | `MIT` |
| `@fastify/csrf-protection` | `8.0.2` | `MIT` |
| `@fastify/deepmerge` | `3.2.4` | `MIT` |
| `@fastify/env` | `7.0.1` | `MIT` |
| `@fastify/error` | `4.3.0` | `MIT` |
| `@fastify/error` | `5.0.0` | `MIT` |
| `@fastify/etag` | `6.2.2` | `MIT` |
| `@fastify/fast-json-stringify-compiler` | `5.2.0` | `MIT` |
| `@fastify/forwarded` | `3.1.2` | `MIT` |
| `@fastify/helmet` | `13.2.1` | `MIT` |
| `@fastify/merge-json-schemas` | `0.2.2` | `MIT` |
| `@fastify/multipart` | `10.1.10` | `MIT` |
| `@fastify/proxy-addr` | `5.1.3` | `MIT` |
| `@fastify/rate-limit` | `11.3.1` | `MIT` |
| `@fastify/request-context` | `7.0.6` | `MIT` |
| `@fastify/send` | `4.2.1` | `MIT` |
| `@fastify/static` | `11.0.0` | `MIT` |
| `@floating-ui/core` | `1.8.0` | `MIT` |
| `@floating-ui/dom` | `1.8.0` | `MIT` |
| `@floating-ui/react-dom` | `2.1.9` | `MIT` |
| `@floating-ui/utils` | `0.2.12` | `MIT` |
| `@hookform/resolvers` | `7.0.9` | `MIT` |
| `@isaacs/nonrecursive-glob-match` | `1.1.0` | `BlueOak-1.0.0` |
| `@lezer/common` | `1.5.5` | `MIT` |
| `@lezer/highlight` | `1.2.5` | `MIT` |
| `@lezer/json` | `1.0.3` | `MIT` |
| `@lezer/lr` | `1.4.12` | `MIT` |
| `@lezer/xml` | `1.0.6` | `MIT` |
| `@lezer/yaml` | `1.0.4` | `MIT` |
| `@lukeed/ms` | `2.0.2` | `MIT` |
| `@marijn/find-cluster-break` | `1.0.4` | `MIT` |
| `@noble/hashes` | `2.5.1` | `MIT` |
| `@nodable/entities` | `3.1.0` | `MIT` |
| `@otplib/core` | `13.6.0` | `MIT` |
| `@otplib/hotp` | `13.6.0` | `MIT` |
| `@otplib/plugin-base32-scure` | `13.6.0` | `MIT` |
| `@otplib/plugin-crypto-noble` | `13.6.0` | `MIT` |
| `@otplib/totp` | `13.6.0` | `MIT` |
| `@otplib/uri` | `13.6.0` | `MIT` |
| `@pinojs/redact` | `0.4.0` | `MIT` |
| `@radix-ui/number` | `1.1.3` | `MIT` |
| `@radix-ui/primitive` | `1.2.0` | `MIT` |
| `@radix-ui/react-alert-dialog` | `1.2.1` | `MIT` |
| `@radix-ui/react-arrow` | `1.1.17` | `MIT` |
| `@radix-ui/react-checkbox` | `1.4.1` | `MIT` |
| `@radix-ui/react-collapsible` | `1.2.1` | `MIT` |
| `@radix-ui/react-collection` | `1.2.0` | `MIT` |
| `@radix-ui/react-compose-refs` | `1.1.5` | `MIT` |
| `@radix-ui/react-context` | `1.3.0` | `MIT` |
| `@radix-ui/react-dialog` | `1.3.1` | `MIT` |
| `@radix-ui/react-direction` | `1.2.0` | `MIT` |
| `@radix-ui/react-dismissable-layer` | `1.2.1` | `MIT` |
| `@radix-ui/react-dropdown-menu` | `2.2.1` | `MIT` |
| `@radix-ui/react-focus-guards` | `1.2.0` | `MIT` |
| `@radix-ui/react-focus-scope` | `1.3.1` | `MIT` |
| `@radix-ui/react-id` | `1.1.4` | `MIT` |
| `@radix-ui/react-label` | `2.1.17` | `MIT` |
| `@radix-ui/react-menu` | `2.2.1` | `MIT` |
| `@radix-ui/react-popover` | `1.3.4` | `MIT` |
| `@radix-ui/react-popper` | `1.4.0` | `MIT` |
| `@radix-ui/react-portal` | `1.2.0` | `MIT` |
| `@radix-ui/react-presence` | `1.1.11` | `MIT` |
| `@radix-ui/react-primitive` | `2.2.0` | `MIT` |
| `@radix-ui/react-radio-group` | `1.5.1` | `MIT` |
| `@radix-ui/react-roving-focus` | `1.2.1` | `MIT` |
| `@radix-ui/react-select` | `2.4.1` | `MIT` |
| `@radix-ui/react-slot` | `1.5.3` | `MIT` |
| `@radix-ui/react-switch` | `1.4.1` | `MIT` |
| `@radix-ui/react-tabs` | `1.2.1` | `MIT` |
| `@radix-ui/react-tooltip` | `1.4.1` | `MIT` |
| `@radix-ui/react-use-callback-ref` | `1.1.5` | `MIT` |
| `@radix-ui/react-use-controllable-state` | `1.3.0` | `MIT` |
| `@radix-ui/react-use-effect-event` | `0.0.5` | `MIT` |
| `@radix-ui/react-use-is-hydrated` | `0.1.3` | `MIT` |
| `@radix-ui/react-use-layout-effect` | `1.1.4` | `MIT` |
| `@radix-ui/react-use-rect` | `1.1.4` | `MIT` |
| `@radix-ui/react-use-size` | `1.1.5` | `MIT` |
| `@radix-ui/react-visually-hidden` | `1.2.13` | `MIT` |
| `@radix-ui/rect` | `1.1.3` | `MIT` |
| `@radix-ui/utils` | `0.0.5` | `MIT` |
| `@reduxjs/toolkit` | `2.14.0` | `MIT` |
| `@scure/base` | `2.5.1` | `MIT` |
| `@standard-schema/spec` | `1.1.0` | `MIT` |
| `@standard-schema/utils` | `0.3.0` | `MIT` |
| `@tanstack/query-core` | `5.108.4` | `MIT` |
| `@tanstack/react-query` | `5.108.4` | `MIT` |
| `@tanstack/react-store` | `0.11.2` | `MIT` |
| `@tanstack/react-table` | `9.3.1` | `MIT` |
| `@tanstack/store` | `0.11.2` | `MIT` |
| `@tanstack/table-core` | `9.3.1` | `MIT` |
| `@tokenizer/token` | `1.0.0` | `MIT` |
| `@types/d3-array` | `3.2.2` | `MIT` |
| `@types/d3-color` | `3.1.3` | `MIT` |
| `@types/d3-ease` | `3.0.2` | `MIT` |
| `@types/d3-interpolate` | `3.0.4` | `MIT` |
| `@types/d3-path` | `3.1.1` | `MIT` |
| `@types/d3-scale` | `4.0.9` | `MIT` |
| `@types/d3-shape` | `3.2.0` | `MIT` |
| `@types/d3-time` | `3.0.4` | `MIT` |
| `@types/d3-timer` | `3.0.2` | `MIT` |
| `@types/use-sync-external-store` | `0.0.6` | `MIT` |
| `abstract-logging` | `2.0.1` | `MIT` |
| `ajv` | `8.20.0` | `MIT` |
| `ajv-formats` | `3.0.1` | `MIT` |
| `anynum` | `1.0.1` | `MIT` |
| `aria-hidden` | `1.2.6` | `MIT` |
| `atomic-sleep` | `1.0.0` | `MIT` |
| `avvio` | `9.3.1` | `MIT` |
| `balanced-match` | `4.0.4` | `MIT` |
| `brace-expansion` | `5.1.0` | `MIT` |
| `class-variance-authority` | `0.7.1` | `Apache-2.0` |
| `clsx` | `2.1.1` | `MIT` |
| `content-disposition` | `3.1.0` | `MIT` |
| `cookie` | `1.1.1` | `MIT` |
| `cookie` | `2.0.2` | `MIT` |
| `crelt` | `1.0.7` | `MIT` |
| `croner` | `11.2.1` | `MIT` |
| `csv-stringify` | `6.9.0` | `MIT` |
| `d3-array` | `3.2.5` | `ISC` |
| `d3-color` | `3.1.1` | `ISC` |
| `d3-ease` | `3.0.2` | `BSD-3-Clause` |
| `d3-format` | `3.1.3` | `ISC` |
| `d3-interpolate` | `3.0.2` | `ISC` |
| `d3-path` | `3.1.1` | `ISC` |
| `d3-scale` | `4.0.3` | `ISC` |
| `d3-shape` | `3.2.1` | `ISC` |
| `d3-time` | `3.1.1` | `ISC` |
| `d3-time-format` | `4.1.1` | `ISC` |
| `d3-timer` | `3.0.2` | `ISC` |
| `decimal.js-light` | `2.5.1` | `MIT` |
| `depd` | `2.0.0` | `MIT` |
| `dequal` | `2.0.3` | `MIT` |
| `detect-node-es` | `1.1.0` | `MIT` |
| `dom-serializer` | `3.2.0` | `MIT` |
| `domelementtype` | `3.0.0` | `BSD-2-Clause` |
| `domhandler` | `6.0.1` | `BSD-2-Clause` |
| `domutils` | `4.1.2` | `BSD-2-Clause` |
| `entities` | `8.1.0` | `BSD-2-Clause` |
| `entities` | `9.0.0` | `BSD-2-Clause` |
| `env-schema` | `8.0.2` | `MIT` |
| `es-toolkit` | `1.53.2` | `MIT` |
| `escape-html` | `1.0.3` | `MIT` |
| `eventemitter3` | `5.0.4` | `MIT` |
| `eventsource-parser` | `4.1.3` | `MIT` |
| `fast-decode-uri-component` | `1.0.1` | `MIT` |
| `fast-deep-equal` | `3.1.3` | `MIT` |
| `fast-json-stringify` | `7.3.12` | `MIT` |
| `fast-querystring` | `1.1.2` | `MIT` |
| `fast-uri` | `3.1.9` | `BSD-3-Clause` |
| `fast-uri` | `4.2.4` | `BSD-3-Clause` |
| `fast-xml-builder` | `1.3.4` | `MIT` |
| `fast-xml-parser` | `5.12.2` | `MIT` |
| `fastify` | `5.12.10` | `MIT` |
| `fastify-plugin` | `6.0.1` | `MIT` |
| `fastq` | `1.20.3` | `ISC` |
| `find-my-way` | `9.10.2` | `MIT` |
| `forwarded` | `0.2.0` | `MIT` |
| `get-nonce` | `1.0.1` | `MIT` |
| `glob` | `14.0.7` | `BlueOak-1.0.0` |
| `he` | `2.0.0` | `MIT` |
| `helmet` | `8.3.0` | `MIT` |
| `hosted-git-info` | `10.1.1` | `ISC` |
| `htmlparser2` | `12.0.0` | `MIT` |
| `http-errors` | `2.0.1` | `MIT` |
| `ieee754` | `1.2.1` | `BSD-3-Clause` |
| `immer` | `11.2.10` | `MIT` |
| `inherits` | `2.0.4` | `ISC` |
| `internmap` | `2.0.3` | `ISC` |
| `ip-address` | `10.7.7` | `MIT` |
| `ipaddr.js` | `1.9.1` | `MIT` |
| `ipaddr.js` | `2.5.0` | `MIT` |
| `is-unsafe` | `2.0.4` | `MIT` |
| `jose` | `6.3.1` | `MIT` |
| `json-schema-ref-resolver` | `3.0.1` | `MIT` |
| `json-schema-traverse` | `1.0.0` | `MIT` |
| `light-my-request` | `6.8.1` | `BSD-3-Clause` |
| `lru-cache` | `11.5.4` | `BlueOak-1.0.0` |
| `lru-cache` | `11.6.0` | `BlueOak-1.0.0` |
| `lucide-react` | `1.90.0` | `ISC` |
| `media-typer` | `2.0.0` | `MIT` |
| `mime` | `3.0.0` | `MIT` |
| `minimatch` | `11.0.13` | `BlueOak-1.0.0` |
| `minipass` | `7.1.3` | `BlueOak-1.0.0` |
| `music-metadata` | `13.8.0` | `MIT` |
| `nanoid` | `6.0.2` | `MIT` |
| `nodemailer` | `11.4.0` | `MIT-0` |
| `npm-package-arg` | `14.0.0` | `ISC` |
| `on-exit-leak-free` | `2.1.2` | `MIT` |
| `otplib` | `13.6.0` | `MIT` |
| `path-expression-matcher` | `1.6.2` | `MIT` |
| `path-scurry` | `3.0.3` | `BlueOak-1.0.0` |
| `pend` | `1.2.0` | `MIT` |
| `pino` | `10.4.0` | `MIT` |
| `pino-abstract-transport` | `3.0.0` | `MIT` |
| `pino-std-serializers` | `7.1.0` | `MIT` |
| `proc-log` | `7.0.0` | `ISC` |
| `process-warning` | `5.1.1` | `MIT` |
| `proxy-addr` | `2.0.8` | `MIT` |
| `quick-format-unescaped` | `4.0.4` | `MIT` |
| `re2js` | `2.13.1` | `MIT` |
| `react` | `19.3.1` | `MIT` |
| `react-dom` | `19.3.1` | `MIT` |
| `react-hook-form` | `7.92.0` | `MIT` |
| `react-redux` | `9.3.1` | `MIT` |
| `react-remove-scroll` | `2.7.2` | `MIT` |
| `react-remove-scroll-bar` | `2.3.8` | `MIT` |
| `react-router` | `7.18.7` | `MIT` |
| `react-router-dom` | `7.18.7` | `MIT` |
| `react-style-singleton` | `2.2.3` | `MIT` |
| `real-require` | `1.0.0` | `MIT` |
| `recharts` | `3.11.3` | `MIT` |
| `redux` | `5.0.1` | `MIT` |
| `redux-thunk` | `3.1.0` | `MIT` |
| `require-from-string` | `2.0.2` | `MIT` |
| `reselect` | `5.2.0` | `MIT` |
| `ret` | `0.5.1` | `MIT` |
| `reusify` | `1.1.0` | `MIT` |
| `rfdc` | `1.4.1` | `MIT` |
| `safe-regex2` | `5.1.2` | `MIT` |
| `safe-stable-stringify` | `2.5.0` | `MIT` |
| `scheduler` | `0.28.0` | `MIT` |
| `secure-json-parse` | `4.1.1` | `BSD-3-Clause` |
| `semver` | `7.8.6` | `ISC` |
| `set-cookie-parser` | `2.7.3` | `MIT` |
| `set-cookie-parser` | `3.2.3` | `MIT` |
| `setprototypeof` | `1.2.0` | `ISC` |
| `sonic-boom` | `4.2.1` | `MIT` |
| `sonner` | `2.0.8` | `MIT` |
| `split2` | `4.2.0` | `ISC` |
| `ssri` | `14.0.0` | `ISC` |
| `statuses` | `2.0.2` | `MIT` |
| `strnum` | `2.5.1` | `MIT` |
| `strtok3` | `10.10.1` | `MIT` |
| `style-mod` | `4.1.4` | `MIT` |
| `tailwind-merge` | `3.7.1` | `MIT` |
| `tar` | `8.2.1` | `BlueOak-1.0.0` |
| `thread-stream` | `4.2.1` | `MIT` |
| `tiny-invariant` | `1.3.3` | `MIT` |
| `toad-cache` | `3.7.4` | `MIT` |
| `toidentifier` | `1.0.1` | `MIT` |
| `token-types` | `6.2.2` | `MIT` |
| `tslib` | `2.9.1` | `0BSD` |
| `undici` | `8.14.1` | `MIT` |
| `use-callback-ref` | `1.3.3` | `MIT` |
| `use-sidecar` | `1.1.3` | `MIT` |
| `use-sync-external-store` | `1.7.0` | `MIT` |
| `validate-npm-package-name` | `8.0.0` | `ISC` |
| `victory-vendor` | `38.2.0` | `MIT AND ISC AND BSD-3-Clause` |
| `w3c-keyname` | `2.2.8` | `MIT` |
| `win-guid` | `0.2.1` | `MIT` |
| `xml-naming` | `0.3.1` | `MIT` |
| `yaml` | `2.9.1` | `ISC` |
| `yauzl` | `3.4.0` | `MIT` |
| `zod` | `4.6.7` | `MIT` |
<!-- END LICENSE INVENTORY -->

## 许可证文本索引

| SPDX | 文件 |
| --- | --- |
| MIT | `licenses/MIT.txt` |
| MIT-0 | `licenses/MIT-0.txt` |
| ISC | `licenses/ISC.txt` |
| Apache-2.0 | `licenses/Apache-2.0.txt` |
| BSD-2-Clause | `licenses/BSD-2-Clause.txt` |
| BSD-3-Clause | `licenses/BSD-3-Clause.txt` |
| 0BSD | `licenses/0BSD.txt` |
| BlueOak-1.0.0 | `licenses/BlueOak-1.0.0.txt` |
| AGPL-3.0-only（本项目） | `licenses/Sub-Deck-AGPL-3.0.txt` |
| AGPL-3.0（Sub-Store） | 镜像内 `licenses/Sub-Store-AGPL-3.0.txt`（构建时下载校验） |
