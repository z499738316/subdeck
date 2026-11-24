/*
 * MCP server 归一化/导出域桥（S6-6b-2）：p5 跨模块规则只允许对方 service.js，
 * 本文件把 normalize/、export/ 两个私有目录的工厂集中转出，供
 * src/modules/mcp/core/ 经本文件引用。只做 re-export，不含领域逻辑。
 */
export { createMcpServerNormalize } from './normalize/index.js';
export { createMcpConfigExport } from './export/index.js';
