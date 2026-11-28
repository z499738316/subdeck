import { db, dbLogger, LOG_MODULE } from '../connection.js';
import { errText, moduleLogger } from '../../infra/logger.js';
import { isPlainObject } from '../../shared/object.js';
import {
  allocateClusterSlug,
  buildClusterPlan,
  hostOf,
  mergeAiModelRows,
  normalizeAiBaseUrl,
  trimText,
} from './ai-base-url-merge-plan.js';

export { normalizeAiBaseUrl } from './ai-base-url-merge-plan.js';

/*
 * AI 资源按规范化 base URL 一次性合并（2.6.0 方案 2，注册在发布口径转换之后）。
 *
 * - 分组：kind='ai_model' 且 merged_into IS NULL 的资源，按规范化 base URL
 *   （trim、去末尾 `/`、host 小写、等价 `https://host` 与 `https://host/`）分组；
 *   无效 URL 不合并；组内 >1 才合并，单资源不动。
 * - 新集群：名称 `AI 集群 · <host>`，slug = sanitize(host)+`-ai`（冲突加后缀），
 *   base URL 用规范化值，enabled = 组内任一，description 记录合并数。
 * - 模型行：按 `model + effectiveType` 去重；mappings union、端点优先第一条非空、
 *   pricing 优先第一条已配置、enabled = 任一行。不同上游模型同名 mapping 冲突时
 *   保留第一处并记录（不改名；跨类型同样按资源内唯一处理）。
 * - 密钥：组内全部 ai_upstream_keys 按旧资源 id、旧 sort/id 排序，按 key_cipher
 *   去重后插入新资源，sort 从 1 递增，保留 enabled/weight/冷却等列语义；
 *   `resources.ai_key` 镜像第一把密文（不输出）。名称在本集群内唯一、可区分：
 *   原名称优先生成；泛化（空、`默认密钥`、`密钥 N`）或重名改用来源资源名，
 *   同来源多把加 ` · N` 序号，最终截断到服务端上限 60。
 * - 归档：旧资源写 merged_into = 新集群 id，不物理删除；列表/计数在查询层隐藏。
 * - 聚合 targets：所有 kind='ai' 的 config.targets 旧 resourceId → 新 id，
 *   按 (resourceId, model, type) 去重并保留 max priority / max weight；只改
 *   targets，mode/budget/旧键原样保留。
 * - 事务：全部写入同一 BEGIN IMMEDIATE；失败 ROLLBACK、不写 marker、下次启动重试；
 *   一次性 marker `ai_base_url_merge_v1` 已存在则跳过。备份沿用发布口径转换
 *   在同一次启动中生成的备份；本迁移不重复大备份，也不删除任何旧数据。
 */

export const AI_BASE_URL_MERGE_MARKER = 'ai_base_url_merge_v1';

