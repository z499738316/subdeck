/* B3b aggregates profile 版本历史（config_json 快照，不含 token/URL）。 */
import { HttpError } from '../../../infra/errors.js';

export const AGGREGATE_VERSION_NOTE =
  '版本只保存整包配置快照，不含访问密钥；恢复后会按当前成员重新生成。';
const CLEANUP_BATCH_SIZE = 500;

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function versionMeta(row, { currentHash = '', currentVersionNo = null } = {}) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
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

function versionMetaForDiff(row) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash || '',
  };
}

function normalizedConfig(ctx, aggregate) {
  return ctx.content.normalizeProfileConfig(aggregate?.config || {}, { strict: false }).config;
}

function currentVersion(ctx, aggregate) {
  const hash = ctx.content.profileVersionHash(normalizedConfig(ctx, aggregate));
  return { row: ctx.repository.findAggregateVersionByHash(aggregate.id, hash), hash };
}

function cleanup(ctx, aggregateId) {
  const retention = ctx.readRetention();
  const count = Math.max(1, Number(retention?.count) || 50);
  const days = Math.max(1, Number(retention?.days) || 180);
  const cutoff = new Date(ctx.clock() - days * 86400_000).toISOString();
  const rows = ctx.repository.listAggregateVersionRowsForCleanup(aggregateId);
  const removeIds = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) removeIds.push(Number(row.id));
  });
  let removed = 0;
  for (let offset = 0; offset < removeIds.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = removeIds.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (batch.length)
      removed += Number(ctx.repository.deleteAggregateVersionRows(batch).changes) || 0;
  }
  return removed;
}

function record(ctx, aggregate, options = {}) {
  const source = options.source || 'manual';
  const config = normalizedConfig(ctx, aggregate);
  const text = ctx.content.profileVersionText(config);
  const hash = ctx.content.profileVersionHash(config);
  const latest = ctx.repository.findLatestAggregateVersion(aggregate.id);
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const previous = options.previousConfig
    ? ctx.content.normalizeProfileConfig(options.previousConfig, { strict: false }).config
    : latest
      ? parseJson(latest.config_json, null)
      : null;
  const row = ctx.repository.insertAggregateVersion({
    aggregateId: aggregate.id,
    versionNo,
    createdAt: new Date(ctx.clock()).toISOString(),
    actor: options.actor || 'admin',
    source: source === 'restore' ? 'restore' : 'manual',
    contentBytes: Buffer.byteLength(text, 'utf8'),
    contentHash: hash,
    summary: ctx.content.summarizeProfileVersion(previous, config),
    configJson: config,
    restoredFromVersionNo:
      source === 'restore' && options.restoredFromVersionNo
        ? Number(options.restoredFromVersionNo)
        : null,
  });
  return { created: true, version: versionMeta(row, { currentHash: hash }) };
}

function recordSafe(ctx, aggregate, options = {}) {
  try {
    const result = record(ctx, aggregate, options);
    try {
      cleanup(ctx, aggregate.id);
    } catch {
      /* 清理失败不影响保存 */
    }
    return result;
  } catch {
    return { created: false, skipped: 'failed', warning: '本次保存未生成版本' };
  }
}

function list(ctx, aggregate, { page, pageSize }) {
  const total = ctx.repository.countAggregateVersions(aggregate.id);
  const rows = ctx.repository.listAggregateVersionRows(
    aggregate.id,
    pageSize,
    (page - 1) * pageSize,
  );
  const current = currentVersion(ctx, aggregate);
  const currentVersionNo = current.row ? Number(current.row.version_no) : null;
  return {
    rows,
    total,
    currentVersionId: current.row ? Number(current.row.id) : null,
    currentVersionNo,
    items: rows.map((row) => versionMeta(row, { currentHash: current.hash, currentVersionNo })),
  };
}

function findRow(rows, id) {
  return rows.find((row) => Number(row.id) === Number(id)) || null;
}

function diff(ctx, aggregate, fromId, toId) {
  const rows = ctx.repository.listAggregateVersionRowsForDiff(aggregate.id);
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
  const toRow = toId === undefined || toId === null ? rows[0] : findRow(rows, toId);
  if (!toRow) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const fromRow =
    fromId === undefined || fromId === null
      ? rows.find((row) => Number(row.id) !== Number(toRow.id)) || null
      : findRow(rows, fromId);
  if (fromId !== undefined && fromId !== null && !fromRow) {
    throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  }
  if (fromRow && Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw new HttpError(422, '请选择两个不同版本，且旧版本在前', { code: 'invalid_range' });
  }
  const fromConfig = fromRow ? parseJson(fromRow.config_json, {}) : {};
  const toConfig = parseJson(toRow.config_json, {});
  const fromText = fromRow ? ctx.content.profileVersionText(fromConfig) : '';
  const toText = ctx.content.profileVersionText(toConfig);
  return {
    identical: fromText === toText,
    from: fromRow ? versionMetaForDiff(fromRow) : null,
    to: versionMetaForDiff(toRow),
    fromText,
    toText,
    summary: ctx.content.summarizeProfileVersion(fromConfig, toConfig),
    redaction: true,
    note: AGGREGATE_VERSION_NOTE,
  };
}

function restore(ctx, aggregate, versionId, expectedRevision) {
  const row = ctx.repository.findAggregateVersionRow(versionId, aggregate.id);
  if (!row) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const config = parseJson(row.config_json, null);
  if (!config || typeof config !== 'object') {
    throw new HttpError(422, '版本配置损坏，无法恢复', { code: 'payload_invalid' });
  }
  const currentHash = ctx.content.profileVersionHash(normalizedConfig(ctx, aggregate));
  const targetHash = ctx.content.profileVersionHash(config);
  if (currentHash === targetHash) {
    throw new HttpError(409, '该版本与当前内容一致，无需恢复', { code: 'no_change' });
  }
  const result = ctx.repository.updateConfigCas(
    aggregate.id,
    expectedRevision,
    config,
    new Date(ctx.clock()).toISOString(),
  );
  if (Number(result.changes || 0) !== 1) {
    return {
      conflict: true,
      currentRevision: Number(ctx.repository.findRowById(aggregate.id)?.revision || 0),
    };
  }
  return {
    updated: ctx.repository.findRowById(aggregate.id),
    row,
    versionNo: Number(row.version_no),
  };
}

export function createProfileVersionStore({
  repository,
  content,
  clock = Date.now,
  readRetention,
}) {
  const ctx = { repository, content, clock, readRetention };
  return {
    AGGREGATE_VERSION_NOTE,
    normalizedConfig: (...args) => normalizedConfig(ctx, ...args),
    currentVersion: (...args) => currentVersion(ctx, ...args),
    record: (...args) => record(ctx, ...args),
    recordSafe: (...args) => recordSafe(ctx, ...args),
    list: (...args) => list(ctx, ...args),
    diff: (...args) => diff(ctx, ...args),
    restore: (...args) => restore(ctx, ...args),
    cleanup: (...args) => cleanup(ctx, ...args),
  };
}
