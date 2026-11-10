import crypto from 'node:crypto';

/*
 * Token 迁移：只补 aggregates.kind=ai|profile 的空 access_token。
 *
 * 不覆盖、不轮换任何既有值；substore/rules/tvbox/book_source 与 resources
 * 的空 Token 属于可选字段，补写会改变匿名访问语义，因此完全不动。
 */

const FORCED_TOKEN_KINDS = ['ai', 'profile'];
const TOKEN_BYTES = 24;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

export function generateAccessToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}

export function maskToken(value) {
  const token = String(value || '');
  if (!token) return '';
  if (token.length <= 8) return '****';
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

function missing(value) {
  return !String(value ?? '').trim();
}

/** generate=false 时只统计待补数量，不生成明文；apply 事务内才生成。 */
export function planTokens(db, { generate = false } = {}) {
  const rows = db
    .prepare('SELECT id, kind, access_token FROM aggregates ORDER BY id')
    .all()
    .filter((row) => FORCED_TOKEN_KINDS.includes(row.kind));
  const entries = [];
  let created = 0;
  let skipped = 0;
  for (const row of rows) {
    if (missing(row.access_token)) {
      created += 1;
      const token = generate ? generateAccessToken() : '';
      entries.push({
        table: 'aggregates',
        id: Number(row.id),
        field: 'access_token',
        kind: row.kind,
        action: 'created',
        token,
        mask: token ? maskToken(token) : '',
        length: token.length,
      });
    } else {
      skipped += 1;
      entries.push({
        table: 'aggregates',
        id: Number(row.id),
        field: 'access_token',
        kind: row.kind,
        action: 'skipped_existing',
        has_token: true,
      });
    }
  }
  return { entries, created, skipped };
}

/** 只更新仍为空的强制 Token 行；任何未命中都中止事务。 */
export function applyTokenUpdates(db, entries, onAfterFirstUpdate) {
  let updated = 0;
  for (const entry of entries) {
    if (entry.action !== 'created') continue;
    const result = db
      .prepare(
        `UPDATE aggregates SET access_token = ?
         WHERE id = ? AND kind IN ('ai', 'profile')
           AND (access_token IS NULL OR TRIM(access_token) = '')`,
      )
      .run(entry.token, entry.id);
    if (Number(result.changes) !== 1) {
      throw new Error(`Token 更新未命中：aggregates id=${entry.id}`);
    }
    updated += 1;
    if (updated === 1 && typeof onAfterFirstUpdate === 'function') onAfterFirstUpdate();
  }
  return updated;
}

/** 提交前校验：新生成 Token 必须是 32 字符 base64url。 */
export function validateCreatedTokens(db, entries) {
  for (const entry of entries) {
    if (entry.action !== 'created') continue;
    const row = db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(entry.id);
    const token = String(row?.access_token || '');
    if (!TOKEN_PATTERN.test(token)) {
      throw new Error(`Token 未正确写入：aggregates id=${entry.id}`);
    }
  }
}

export function buildTokenInventory({ mode, database, entries, generatedAt }) {
  const created = entries.filter((entry) => entry.action === 'created');
  const skipped = entries.filter((entry) => entry.action === 'skipped_existing');
  return {
    schema: 'subdeck.access-token-migration',
    version: 1,
    generated_at: generatedAt,
    mode,
    database,
    summary: { created: created.length, skipped_existing: skipped.length },
    entries: entries.map((entry) => {
      if (entry.action === 'skipped_existing') {
        return {
          table: entry.table,
          id: entry.id,
          field: entry.field,
          kind: entry.kind,
          action: 'skipped_existing',
          has_token: true,
        };
      }
      return {
        table: entry.table,
        id: entry.id,
        field: entry.field,
        kind: entry.kind,
        action: 'created',
        token: entry.token,
        mask: entry.mask,
        length: entry.length,
      };
    }),
  };
}
