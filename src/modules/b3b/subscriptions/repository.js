/*
 * B3b 订阅本地状态 repository：subscription_states / subscription_access_tokens 与
 * 隐藏链接（hidden 聚合）。只使用 3.0 baseline 列；token 用注入 crypto 加解密，
 * 读取接口只暴露 hasAccessToken。所有 SQL 参数化。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger, errText } from '../../../infra/logger.js';
import { allocateSlug } from '../../../shared/slug.js';
import { subscriptionIdForName } from '../subscription-id.js';

function nowIso(clock) {
  return new Date(Number(clock())).toISOString();
}

function parseConfig(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function linkFromRow(row, token) {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    publicPath: `/sub/${row.slug}`,
    hasAccessToken: Boolean(token),
    enabled: Boolean(row.enabled),
    hidden: true,
  };
}

function subscriptionNamesOf(row) {
  const config = parseConfig(row.config);
  if (!Array.isArray(config.subscriptions)) return [];
  // 2.x 兼容：成员既可能是字符串，也可能是 {name,interval} 对象。
  return config.subscriptions
    .map((item) =>
      String(item && typeof item === 'object' ? (item.name ?? '') : (item ?? '')).trim(),
    )
    .filter(Boolean);
}

function listStates({ db }) {
  const map = new Map();
  for (const row of db.prepare('SELECT name, enabled FROM subscription_states').all()) {
    map.set(String(row.name), Boolean(row.enabled));
  }
  return map;
}

function setState({ db, clock }, name, enabled) {
  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(String(name), enabled ? 1 : 0, nowIso(clock));
  return { name: String(name), enabled: Boolean(enabled) };
}

function deleteState({ db }, name) {
  db.prepare('DELETE FROM subscription_states WHERE name = ?').run(String(name));
}

function getToken({ db, crypto }, name) {
  const row = db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get(String(name));
  if (!row?.secret_encrypted) return '';
  const plain = crypto.decryptSecret(row.secret_encrypted);
  return typeof plain === 'string' ? plain : '';
}

function setToken({ db, crypto, clock }, name, token) {
  if (!token) {
    db.prepare('DELETE FROM subscription_access_tokens WHERE name = ?').run(String(name));
    return;
  }
  db.prepare(
    `INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET secret_encrypted = excluded.secret_encrypted,
       updated_at = excluded.updated_at`,
  ).run(String(name), crypto.encryptSecret(token), nowIso(clock));
}

function hiddenLinks({ db }) {
  const map = new Map();
  const rows = db
    .prepare(
      `SELECT id, name, slug, config, access_token, enabled
         FROM aggregates WHERE kind = 'substore' AND hidden = 1`,
    )
    .all();
  for (const row of rows) {
    const names = subscriptionNamesOf(row);
    if (names.length !== 1) continue;
    map.set(names[0], linkFromRow(row, row.access_token || ''));
  }
  return map;
}

function slugExists({ db }, slug) {
  const row = db
    .prepare(
      `SELECT 1 AS found FROM resources WHERE slug = ?
       UNION ALL SELECT 1 AS found FROM aggregates WHERE slug = ?
       LIMIT 1`,
    )
    .get(slug, slug);
  return Boolean(row);
}

function allocateHiddenSlug(ctx) {
  try {
    return allocateSlug({ prefix: 'sub', exists: (slug) => slugExists(ctx, slug) });
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'slug_collision_exhausted',
      });
    }
    throw err;
  }
}

function createHiddenLink(ctx, name, token) {
  const { db, clock } = ctx;
  const slug = allocateHiddenSlug(ctx);
  const now = nowIso(clock);
  const displayName = `${String(name).slice(0, 70)} · 订阅链接`;
  const result = db
    .prepare(
      `INSERT INTO aggregates
         (slug, name, kind, collection, rule_ids, rule_policies, options, config,
          access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, 1, 1, 1, ?, ?)`,
    )
    .run(
      slug,
      displayName,
      JSON.stringify({ subscriptions: [String(name)] }),
      token || null,
      now,
      now,
    );
  return linkFromRow({ id: result.lastInsertRowid, slug, name: displayName, enabled: 1 }, token);
}

function deleteHiddenLink({ db }, id) {
  db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id));
}

function syncHiddenToken({ db, clock }, name, token) {
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const update = db.prepare('UPDATE aggregates SET access_token = ?, updated_at = ? WHERE id = ?');
  for (const row of rows) {
    const names = subscriptionNamesOf(row);
    if (names.length !== 1 || names[0] !== String(name)) continue;
    update.run(token || null, nowIso(clock), Number(row.id));
  }
}

/** 删除该订阅的隐藏链接，返回被删除的聚合 id（用于清引擎集合）。 */
function deleteHiddenLinks({ db }, name) {
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const ids = rows
    .filter((row) => {
      const names = subscriptionNamesOf(row);
      return names.length === 1 && names[0] === String(name);
    })
    .map((row) => Number(row.id));
  const remove = db.prepare('DELETE FROM aggregates WHERE id = ?');
  for (const id of ids) remove.run(id);
  return ids;
}

