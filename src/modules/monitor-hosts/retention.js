import { moduleLogger } from '../../infra/logger.js';
import { deleteStaleInstallLinks } from './install-link.js';
import { deleteHostSamplesOlderThan } from './store.js';

/*
 * 主机原始采样保留：只保留最近 24 小时；后台至少每小时清理一次。
 * 只删 host_samples，不动 hosts.last_sample_json（最后状态摘要）与累计流量，
 * 因此离线超过 24 小时的主机仍显示最后指标，只是曲线显示「暂无最近数据」。
 * 同时清掉已用/过期的一次性安装短链接（每小时执行，最长约 1 小时残留；清理前同样不可用）。
 */

export const HOST_SAMPLE_RETENTION_MS = 24 * 60 * 60 * 1000;
export const HOST_RETENTION_INTERVAL_MS = 60 * 60 * 1000;

const log = moduleLogger('monitor-hosts');
let retentionTimer = null;

/** 删除 received_ms 早于 nowMs-24h 的采样；nowMs 可注入便于测试。 */
export function runHostSampleCleanup(nowMs = Date.now()) {
  const cutoffMs = Math.floor(nowMs) - HOST_SAMPLE_RETENTION_MS;
  return {
    deleted: deleteHostSamplesOlderThan(cutoffMs),
    linksDeleted: deleteStaleInstallLinks(nowMs),
  };
}

export function startHostRetention() {
  if (retentionTimer) return retentionTimer;
  const tick = () => {
    try {
      runHostSampleCleanup();
    } catch (error) {
      // 清理失败只记非敏感日志，不影响上报与调度；下个周期继续。
      log.warn('主机采样清理失败', {
        name: typeof error?.name === 'string' ? error.name : 'Error',
      });
    }
  };
  tick();
  retentionTimer = setInterval(tick, HOST_RETENTION_INTERVAL_MS);
  retentionTimer.unref?.();
  return retentionTimer;
}

export function stopHostRetention() {
  if (!retentionTimer) return;
  clearInterval(retentionTimer);
  retentionTimer = null;
}
