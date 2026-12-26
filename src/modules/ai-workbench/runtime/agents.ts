/*
 * 角色解析与模型可见工具定义（Phase 1 批次 2）：
 * - 点名（名称或编号）→ specified；否则关键词自动匹配 → auto；无法判断落通用助手（01 §4.3）。
 *   判断不调用模型，不产生费用；若日后改为模型判断，必须计入轮次（T5-01-2）。
 * - 模型可见工具清单 = 能力表中可分发行 ∩ 角色工具策略（S-6：策略空即无工具）；
 *   描述与入参 schema 取能力表行（AC-08-1「能力表即模型可见的工具清单」）。
 * - 角色名等动态字符串不进入 system（T6-04-3）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { listAgents, type CapabilityRow } from './conversations.js';
import { BUDGET_DEFAULTS, BUDGET_HARD_LIMITS, type BudgetSnapshot } from './constants.js';

export interface AgentRow {
  id: number;
  name: string;
  builtin: number;
  system_prompt: string;
  model_override: string | null;
  tool_policy: string;
  budget_policy: string;
  enabled: number;
}

const GENERIC_AGENT_NAME = '通用助手';

/** 自动匹配关键词（命中即选；顺序即优先级）。诊断类最常见，故置首。 */
const AUTO_MATCH_RULES: ReadonlyArray<{ name: string; keywords: readonly string[] }> = [
  {
    name: '值班诊断员',
    keywords: [
      '排查',
      '排障',
      '诊断',
      '查原因',
      '为什么',
      '怎么回事',
      '报错',
      '失败',
      '403',
      '404',
      '502',
      '超时',
      '异常',
      '坏了',
      '不通',
    ],
  },
  {
    name: '预算管家',
    keywords: ['费用', '花费', '多少钱', '用量', '预算', '账单', 'token', '消耗'],
  },
  { name: '事故复盘员', keywords: ['复盘', '事故', '回顾', '时间线', '经过'] },
  { name: '安全审计员', keywords: ['审计', '谁改', '谁动', '安全', '合规', '变更记录'] },
  { name: '配置师', keywords: ['配置', '结构', '成员', '引用', '哪些聚合', '哪些资源', '怎么看'] },
];

/** 工具策略解析：非数组或含非字符串项 → 视为非法，按空（无工具）处理，不解释为「全部」。 */
export function parseToolPolicy(policyJson: unknown): string[] {
  try {
    const parsed = JSON.parse(String(policyJson ?? '[]')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
}

function loadAgents(db: PlatformDatabase): AgentRow[] {
  return listAgents(db) as unknown as AgentRow[];
}

/** 角色解析：点名用编号或精确名称；点名不存在返回 error（不静默换角色）。 */
export function resolveAgent(
  db: PlatformDatabase,
  requested: unknown,
  input: string,
): { agent: AgentRow; reason: 'auto' | 'specified' } | { error: 'agent_missing' } {
  const agents = loadAgents(db);
  if (typeof requested === 'string' && requested.trim()) {
    const wanted = requested.trim();
    const agent =
      agents.find((item) => item.name === wanted) ??
      (/^[1-9][0-9]{0,11}$/.test(wanted)
        ? agents.find((item) => item.id === Number(wanted))
        : undefined);
    return agent ? { agent, reason: 'specified' } : { error: 'agent_missing' };
  }
  const text = input.toLowerCase();
  const matched = AUTO_MATCH_RULES.find((rule) =>
    rule.keywords.some((keyword) => text.includes(keyword.toLowerCase())),
  );
  const agent =
    (matched && agents.find((item) => item.name === matched.name)) ||
    agents.find((item) => item.name === GENERIC_AGENT_NAME) ||
    agents[0];
  return agent ? { agent, reason: 'auto' } : { error: 'agent_missing' };
}

/**
 * 模型可见 / 可分发工具（批次 4 返工 P1，与 selectAgentCapabilities 语义统一）：
 * - 只读能力：按角色只读工具策略顺序取交集（dispatchable 已含 roleVisibility 过滤）；
 * - 写 / 删除能力：**roleVisibility 显式放行即可见**（dispatchable 中 risk != 'read' 的行
 *   均由 selectAgentCapabilities 按「role_visibility 非空且含该角色」筛选），不受只读
 *   tool_policy 交集约束——否则已启用并指定角色的写能力虽出现在工具定义里，却会被
 *   allowedTools 策略闸门挡掉（not_in_policy），提案路径从界面/角色不可达。
 * 去重；只读按策略顺序，写 / 删除追加在后（按能力表顺序）。
 */
export function visibleToolNames(policy: string[], dispatchable: CapabilityRow[]): string[] {
  const available = new Set(dispatchable.map((row) => row.tool_name));
  const seen = new Set<string>();
  const names: string[] = [];
  for (const name of policy) {
    if (!available.has(name) || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  for (const row of dispatchable) {
    if (row.risk === 'read') continue;
    if (seen.has(row.tool_name)) continue;
    seen.add(row.tool_name);
    names.push(row.tool_name);
  }
  return names;
}

/** 组装上游 tools 定义；描述与 schema 全部取能力表行。 */
export function buildToolDefinitions(rows: CapabilityRow[]): Array<Record<string, unknown>> {
  return rows.map((row) => {
    let parameters: unknown = { type: 'object', properties: {}, additionalProperties: false };
    try {
      parameters = JSON.parse(row.input_schema || '{}');
    } catch {
      /* 非法 schema 按封闭空对象；分发时同一行仍会被拒 */
    }
    return {
      type: 'function',
      function: {
        name: row.tool_name,
        description: row.description_override || row.description,
        parameters,
      },
    };
  });
}

/** 预算解析（T5-05）：空值继承默认；非正整数 / 非数值 / 超硬上限一律回落默认，绝不解释为无上限。 */
export function resolveBudget(policyJson: string): BudgetSnapshot {
  const merged: BudgetSnapshot = { ...BUDGET_DEFAULTS };
  try {
    const policy = JSON.parse(policyJson || '{}') as Record<string, unknown>;
    for (const key of ['rounds', 'toolCalls', 'durationSeconds', 'maxTokens'] as const) {
      const value = policy[key];
      if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value > 0 &&
        value <= BUDGET_HARD_LIMITS[key]
      ) {
        merged[key] = value;
      }
    }
  } catch {
    /* 解析失败整体继承默认 */
  }
  return merged;
}
