/*
 * 六内置角色默认预算启动期幂等同步（2026-12-31 方案 B）：
 * - 仅 builtin=1 且 budget_policy 解析后为普通对象、键集合恰为四维、四值逐项严格等于该角色
 *   迁移 017 旧默认时，原子更新为新默认 JSON，revision + 1、updated_at = now；
 * - 任何差异（管理员改过任一项 / 额外键 dailyTokens、monthlyTokens / 缺键 / 坏 JSON / 数组 /
 *   空串 / 非数值）、自定义角色、已是新默认均零变化（不改 revision/updated_at）；
 * - 零迁移、零新表；由组合根启动路径 try/catch 隔离，失败只 warn（不含预算原文或敏感值）。
 */
import type { PlatformDatabase } from '../../../types/db.js';

export const BUILTIN_ROLE_NEW_BUDGET = Object.freeze({
  rounds: 20,
  toolCalls: 50,
  durationSeconds: 600,
  maxTokens: 400_000,
});

/** 六角色迁移 017 旧默认（逐角色精确匹配；交叉旧值不误命中）。 */
export const BUILTIN_ROLE_OLD_BUDGETS: Readonly<Record<string, Readonly<Record<string, number>>>> =
  Object.freeze({
    值班诊断员: Object.freeze({
      rounds: 10,
      toolCalls: 20,
      durationSeconds: 240,
      maxTokens: 200_000,
    }),
    事故复盘员: Object.freeze({
      rounds: 10,
      toolCalls: 20,
      durationSeconds: 240,
      maxTokens: 200_000,
    }),
    配置师: Object.freeze({ rounds: 6, toolCalls: 16, durationSeconds: 180, maxTokens: 120_000 }),
    预算管家: Object.freeze({ rounds: 6, toolCalls: 12, durationSeconds: 180, maxTokens: 120_000 }),
    安全审计员: Object.freeze({
      rounds: 8,
      toolCalls: 16,
      durationSeconds: 240,
      maxTokens: 150_000,
    }),
    通用助手: Object.freeze({ rounds: 8, toolCalls: 20, durationSeconds: 240, maxTokens: 150_000 }),
  });

const BUDGET_KEYS = ['rounds', 'toolCalls', 'durationSeconds', 'maxTokens'] as const;

export interface RoleBudgetSyncResult {
  updated: number;
  unchanged: number;
}

function matchesOldDefault(
  policyJson: unknown,
  expected: Readonly<Record<string, number>>,
): boolean {
  if (typeof policyJson !== 'string') return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(policyJson);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== BUDGET_KEYS.length) return false;
  for (const key of BUDGET_KEYS) {
    if (!Object.hasOwn(record, key)) return false;
    const value = record[key];
    if (typeof value !== 'number' || value !== expected[key]) return false;
  }
  return true;
}

/** 启动期幂等同步（可单独调用；注入 now 毫秒时钟）。 */
export function syncBuiltinRoleBudgets(
  db: PlatformDatabase,
  now: () => number = Date.now,
): RoleBudgetSyncResult {
  const result: RoleBudgetSyncResult = { updated: 0, unchanged: 0 };
  const timestamp = now();
  const newJson = JSON.stringify(BUILTIN_ROLE_NEW_BUDGET);
  for (const [name, oldBudget] of Object.entries(BUILTIN_ROLE_OLD_BUDGETS)) {
    const row = db
      .prepare('SELECT id, budget_policy FROM ai_workbench_agents WHERE name = ? AND builtin = 1')
      .get(name) as { id: number; budget_policy: unknown } | undefined;
    if (!row) continue;
    if (!matchesOldDefault(row.budget_policy, oldBudget)) {
      result.unchanged += 1;
      continue;
    }
    const run = db.prepare(
      `UPDATE ai_workbench_agents
          SET budget_policy = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND builtin = 1`,
    );
    const info = run.run(newJson, timestamp, Number(row.id));
    if (Number(info.changes) === 1) {
      result.updated += 1;
    } else {
      result.unchanged += 1;
    }
  }
  return result;
}
