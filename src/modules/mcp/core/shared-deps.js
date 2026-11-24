/*
 * MCP 域既有私有目录桥（S6-6b-2）：把 mcp-server/normalize/ 与 mcp-server/export/
 * 两个私有目录的工厂经 mcp-server/service.js（p5 跨模块唯一入口）集中转出，
 * 供 core/ 内其他文件引用。本文件只做 import/re-export，不含领域逻辑；
 * 它是这两个目录的唯一 owner（PRIVATE_DIRS），不反向引用 src/mcp.js 门面。
 */
export { createMcpConfigExport, createMcpServerNormalize } from '../../mcp-server/service.js';
