# 第三方组件声明

## Sub-Store-Front-End

- 项目：https://github.com/sub-store-org/Sub-Store-Front-End
- 使用提交：`6d13e7e257b52485d6835d1bbdbd1fc3f8270dd2`（版本 2.34.2）
- 许可证：GPL-3.0，原文见 `substore-frontend/UPSTREAM-LICENSE`
- 用途：ConfigDeck 的 Sub-Store 管理界面基于该项目构建，并通过 `substore-frontend/extension/` 注入独立扩展层。上游源文件未被修改。

镜像中包含该项目的构建产物。对应源代码可从上面的仓库按提交获取，构建步骤见 `substore-frontend/README.md` 与 `Dockerfile`。

## Sub-Store 后端镜像

- 镜像：`xream/sub-store`（Docker Hub）
- 项目：https://github.com/sub-store-org/Sub-Store
- 许可证：AGPL-3.0
- 用途：以独立容器运行，未修改镜像内容。
