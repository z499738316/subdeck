/*
 * family 服务 CRUD/序列化与检查历史（S6-6b-3 自 src/family.js 移出）。
 *
 * SQL 文本/占位符顺序/返回形状与 base 逐字一致（9 处 .prepare）；服务 URL 仍
 * encryptSecret 存储、列表/状态页只输出 host、getFamilyServiceWithUrl 仅管理端解密。
 */
import { db } from '../../../db.js';
import { decryptSecret, encryptSecret } from '../../../infra/crypto.js';
import { HttpError } from '../../../errors.js';
import {
  FAMILY_HISTORY_DAYS,
  FAMILY_HISTORY_LIMIT,
  FAMILY_INTERVAL_DEFAULT,
  FAMILY_STATUSES,
} from './constants.js';
import { normalizeFamilyServiceInput } from './normalize.js';
import { nowIso, startOfDaysAgo } from './time.js';
import { assertFamilyUrl } from './url-safety.js';

function latestCheckSubquery() {
  return `(
    SELECT id FROM family_service_checks
     WHERE service_id = family_services.id
     ORDER BY checked_at DESC, id DESC LIMIT 1
  )`;
}

function listServiceRows() {
  return db
    .prepare(
      `SELECT family_services.*,
              c.status AS last_status,
              c.elapsed_ms AS last_elapsed_ms,
              c.error_code AS last_error_code,
              c.checked_at AS last_checked_at
         FROM family_services
         LEFT JOIN family_service_checks c
           ON c.id = ${latestCheckSubquery()}
        ORDER BY family_services.group_name COLLATE NOCASE,
                 family_services.name COLLATE NOCASE,
                 family_services.id ASC`,
    )
    .all();
}

export function serializeFamilyService(row) {
  const status = FAMILY_STATUSES.includes(row.last_status) ? row.last_status : 'unknown';
  return {
    id: Number(row.id),
    name: row.name,
    group: row.group_name || '',
    host: row.url_host || '',
    enabled: Boolean(row.enabled),
    allowPrivate: Boolean(row.allow_private),
    intervalSeconds: Number(row.interval_seconds) || FAMILY_INTERVAL_DEFAULT,
    lastStatus: status,
    lastElapsedMs: Number(row.last_elapsed_ms) || 0,
    lastErrorCode: row.last_error_code || '',
    lastCheckedAt: row.last_checked_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listFamilyServices() {
  return listServiceRows().map(serializeFamilyService);
}

export function getFamilyServiceRow(id) {
  return db.prepare('SELECT * FROM family_services WHERE id = ?').get(Number(id)) || null;
}

export function getFamilyService(id) {
  const row = getFamilyServiceRow(id);
  return row ? serializeFamilyService(row) : null;
}

export function decodedUrl(row) {
  try {
    return row?.url_cipher ? decryptSecret(row.url_cipher) : '';
  } catch {
    return '';
  }
}

export function getFamilyServiceWithUrl(id) {
  const row = getFamilyServiceRow(id);
  if (!row) return null;
  return { ...serializeFamilyService(row), url: decodedUrl(row) };
}

export async function createFamilyService(input) {
  const { errors, errorDetails, value } = normalizeFamilyServiceInput(input);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, errorDetails, field: errorDetails[0]?.field });
  }
  await assertFamilyUrl(value.url, { allowPrivate: value.allowPrivate });
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO family_services
        (name, group_name, url_cipher, url_host, allow_private, enabled,
         interval_seconds, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      value.name,
      value.group,
      encryptSecret(value.url),
      value.host,
      value.allowPrivate ? 1 : 0,
      value.enabled ? 1 : 0,
      value.intervalSeconds,
      now,
      now,
    );
  return getFamilyService(Number(info.lastInsertRowid));
}

export async function updateFamilyService(id, input) {
  const row = getFamilyServiceRow(id);
  if (!row) throw new HttpError(404, '家庭服务不存在');
  const existing = {
    ...serializeFamilyService(row),
    url: decodedUrl(row),
  };
  const { errors, errorDetails, value } = normalizeFamilyServiceInput(input, existing);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, errorDetails, field: errorDetails[0]?.field });
  }
  await assertFamilyUrl(value.url, { allowPrivate: value.allowPrivate });
  db.prepare(
    `UPDATE family_services
        SET name = ?, group_name = ?, url_cipher = ?, url_host = ?,
            allow_private = ?, enabled = ?, interval_seconds = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    value.name,
    value.group,
    encryptSecret(value.url),
    value.host,
    value.allowPrivate ? 1 : 0,
    value.enabled ? 1 : 0,
    value.intervalSeconds,
    nowIso(),
    Number(id),
  );
  return getFamilyService(id);
}

export function deleteFamilyService(id) {
  const info = db.prepare('DELETE FROM family_services WHERE id = ?').run(Number(id));
  return Number(info.changes) > 0;
}

function pruneFamilyChecks(serviceId, now = nowIso()) {
  const cutoff = startOfDaysAgo(FAMILY_HISTORY_DAYS);
  db.prepare(
    `DELETE FROM family_service_checks
      WHERE service_id = ?
        AND id NOT IN (
          SELECT id FROM family_service_checks
           WHERE service_id = ?
           ORDER BY checked_at DESC, id DESC
           LIMIT ${FAMILY_HISTORY_LIMIT}
        )`,
  ).run(Number(serviceId), Number(serviceId));
  db.prepare('DELETE FROM family_service_checks WHERE service_id = ? AND checked_at < ?').run(
    Number(serviceId),
    cutoff,
  );
  void now;
}

export function recordFamilyCheck(serviceId, result) {
  const checkedAt = nowIso();
  db.prepare(
    `INSERT INTO family_service_checks
      (service_id, status, http_status, elapsed_ms, error_code, checked_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    Number(serviceId),
    FAMILY_STATUSES.includes(result.status) ? result.status : 'offline',
    Number(result.httpStatus) || 0,
    Math.max(0, Math.round(Number(result.elapsedMs) || 0)),
    String(result.errorCode || ''),
    checkedAt,
  );
  pruneFamilyChecks(serviceId, checkedAt);
  return checkedAt;
}

export function listFamilyChecks(serviceId, { limit = FAMILY_HISTORY_LIMIT } = {}) {
  const row = getFamilyServiceRow(serviceId);
  if (!row) throw new HttpError(404, '家庭服务不存在');
  const safeLimit = Math.max(
    1,
    Math.min(FAMILY_HISTORY_LIMIT, Number(limit) || FAMILY_HISTORY_LIMIT),
  );
  const rows = db
    .prepare(
      `SELECT status, http_status, elapsed_ms, error_code, checked_at
         FROM family_service_checks
        WHERE service_id = ? AND checked_at >= ?
        ORDER BY checked_at DESC, id DESC
        LIMIT ?`,
    )
    .all(Number(serviceId), startOfDaysAgo(FAMILY_HISTORY_DAYS), safeLimit);
  return rows.map((item) => ({
    status: FAMILY_STATUSES.includes(item.status) ? item.status : 'unknown',
    httpStatus: Number(item.http_status) || 0,
    elapsedMs: Number(item.elapsed_ms) || 0,
    errorCode: item.error_code || '',
    checkedAt: item.checked_at,
  }));
}
