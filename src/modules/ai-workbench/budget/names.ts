/*
 * 预算只读面安全名称解析（Phase 4 批 4）：
 * - 聚合 / 角色 / 模型资源名称只读 name 等安全列，不读配置正文、提示词、地址与密钥列；
 * - 模型构成名称 = 资源名 + 主模型名（safe 拼接「资源名 · 模型名」）；
 * - 全部字符串叶子随后经模板 redact 与投影复扫兜底（失败关闭）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { parseAiModelsColumn } from '../../../shared/ai/models.js';

interface AgentNameRow {
  id: number;
  name: string;
}

interface ResourceNameRow {
  id: number;
  name: string;
  ai_model: string | null;
  ai_models: string | null;
}

function idList(ids: number[]): number[] {
  return [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
}

function placeholders(ids: number[]): string {
  return ids.map(() => '?').join(', ');
}

/** 聚合 id → 名称（含隐藏聚合，沿用既有只读口径）。 */
export function aggregateNames(db: PlatformDatabase, ids: number[]): Map<number, string> {
  const list = idList(ids);
  if (list.length === 0) return new Map();
  const rows = db
    .prepare(`SELECT id, name FROM aggregates WHERE id IN (${placeholders(list)})`)
    .all(...list) as Array<{ id: number; name: string }>;
  return new Map(rows.map((row) => [Number(row.id), String(row.name ?? '')]));
}

/** 角色 id → 名称。 */
export function agentNames(db: PlatformDatabase, ids: number[]): Map<number, string> {
  const list = idList(ids);
  if (list.length === 0) return new Map();
  const rows = db
    .prepare(`SELECT id, name FROM ai_workbench_agents WHERE id IN (${placeholders(list)})`)
    .all(...list) as unknown as AgentNameRow[];
  return new Map(rows.map((row) => [Number(row.id), String(row.name ?? '')]));
}

function primaryModelOf(row: ResourceNameRow): string {
  const models = parseAiModelsColumn(row.ai_models);
  if (models && models.length > 0) return String(models[0]?.model ?? '');
  return String(row.ai_model ?? '');
}

/** 模型资源 id → 安全显示名（资源名 + 主模型名）。 */
export function modelDisplayNames(db: PlatformDatabase, ids: number[]): Map<number, string> {
  const list = idList(ids);
  if (list.length === 0) return new Map();
  const rows = db
    .prepare(
      `SELECT id, name, ai_model, ai_models FROM resources
        WHERE id IN (${placeholders(list)}) AND kind = 'ai_model'`,
    )
    .all(...list) as unknown as ResourceNameRow[];
  const display = new Map<number, string>();
  for (const row of rows) {
    const resourceName = String(row.name ?? '').trim();
    const model = primaryModelOf(row).trim();
    const name = resourceName && model ? `${resourceName} · ${model}` : resourceName || model;
    display.set(Number(row.id), name || `#${Number(row.id)}`);
  }
  return display;
}

export function fallbackNameOf(id: number): string {
  return `#${id}`;
}
