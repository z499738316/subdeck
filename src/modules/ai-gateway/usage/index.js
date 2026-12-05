/*
 * AI 网关预算与用量模块对外入口。
 *
 * 旧 src/ai-budget.js 的全部导出名在本文件保持同名同语义；模块之间只通过
 * 本文件或明确的兄弟文件导入，不复制实现。
 */
export {
  AI_BUDGET_SCOPE_LABELS,
  readAiBudgetEnforcement,
  tokenBudgetAppliesToModel,
  tokenBudgetAppliesToAggregate,
  getBudgetUsage,
  checkBudgetScope,
  budgetBlockMessage,
  budgetHttpError,
  readBudgetText,
  assertNonChatAggregateBudget,
} from './budget.js';
import { loadHolidayCalendar } from '../../holidays/service.js';
import { setDefaultHolidayCalendarLoader } from './estimate.js';

setDefaultHolidayCalendarLoader(loadHolidayCalendar);
export { estimateRequestCost } from './estimate.js';
export { recordAiUsage, pruneAiUsageCounters } from './counters.js';
export { getAiUsageReport } from './report.js';
