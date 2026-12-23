/*
 * 进程内测试的访问日志 flush helper：有界队列（W1-2）后日志行只在
 * flush/定时/满批时落库，查库断言前需要显式 flush。
 */
import type { PlatformDatabase } from '../../src/types/db.js';

/** b5a writer seam：只声明 flush（存在才调用）。 */
interface AccessLogWriterPort {
  flush?: () => unknown;
}

/** app.services seam：只读取 b5a.accessLogWriter。 */
interface AppServicesPort {
  services?: { b5a?: { accessLogWriter?: AccessLogWriterPort } } | null;
}

/**
 * flush 进程内 app 的 b5a 访问日志队列（安全可选链：stub writer/app 缺 flush 时为空操作）。
 * 在「请求后、查库断言前」调用。
 */
export function flushAppAccessLogs(app: unknown): void {
  const writer = (app as AppServicesPort | null)?.services?.b5a?.accessLogWriter;
  writer?.flush?.();
}

/** 未装配 b5a 服务时的类型边界提示（避免误用）。 */
export type AccessLogFlushApp = AppServicesPort & { db?: PlatformDatabase };
