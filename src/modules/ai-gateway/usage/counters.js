/*
 * 旧 HTTP 用量计数门面：绑定旧库与旧预算；3.0 使用 counters-factory.js 注入。
 */
import { db, getSetting } from '../../../db.js';
import { dispatchEvent } from '../../../notifications.js';
import { createBudgetModule } from './budget-factory.js';
import { createUsageCounters } from './counters-factory.js';
import { loadHolidayCalendar } from '../../holidays/service.js';

export { finiteNonNegative } from './budget-core.js';

const legacyBudget = createBudgetModule({ db, getSetting, dispatchEvent });
const legacy = createUsageCounters({
  db,
  budget: legacyBudget,
  now: Date.now,
  loadHolidayCalendar,
});

export const recordAiUsage = legacy.recordAiUsage;
export const pruneAiUsageCounters = legacy.pruneAiUsageCounters;
