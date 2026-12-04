/*
 * VM 指标模块公共面：hosts/report 与 services/scheduler 只从这里入队，
 * 装配根从这里创建查询 handler。入队函数同步、不抛错、不 await。
 */
import { buildHostSamples, buildServiceSamples } from './prometheus.js';
import { enqueueVmSamples, flushVmWriter } from './writer.js';

export {
  VM_DEFAULTS,
  getVmConfig,
  isLoopbackAddress,
  parseQueueMax,
  parseVmUrl,
  readVmConfig,
  resetVmConfigForTest,
} from './config.js';
export {
  configureVmWriterForTest,
  enqueueVmSamples,
  flushVmWriter,
  resetVmWriterForTest,
  vmWriterStats,
} from './writer.js';
export { createMetricsHandlers } from './handlers.js';
export { createMetricsCache } from './cache.js';

/** 主机上报已提交 SQLite 后调用：时间戳用上报 ts，缺失可选指标不写。 */
export function enqueueHostReportMetrics(hostRow, payload) {
  try {
    return enqueueVmSamples(buildHostSamples(hostRow, payload));
  } catch {
    return false;
  }
}

/** 服务探测已应用后调用：时间戳用 checked_at，只有实际探测结果。 */
export function enqueueServiceProbeMetrics(monitorRow, result, checkedAtIso) {
  try {
    return enqueueVmSamples(buildServiceSamples(monitorRow, result, checkedAtIso));
  } catch {
    return false;
  }
}

export { flushVmWriter as flushVmMetricsOnShutdown };
