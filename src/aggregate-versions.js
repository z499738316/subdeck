import { db } from './db.js';
import { HttpError } from './errors.js';
import { findAggregateById, updateAggregate } from './aggregates.js';
import {
  normalizeProfileConfig,
  profileVersionHash,
  profileVersionText,
  summarizeProfileVersion,
} from './profile.js';
import { readVersionRetention } from './settings.js';
import { moduleLogger } from './infra/logger.js';

// 同 versions.js：只记聚合 id/动作/错误类型名，不记 message/配置内容。
const LOG_MODULE = 'aggregate-versions';
const aggregateVersionLogger = moduleLogger(LOG_MODULE);
const errName = (err) => (typeof err?.name === 'string' ? err.name : 'Error');

/*
 * W3-D1：整包配置（kind=profile）版本历史。
 *
 * 与资源版本不同，这里只保存配置快照（config_json），不保存 YAML 正文；
 * config_json 不含订阅 token、订阅 URL 或管理端路径，下载时再按当前成员
 * 实时生成。这样成员被删除后旧版本仍可查看/恢复，也不会把密钥写进历史表。
 */

export const AGGREGATE_VERSION_SOURCES = ['manual', 'restore'];
export const AGGREGATE_VERSION_SOURCE_LABELS = {
  manual: '保存',
  restore: '恢复',
};
export const AGGREGATE_VERSION_NOTE =
  '版本只保存整包配置快照，不含访问密钥；恢复后会按当前成员重新生成。';

const CLEANUP_BATCH_SIZE = 500;

function parsePositiveInt(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function parseJson(text, fallback) {
  try {
    const parsed = JSON.parse(text ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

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

function latestVersionRow(aggregateId) {
  return db
    .prepare(
      `SELECT * FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC
        LIMIT 1`
    )
    .get(Number(aggregateId)) || null;
}

function rowToVersionMeta(row, { currentHash = '', currentVersionNo = null } = {}) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: AGGREGATE_VERSION_SOURCE_LABELS[row.source] || row.source || '保存',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash || '',
    summary: parseJson(row.summary, {}),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    isCurrent:
      currentVersionNo !== null
        ? Number(row.version_no) === Number(currentVersionNo)
        : Boolean(currentHash && row.content_hash === currentHash),
  };
}

function currentVersionRow(aggregate) {
  const config = normalizeProfileConfig(aggregate.config, { strict: false }).config;
  const hash = profileVersionHash(config);
  return (
    db
      .prepare(
        `SELECT * FROM aggregate_versions
          WHERE aggregate_id = ? AND content_hash = ?
          ORDER BY version_no DESC
          LIMIT 1`
      )
      .get(aggregate.id, hash) || null
  );
}

/* ------------------------------------------------------------------ */
/* 写入                                                                */
/* ------------------------------------------------------------------ */

/**
 * 每次保存都生成一个新版本（不做“内容相同就跳过”），符合“保存 3 次生成
 * 3 个版本”的验收口径。版本正文是脱敏配置快照。
 */
export function recordAggregateVersion(aggregate, {
  source = 'manual',
  actor = 'admin',
  previousConfig = null,
  restoredFromVersionNo = null,
  now = new Date().toISOString(),
} = {}) {
  if (!aggregate || aggregate.kind !== 'profile') {
    return { created: false, skipped: 'unsupported' };
  }
  const config = normalizeProfileConfig(aggregate.config, { strict: false }).config;
  const text = profileVersionText(config);
  const hash = profileVersionHash(config);
  const latest = latestVersionRow(aggregate.id);
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const previous = previousConfig
    ? normalizeProfileConfig(previousConfig, { strict: false }).config
    : latest
      ? parseJson(latest.config_json, null)
      : null;
  const summary = summarizeProfileVersion(previous, config);
  const result = db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes,
         content_hash, summary, config_json, restored_from_version_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      aggregate.id,
      versionNo,
      now,
      actor || '',
      AGGREGATE_VERSION_SOURCES.includes(source) ? source : 'manual',
      Buffer.byteLength(text, 'utf8'),
      hash,
      JSON.stringify(summary),
      JSON.stringify(config),
      source === 'restore' && restoredFromVersionNo ? Number(restoredFromVersionNo) : null
    );
  const row = db
    .prepare('SELECT * FROM aggregate_versions WHERE id = ?')
    .get(result.lastInsertRowid);
  return { created: true, version: rowToVersionMeta(row, { currentHash: hash }) };
}

/** 保存主流程使用：版本写入/清理失败只返回 warning，不影响聚合保存。 */
export function recordAggregateVersionSafe(aggregate, { logger = aggregateVersionLogger, ...options } = {}) {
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

/* ------------------------------------------------------------------ */
/* 查询                                                                */
/* ------------------------------------------------------------------ */

export function listAggregateVersions(aggregateId, { page, pageSize } = {}) {
  const aggregate = requireProfileAggregate(aggregateId);
  const pageValue = parsePositiveInt(page, 1);
  const sizeValue = parsePositiveInt(pageSize, 20);
  if (pageValue === null || sizeValue === null || sizeValue > 200) {
    throw new HttpError(400, '请求参数无效');
  }
  const total =
    Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM aggregate_versions WHERE aggregate_id = ?')
        .get(aggregate.id).count
    ) || 0;
  const rows = db
    .prepare(
      `SELECT * FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC
        LIMIT ? OFFSET ?`
    )
    .all(aggregate.id, sizeValue, (pageValue - 1) * sizeValue);
  const current = currentVersionRow(aggregate);
  const currentVersionNo = current ? Number(current.version_no) : null;
  const currentHash = current?.content_hash || '';
  return {
    items: rows.map((row) =>
      rowToVersionMeta(row, { currentHash, currentVersionNo })
    ),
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
  const row = db
    .prepare('SELECT * FROM aggregate_versions WHERE id = ? AND aggregate_id = ?')
    .get(id, aggregate.id);
  if (!row) throw new HttpError(404, '版本不存在或已清理');
  return row;
}

function versionMetaForDiff(row) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: AGGREGATE_VERSION_SOURCE_LABELS[row.source] || row.source || '保存',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash || '',
  };
}