function keysOf(resources) {
  const ids = resources.map((row) => Number(row.id));
  if (!ids.length) return { keys: [], total: 0 };
  // 来源资源名只在内存里参与命名，不写入密钥/日志/产物。
  const sourceNames = new Map(resources.map((row) => [Number(row.id), trimText(row.name)]));
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT resource_id, name, key_cipher, key_prefix, enabled, weight, sort,
              created_at, last_used_at, cooldown_until, failure_count, last_error_code
         FROM ai_upstream_keys
        WHERE resource_id IN (${placeholders})
        ORDER BY resource_id ASC, sort ASC, id ASC`,
    )
    .all(...ids);
  const keys = [];
  const seen = new Set();
  for (const row of rows) {
    const cipher = String(row.key_cipher ?? '');
    if (!cipher || seen.has(cipher)) continue;
    seen.add(cipher);
    keys.push({ ...row, sourceName: sourceNames.get(Number(row.resource_id)) || '' });
  }
  return { keys, total: rows.filter((row) => String(row.key_cipher ?? '')).length };
}

const INSERT_CLUSTER_SQL = `
  INSERT INTO resources
    (slug, name, kind, rule_type, behavior, format, interval, description, content,
     source_url, source_auto_update, source_interval, source_synced_at, source_checked_at,
     source_error, ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_models,
     ai_model_type, ai_capabilities, ai_type_config, ai_limits, ai_auth, ai_key,
     ai_allow_private, ai_thinking_policy, ai_price_input, ai_price_output,
     ai_price_cache_write, ai_price_cache_read, ai_price_request, ai_multiplier,
     ai_pricing_configured, ai_billing_mode, ai_billing_expression, ai_billing_unit,
     ai_billing_unit_size, ai_billing_unit_price, ai_budget, ai_key_strategy,
     access_token, enabled, revision, created_at, updated_at)
  VALUES (?, ?, 'ai_model', '', 'classical', 'text', 86400, ?, '',
          '', 1, 21600, NULL, NULL,
          '', ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          NULL, ?, 1, ?, ?)`;

function insertCluster(plan, now) {
  const pricing = plan.pricing;
  const result = db
    .prepare(INSERT_CLUSTER_SQL)
    .run(
      plan.slug,
      plan.name,
      plan.description,
      plan.protocol,
      JSON.stringify(plan.endpoints),
      plan.baseUrl,
      plan.aiModel,
      JSON.stringify(plan.models),
      plan.modelType,
      JSON.stringify(plan.capabilities),
      plan.typeConfig,
      plan.limits,
      plan.auth,
      plan.keyCipher,
      plan.allowPrivate,
      plan.thinkingPolicy,
      pricing.input,
      pricing.output,
      pricing.cacheWrite,
      pricing.cacheRead,
      pricing.request,
      pricing.multiplier,
      pricing.configured,
      pricing.mode,
      pricing.expression,
      pricing.unit,
      pricing.unitSize,
      0,
      plan.budget,
      'rotate',
      plan.enabled ? 1 : 0,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

/* 名称上限与服务端校验 AI_UPSTREAM_KEY_NAME_MAX 一致；空/`默认密钥`/`密钥 N` 视为泛化。 */
const KEY_NAME_MAX_LENGTH = 60;

function isGenericKeyName(value) {
  const text = trimText(value);
  return !text || text === '默认密钥' || /^密钥\s*\d*$/u.test(text);
}

/** 截断到上限并保留可读前缀；序号后缀占用长度。 */
function fitKeyName(base, sequence) {
  const suffix = sequence > 1 ? ` · ${sequence}` : '';
  const head = base.slice(0, KEY_NAME_MAX_LENGTH - suffix.length).trim();
  return `${head}${suffix}`;
}

/** 集群内唯一：原名称优先，泛化/重名改用来源资源名，同来源多把加序号。 */
function uniqueKeyName(key, used) {
  const original = trimText(key.name);
  if (original && !isGenericKeyName(original)) {
    const bare = fitKeyName(original, 1);
    if (bare && !used.has(bare)) {
      used.add(bare);
      return bare;
    }
  }
  const sourceName = trimText(key.sourceName) || '密钥';
  for (let sequence = 1; sequence <= 999; sequence += 1) {
    const candidate = fitKeyName(sourceName, sequence);
    if (!candidate || used.has(candidate)) continue;
    used.add(candidate);
    return candidate;
  }
  throw new Error('无法生成唯一的密钥名称');
}

function insertClusterKeys(clusterId, keys) {
  if (!keys.length) return;
  const used = new Set();
  const insert = db.prepare(
    `INSERT INTO ai_upstream_keys
       (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at,
        last_used_at, cooldown_until, failure_count, last_error_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  keys.forEach((key, index) => {
    insert.run(
      clusterId,
      uniqueKeyName(key, used),
      key.key_cipher,
      key.key_prefix || '',
      Number(key.enabled) ? 1 : 0,
      Number.isFinite(Number(key.weight)) ? Number(key.weight) : 10,
      index + 1,
      key.created_at,
      key.last_used_at ?? null,
      key.cooldown_until ?? null,
      Number(key.failure_count) || 0,
      key.last_error_code || '',
    );
  });
}

function archiveResources(resources, clusterId) {
  const update = db.prepare('UPDATE resources SET merged_into = ? WHERE id = ?');
  for (const resource of resources) update.run(clusterId, Number(resource.id));
}

/* --------------------------- 聚合 targets 重映射 --------------------------- */

function maxOf(left, right) {
  const a = Number(left);
  const b = Number(right);
  if (!Number.isFinite(a)) return right;
  if (!Number.isFinite(b)) return left;
  return Math.max(a, b);
}

function remapTargets(config, idMap, validation) {
  const targets = config.targets;
  const next = [];
  const seen = new Map();
  let remapped = 0;
  let deduped = 0;
  for (const raw of targets) {
    if (!isPlainObject(raw)) {
      next.push(raw);
      continue;
    }
    const oldId = Number(raw.resourceId);
    const newId = idMap.has(oldId) ? idMap.get(oldId) : oldId;
    const model = trimText(raw.model);
    const type = trimText(raw.type).toLowerCase();
    if (idMap.has(oldId)) {
      const validBefore = validation.oldRowKeys.get(oldId)?.has(`${model}\u0000${type}`);
      const validAfter = validation.clusterRowKeys.get(newId)?.has(`${model}\u0000${type}`);
      if (validBefore && !validAfter) {
        throw new Error(`合并后目标丢失：资源 ${oldId} → 集群 ${newId}`);
      }
    }
    if (newId !== oldId) remapped += 1;
    const key = `${newId}\u0000${model}\u0000${type}`;
    const existing = seen.get(key);
    if (existing !== undefined) {
      const target = next[existing];
      const priority = maxOf(target.priority, raw.priority);
      const weight = maxOf(target.weight, raw.weight);
      if (priority !== target.priority) target.priority = priority;
      if (weight !== target.weight) target.weight = weight;
      deduped += 1;
      continue;
    }
    const target =
      newId === oldId && model === raw.model && type === raw.type
        ? raw
        : { ...raw, resourceId: newId };
    seen.set(key, next.length);
    next.push(target);
  }
  return { targets: next, changed: remapped > 0 || deduped > 0, remapped, deduped };
}

function remapAggregates(idMap, validation, now) {
  const rows = db
    .prepare("SELECT id, config FROM aggregates WHERE kind = 'ai' ORDER BY id ASC")
    .all();
  const update = db.prepare(
    'UPDATE aggregates SET config = ?, revision = revision + 1, updated_at = ? WHERE id = ?',
  );
  const summary = { aggregatesUpdated: 0, targetsRemapped: 0, targetsDeduped: 0 };
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    if (!isPlainObject(config) || !Array.isArray(config.targets)) continue;
    const result = remapTargets(config, idMap, validation);
    summary.targetsRemapped += result.remapped;
    summary.targetsDeduped += result.deduped;
    if (!result.changed) continue;
    config.targets = result.targets;
    update.run(JSON.stringify(config), now, Number(row.id));
    summary.aggregatesUpdated += 1;
  }
  return summary;
}

