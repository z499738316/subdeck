import { db, findResourceById } from './db.js';
import { HttpError } from './errors.js';
import { reasonLabel as bookSourceReasonLabel } from './book-source-checks.js';
import { moduleLogger } from './infra/logger.js';
import { createTvboxFetchDomain } from './modules/tvbox-checks/fetch/index.js';
import { createTvboxRunDomain } from './modules/tvbox-checks/run/index.js';
import { previewTvboxChannelRows } from './modules/tvbox/service.js';

/*
 * W2-D4 · TVBox / 直播源体检（1.30.0）
 *
 * 只做 HTTP 层探测：不执行 TVBox 内容中的脚本、不读取 jar 字段、不代理
 * 视频流、不自动删除/停用源。结果只保存 host、状态、原因码、耗时、字节数、
 * 频道名/分组/tvg-id 与目标 host，不保存完整 URL、查询串或响应正文。
 *
 * S4-22：探测安全链/预览归位 fetch/，run 生命周期归位 run/；本文件为薄门面。
 */

export const TVBOX_CHECK_STATUSES = ['pass', 'suspect', 'unknown'];
export const TVBOX_CHECK_MAX_RESOURCES = 50;
export const TVBOX_CHECK_MAX_REQUESTS = 1200;
export const TVBOX_CHECK_MAX_TARGETS = 1000;
export const TVBOX_CHECK_HISTORY_LIMIT = 200;
export const TVBOX_CHECK_RETENTION_DAYS = 90;
export const TVBOX_LIVE_CACHE_TTL_MS = 24 * 3600 * 1000;
export const TVBOX_SAMPLE_PER_LIST = 20;
export const TVBOX_SAMPLE_MAX = 100;
export const TVBOX_CHANNEL_STORE_LIMIT = 100;
export const DEFAULT_TVBOX_UA = 'Sub-Deck-HealthCheck/1.0';

const STATUS_LABELS = {
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  unchecked: '未体检',
  untested: '未抽检',
  disabled: '不参与',
};
const TARGET_TYPE_LABELS = {
  site: '站点接口',
  live: '直播列表',
  multirepo: '多仓子源',
};

export const TVBOX_REASON_META = {
  dns_error: { label: 'DNS 解析失败', status: 'suspect' },
  tls_error: { label: 'TLS 握手失败', status: 'suspect' },
  connect_error: { label: '连接失败', status: 'suspect' },
  connect_timeout: { label: '连接超时', status: 'suspect' },
  redirects: { label: '重定向次数过多', status: 'suspect' },
  http_404: { label: '页面不存在（404）', status: 'suspect' },
  http_410: { label: '页面已删除（410）', status: 'suspect' },
  http_5xx: { label: '服务器错误（5xx）', status: 'suspect' },
  http_401: { label: '需要登录（401）', status: 'unknown' },
  http_403: { label: '拒绝访问（403）', status: 'unknown' },
  rate_limited: { label: '请求过于频繁（429）', status: 'unknown' },
  http_4xx: { label: '其他客户端错误（4xx）', status: 'unknown' },
  http_3xx: { label: '其他重定向（3xx）', status: 'unknown' },
  redirect_error: { label: '重定向地址缺失或无效', status: 'unknown' },
  empty_body: { label: '响应为空', status: 'unknown' },
  login_or_captcha: { label: '登录页 / 验证码', status: 'unknown' },
  js_challenge: { label: 'JS / WAF 挑战', status: 'unknown' },
  blocked_private: { label: '内网 / 本机地址已阻止', status: 'unknown' },
  invalid_url: { label: '地址无效', status: 'unknown' },
  no_channels: { label: '未解析到频道', status: 'unknown' },
  parse_error: { label: '内容解析失败', status: 'unknown' },
  resource_parse_error: { label: '资源内容无法解析', status: 'unknown' },
  cancelled: { label: '已取消', status: 'unknown' },
  incomplete: { label: '未完成（总超时/中断）', status: 'unknown' },
};

export function tvboxReasonLabel(code) {
  return TVBOX_REASON_META[code]?.label || bookSourceReasonLabel(code) || '';
}

export function tvboxStatusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

export function tvboxTargetTypeLabel(value) {
  return TARGET_TYPE_LABELS[value] || value || '';
}

const DEFAULT_TIMING = {
  requestTimeoutMs: 10 * 1000,
  targetBudgetMs: 30 * 1000,
  runBudgetMs: 5 * 60 * 1000,
  previewBudgetMs: 20 * 1000,
  retryDelayMs: 2000,
  hostIntervalMs: 1000,
  channelTimeoutMs: 10 * 1000,
};
let timing = { ...DEFAULT_TIMING };
// timing 是根唯一单主状态：fetch/run 域经 getTiming 活引用读取，set/reset 后立即生效。

export function setTvboxCheckTimingForTest(next = {}) {
  const merged = { ...timing };
  for (const key of Object.keys(DEFAULT_TIMING)) {
    if (Number.isFinite(next[key]) && next[key] >= 0) merged[key] = next[key];
  }
  timing = merged;
}

