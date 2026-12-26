
## 15. 三次小返工（6 行级机械跟随）

| # | 位点 | 处理 |
| --- | --- | --- |
| ① | fastify-no-plugin-effects:118 | 目录计数表整体跟随批次 5（b3b 150、b3c 53、b5a 8、b5b/mcp 53、删 ai-assistant 行；标题计数同步） |
| ② | node26-sqlite-semantics:188 | 目录表删 ai-assistant 行、b5a 10→8，标题注记批次 5 |
| ③ | function-size-s6-6c:137 | 删 ai-assistant 硬编码条目 |
| ④ | public-check.test.ts:328-334 | 导出树守卫断言 `ai-assistant-mcp-doc` → `ai-workbench-mcp-doc`（.ts 须在清单/.js 不得残留） |
| ⑤ | versions-api AC-D6-07/08 | 保留设置用例断言改常规字段（icpNumber）回滚口径——三键已移出通用更新，不再以 aiModel 验证整单回滚 |

**grep 复核**：`'b3b', 152` 计数残留 0；测试目录 `ai-assistant` 命中仅剩负面断言/删除路径存在断言/批次注记（逐文件核对）；旧三键 fieldErrors 模式仅 settings.test 保留 `aiApiKey: null → body.aiApiKey` 一处（通用更新严格类型负向断言，非三键写入）。受影响组单跑全绿（no-plugin-effects/node26-sqlite/function-size-s6-6c/public-check/versions-api/settings/pat/docs 组 108 pass 0 fail）；gate:dev 15/15。
