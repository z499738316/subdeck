import type { ToolChange } from './endpoint';
import type { McpEndpointRef } from './types';

/**
 * 工具条目 UI 并集：内置工具字段全部可选，资源/聚合工具必带 name。
 * 具体响应形状由生成契约约束，这里只抽取渲染需要的字段。
 */
export interface ToolEntry {
  name: string;
  title?: string;
  label?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: unknown;
  enabled?: boolean;
  defaultEnabled?: boolean;
  available?: boolean;
  dependencyAvailable?: boolean;
  unavailableReason?: string;
  category?: string;
  permission?: string;
  risk?: string;
  riskKind?: string;
  riskNotes?: string;
  scopes?: string[];
  mcpExposed?: boolean;
  lastUsedAt?: string;
  settingsHash?: string;
  firstSeen?: boolean;
  serverId?: number;
  serverSlug?: string;
  serverName?: string;
  finalName?: string;
  memberEnabled?: boolean;
  toolName?: string;
  originalName?: string;
}

export interface ToolCategoryRow {
  key: string;
  name?: string;
  label?: string;
  description?: string;
  exposedCount?: number;
  unavailableReason?: string;
}

export interface ToolProfileRow {
  key: string;
  name: string;
  description: string;
  readonly: boolean;
  toolCount: number;
  scopes: string[];
  available: boolean;
}

export interface ToolGroup {
  key: string;
  label: string;
  description?: string;
  kind: 'prefix' | 'other' | 'member' | 'category';
  /** 过滤后用于渲染。 */
  tools: ToolEntry[];
  /** 整组全量，用于组头计数与组级开关。 */
  allTools: ToolEntry[];
}

export interface ToolsConfigData {
  server?: unknown;
  tools?: ToolEntry[];
  toolCount?: number;
  enabledCount?: number;
  cachedAt?: string;
  notice?: string;
  lastError?: string;
  categories?: ToolCategoryRow[];
  profiles?: ToolProfileRow[];
}

export type EnabledMap = Record<string, boolean>;

/** 读取 MCP 原生 annotations.readOnlyHint（生成契约里 annotations 为 unknown）。 */
export function readOnlyHintOf(annotations: unknown): boolean | undefined {
  if (!annotations || typeof annotations !== 'object') return undefined;
  const hint = (annotations as Record<string, unknown>).readOnlyHint;
  return typeof hint === 'boolean' ? hint : undefined;
}

export function toolKey(tool: ToolEntry): string {
  return tool.finalName || tool.name;
}

export function toolDisplayName(tool: ToolEntry): string {
  return tool.finalName || tool.name;
}

function originalToolName(tool: ToolEntry): string {
  return tool.toolName || tool.originalName || tool.name;
}

export function isToolUnavailable(tool: ToolEntry): boolean {
  return tool.available === false || tool.memberEnabled === false;
}

/** 管理类/不可通过 MCP 暴露的工具不出现在开关列表。 */
export function visibleTools(tools: ToolEntry[]): ToolEntry[] {
  return tools.filter((tool) => tool.mcpExposed !== false);
}

export function enabledMap(tools: ToolEntry[]): EnabledMap {
  const out: EnabledMap = {};
  for (const tool of tools) out[toolKey(tool)] = Boolean(tool.enabled);
  return out;
}

export function isDirty(draft: EnabledMap, saved: EnabledMap): boolean {
  const keys = new Set([...Object.keys(draft), ...Object.keys(saved)]);
  for (const key of keys) if (Boolean(draft[key]) !== Boolean(saved[key])) return true;
  return false;
}

export function changedTools(tools: ToolEntry[], draft: EnabledMap): ToolChange[] {
  const changes: ToolChange[] = [];
  for (const tool of tools) {
    const key = toolKey(tool);
    const next = Boolean(draft[key]);
    if (next === Boolean(tool.enabled)) continue;
    changes.push({
      name: key,
      toolName: originalToolName(tool),
      serverId: tool.serverId,
      enabled: next,
    });
  }
  return changes;
}

export function setAllTools(draft: EnabledMap, tools: ToolEntry[], enabled: boolean): EnabledMap {
  const next = { ...draft };
  for (const tool of tools) next[toolKey(tool)] = enabled;
  return next;
}

export function resetToDefaults(tools: ToolEntry[]): EnabledMap {
  const next: EnabledMap = {};
  for (const tool of tools) next[toolKey(tool)] = Boolean(tool.defaultEnabled);
  return next;
}

function externalToolPrefix(name: string): string | null {
  const index = String(name || '').indexOf('__');
  if (index <= 0) return null;
  return String(name).slice(0, index);
}

function sortByName(tools: ToolEntry[]): ToolEntry[] {
  return [...tools].sort((a, b) => toolDisplayName(a).localeCompare(toolDisplayName(b)));
}

