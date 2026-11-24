/*
 * 审计明细既有私有目录桥（S6-6b-2）：把 resources/、aggregates/、subscriptions/、
 * notifications/、ai/ 五个私有目录的工厂集中转出，供 core/ 内其他文件引用。
 * 本文件只做 import/re-export，不含领域逻辑；它是这五个目录的唯一 owner（PRIVATE_DIRS）。
 */
export { createResourceAudit } from '../resources/index.js';
export { createBookSourceHeaderAudit } from '../resources/headers.js';
export { createAggregateAudit } from '../aggregates/index.js';
export { createSubscriptionAudit } from '../subscriptions/index.js';
export { createNotificationAudit } from '../notifications/index.js';
export { createAiAudit } from '../ai/index.js';
