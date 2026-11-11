import { tableExists } from './migration-util.js';

/*
 * MCP 聚合 Token 的 tool_scope 派生重写（P8-R3 §1.1 决策 1）。
 *
 * tool_scope 存最终工具名 `<成员slug>__<工具名>`。迁移只把聚合端点 Token
 * 中命中的旧成员前缀替换为新前缀；条目数量、顺序、无关条目、未匹配条目
 * 全部保留。Token 明文/哈希/绑定/有效期/scope 结构不变，不视为轮换。
 * 仅非字符串或无法解析的既有内容原样保留并告警。
 */

function parseScope(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function memberPrefixMap(plan) {
  const map = new Map();
  for (const entry of plan.entries) {
    if (entry.table !== 'mcp_aggregation_servers') continue;
    const aggregationId = Number(entry.aggregation_id);
    if (!map.has(aggregationId)) map.set(aggregationId, []);
    map.get(aggregationId).push({
      old_prefix: `${entry.old_slug}__`,
      new_prefix: `${entry.new_slug}__`,
    });
  }
  return map;
}

function rewriteScope(scope, pairs) {
  const next = [];
  const counts = new Map(pairs.map((pair) => [pair.old_prefix, 0]));
  let unmatched = 0;
  let changed = false;
  for (const item of scope) {
    if (typeof item !== 'string') {
      unmatched += 1;
      next.push(item);
      continue;
    }
    let matched = false;
    for (const pair of pairs) {
      if (!item.startsWith(pair.old_prefix)) continue;
      next.push(`${pair.new_prefix}${item.slice(pair.old_prefix.length)}`);
      counts.set(pair.old_prefix, counts.get(pair.old_prefix) + 1);
      matched = true;
      changed = true;
      break;
    }
    if (!matched) {
      unmatched += 1;
      next.push(item);
    }
  }
  return { next, counts, unmatched, changed };
}

function buildTokenResult({ tokenId, aggregationId, pairs, scope, tokenWarnings }) {
  const rewritten = rewriteScope(scope, pairs);
  const records = [];
  for (const pair of pairs) {
    const count = rewritten.counts.get(pair.old_prefix);
    if (count === 0) continue;
    records.push({
      token_id: tokenId,
      aggregation_id: aggregationId,
      old_prefix: pair.old_prefix,
      new_prefix: pair.new_prefix,
      rewritten: count,
      unmatched: rewritten.unmatched,
    });
  }
  if (!records.length && rewritten.unmatched > 0) {
    records.push({
      token_id: tokenId,
      aggregation_id: aggregationId,
      old_prefix: '',
      new_prefix: '',
      rewritten: 0,
      unmatched: rewritten.unmatched,
    });
  }
  if (rewritten.unmatched > 0) {
    tokenWarnings.push({ code: 'TOOL_SCOPE_UNMATCHED', table: 'mcp_tokens', id: tokenId });
  }
  return { records, rewritten, tokenWarnings };
}

/** 只读计划：返回报告记录、待更新行与告警，不写库。 */
export function planToolScope(db, plan) {
  const result = {
    entries: [],
    updates: [],
    warnings: [],
    rewritten: 0,
    unmatched: 0,
    tokens: 0,
  };
  if (!tableExists(db, 'mcp_tokens')) return result;
  const map = memberPrefixMap(plan);
  const rows = db
    .prepare('SELECT id, endpoint_type, endpoint_id, tool_scope FROM mcp_tokens ORDER BY id')
    .all();
  for (const row of rows) {
    if (String(row.endpoint_type) !== 'aggregation') continue;
    const raw = String(row.tool_scope ?? '[]');
    const scope = parseScope(raw);
    if (!scope) {
      result.warnings.push({ code: 'TOOL_SCOPE_INVALID', table: 'mcp_tokens', id: Number(row.id) });
      continue;
    }
    if (!scope.length) continue;
    const tokenId = Number(row.id);
    const aggregationId = Number(row.endpoint_id);
    const pairs = map.get(aggregationId) || [];
    const { records, rewritten } = buildTokenResult({
      tokenId,
      aggregationId,
      pairs,
      scope,
      tokenWarnings: result.warnings,
    });
    result.entries.push(...records);
    if (records.length) result.tokens += 1;
    result.rewritten += records.reduce((sum, record) => sum + record.rewritten, 0);
    result.unmatched += rewritten.unmatched;
    if (rewritten.changed) {
      result.updates.push({
        id: tokenId,
        value: JSON.stringify(rewritten.next),
        entry_count: scope.length,
      });
    }
  }
  return result;
}

export function applyToolScopeUpdates(db, updates) {
  for (const update of updates) {
    const result = db
      .prepare('UPDATE mcp_tokens SET tool_scope = ? WHERE id = ?')
      .run(update.value, update.id);
    if (Number(result.changes) !== 1) {
      throw new Error(`tool_scope 更新未命中：mcp_tokens id=${update.id}`);
    }
  }
}

/** 提交前校验：只改前缀，条目数量与顺序保持不变。 */
export function validateToolScope(db, updates) {
  for (const update of updates) {
    const row = db.prepare('SELECT tool_scope FROM mcp_tokens WHERE id = ?').get(update.id);
    const scope = parseScope(row?.tool_scope);
    if (!scope || scope.length !== update.entry_count || JSON.stringify(scope) !== update.value) {
      throw new Error(`tool_scope 未正确写入：mcp_tokens id=${update.id}`);
    }
  }
}
