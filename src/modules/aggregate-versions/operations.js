import {
  countAggregateVersionRows,
  findAggregateVersionRow,
  findAggregateVersionRowByHash,
  findLatestAggregateVersionRow,
  insertAggregateVersionRow,
  listAggregateVersionRows,
  listAggregateVersionRowsForDiff,
} from '../../db.js';
import { HttpError } from '../../errors.js';
import { findAggregateById, updateAggregate } from '../../aggregates.js';
import {
  normalizeProfileConfig,
  profileVersionHash,
  profileVersionText,
  summarizeProfileVersion,
} from '../../profile.js';
import { readVersionRetention } from '../../settings.js';
import { moduleLogger } from '../../infra/logger.js';
import { cleanupAggregateVersions } from './retention.js';
import {
  AGGREGATE_VERSION_NOTE,
  AGGREGATE_VERSION_SOURCES,
  LOG_MODULE,
  aggregateVersionLogger,
  errName,
  parseJson,
  parsePositiveInt,
  rowToVersionMeta,
  versionMetaForDiff,
} from './shared.js';

/*
 * W3-D1：整包配置（kind=profile）版本历史。
 *
 * 与资源版本不同，这里只保存配置快照（config_json），不保存 YAML 正文；
 * config_json 不含订阅 token、订阅 URL 或管理端路径，下载时再按当前成员
 * 实时生成。这样成员被删除后旧版本仍可查看/恢复，也不会把密钥写进历史表。
 */

function requireProfileAggregate(aggregateId) {
  const id = parsePositiveInt(aggregateId);
  if (id === null) throw new HttpError(400, '请求参数无效');
  const aggregate = findAggregateById(id);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  if (aggregate.kind !== 'profile') {
    throw new HttpError(400, '该聚合不是整包配置');
  }
  return aggregate;
}

function currentVersionRow(aggregate) {
  const config = normalizeProfileConfig(aggregate.config, { strict: false }).config;
  const hash = profileVersionHash(config);
  return findAggregateVersionRowByHash(aggregate.id, hash);
}

/**
 * 每次保存都生成一个新版本（不做“内容相同就跳过”），符合“保存 3 次生成
 * 3 个版本”的验收口径。版本正文是脱敏配置快照。
 */
export function recordAggregateVersion(
  aggregate,
  {
    source = 'manual',
    actor = 'admin',
    previousConfig = null,
    restoredFromVersionNo = null,
    now = new Date().toISOString(),
  } = {},
) {
  if (!aggregate || aggregate.kind !== 'profile') {
    return { created: false, skipped: 'unsupported' };
  }
  const config = normalizeProfileConfig(aggregate.config, { strict: false }).config;
  const text = profileVersionText(config);
  const hash = profileVersionHash(config);
  const latest = findLatestAggregateVersionRow(aggregate.id);
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const previous = previousConfig
    ? normalizeProfileConfig(previousConfig, { strict: false }).config
    : latest
      ? parseJson(latest.config_json, null)
      : null;
  const summary = summarizeProfileVersion(previous, config);
  const row = insertAggregateVersionRow({
    aggregateId: aggregate.id,
    versionNo,
    createdAt: now,
    actor: actor || '',
    source: AGGREGATE_VERSION_SOURCES.includes(source) ? source : 'manual',
    contentBytes: Buffer.byteLength(text, 'utf8'),
    contentHash: hash,
    summaryJson: JSON.stringify(summary),
    configJson: JSON.stringify(config),
    restoredFromVersionNo:
      source === 'restore' && restoredFromVersionNo ? Number(restoredFromVersionNo) : null,
  });
  return { created: true, version: rowToVersionMeta(row, { currentHash: hash }) };
}

/** 保存主流程使用：版本写入/清理失败只返回 warning，不影响聚合保存。 */
export function recordAggregateVersionSafe(
  aggregate,
  { logger = aggregateVersionLogger, ...options } = {},
) {
  try {
    const result = recordAggregateVersion(aggregate, options);
    if (result.created) {
      try {
        cleanupAggregateVersions(aggregate.id);
      } catch (err) {
        moduleLogger(LOG_MODULE, logger).warn('聚合版本清理失败', {
          aggregateId: Number(aggregate.id) || 0,
          error: errName(err),
        });
      }
    }
    return result;
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).warn('聚合版本写入失败', {
      aggregateId: Number(aggregate?.id) || 0,
      error: errName(err),
    });
    return {
      created: false,
      skipped: 'failed',
      warning: '本次保存未生成版本',
    };
  }
}

