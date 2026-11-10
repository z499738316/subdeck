import type { McpTool, McpToolsResponse } from '@/lib/api-types';
import type { ToolChange } from './endpoint';
import type { McpEndpointRef } from './types';

export interface ToolEntry extends McpTool {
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
  name: string;
  exposedCount?: number;
  unavailableReason?: string;
}

export interface ToolGroup {
  key: string;
  label: string;
  description?: string;
  tools: ToolEntry[];
}

export interface ToolsConfigData extends McpToolsResponse {
  categories?: ToolCategoryRow[];
  notice?: string;
  lastError?: string;
}

export type EnabledMap = Record<string, boolean>;

export function toolKey(tool: ToolEntry): string {
  return tool.finalName || tool.name;
}

export function toolDisplayName(tool: ToolEntry): string {
  return tool.finalName || tool.name;
}

export function originalToolName(tool: ToolEntry): string {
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

export function groupTools(
  endpoint: McpEndpointRef,
  tools: ToolEntry[],
  categories: ToolCategoryRow[],
): ToolGroup[] {
  if (endpoint.type === 'aggregation') {
    const map = new Map<string, ToolGroup>();
    for (const tool of tools) {
      const key = String(tool.serverId ?? tool.serverSlug ?? 'members');
      const label = tool.serverName || tool.serverSlug || '成员';
      const existing = map.get(key) ?? { key, label, tools: [] };
      existing.tools.push(tool);
      map.set(key, existing);
    }
    return [...map.values()];
  }
  if (endpoint.type === 'server' && Number(endpoint.id) !== 0) {
    return [{ key: 'tools', label: '工具', tools }];
  }
  const map = new Map<string, ToolEntry[]>();
  for (const tool of tools) {
    const list = map.get(tool.category) ?? [];
    list.push(tool);
    map.set(tool.category, list);
  }
  const order = categories.map((item) => item.key);
  const keys = [...map.keys()].sort((a, b) => {
    const indexA = order.indexOf(a);
    const indexB = order.indexOf(b);
    return (indexA < 0 ? 999 : indexA) - (indexB < 0 ? 999 : indexB);
  });
  return keys.map((key) => {
    const category = categories.find((item) => item.key === key);
    return {
      key,
      label: category?.name || key,
      description: category?.unavailableReason || undefined,
      tools: map.get(key) ?? [],
    };
  });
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
} {
  let enabledCount = 0;
  for (const tool of group.tools) if (draft[toolKey(tool)]) enabledCount += 1;
  const checked =
    enabledCount === 0 ? false : enabledCount === group.tools.length ? true : 'indeterminate';
  return { checked, enabledCount };
}
