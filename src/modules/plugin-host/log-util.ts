/* L2 宿主模块日志适配（统一走 infra/logger，不直接 console）。 */
import { moduleLogger } from '../../infra/logger.js';

const LOG_MODULE = 'plugin-host';

interface LoggerLike {
  info?: (message: string, context?: unknown) => unknown;
  warn?: (message: string, context?: unknown) => unknown;
  debug?: (message: string, context?: unknown) => unknown;
  error?: (message: string, context?: unknown) => unknown;
}

export function pluginLog(
  logger: unknown,
  level: 'info' | 'warn' | 'debug' | 'error',
  message: string,
  context?: Record<string, unknown>,
): void {
  try {
    const base = moduleLogger(LOG_MODULE, logger as LoggerLike | null | undefined) as LoggerLike;
    const fn = base[level];
    if (typeof fn === 'function') fn.call(base, message, context);
  } catch {
    /* 日志失败不影响业务 */
  }
}
