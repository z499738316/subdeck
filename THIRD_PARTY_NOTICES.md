# 许可证与第三方组件声明

## Sub-Deck

- 许可证：**GNU Affero General Public License v3.0 only（AGPL-3.0-only）**
- 许可证原文：[`LICENSE`](LICENSE)，镜像内同时保存在 `licenses/Sub-Deck-AGPL-3.0.txt`
- 适用范围：本仓库中由 Sub-Deck 项目创作的源代码、样式、脚本与文档
- 版权：归 Sub-Deck 项目作者及各贡献者所有

AGPL-3.0 允许使用、修改和分发本项目。分发修改版时需要保留同一许可证并提供完整的对应源码；如果将修改后的版本作为网络服务提供，还需要按第 13 条向用户提供对应源码。项目按「现状」提供，不附带任何担保。

## Sub-Store

- 项目：https://github.com/sub-store-org/Sub-Store
- 使用版本：`2.44.2`
- 发行文件：`sub-store.bundle.js`（官方 GitHub Release 附件）
- SHA-256：`8edbf4b5b47fc68a711790049625df7beac5bd1c8853f52e4d39d8f42dee494a`
- 许可证：AGPL-3.0，原文随镜像保存在 `licenses/Sub-Store-AGPL-3.0.txt`
- 对应源码：https://github.com/sub-store-org/Sub-Store/tree/2.44.2

### 使用方式

Sub-Deck 在构建镜像时下载上述固定版本的官方 bundle，校验 SHA-256 后重命名为 `substore/sub-store.bundle.cjs`，作为容器内的子进程运行，仅监听 `127.0.0.1`。上游文件未被修改。订阅、组合订阅与格式转换能力由该组件提供；管理界面由 Sub-Deck 自行实现，本仓库不包含 Sub-Store 前端代码。

Sub-Store 的版权归其上游作者所有，并继续适用其自身许可证。Sub-Deck 的 AGPL-3.0-only 授权不改变该组件的授权与归属。镜像中同时包含该组件的许可证原文；如需对应源码，可从上方的固定版本链接获取。

## Node.js 运行时

- 项目：https://nodejs.org/
- 许可证：MIT
- 使用方式：Docker 镜像基于官方 `node:22.20.0-alpine` 构建，未修改 Node.js 运行时。

Node.js 及其基础镜像中 Alpine 软件包的版权与许可证归各自作者所有，具体文本可从官方镜像和对应上游项目获取。
