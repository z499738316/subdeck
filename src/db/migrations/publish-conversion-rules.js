import { db } from '../connection.js';
import { aiModelRows } from '../../shared/ai/models.js';
import {
  deriveTargetsFromLegacyConfig,
  isAiAggregateMode,
  legacyAiConfigKeys,
} from '../../shared/ai/aggregate-targets.js';

/*
 * 发布口径转换的纯规划部分：AI 模型兜底、覆盖判定、单资源聚合规格与名称。
 * 迁移主流程（备份/事务/计数/标记）在 publish-conversion.js；
 * 本文件与主流程同属 db/migrations 内部，只读写数据库与已解析行。
 */

const TVBOX_SPEC_VERSION = 1;

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(String(value ?? ''));
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function legacyAiModels(row) {
  const stored = parseJson(row.ai_models, null);
  if (Array.isArray(stored) && stored.length) return null; // 已有有效模型：不覆盖。
  const model = String(row.ai_model ?? '').trim();
  if (!model) return null;
  const type = String(row.ai_model_type ?? '')
    .trim()
    .toLowerCase();
  const entry = { model, mappings: [model], enabled: true };
  if (type) entry.type = type;
  return JSON.stringify([entry]);
}

/** 上一迁移仍是主路径；这里只为“仍为空且旧 ai_model 非空”的资源兜底。 */
export function ensureLegacyAiModels(rows) {
  const update = db.prepare('UPDATE resources SET ai_models = ? WHERE id = ?');
  let filled = 0;
  for (const row of rows) {
    if (row.kind !== 'ai_model') continue;
    const value = legacyAiModels(row);
    if (!value) continue;
    try {
      update.run(value, Number(row.id));
      row.ai_models = value;
      filled += 1;
    } catch {
      /* 兜底失败不阻塞；上一迁移仍是主路径 */
    }
  }
  return filled;
}

