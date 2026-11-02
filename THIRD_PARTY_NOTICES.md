# 第三方组件声明

## Sub-Store

- 项目：https://github.com/sub-store-org/Sub-Store
- 使用版本：`2.44.2`
- 发行文件：`sub-store.bundle.js`（官方 GitHub Release 附件）
- SHA-256：`8edbf4b5b47fc68a711790049625df7beac5bd1c8853f52e4d39d8f42dee494a`
- 许可证：AGPL-3.0，原文随镜像保存在 `licenses/Sub-Store-AGPL-3.0.txt`
- 对应源码：https://github.com/sub-store-org/Sub-Store/tree/2.44.2

### 使用方式

Sub-Deck 在构建镜像时下载上述固定版本的官方 bundle，校验 SHA-256 后重命名为 `substore/sub-store.bundle.cjs`，作为容器内的子进程运行，仅监听 `127.0.0.1`。上游文件未被修改。订阅、组合订阅与格式转换能力由该组件提供；管理界面由 Sub-Deck 自行实现，本仓库不包含 Sub-Store 前端代码。

镜像中同时包含该组件的许可证原文。若需要对应源码，可从上方的固定版本链接获取。
