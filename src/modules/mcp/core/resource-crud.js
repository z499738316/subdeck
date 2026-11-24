/**
 * MCP 资源 CRUD（S6-3 自 src/mcp.js 原样移出，owner=src/mcp.js）。
 *
 * normalizeMcpServerInput 只由根门面注入（唯一共享项）；删除在
 * BEGIN IMMEDIATE → 撤销 Token → 清理偏好/缓存/行 → COMMIT 内完成，
 * 失败 ROLLBACK 后重抛，事件状态清理只在提交后执行。
 */
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { encryptSecret } from '../../../infra/crypto.js';
import { revokeEndpointTokens } from '../../../mcp-tokens.js';
import { clearObjectEventState } from '../events.js';
import { assertMcpSlug, generateMcpSlug, nextMcpServerId } from '../mcp-slugs.js';
import { deleteToolCache } from './cache.js';
import { decodeMcpConfig } from './config.js';
import { getMcpResourceRow, resourceSlugExists } from './rows.js';
import { getMcpResource, serializeMcpResource } from './serialize.js';
import { failInput, nowIso } from './shared.js';

let normalizeMcpServerInput;

export function createResourceCrud(deps) {
  normalizeMcpServerInput = deps.normalizeMcpServerInput;
  return { createMcpServer, updateMcpServer, deleteMcpServer };
}

function existingResource(id) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return { row, config: decodeMcpConfig(row.config_cipher) };
}

export function createMcpServer(input) {
  const result = normalizeMcpServerInput(input);
  failInput(result);
  const value = result.value;
  let slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (resourceSlugExists(slug)) {
      throw new HttpError(409, '该 slug 已被其他 MCP 使用', {
        code: 'slug_conflict',
        field: 'slug',
      });
    }
  } else {
    slug = generateMcpSlug({
      name: value.name,
      prefix: 'mcp',
      id: nextMcpServerId(),
      exists: (candidate) => resourceSlugExists(candidate),
    });
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_servers
        (name, slug, transport, config_cipher, host, enabled, direct_enabled,
         builtin, locked, last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'unknown', NULL, '', ?, ?)`,
    )
    .run(
      value.name,
      slug,
      value.transport,
      encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      value.directEnabled ? 1 : 0,
      now,
      now,
    );
  return getMcpResource(Number(info.lastInsertRowid));
}

export function updateMcpServer(id, input) {
  const existing = existingResource(id);
  const result = normalizeMcpServerInput(input, existing);
  failInput(result);
  const value = result.value;
  let slug = existing.row.slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (resourceSlugExists(slug, Number(id))) {
      throw new HttpError(409, '该 slug 已被其他 MCP 使用', {
        code: 'slug_conflict',
        field: 'slug',
      });
    }
  }
  const configChanged =
    value.transport !== existing.row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  db.prepare(
    `UPDATE mcp_servers
        SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?,
            enabled = ?, direct_enabled = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    value.name,
    slug,
    value.transport,
    encryptSecret(JSON.stringify(value.config)),
    value.host,
    value.enabled ? 1 : 0,
    value.directEnabled ? 1 : 0,
    nowIso(),
    Number(id),
  );
  if (configChanged) {
    db.prepare(
      `UPDATE mcp_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = '',
              last_error_code = ''
        WHERE id = ?`,
    ).run(Number(id));
    deleteToolCache('resource', Number(id));
    db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(id));
  }
  if (configChanged || !value.enabled) clearObjectEventState(`resource:${Number(id)}`);
  return getMcpResource(id);
}

export function deleteMcpServer(id) {
  const existing = existingResource(id);
  let tokenIds;
  db.exec('BEGIN IMMEDIATE');
  try {
    tokenIds = revokeEndpointTokens('resource', Number(id));
    db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(id));
    deleteToolCache('resource', Number(id));
    db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(Number(id));
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  clearObjectEventState(`resource:${Number(id)}`);
  return { resource: serializeMcpResource(existing.row), tokenIds };
}
