/*
 * 书源体检详情/历史/聚合健康预览域（S6-1 自 src/book-source-checks.js 原样移出）。
 *
 * 只 import 下层 db/errors/legado；全集、DB 行映射、run 状态、看板 itemFromEntry、
 * 聚合统计经根门面注入。mergedBookSourceItems 保持目录内私有（只用于预览统计，
 * 解析失败返回空数组）；预览函数保持永不抛错。
 */
import { db, findResourceById, listResourcesByKind } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { LEGADO_BOOK_SOURCE_KIND, mergeBookSources } from '../../../legado.js';

/**
 * 按聚合配置还原公开链接使用的合并后书源条目（与 buildBookSourceAggregateContent 同序同去重）。
 * 只用于预览统计；解析失败时返回空数组。
 */
function mergedBookSourceItems(mode, resourceIds) {
  let resources;
  if (mode === 'selected') {
    resources = [];
    const seen = new Set();
    for (const raw of Array.isArray(resourceIds) ? resourceIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const resource = findResourceById(id);
      if (resource && resource.kind === LEGADO_BOOK_SOURCE_KIND) resources.push(resource);
    }
  } else {
    resources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  }
  try {
    return JSON.parse(mergeBookSources(resources, { label: '书源订阅' }).content);
  } catch {
    return [];
  }
}

function getBookSourceCheckDetailWithDeps(deps, hash, options) {
  const { now = Date.now() } = options;
  const universe = deps.buildBookSourceUniverse({
    resourceIds: null,
    includeDisabledResources: true,
  });
  const entry = universe.sources.find((candidate) => candidate.hash === String(hash));
  if (!entry) throw new HttpError(404, '书源不存在或已从合集移除');
  const rows = db
    .prepare('SELECT * FROM book_source_checks WHERE source_hash = ? ORDER BY id DESC LIMIT 10')
    .all(String(hash));
  const latest = rows[0] || null;
  const single = db
    .prepare(
      `SELECT * FROM book_source_checks WHERE source_hash = ? AND trigger = 'single'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(hash));
  const singleLimit = single
    ? deps.singleLimitState(entry.hash, now)
    : { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const history = rows.map((row) => {
    const check = deps.rowToCheck(row);
    return {
      id: check.id,
      status: check.status,
      statusLabel: deps.statusLabel(check.status),
      reasonCode: check.reasonCode,
      reasonLabel: check.reasonLabel,
      probeLevel: check.probeLevel,
      elapsedMs: check.elapsedMs,
      checkedAt: check.checkedAt,
      trigger: check.trigger,
      httpStatusL1: check.httpStatusL1,
      httpStatusL2: check.httpStatusL2,
    };
  });
  const item = deps.itemFromEntry(
    entry,
    latest ? { row: latest, expired: deps.rowIsExpired(latest, now) } : null,
    singleLimit,
  );
  return {
    ...item,
    history,
    singleRateLimit: singleLimit,
  };
}

function listBookSourceCheckRunsWithDeps(deps, limit) {
  const size = Math.min(50, Math.max(1, Number(limit) || 10));
  return db
    .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT ?')
    .all(size)
    .map((row) => {
      const run = deps.publicRun(row);
      return {
        ...run,
        scopeResourceIds: deps.parseJsonArray(row.scope_resource_ids),
        skippedResources: deps.parseJsonArray(row.skipped_resources),
        statusLabel: row.interrupted
          ? '中断'
          : row.timed_out
            ? '超时'
            : row.cancelled
              ? '已取消'
              : row.not_started > 0
                ? '部分完成'
                : '已完成',
      };
    });
}

/** 供聚合预览/保存警告使用；不抛错。 */
function previewBookSourceHealthAggregateWithDeps(deps, options) {
  const { mode = 'all', resourceIds = [], healthFilter = 'all' } = options;
  try {
    const normalizedFilter = healthFilter === 'reachable' ? 'reachable' : 'all';
    if (mode === 'selected' && (!Array.isArray(resourceIds) || resourceIds.length === 0)) {
      return {
        healthFilter: normalizedFilter,
        stats: {
          merged: 0,
          excluded: 0,
          retained: 0,
          unknown: 0,
          unchecked: 0,
          expired: 0,
          resources: 0,
        },
        warnings: ['所选合集没有可体检的书源。'],
      };
    }
    const universe = deps.buildBookSourceUniverse({
      resourceIds: mode === 'selected' ? resourceIds : null,
      includeDisabledResources: false,
    });
    // 与公开正文使用同一份合并结果，保证 excluded/retained 统计一致。
    const items = mergedBookSourceItems(mode, resourceIds);
    const result = deps.summarizeBookSourceHealthForUrls(items);
    const warnings = [];
    const checked = items.length - result.unchecked;
    if (!checked) warnings.push('尚无体检结果，链接会包含全部书源；建议先体检。');
    if (normalizedFilter === 'reachable' && result.retained === 0 && items.length > 0) {
      warnings.push('过滤后 0 条；保存后公开链接返回 502（不会返回空数组）。');
    }
    if (universe.parseErrorCount) {
      warnings.push(`${universe.parseErrorCount} 个合集内容无法解析，已跳过。`);
    }
    return {
      healthFilter: normalizedFilter,
      stats: { ...result, resources: universe.collections.length },
      warnings,
    };
  } catch {
    return {
      healthFilter: healthFilter === 'reachable' ? 'reachable' : 'all',
      stats: {
        merged: 0,
        excluded: 0,
        retained: 0,
        unknown: 0,
        unchecked: 0,
        expired: 0,
        resources: 0,
      },
      warnings: ['无法预估聚合内容，仍可保存。'],
    };
  }
}

/** 从聚合配置提取当前范围内合并后的书源地址（供预览）。 */
function collectBookSourceUrlsWithDeps(deps, mode, resourceIds) {
  const universe = deps.buildBookSourceUniverse({
    resourceIds: mode === 'selected' ? resourceIds : null,
    includeDisabledResources: false,
  });
  return universe.sources.filter((entry) => !entry.disabled).map((entry) => entry.url);
}

export function createBookSourceDetailDomain(deps) {
  const getBookSourceCheckDetail = (hash, options = {}) =>
    getBookSourceCheckDetailWithDeps(deps, hash, options);
  const listBookSourceCheckRuns = (limit = 10) => listBookSourceCheckRunsWithDeps(deps, limit);
  const previewBookSourceHealthAggregate = (options = {}) =>
    previewBookSourceHealthAggregateWithDeps(deps, options);
  const collectBookSourceUrls = (mode, resourceIds) =>
    collectBookSourceUrlsWithDeps(deps, mode, resourceIds);
  return {
    getBookSourceCheckDetail,
    listBookSourceCheckRuns,
    previewBookSourceHealthAggregate,
    collectBookSourceUrls,
  };
}
