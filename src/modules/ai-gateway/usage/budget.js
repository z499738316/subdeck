/*
 * 旧 HTTP 预算门面：绑定旧库/设置/通知；3.0 使用 budget-factory.js 注入。
 * 导出名与旧 ai-budget.js 保持同名同语义。
 */
import { db, getSetting } from '../../../db.js';
import { dispatchEvent } from '../../../notifications.js';
import { createBudgetModule } from './budget-factory.js';

export * from './budget-core.js';

const legacy = createBudgetModule({ db, getSetting, dispatchEvent });

export const counterRow = legacy.counterRow;
export const readAiBudgetEnforcement = legacy.readAiBudgetEnforcement;
export const getBudgetUsage = legacy.getBudgetUsage;
export const checkBudgetScope = legacy.checkBudgetScope;
export const maybeDispatchAlert = legacy.maybeDispatchAlert;
export const assertNonChatAggregateBudget = legacy.assertNonChatAggregateBudget;
export const readBudgetText = legacy.readBudgetText;