/* --------------------------- 主流程 --------------------------- */

function writeMarker() {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(AI_BASE_URL_MERGE_MARKER, new Date().toISOString());
}

function groupCandidates() {
  const resources = db
    .prepare(
      "SELECT * FROM resources WHERE kind = 'ai_model' AND merged_into IS NULL ORDER BY id ASC",
    )
    .all();
  const groups = new Map();
  for (const row of resources) {
    const base = normalizeAiBaseUrl(row.ai_base_url);
    // 无效 base URL 不参与合并；单资源组也会在下一步过滤掉。
    if (!base) continue;
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(row);
  }
  return [...groups.entries()]
    .filter(([, rows]) => rows.length > 1)
    .map(([base, rows]) => ({ base, rows }));
}

function applyMerge(now) {
  const groups = groupCandidates();
  const summary = {
    skipped: false,
    groups: groups.length,
    mergedResources: groups.reduce((sum, group) => sum + group.rows.length, 0),
    clusters: 0,
    models: 0,
    keys: 0,
    keysBefore: 0,
    conflicts: 0,
    unresolvedConflicts: 0,
    aggregatesUpdated: 0,
    targetsRemapped: 0,
    targetsDeduped: 0,
  };
  if (!groups.length) {
    writeMarker();
    return summary;
  }

  const planned = new Set();
  const idMap = new Map();
  const clusterRowKeys = new Map();
  const oldRowKeys = new Map();

  for (const group of groups) {
    for (const row of group.rows) {
      const { rowKeys } = mergeAiModelRows([row]);
      oldRowKeys.set(Number(row.id), rowKeys);
    }
    const keyInfo = keysOf(group.rows);
    summary.keysBefore += keyInfo.total;
    const slug = allocateClusterSlug(hostOf(group.base), planned);
    planned.add(slug);
    const plan = buildClusterPlan(group.rows, keyInfo.keys, slug, group.base);
    const clusterId = insertCluster(plan, now);
    insertClusterKeys(clusterId, plan.keys);
    archiveResources(group.rows, clusterId);
    for (const row of group.rows) idMap.set(Number(row.id), clusterId);
    clusterRowKeys.set(clusterId, plan.rowKeys);
    summary.clusters += 1;
    summary.models += plan.models.length;
    summary.keys += plan.keys.length;
    summary.conflicts += plan.conflicts.length;
    summary.unresolvedConflicts += plan.conflicts.filter((item) => item.unresolved).length;
  }

  const validation = { oldRowKeys, clusterRowKeys };
  Object.assign(summary, remapAggregates(idMap, validation, now));
  writeMarker();
  return summary;
}

export function runAiBaseUrlMergeMigration({ logger = dbLogger } = {}) {
  try {
    const existing = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(AI_BASE_URL_MERGE_MARKER);
    if (existing) return { skipped: true };
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('AI 资源 base URL 合并检查跳过', {
      error: errText(error),
    });
    return { skipped: true, failed: true };
  }

  let summary;
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      summary = applyMerge(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 事务已回滚 */
      }
      throw error;
    }
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).error('AI 资源 base URL 合并失败，已回滚且未写标记', {
      error: errText(error),
    });
    return { skipped: true, failed: true };
  }

  if (summary.groups) {
    // 只记录计数：不输出 host/slug/密钥/密文。
    moduleLogger(LOG_MODULE, logger).info('AI 资源 base URL 合并完成', summary);
  }
  return summary;
}
