import { normalizeRuleProviderYaml, splitRuleFields } from '../../proxy/service.js';
import { clipText } from './text.js';

/** 规则条目（按 type\0payload\0policy\0options 去重后的首行与全部行号）。 */
type RuleEntry = {
  type: string;
  payload: string;
  policy: string;
  options: string;
  lines: number[];
};

type PayloadHit = { policy: string; line: number };

type DuplicateGroup = {
  type: string;
  payload: string;
  policy: string;
  lines: number[];
  count: number;
};

type ConflictGroup = {
  type: string;
  payload: string;
  policies: Array<{ policy: string; lines: number[] }>;
};

type MalformedEntry = { line: number; text: string };

/** 审计中间状态：只由本模块构造与读取。 */
type AuditState = {
  typeCounts: Map<string, number>;
  policyCounts: Map<string, number>;
  exact: Map<string, RuleEntry>;
  byPayload: Map<string, PayloadHit[]>;
  malformed: MalformedEntry[];
  duplicates: DuplicateGroup[];
  conflicts: ConflictGroup[];
  entries: number;
  comments: number;
  blank: number;
};

/** 逐行归一结果：blank/comment 早退，line 继续解析。 */
type NormalizedRuleLine = { kind: 'blank' } | { kind: 'comment' } | { kind: 'line'; line: string };

/** 规则拆解结果：malformed 分支只有 type。 */
type ParsedRuleParts =
  | { type: string; malformed: true }
  | { type: string; payload: string; policy: string; options: string };

const COMPLEX_RULE_TYPES = new Set(['AND', 'OR', 'NOT', 'SUB-RULE']);

function pushCount(map: Map<string, number>, key: string | undefined) {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + 1);
}

/** 去掉 YAML 列表前缀与引号，区分空白行和注释行。 */
function normalizeRuleLine(raw: string): NormalizedRuleLine {
  let line = raw.trim();
  if (!line) return { kind: 'blank' };
  if (
    line.startsWith('#') ||
    line.startsWith('//') ||
    line.startsWith(';') ||
    /^payload:\s*$/i.test(line)
  ) {
    return { kind: 'comment' };
  }
  if (line.startsWith('-')) {
    line = line.replace(/^-\s*/, '').trim();
    if (
      (line.startsWith('"') && line.endsWith('"')) ||
      (line.startsWith("'") && line.endsWith("'"))
    ) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'string') line = parsed;
      } catch {
        line = line.slice(1, -1);
      }
    }
  }
  return { kind: 'line', line };
}

/** 按规则类型拆分 payload / policy / options；格式不完整时返回 malformed。 */
function parseRuleParts(line: string): ParsedRuleParts {
  const parts = splitRuleFields(line);
  const type = String(parts[0] || '').toUpperCase();
  let payload = '';
  // 所有成功分支都会在返回前赋值 policy（base 同样无初值；malformed 分支不读取）。
  let policy: string;
  let options = '';
  if (type === 'MATCH') {
    if (parts.length < 2 || !parts[1]) {
      return { type, malformed: true };
    }
    policy = parts[1];
    options = parts.slice(2).join(',');
  } else if (COMPLEX_RULE_TYPES.has(type)) {
    if (parts.length < 3) {
      return { type, malformed: true };
    }
    payload = parts.slice(1, -1).join(',');
    policy = parts[parts.length - 1];
  } else {
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) {
      return { type, malformed: true };
    }
    payload = parts[1];
    policy = parts[2];
    options = parts.slice(3).join(',');
  }
  return { type, payload, policy, options };
}

function recordRuleEntry(
  state: AuditState,
  index: number,
  parsed: { type: string; payload: string; policy: string; options: string },
) {
  const { type, payload, policy, options } = parsed;
  state.entries += 1;
  pushCount(state.typeCounts, type);
  pushCount(state.policyCounts, policy);

  const identity = `${type}\u0000${payload}\u0000${policy}\u0000${options}`;
  const existing = state.exact.get(identity);
  if (existing) {
    existing.lines.push(index + 1);
  } else {
    state.exact.set(identity, {
      type,
      payload,
      policy,
      options,
      lines: [index + 1],
    });
  }

  if (type !== 'MATCH') {
    const payloadKey = `${type}\u0000${payload.toLowerCase()}`;
    if (!state.byPayload.has(payloadKey)) state.byPayload.set(payloadKey, []);
    // 上一行已保证该 key 存在（与 base 相同）。
    state.byPayload.get(payloadKey)?.push({ policy, line: index + 1 });
  }
}

