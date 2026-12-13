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

/** 只把写入所需的标签字段带进样本构造：不含 token_*、target_* 等完整行字段。 */
function hostMetricFields(hostRow: unknown) {
  // 边界：上报行/探测行来自调用点最小对象；base 直接读取 id/name/group_name/group。
  const view = hostRow as
    { id?: unknown; name?: unknown; group_name?: unknown; group?: unknown } | null | undefined;
  return {
    id: view?.id,
    name: view?.name,
    group_name: view?.group_name ?? view?.group,
  };
}

function serviceMetricFields(monitorRow: unknown) {
  const view = monitorRow as { type?: unknown } | null | undefined;
  return { ...hostMetricFields(monitorRow), type: view?.type };
}

/** 主机上报已提交 SQLite 后调用：时间戳用上报 ts，缺失可选指标不写。 */
export function enqueueHostReportMetrics(hostRow: unknown, payload: unknown): boolean {
  try {
    return enqueueVmSamples(buildHostSamples(hostMetricFields(hostRow), payload));
  } catch {
    return false;
  }
}

/** 服务探测已应用后调用：时间戳用 checked_at，只有实际探测结果。 */
export function enqueueServiceProbeMetrics(
  monitorRow: unknown,
  result: unknown,
  checkedAtIso: unknown,
): boolean {
  try {
    return enqueueVmSamples(
      buildServiceSamples(serviceMetricFields(monitorRow), result, checkedAtIso),
    );
  } catch {
    return false;
  }
}

export { flushVmWriter as flushVmMetricsOnShutdown };
