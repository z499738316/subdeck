/*
 * 旧门面：为旧调用方绑定 2.x 数据实现，再转出纯入口的完整导出面。
 * 3.0 组合根应直接 import ./core.js 并注入 data seam。
 */
import { setDefaultAiToolData } from './executor.js';
import { createLegacyToolData } from './legacy-data.js';

setDefaultAiToolData(createLegacyToolData());

export * from './core.js';
