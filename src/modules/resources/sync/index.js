/*
 * 第三方来源自动同步实现域（S4-19 自 src/resource-sync.js 整迁，
 * owner=src/resource-sync.js，prep §0.4）。
 *
 * importResourceFromUrl 继续从根门面 ../../../resource-import.js 取（跨
 * owner 私有目录禁止直连 ../import/）；依赖集合与 base 相同（db/
 * notifications/versions/infra/logger），仅改相对路径。running/timer 单例
 * 随本文件整迁且唯一；通知与日志不透传来源地址/查询串。
 */
import {
  applyResourceSync,
  findResourceById,
  listResourcesDueForSync,
  markResourceSyncChecked,
  recordResourceSyncFailure,
} from '../../../db.js';
import { importResourceFromUrl } from '../../../resource-import.js';
import { clearNotificationEventState, dispatchEvent } from '../../../notifications.js';
import { recordVersionSafe } from '../../../versions.js';
import { errText, moduleLogger } from '../../../infra/logger.js';

const CONTENT_LIMIT = 4 * 1024 * 1024;
const TICK_MS = 60 * 1000;
const MAX_PER_TICK = 5;

let running = false;
let timer = null;

function sourceHost(value) {
  const first = String(value || '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .find(Boolean);
  try {
    return new URL(first).host;
  } catch {
    return '';
  }
}

/** 把 resource-import 的中文错误归一到稳定的通知错误类别。 */
function syncErrorKind(message) {
  const text = String(message || '');
  if (text.includes('超时')) return 'timeout';
  if (text.includes('无法解析')) return 'dns';
  if (text.includes('内网') || text.includes('本地网络')) return 'blocked_private';
  const http = text.match(/HTTP (\d{3})/);
  if (http) return Number(http[1]) >= 500 ? 'http_5xx' : 'http_4xx';
  if (text.includes('TLS') || text.includes('证书')) return 'tls';
  return 'connect';
}

const SYNC_ERROR_LABELS = {
  timeout: '请求超时',
  dns: 'DNS 解析失败',
  blocked_private: '被安全策略阻止（内网/本机）',
  http_4xx: '上游返回 HTTP 4xx',
  http_5xx: '上游返回 HTTP 5xx',
  tls: 'TLS 证书错误',
  connect: '网络连接失败',
};

// 定位键只用资源 id/kind，不写 slug/来源地址；错误信息经 errText 去 URL 再截断。
const LOG_MODULE = 'resource-sync';
const syncLogger = moduleLogger(LOG_MODULE);

function notifySourceSyncFailure(resource, message, logger = syncLogger) {
  try {
    // 通知正文只带稳定错误类别，不透传可能含地址/查询串的原始异常信息。
    const kind = syncErrorKind(message);
    dispatchEvent({
      eventType: 'source_sync_failed',
      eventKey: String(resource.id),
      objectName: resource.name || resource.slug,
      title: `来源同步失败：${resource.name || resource.slug}`,
      message: `资源「${resource.name || resource.slug}」（${resource.kind}）自动同步失败：${SYNC_ERROR_LABELS[kind] || '同步失败'}。host：${sourceHost(resource.sourceUrl) || '未知'}。`,
    });
  } catch (err) {
    // 通知底座故障不能影响来源同步，也不能改写 source_error。
    moduleLogger(LOG_MODULE, logger).warn('失败通知派发异常', {
      resourceId: resource.id,
      error: errText(err),
    });
  }
}

function clearSourceSyncFailureState(resource) {
  try {
    clearNotificationEventState('source_sync_failed', String(resource.id));
  } catch {
    /* ignore */
  }
}

/**
 * 检查并同步到期的第三方来源。
 *
 * 拉取失败不会覆盖已有内容，只记录错误；内容没有变化时不增加 revision，
 * 避免客户端和编辑器因为每次轮询都误以为资源被修改。
 */
export async function syncDueResources({
  now = Date.now(),
  limit = MAX_PER_TICK,
  logger = syncLogger,
} = {}) {
  if (running) return { skipped: true, checked: 0, updated: 0, unchanged: 0, failed: 0 };
  running = true;
  const stats = { skipped: false, checked: 0, updated: 0, unchanged: 0, failed: 0 };

  try {
    const ids = listResourcesDueForSync({ now, limit });
    for (const id of ids) {
      // 列表只包含元信息，真正拉取前再读一次，确认仍然启用自动更新。
      const resource = findResourceById(id);
      if (
        !resource ||
        !resource.enabled ||
        !resource.sourceUrl ||
        resource.sourceAutoUpdate === false
      ) {
        continue;
      }

      stats.checked += 1;
      await syncOneResource(resource, stats, logger);
    }
    return stats;
  } finally {
    running = false;
  }
}

/** 单条来源的拉取/应用全链（try/catch 原样自 syncDueResources 分段，不改求值顺序）。 */
async function syncOneResource(resource, stats, logger) {
  try {
    const result = await importResourceFromUrl({
      url: resource.sourceUrl,
      kind: resource.kind,
      // Legado 规则必须按资源的真实子类型解析，否则会被当成代理规则
      // 原样写入，导致 ID 重复、旧字段名等问题重新进入资源库。
      ruleType: resource.ruleType,
    });
    if (Buffer.byteLength(result.content, 'utf8') > CONTENT_LIMIT) {
      throw new Error('同步内容超过 4 MB，已保留旧版本');
    }
    const applied = applyResourceSync(resource.id, resource.revision, result.content);
    if (applied.skipped) {
      // 同步期间资源被手动保存或删除：手动修改优先，本轮不应用。
      markResourceSyncChecked(resource.id);
      stats.skipped = true;
    } else if (applied.changed) {
      /*
       * 只记录实际变化的同步。版本写入失败不回滚已应用的同步内容，
       * 也不发送误导性的同步失败通知；recordVersionSafe 内部记录日志。
       */
      recordVersionSafe(findResourceById(resource.id), {
        source: 'sync',
        actor: 'system',
        previousResource: resource,
      });
      stats.updated += 1;
      moduleLogger(LOG_MODULE, logger).info('来源同步已更新', {
        resourceId: resource.id,
        kind: resource.kind,
      });
    } else {
      stats.unchanged += 1;
    }
    // 成功拉取（含内容未变化/手动修改优先）后重置 24h 失败提醒状态。
    clearSourceSyncFailureState(resource);
  } catch (err) {
    stats.failed += 1;
    const message = err && err.message ? err.message : '同步失败';
    recordResourceSyncFailure(resource.id, message);
    moduleLogger(LOG_MODULE, logger).warn('来源同步失败', {
      resourceId: resource.id,
      kind: resource.kind,
      error: errText(message),
    });
    notifySourceSyncFailure(resource, message, logger);
  }
}

/** 启动后台轮询；返回停止函数。 */
export function startResourceSync({ logger = syncLogger } = {}) {
  if (timer) return () => stopResourceSync();
  const tick = () => {
    syncDueResources({ logger }).catch((err) => {
      moduleLogger(LOG_MODULE, logger).error('轮询失败', { error: errText(err) });
    });
  };
  // 启动后稍等片刻再跑第一轮，不阻塞服务启动。
  const initial = setTimeout(tick, 15_000);
  if (typeof initial.unref === 'function') initial.unref();
  timer = setInterval(tick, TICK_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return () => stopResourceSync();
}

export function stopResourceSync() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