export function resetTvboxCheckTimingForTest() {
  timing = { ...DEFAULT_TIMING };
}

/* ------------------------------------------------------------------ */
/* 基础工具（两域共用）                                                 */
/* ------------------------------------------------------------------ */

function nowIso() {
  return new Date().toISOString();
}

function isoFrom(ms) {
  return new Date(ms).toISOString();
}

function clampText(value, max) {
  return (
    String(value ?? '')
      // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/* ------------------------------------------------------------------ */
/* 数据库行映射（查询侧）                                               */
/* ------------------------------------------------------------------ */

function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id || '',
    resourceId:
      row.resource_id === null || row.resource_id === undefined ? null : Number(row.resource_id),
    resourceName: row.resource_name || '',
    targetHash: row.target_hash || '',
    targetType: row.target_type || 'site',
    targetTypeLabel: tvboxTargetTypeLabel(row.target_type),
    targetName: row.target_name || '',
    host: row.host || '',
    status: row.status,
    statusLabel: tvboxStatusLabel(row.status),
    reasonCode: row.reason_code || '',
    reasonLabel: tvboxReasonLabel(row.reason_code),
    httpStatus: Number(row.http_status) || 0,
    redirects: Number(row.redirects) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    bodyBytes: Number(row.body_bytes) || 0,
    attempts: Number(row.attempts) || 0,
    channelCount: Number(row.channel_count) || 0,
    groupCount: Number(row.group_count) || 0,
    badLineCount: Number(row.bad_line_count) || 0,
    parseStatus: row.parse_status || '',
    trigger: row.trigger || '',
    checkedAt: row.checked_at,
  };
}

function rowToChannel(row) {
  if (!row) return null;
  return {
    name: row.channel_name || '',
    group: row.group_name || '',
    tvgId: row.tvg_id || '',
    host: row.host || '',
    reachable: row.reachable || 'untested',
    reachableLabel: STATUS_LABELS[row.reachable] || '未抽检',
  };
}

/** 资源内容变更时立即让频道缓存失效。 */
export function invalidateTvboxLiveChannels(resourceId) {
  return db.prepare('DELETE FROM tvbox_live_channels WHERE resource_id = ?').run(Number(resourceId))
    .changes;
}

/* ------------------------------------------------------------------ */
/* fetch/run 域接线（S4-22）                                           */
/* ------------------------------------------------------------------ */

const fetchDeps = { probeTvboxTarget: null, reserveHostSlot: null, MAX_REDIRECTS: null };
const LOG_MODULE = 'tvbox-check';
const checkLogger = moduleLogger(LOG_MODULE);
const RUN_DEPS = Object.freeze({
  getTiming: () => timing,
  clampText,
  nowIso,
  isoFrom,
  tvboxReasonLabel,
  LOG_MODULE,
  checkLogger,
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_CHECK_HISTORY_LIMIT,
  TVBOX_CHECK_RETENTION_DAYS,
  TVBOX_SAMPLE_PER_LIST,
  TVBOX_SAMPLE_MAX,
  TVBOX_CHANNEL_STORE_LIMIT,
});
const {
  buildTvboxUniverse,
  extractTvboxTargets,
  analyzeTvboxTargetUrl,
  publicRun,
  getActiveRunState,
  activeRuns,
  latestRunRow,
  latestCheckRows,
  startTvboxCheckRun,
  getTvboxCheckRun,
  cancelTvboxCheckRun,
  listTvboxCheckRuns,
  probeChannel,
  shouldNotifyTvboxRun,
  buildTvboxNotification,
  notifyCompletedRun,
  purgeTvboxCheckData,
  markInterruptedTvboxRuns,
  stopTvboxChecks,
  startTvboxChecks,
} = createTvboxRunDomain(RUN_DEPS, fetchDeps);

const FETCH_DEPS = Object.freeze({
  getTiming: () => timing,
  clampText,
  DEFAULT_TVBOX_UA,
  tvboxReasonLabel,
  extractTvboxTargets,
  getResourceChannels,
  rowToChannel,
});
const {
  probeTvboxTarget,
  reserveHostSlot,
  MAX_REDIRECTS,
  parseTvboxLiveList,
  parseM3u,
  parseTxt,
  judgeJsonTarget,
  judgeLiveTarget,
  previewTvboxTemplates,
} = createTvboxFetchDomain(FETCH_DEPS);
// fetch 工厂产出后回填共享引用；同一事实源，无第二实现。
Object.assign(fetchDeps, { probeTvboxTarget, reserveHostSlot, MAX_REDIRECTS });

export {
  analyzeTvboxTargetUrl,
  buildTvboxNotification,
  buildTvboxUniverse,
  cancelTvboxCheckRun,
  extractTvboxTargets,
  getTvboxCheckRun,
  listTvboxCheckRuns,
  markInterruptedTvboxRuns,
  parseTvboxLiveList,
  previewTvboxTemplates,
  probeTvboxTarget,
  purgeTvboxCheckData,
  startTvboxCheckRun,
  startTvboxChecks,
  stopTvboxChecks,
};

