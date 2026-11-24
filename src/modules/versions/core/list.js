import { db } from '../../../db.js';
import { readVersionRetention } from '../../../settings.js';
import {
  parsePositiveInt,
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSIONED_KINDS,
  versionError,
} from '../shared.js';
import { buildVersionPayload, normalizePayloadKind, versionPayloadHash } from '../payload/index.js';
import { rowToVersionMeta } from '../record/index.js';
import { requireResource } from './resource.js';

/*
 * 资源配置版本列表（S6-6b-2 自 src/versions.js 移出）。
 * 2 处 SQL（当前版本查询 + 计数/分页列表）文本/占位符/返回列与 base 逐字一致。
 */

function currentVersionForResource(resource) {
  if (!resource || !VERSIONED_KINDS.has(normalizePayloadKind(resource))) return null;
  const hash = versionPayloadHash(buildVersionPayload(resource));
  return (
    db
      .prepare(
        `SELECT id, version_no FROM resource_versions
          WHERE resource_id = ? AND content_hash = ? AND payload_version = ?
          ORDER BY version_no DESC
          LIMIT 1`,
      )
      .get(resource.id, hash, VERSION_PAYLOAD_VERSION) || null
  );
}

export function listResourceVersions(resourceId, { page, pageSize } = {}) {
  const resource = requireResource(resourceId);
  const pageValue = parsePositiveInt(page, 1);
  const sizeValue = parsePositiveInt(pageSize, 20);
  if (pageValue === null || sizeValue === null || sizeValue > 200) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const total =
    Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM resource_versions WHERE resource_id = ?')
        .get(resource.id).count,
    ) || 0;
  const rows = db
    .prepare(
      `SELECT * FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC
        LIMIT ? OFFSET ?`,
    )
    .all(resource.id, sizeValue, (pageValue - 1) * sizeValue);
  const current = currentVersionForResource(resource);
  const currentVersionNo = current ? Number(current.version_no) : null;
  const items = rows.map((row) => {
    const meta = rowToVersionMeta({
      ...row,
      is_current: currentVersionNo !== null && Number(row.version_no) === currentVersionNo,
    });
    return meta;
  });
  const retention = readVersionRetention();

  return {
    items,
    page: pageValue,
    pageSize: sizeValue,
    total,
    hasMore: pageValue * sizeValue < total,
    currentVersionId: current ? Number(current.id) : null,
    currentVersionNo,
    retention,
    note: VERSION_NOTE,
  };
}
