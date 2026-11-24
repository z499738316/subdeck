// 日志域模块 logger（S6-6b-1 自 src/logs.js 移入；LOG_MODULE 单实例，模块名仍为 logs）。
import { moduleLogger } from '../../../infra/logger.js';

const LOG_MODULE = 'logs';
export const logsLogger = moduleLogger(LOG_MODULE);
export { LOG_MODULE };
