/*
 * AI 工具纯入口：只聚合注册表、执行器、声明与领域包纯函数。
 *
 * 不绑定旧数据、不 import legacy-data；3.0 组合根通过
 * createAiToolContext({ data }) 注入数据 seam。
 */
import './tools/domain.js';

export {
  getDomainPack,
  listDomainPacks,
  registerDomainPack,
  runDomainPackTest,
} from './domain-packs.js';
export { clearWebSearchCache, registerWebSearchProvider } from './tools/fetch.js';
export { AI_TOOL_REGISTRY, AI_TOOL_SPECS } from './registry.js';
export {
  createAiToolContext,
  describeToolCall,
  executeAiTool,
  summarizeToolResult,
  toolLabel,
} from './executor.js';