export function listAggregateVersions(aggregateId, { page, pageSize } = {}) {
  const aggregate = requireProfileAggregate(aggregateId);
  const pageValue = parsePositiveInt(page, 1);
  const sizeValue = parsePositiveInt(pageSize, 20);
  if (pageValue === null || sizeValue === null || sizeValue > 200) {
    throw new HttpError(400, '请求参数无效');
  }
  const total = Number(countAggregateVersionRows(aggregate.id).count) || 0;
  const rows = listAggregateVersionRows(aggregate.id, sizeValue, (pageValue - 1) * sizeValue);
  const current = currentVersionRow(aggregate);
  const currentVersionNo = current ? Number(current.version_no) : null;
  const currentHash = current?.content_hash || '';
  return {
    items: rows.map((row) => rowToVersionMeta(row, { currentHash, currentVersionNo })),
    page: pageValue,
    pageSize: sizeValue,
    total,
    hasMore: pageValue * sizeValue < total,
    currentVersionId: current ? Number(current.id) : null,
    currentVersionNo,
    retention: readVersionRetention(),
    note: AGGREGATE_VERSION_NOTE,
  };
}

function requireVersion(aggregate, versionId) {
  const id = parsePositiveInt(versionId);
  if (id === null) throw new HttpError(400, '版本参数无效');
  const row = findAggregateVersionRow(id, aggregate.id);
  if (!row) throw new HttpError(404, '版本不存在或已清理');
  return row;
}

export function diffAggregateVersions(aggregateId, fromId, toId) {
  const aggregate = requireProfileAggregate(aggregateId);
  const rows = listAggregateVersionRowsForDiff(aggregate.id);
  if (!rows.length) {
    return {
      identical: true,
      from: null,
      to: null,
      fromText: '',
      toText: '',
      summary: { changed: [] },
      redaction: true,
      note: AGGREGATE_VERSION_NOTE,
    };
  }
  let toRow;
  let fromRow;
  if (toId !== undefined && toId !== null) {
    toRow = requireVersion(aggregate, toId);
  } else {
    toRow = rows[0];
  }
  if (fromId !== undefined && fromId !== null) {
    fromRow = requireVersion(aggregate, fromId);
  } else {
    fromRow = rows.find((row) => Number(row.id) !== Number(toRow.id)) || null;
  }
  const fromConfig = fromRow ? parseJson(fromRow.config_json, {}) : {};
  const toConfig = parseJson(toRow.config_json, {});
  const fromText = fromRow ? profileVersionText(fromConfig) : '';
  const toText = profileVersionText(toConfig);
  return {
    identical: fromText === toText,
    from: fromRow ? versionMetaForDiff(fromRow) : null,
    to: versionMetaForDiff(toRow),
    fromText,
    toText,
    summary: summarizeProfileVersion(fromConfig, toConfig),
    redaction: true,
    note: AGGREGATE_VERSION_NOTE,
  };
}

export function restoreAggregateVersion(
  aggregateId,
  versionId,
  { actor = 'admin', revision = null, force = false } = {},
) {
  const aggregate = requireProfileAggregate(aggregateId);
  if (
    revision !== null &&
    revision !== undefined &&
    Number(revision) !== aggregate.revision &&
    !force
  ) {
    throw new HttpError(409, '该聚合配置已在其他地方被修改', {
      aggregate: { id: aggregate.id, revision: aggregate.revision },
    });
  }
  const row = requireVersion(aggregate, versionId);
  const config = parseJson(row.config_json, null);
  if (!config || typeof config !== 'object') {
    throw new HttpError(400, '版本配置损坏，无法恢复');
  }
  // 恢复只改 config：slug/name/accessToken/enabled 保持不变。
  const updated = updateAggregate(aggregate.id, {
    ...aggregate,
    config,
  });
  const recorded = recordAggregateVersion(updated, {
    source: 'restore',
    actor,
    previousConfig: aggregate.config,
    restoredFromVersionNo: Number(row.version_no),
  });
  try {
    cleanupAggregateVersions(updated.id);
  } catch {
    /* 清理失败不影响恢复结果 */
  }
  return {
    aggregate: updated,
    version: recorded.version || null,
    restoredFromVersionNo: Number(row.version_no),
  };
}