function idsOf(value) {
  if (!Array.isArray(value)) return [];
  return value.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function aggregateMembers(row, aggregatesById, allBookSources) {
  if (row.kind === 'rules') return idsOf(parseJson(row.rule_ids, []));
  const config = parseJson(row.config, {});
  if (row.kind === 'tvbox') return idsOf(config.customResourceIds);
  if (row.kind === 'ai') {
    // 转换后以 targets 为准；未转换旧配置仍按 modelIds 判定覆盖。
    if (Array.isArray(config.targets)) {
      return idsOf(config.targets.map((target) => target?.resourceId));
    }
    return idsOf(config.modelIds);
  }
  if (row.kind === 'file') return idsOf(config.resourceIds);
  if (row.kind === 'book_source') {
    return config.mode === 'all' ? allBookSources : idsOf(config.resourceIds);
  }
  if (row.kind === 'profile') {
    const members = [];
    for (const entry of Array.isArray(config.rules) ? config.rules : []) {
      if (entry?.type === 'aggregate') {
        const source = aggregatesById.get(Number(entry.id));
        // 停用的成员聚合在生成时会被跳过，不能据此把其成员算作已覆盖。
        if (source && source.enabled) {
          members.push(...aggregateMembers(source, aggregatesById, allBookSources));
        }
      } else if (entry?.type === 'resource') {
        members.push(Number(entry.id));
      }
    }
    return members;
  }
  return [];
}

/** 只认已启用聚合（任意 kind）引用；停用聚合不算覆盖。 */
export function buildCoverage(aggregates, allResources) {
  const aggregatesById = new Map(aggregates.map((row) => [Number(row.id), row]));
  const allBookSources = allResources
    .filter((row) => row.kind === 'legado_book_source')
    .map((row) => Number(row.id));
  const covered = new Set();
  for (const row of aggregates) {
    if (!row.enabled) continue;
    for (const id of aggregateMembers(row, aggregatesById, allBookSources)) covered.add(id);
  }
  return covered;
}

function aiTargetsOf(row) {
  const models = parseJson(row.ai_models, []);
  const rows = aiModelRows({
    models: Array.isArray(models) ? models : [],
    modelType: row.ai_model_type || 'chat',
    model: row.ai_model || '',
  });
  const seen = new Set();
  const targets = [];
  for (const item of rows) {
    const model = String(item.model ?? '').trim();
    if (!model) continue;
    const key = `${model}\u0000${item.effectiveType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      resourceId: Number(row.id),
      model,
      type: item.effectiveType,
      priority: 10,
      weight: 10,
    });
  }
  return targets;
}

/** 按资源 kind 生成单资源聚合规格；`invalid` 表示确定性无法发布。 */
export function aggregateSpec(row) {
  const id = Number(row.id);
  if (row.kind === 'rules') {
    const ruleType = String(row.rule_type || 'proxy').trim() || 'proxy';
    const config =
      ruleType === 'proxy'
        ? {
            ruleType,
            behavior: String(row.behavior || 'classical'),
            format: String(row.format || 'text'),
          }
        : { ruleType };
    return { kind: 'rules', ruleType, config, ruleIds: [id] };
  }
  if (row.kind === 'tvbox_json') {
    return {
      kind: 'tvbox',
      config: { version: TVBOX_SPEC_VERSION, sources: [], customResourceIds: [id], options: {} },
      ruleIds: [],
    };
  }
  if (row.kind === 'legado_book_source') {
    return {
      kind: 'book_source',
      config: { mode: 'selected', resourceIds: [id], healthFilter: 'all' },
      ruleIds: [],
    };
  }
  if (row.kind === 'opml' || row.kind === 'raw') {
    return { kind: 'file', config: { format: row.kind, resourceIds: [id] }, ruleIds: [] };
  }
  if (row.kind === 'ai_model') {
    const targets = aiTargetsOf(row);
    if (!targets.length) return { invalid: 'no-model' };
    // 自动创建的单资源 AI 聚合直接写新 config（目标池覆盖全部模型行；scene 已移除）。
    return {
      kind: 'ai',
      config: { mode: 'primary_backup', targets },
      ruleIds: [],
    };
  }
  return { invalid: 'unknown-kind' };
}

export function aggregateName(row) {
  const name = String(row.name ?? '').trim();
  return name ? `${name.slice(0, 74)} · 单资源` : `资源 #${Number(row.id)} · 单资源`;
}

/* ---------------------- AI 聚合 config 转换（幂等） ---------------------- */

/** 迁移专用资源视图：只提供旧配置派生需要的 kind/name/ai.models/modelType。 */
function migrationResourceLookup() {
  const rows = db
    .prepare('SELECT id, kind, name, ai_model, ai_models, ai_model_type FROM resources')
    .all();
  const map = new Map();
  for (const row of rows) {
    map.set(Number(row.id), {
      id: Number(row.id),
      kind: row.kind,
      name: row.name,
      ai: {
        model: String(row.ai_model ?? ''),
        models: parseJson(row.ai_models, []),
        modelType: String(row.ai_model_type ?? ''),
      },
    });
  }
  return (id) => map.get(Number(id));
}

function withPreservedKeys(config, next) {
  const budget =
    config && typeof config === 'object' && Object.hasOwn(config, 'budget')
      ? { budget: config.budget }
      : {};
  return { ...next, ...budget, ...legacyAiConfigKeys(config) };
}

function convertedAiConfig(config, lookup) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  if (Array.isArray(config.targets) && config.targets.length) {
    return withPreservedKeys(config, {
      mode: isAiAggregateMode(config.mode) ? config.mode : 'primary_backup',
      targets: config.targets,
    });
  }
  const derived = deriveTargetsFromLegacyConfig(config, lookup);
  if (!derived.targets.length) return null;
  return withPreservedKeys(config, {
    mode: derived.mode,
    targets: derived.targets,
  });
}

/**
 * 把所有 kind=ai 且缺少 mode+targets 的聚合按 §4 展开并写回 config。
 * - 幂等：mode+targets 存在的聚合跳过，第二次 0 变更；
 * - 0 目标 → 不写、不删、不改，仅进入 exceptions；
 * - 旧键（modelIds/strategy/failover/modelWeights）原值保留；
 * - 不打印 token / 密钥。
 */
/**
 * @param {Array<object>} rows
 * @param {{apply?: boolean}} [options] apply=false 只规划、不写库（补跑前判断是否需要备份）。
 */
export function convertAiAggregates(rows, { apply = true } = {}) {
  const lookup = migrationResourceLookup();
  const summary = { converted: 0, skipped: 0, exceptions: [] };
  const update = apply
    ? db.prepare(
        `UPDATE aggregates SET config = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
      )
    : null;
  const now = new Date().toISOString();
  for (const row of rows) {
    if (row.kind !== 'ai') continue;
    const config = parseJson(row.config, {});
    if (Array.isArray(config.targets) && isAiAggregateMode(config.mode)) {
      summary.skipped += 1;
      continue;
    }
    const next = convertedAiConfig(config, lookup);
    if (!next) {
      summary.exceptions.push({ id: Number(row.id), reason: 'no-targets' });
      continue;
    }
    const text = JSON.stringify(next);
    if (update) {
      update.run(text, now, Number(row.id));
      row.config = text;
    }
    summary.converted += 1;
  }
  return summary;
}