/* ------------------------------------------------------------------ */
/* 看板、详情                                                          */
/* ------------------------------------------------------------------ */

export function getTvboxCheckSummary({ now = Date.now() } = {}) {
  const universe = buildTvboxUniverse({ scope: { mode: 'all' } });
  const latest = new Map();
  for (const row of latestCheckRows(now)) {
    latest.set(`${row.resource_id}:${row.target_hash}`, row);
  }
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let lastCheckedAt = '';
  for (const target of universe.targets) {
    const row = latest.get(`${target.resourceId}:${target.hash}`);
    if (!row) counts.unchecked += 1;
    else counts[row.status] = (counts[row.status] || 0) + 1;
    if (row?.checked_at && (!lastCheckedAt || row.checked_at > lastCheckedAt)) {
      lastCheckedAt = row.checked_at;
    }
  }
  const active = getActiveRunState();
  const lastRun = latestRunRow();
  let templateResources = 0;
  for (const resource of universe.resources) {
    if (resource.tvbox?.epgTemplate || resource.tvbox?.logoTemplate) templateResources += 1;
  }
  return {
    resources: universe.resources.length,
    totalResources: universe.totalResources,
    multiRepoResources: universe.multiRepoResources,
    targets: universe.targets.length,
    ...counts,
    lastCheckedAt,
    lastRun: lastRun ? publicRun(lastRun) : null,
    activeRun: active && !active.finished ? publicRun(null, active) : null,
    parseErrors: universe.parseErrors,
    autoEnabled: false,
    templateResources,
    limits: {
      maxResources: TVBOX_CHECK_MAX_RESOURCES,
      maxTargets: TVBOX_CHECK_MAX_TARGETS,
      concurrency: 4,
      hostIntervalMs: timing.hostIntervalMs,
      requestTimeoutMs: timing.requestTimeoutMs,
      runBudgetMs: timing.runBudgetMs,
      samplePerList: TVBOX_SAMPLE_PER_LIST,
      sampleMax: TVBOX_SAMPLE_MAX,
    },
  };
}

function getResourceChannels(resourceId, { now = Date.now() } = {}) {
  const cutoff = isoFrom(now - TVBOX_LIVE_CACHE_TTL_MS);
  // 缓存 = 最近一次产出频道的批次；旧批次行保留给历史详情，不参与预览。
  const latest = db
    .prepare(
      `SELECT run_id FROM tvbox_live_channels
       WHERE resource_id = ? AND checked_at >= ?
       ORDER BY checked_at DESC, id DESC LIMIT 1`,
    )
    .get(Number(resourceId), cutoff);
  if (!latest) return [];
  return db
    .prepare(
      `SELECT * FROM tvbox_live_channels
       WHERE resource_id = ? AND run_id = ? AND checked_at >= ?
       ORDER BY target_hash ASC, channel_index ASC, id ASC`,
    )
    .all(Number(resourceId), latest.run_id || '', cutoff);
}

export function getTvboxCheckDetail(runId) {
  const id = String(runId || '');
  const runRow = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
  if (!runRow) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
  const active = activeRuns.get(id);
  const rows = db.prepare('SELECT * FROM tvbox_checks WHERE run_id = ? ORDER BY id ASC').all(id);
  const checks = rows.map(rowToCheck);
  const liveLists = [];
  for (const check of checks) {
    if (check.targetType !== 'live') continue;
    const channelRows = db
      .prepare(
        `SELECT * FROM tvbox_live_channels
         WHERE run_id = ? AND resource_id = ? AND target_hash = ?
         ORDER BY channel_index ASC, id ASC LIMIT ?`,
      )
      .all(id, check.resourceId, check.targetHash, TVBOX_CHANNEL_STORE_LIMIT);
    liveLists.push({
      ...check,
      channels: channelRows.map(rowToChannel),
    });
  }
  const resourceIds = [...new Set(checks.map((check) => check.resourceId).filter(Boolean))];
  const templates = [];
  for (const resourceId of resourceIds) {
    const resource = findResourceById(resourceId);
    if (!resource || resource.kind !== 'tvbox_json') continue;
    const channelRows = getResourceChannels(resourceId);
    const channels = channelRows.map(rowToChannel);
    templates.push({
      resourceId,
      resourceName: resource.name,
      epgTemplate: resource.tvbox?.epgTemplate || '',
      logoTemplate: resource.tvbox?.logoTemplate || '',
      multiRepo: extractTvboxTargets(resource).multiRepo,
      preview: previewTvboxChannelRows(channels, resource.tvbox || {}, { limit: 20 }),
    });
  }
  return {
    run: publicRun(runRow, active || null),
    checks,
    liveLists,
    templates,
  };
}

export const __test = {
  analyzeTvboxTargetUrl,
  extractTvboxTargets,
  parseM3u,
  parseTxt,
  judgeJsonTarget,
  judgeLiveTarget,
  shouldNotifyTvboxRun,
  probeChannel,
  getResourceChannels,
  notifyCompletedRun,
};
