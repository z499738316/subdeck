import { createMcpAggregationHandlers } from './aggregations.js';
import { createMcpExportHandlers } from './export.js';
import { createMcpServerHandlers } from './servers.js';
import { createMcpTestCallHandlers } from './test-call.js';
import { createMcpTokenHandlers } from './tokens.js';
import { createMcpToolHandlers } from './tools.js';

/*
 * MCP 管理端 handler 工厂（39 条注册表项 / 37 个唯一 handler）。
 *
 * P4 只迁移 HTTP 编排层：服务/聚合/成员/Token/工具/导出领域逻辑仍在
 * 根级 src/mcp*.js 作为 infra 共享，模块不 import server.js，也不含
 * 反向模块依赖；公开网关与后台刷新仍由 server.js 直接装配。
 */
export function createMcpHandlers(deps) {
  return {
    ...createMcpServerHandlers(deps),
    ...createMcpAggregationHandlers(deps),
    ...createMcpToolHandlers(deps),
    ...createMcpTokenHandlers(deps),
    ...createMcpExportHandlers(deps),
    ...createMcpTestCallHandlers(deps),
  };
}
