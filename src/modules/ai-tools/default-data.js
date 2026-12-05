/*
 * AI 工具的模块级默认数据 provider。
 *
 * 旧门面 service.js 在加载时用 setDefaultAiToolData(createLegacyToolData())
 * 绑定旧实现；3.0 组合根创建上下文时显式传入 data，不改这里。
 * 单独成文件是为了让 executor（导出 setDefaultAiToolData）与 data.js
 * （读取默认值）共享同一状态且不形成 import 环。
 */

let defaultData = null;

/** 绑定模块级默认数据 provider；传 null 清除。 */
export function setDefaultAiToolData(data) {
  defaultData = data && typeof data === 'object' ? data : null;
}

/** 返回当前默认数据 provider；未绑定时为 null。 */
export function getDefaultAiToolData() {
  return defaultData;
}
