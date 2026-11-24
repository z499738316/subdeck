import { moduleLogger } from '../../infra/logger.js';

// 同 versions.js：只记聚合 id/动作/错误类型名，不记 message/配置内容。
export const LOG_MODULE = 'aggregate-versions';
export const aggregateVersionLogger = moduleLogger(LOG_MODULE);

export const AGGREGATE_VERSION_SOURCES = ['manual', 'restore'];
export const AGGREGATE_VERSION_SOURCE_LABELS = {
  manual: '保存',
  restore: '恢复',
};
export const AGGREGATE_VERSION_NOTE =
  '版本只保存整包配置快照，不含访问密钥；恢复后会按当前成员重新生成。';

export const CLEANUP_BATCH_SIZE = 500;

export function errName(err) {
  return typeof err?.name === 'string' ? err.name : 'Error';
}

export function parsePositiveInt(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function parseJson(text, fallback) {
  try {
    const parsed = JSON.parse(text ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function rowToVersionMeta(row, { currentHash = '', currentVersionNo = null } = {}) {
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

export function versionMetaForDiff(row) {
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