function groupByMember(tools: ToolEntry[]): ToolGroup[] {
  const map = new Map<string, ToolGroup>();
  for (const tool of tools) {
    const key = String(tool.serverId ?? tool.serverSlug ?? 'members');
    const label = tool.serverName || tool.serverSlug || '成员';
    const existing = map.get(key) ?? {
      key,
      label,
      kind: 'member' as const,
      tools: [] as ToolEntry[],
      allTools: [] as ToolEntry[],
    };
    existing.tools.push(tool);
    existing.allTools.push(tool);
    map.set(key, existing);
  }
  return [...map.values()];
}

function groupByPrefix(tools: ToolEntry[]): ToolGroup[] {
  const map = new Map<string, ToolEntry[]>();
  const labels = new Map<string, string>();
  const other: ToolEntry[] = [];
  for (const tool of tools) {
    const prefix = externalToolPrefix(toolDisplayName(tool));
    if (!prefix) {
      other.push(tool);
      continue;
    }
    const key = prefix.toLowerCase();
    labels.set(key, labels.get(key) ?? prefix);
    const list = map.get(key) ?? [];
    list.push(tool);
    map.set(key, list);
  }
  const keys = [...map.keys()].sort((a, b) => a.localeCompare(b));
  const groups: ToolGroup[] = keys.map((key) => {
    const list = sortByName(map.get(key) ?? []);
    return {
      key: `prefix:${key}`,
      label: labels.get(key) ?? key,
      kind: 'prefix',
      tools: list,
      allTools: list,
    };
  });
  if (other.length) {
    const list = sortByName(other);
    groups.push({
      key: 'other',
      label: '其他',
      description: '未按 __ 前缀分组的工具。',
      kind: 'other',
      tools: list,
      allTools: list,
    });
  }
  return groups;
}

function groupByCategory(tools: ToolEntry[], categories: ToolCategoryRow[]): ToolGroup[] {
  const map = new Map<string, ToolEntry[]>();
  for (const tool of tools) {
    const key = String(tool.category ?? '');
    const list = map.get(key) ?? [];
    list.push(tool);
    map.set(key, list);
  }
  const order = categories.map((item) => item.key);
  const keys = [...map.keys()].sort((a, b) => {
    const indexA = order.indexOf(a);
    const indexB = order.indexOf(b);
    return (indexA < 0 ? 999 : indexA) - (indexB < 0 ? 999 : indexB);
  });
  return keys.map((key) => {
    const category = categories.find((item) => item.key === key);
    const list = map.get(key) ?? [];
    return {
      key,
      label: category?.name || key,
      description: category?.unavailableReason || undefined,
      kind: 'category',
      tools: list,
      allTools: list,
    };
  });
}

export function groupTools(
  endpoint: McpEndpointRef,
  tools: ToolEntry[],
  categories: ToolCategoryRow[],
): ToolGroup[] {
  if (endpoint.type === 'aggregation') return groupByMember(tools);
  if (endpoint.type === 'server' && Number(endpoint.id) !== 0) return groupByPrefix(tools);
  return groupByCategory(tools, categories);
}

/** 搜索/仅显示已启用只影响渲染；组级开关始终用 allTools。 */
export function filterGroups(
  groups: ToolGroup[],
  draft: EnabledMap,
  query: string,
  onlyEnabled: boolean,
): ToolGroup[] {
  const filtered = groups.map((group) => ({
    ...group,
    tools: filterTools(group.allTools, query, onlyEnabled, draft),
  }));
  return filtered.filter((group) => group.tools.length > 0);
}

export function isFilterActive(query: string, onlyEnabled: boolean): boolean {
  return Boolean(query.trim()) || onlyEnabled;
}

export function groupsAllTools(groups: ToolGroup[]): ToolEntry[] {
  return groups.flatMap((group) => group.allTools);
}

export function filterTools(
  tools: ToolEntry[],
  query: string,
  onlyEnabled: boolean,
  draft: EnabledMap,
): ToolEntry[] {
  const needle = query.trim().toLowerCase();
  return tools.filter((tool) => {
    if (onlyEnabled && !draft[toolKey(tool)]) return false;
    if (!needle) return true;
    const haystack = `${toolDisplayName(tool)} ${tool.title ?? ''} ${tool.description ?? ''}`;
    return haystack.toLowerCase().includes(needle);
  });
}

export function groupState(
  group: ToolGroup,
  draft: EnabledMap,
): {
  checked: boolean | 'indeterminate';
  enabledCount: number;
  totalCount: number;
} {
  let enabledCount = 0;
  for (const tool of group.allTools) if (draft[toolKey(tool)]) enabledCount += 1;
  const totalCount = group.allTools.length;
  const checked = enabledCount === 0 ? false : enabledCount === totalCount ? true : 'indeterminate';
  return { checked, enabledCount, totalCount };
}