/** 引用该订阅的非隐藏聚合 id（删除订阅时通知统计域使成员序列失效）。 */
function listReferencedAggregateIds({ db }, name) {
  return db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 0`)
    .all()
    .filter((row) => subscriptionNamesOf(row).includes(String(name)))
    .map((row) => Number(row.id));
}

/** 清空仍引用该订阅名的普通聚合内容快照；返回受影响聚合数。 */
function clearReferencedContentCaches({ db }, name) {
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 0`)
    .all();
  const ids = rows
    .filter((row) => subscriptionNamesOf(row).includes(String(name)))
    .map((row) => Number(row.id));
  if (!ids.length) return 0;
  // 逐个清空：单个失败只减少计数，不让整个删除请求 500（旧 best-effort 语义）。
  let cleared = 0;
  for (const aggregateId of ids) {
    try {
      db.prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?').run(
        Number(aggregateId),
      );
      cleared += 1;
    } catch (err) {
      // 单聚合失败不回滚订阅删除；只记录聚合 id 与错误摘要，不写快照/签名。
      moduleLogger('subscriptions').warn('清空引用聚合内容快照失败', {
        aggregateId: Number(aggregateId),
        error: errText(err),
      });
    }
  }
  return cleared;
}

function deleteCheckData({ db }, name) {
  db.prepare('DELETE FROM subscription_checks WHERE subscription_name = ?').run(String(name));
}

/** 引擎不可达时按本地引用反查名称：状态/令牌/聚合成员中出现且 ID 匹配即可。 */
function findNameById({ db }, id) {
  const names = new Set();
  for (const row of db.prepare('SELECT name FROM subscription_states').all()) {
    if (row?.name) names.add(String(row.name));
  }
  for (const row of db.prepare('SELECT name FROM subscription_access_tokens').all()) {
    if (row?.name) names.add(String(row.name));
  }
  for (const row of db.prepare('SELECT config FROM aggregates').all()) {
    for (const name of subscriptionNamesOf(row)) names.add(name);
  }
  for (const name of names) {
    if (subscriptionIdForName(name) === String(id)) return name;
  }
  return null;
}

export function createSubscriptionRepository({ db, crypto, clock = Date.now }) {
  const ctx = { db, crypto, clock };
  return {
    listStates: () => listStates(ctx),
    isEnabled: (name) => listStates(ctx).get(String(name)) !== false,
    setState: (name, enabled) => setState(ctx, name, enabled),
    deleteState: (name) => deleteState(ctx, name),
    getToken: (name) => getToken(ctx, name),
    hasToken: (name) => Boolean(getToken(ctx, name)),
    setToken: (name, token) => setToken(ctx, name, token),
    hiddenLinks: () => hiddenLinks(ctx),
    findHiddenLink: (name) => hiddenLinks(ctx).get(String(name)) || null,
    createHiddenLink: (name, token) => createHiddenLink(ctx, name, token),
    deleteHiddenLink: (id) => deleteHiddenLink(ctx, id),
    syncHiddenToken: (name, token) => syncHiddenToken(ctx, name, token),
    deleteHiddenLinks: (name) => deleteHiddenLinks(ctx, name),
    listReferencedAggregateIds: (name) => listReferencedAggregateIds(ctx, name),
    clearReferencedContentCaches: (name) => clearReferencedContentCaches(ctx, name),
    deleteCheckData: (name) => deleteCheckData(ctx, name),
    findNameById: (id) => findNameById(ctx, id),
  };
}
