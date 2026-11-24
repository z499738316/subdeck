// 内置 MCP 工具配置视图（S6-6b-1 自 src/mcp-server.js 搬入）。
import { getSetting } from '../../../db.js';
import { TOOL_CATEGORIES, TOOL_CATEGORY_LABELS } from '../../../shared/tool-registry.js';
import {
  AI_TOOL_REGISTRY,
  BUILTIN_SERVER_ID,
  TOOL_RISK_LEVELS,
  TOOL_RISK_NOTES,
  builtinToolStats,
  ensureMcpProfiles,
  getCategoryPrefs,
  getEffectiveTools,
  getToolPrefs,
  isToolEnabled,
  lastToolUseMap,
  listMcpProfiles,
  toolDefaultEnabled,
  toolDependencyStatus,
  toolPermission,
} from './shared-deps.js';

function toolConfigRow(tool, { prefs, categories, lastUsed }) {
  const exposed = tool.mcpExposed && tool.risk !== 'write';
  const dependency = toolDependencyStatus(tool);
  const permission = toolPermission(tool);
  const available = exposed && dependency.available;
  let unavailableReason = '';
  if (!exposed) unavailableReason = 'P0 不通过 MCP 暴露，仅网页 AI 可用';
  else if (!dependency.available) unavailableReason = dependency.reason;
  return {
    name: tool.name,
    title: tool.title,
    label: tool.title,
    description: tool.description,
    category: tool.category,
    permission,
    risk: TOOL_RISK_LEVELS[tool.risk] || 'low',
    riskKind: tool.risk,
    riskNotes: TOOL_RISK_NOTES[TOOL_RISK_LEVELS[tool.risk] || 'low'],
    scopes: tool.scopes,
    mcpExposed: exposed,
    defaultEnabled: exposed && toolDefaultEnabled(tool),
    enabled: exposed && isToolEnabled(tool, prefs, categories),
    available,
    dependencyAvailable: dependency.available,
    unavailableReason,
    lastUsedAt: lastUsed.get(tool.name) || '',
    settingsHash: '',
  };
}

export function getMcpToolConfigForClient(serverId = BUILTIN_SERVER_ID) {
  const prefs = getToolPrefs(serverId);
  const categories = getCategoryPrefs();
  const lastUsed = lastToolUseMap();
  const profiles = listMcpProfiles();
  const tools = AI_TOOL_REGISTRY.map((tool) =>
    toolConfigRow(tool, { prefs, categories, lastUsed }),
  );
  const categoryRows = TOOL_CATEGORIES.map((category) => {
    const list = tools.filter((tool) => tool.category === category);
    const exposed = list.filter((tool) => tool.mcpExposed);
    const enabledCount = exposed.filter((tool) => tool.enabled).length;
    const availableCount = exposed.filter((tool) => tool.available).length;
    const triState =
      !exposed.length || enabledCount === 0
        ? 'off'
        : enabledCount === exposed.length
          ? 'on'
          : 'partial';
    return {
      id: category,
      key: category,
      name: TOOL_CATEGORY_LABELS[category] || category,
      label: TOOL_CATEGORY_LABELS[category] || category,
      description: category === 'admin' ? '管理/提案工具，P0 不通过 MCP 暴露' : '',
      defaultEnabled: category !== 'admin' && list.some((tool) => tool.defaultEnabled),
      toolCount: list.length,
      exposedCount: exposed.length,
      enabledCount,
      availableCount,
      triState,
      state: triState,
      available: category !== 'admin' && availableCount > 0,
      unavailableReason:
        category === 'admin'
          ? '管理工具 P0 不通过 MCP 暴露'
          : availableCount === 0
            ? '该分类下没有依赖可用的工具'
            : '',
    };
  });
  const stats = builtinToolStats();
  return {
    tools,
    categories: categoryRows,
    profiles,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    totalToolCount: stats.total,
    exposedToolCount: stats.exposed,
    readonlyToolCount: stats.readonly,
    availableToolCount: stats.available,
    toolsVersion: Number(getSetting('mcp_tools_version', '1')) || 1,
    version: Number(getSetting('mcp_tools_version', '1')) || 1,
    notice:
      'MCP 只暴露非写工具；propose_* 与管理写工具不会出现在 tools/list。网页 AI 不受此开关影响。',
  };
}

// 与 base 一致：模块加载期确保内置 Profile 存在（一次）。
ensureMcpProfiles();