function processRuleLine(raw: string, index: number, state: AuditState) {
  const normalized = normalizeRuleLine(raw);
  if (normalized.kind === 'blank') {
    state.blank += 1;
    return;
  }
  if (normalized.kind === 'comment') {
    state.comments += 1;
    return;
  }
  const parsed = parseRuleParts(normalized.line);
  if ('malformed' in parsed) {
    state.malformed.push({ line: index + 1, text: clipText(raw.trim(), 160) });
    return;
  }
  recordRuleEntry(state, index, parsed);
}

function collectDuplicateGroups(exact: Map<string, RuleEntry>, duplicates: DuplicateGroup[]) {
  let duplicateCount = 0;
  let duplicateGroups = 0;
  for (const item of exact.values()) {
    if (item.lines.length < 2) continue;
    duplicateGroups += 1;
    duplicateCount += item.lines.length - 1;
    if (duplicates.length < 12) {
      duplicates.push({
        type: item.type,
        payload: item.payload,
        policy: item.policy,
        lines: item.lines.slice(0, 10),
        count: item.lines.length,
      });
    }
  }
  return { duplicateCount, duplicateGroups };
}

function collectConflicts(byPayload: Map<string, PayloadHit[]>, conflicts: ConflictGroup[]) {
  let conflictCount = 0;
  for (const [key, hits] of byPayload) {
    const policies = new Map<string, number[]>();
    for (const hit of hits) {
      if (!policies.has(hit.policy)) policies.set(hit.policy, []);
      // 上一行已保证该 key 存在（与 base 相同）。
      policies.get(hit.policy)?.push(hit.line);
    }
    if (policies.size < 2) continue;
    conflictCount += 1;
    if (conflicts.length < 12) {
      const [type, payload] = key.split('\u0000');
      conflicts.push({
        type,
        payload,
        policies: [...policies.entries()].map(([policy, lines]) => ({
          policy,
          lines: lines.slice(0, 6),
        })),
      });
    }
  }
  return conflictCount;
}

function sortedCounts(map: Map<string, number>): Record<string, number> {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .reduce<Record<string, number>>((acc, [key, value]) => {
      acc[key] = value;
      return acc;
    }, {});
}

/** 审计规则文本，返回重复、冲突和格式问题的位置信息。 */
export function analyzeRuleText(content: unknown) {
  // 与资源保存共用同一套 YAML 转换和顶层逗号拆分，避免 AND/OR 的嵌套
  // 逗号被误判、YAML payload 被当成分隔符混乱的规则行。
  const yaml = normalizeRuleProviderYaml(content);
  const source = yaml.converted ? yaml.content : String(content ?? '');
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const state: AuditState = {
    typeCounts: new Map(),
    policyCounts: new Map(),
    exact: new Map(),
    byPayload: new Map(),
    malformed: [],
    duplicates: [],
    conflicts: [],
    entries: 0,
    comments: 0,
    blank: 0,
  };

  lines.forEach((raw, index) => processRuleLine(raw, index, state));

  const { duplicateCount, duplicateGroups } = collectDuplicateGroups(state.exact, state.duplicates);
  const conflictCount = collectConflicts(state.byPayload, state.conflicts);
  const conflicts = state.conflicts;
  const duplicates = state.duplicates;
  const malformed = state.malformed;

  return {
    stats: {
      lines: lines.length,
      entries: state.entries,
      comments: state.comments,
      blank: state.blank,
      uniqueEntries: state.exact.size,
      duplicateLines: duplicateCount,
      duplicateGroups,
      conflictCount,
      duplicatesTruncated: duplicateGroups > duplicates.length,
      conflictsTruncated: conflictCount > conflicts.length,
      malformedTruncated: malformed.length > 20,
    },
    typeCounts: sortedCounts(state.typeCounts),
    policyCounts: sortedCounts(state.policyCounts),
    duplicates,
    conflicts,
    malformed: malformed.slice(0, 20),
    malformedCount: malformed.length,
  };
}