export function diffAggregateVersions(aggregateId, fromId, toId) {
  const aggregate = requireProfileAggregate(aggregateId);
  const rows = db
    .prepare(
      `SELECT * FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC`
    )
    .all(aggregate.id);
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

/* ------------------------------------------------------------------ */
/* 恢复                                                                */
/* ------------------------------------------------------------------ */

export function restoreAggregateVersion(aggregateId, versionId, {
  actor = 'admin',
  revision = null,
  force = false,
} = {}) {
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

/* ------------------------------------------------------------------ */
/* 保留策略                                                            */
/* ------------------------------------------------------------------ */

/** 按数量或天数先到者删除，但始终保留最新 1 个；返回删除条数。 */
export function cleanupAggregateVersions(aggregateId, retention = readVersionRetention()) {
  const id = parsePositiveInt(aggregateId);
  if (id === null) return 0;
  const count = Math.max(1, Number(retention?.count) || 50);
  const days = Math.max(1, Number(retention?.days) || 180);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, version_no, created_at FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC`
    )
    .all(id);
  const removeIds = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) removeIds.push(Number(row.id));
  });
  let removed = 0;
  for (let offset = 0; offset < removeIds.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = removeIds.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (!batch.length) continue;
    const placeholders = batch.map(() => '?').join(',');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db
        .prepare(`DELETE FROM aggregate_versions WHERE id IN (${placeholders})`)
        .run(...batch);
      db.exec('COMMIT');
      removed += Number(result.changes) || 0;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 事务已结束 */
      }
      throw err;
    }
  }
  return removed;
}

export function cleanupAllAggregateVersions(retention = readVersionRetention(), { logger = aggregateVersionLogger } = {}) {
  let removed = 0;
  let failed = 0;
  const rows = db
    .prepare('SELECT DISTINCT aggregate_id FROM aggregate_versions')
    .all();
  for (const row of rows) {
    try {
      removed += cleanupAggregateVersions(row.aggregate_id, retention);
    } catch (err) {
      failed += 1;
      moduleLogger(LOG_MODULE, logger).warn('聚合版本清理失败', {
        aggregateId: Number(row.aggregate_id) || 0,
        error: errName(err),
      });
    }
  }
  return { removed, failed };
}

let retentionTimer = null;

export function startAggregateVersionRetention({ now = false, logger = aggregateVersionLogger } = {}) {
  if (retentionTimer) return;
  const run = () => {
    try {
      cleanupAllAggregateVersions(undefined, { logger });
    } catch (err) {
      moduleLogger(LOG_MODULE, logger).warn('聚合版本全库清理失败', { error: errName(err) });
    }
  };
  if (now) run();
  else {
    const initial = setTimeout(run, 0);
    initial.unref?.();
  }
  retentionTimer = setInterval(run, 24 * 60 * 60 * 1000);
  retentionTimer.unref?.();
}

export function stopAggregateVersionRetention() {
  if (!retentionTimer) return;
  clearInterval(retentionTimer);
  retentionTimer = null;
}
