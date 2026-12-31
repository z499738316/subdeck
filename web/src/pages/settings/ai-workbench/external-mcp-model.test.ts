import { expect, it } from 'vitest';
import {
  EXTERNAL_MCP_TEXT,
  GRANTS_MAX,
  buildLoadedGrants,
  collectUnseenGranted,
  descriptionNeedsFold,
  groupExternalServers,
  isDraftDirty,
  itemKey,
  loadFailureMessage,
  mergeGrants,
  prefetchFailureMessage,
  saveFailureOf,
  selectedCountOf,
  selectedOf,
  sortGrants,
  toggleDraft,
} from './external-mcp-model';
import {
  EXTERNAL_FAILURE_TEXT,
  EXTERNAL_REASON_LABELS,
  EXTERNAL_SOURCE_LABEL,
  externalReasonLabel,
  externalToolFailureText,
  formatExternalShape,
  isExternalToolName,
} from '@/lib/ai-workbench-external-labels';
import {
  externalRowSummary,
  externalRowSummaryTone,
  isExternalToolRow,
} from '@/pages/ai-workbench/external-tool-row-model';

type ToolItem = ReturnType<typeof makeItem>;
type ServerView = ReturnType<typeof makeServer>;

function makeServer(overrides: Record<string, unknown> = {}) {
  return {
    serverId: 101,
    name: '示例服务器',
    transport: 'http',
    enabled: true,
    cacheState: 'ready' as const,
    ...overrides,
  };
}

function makeItem(overrides: Record<string, unknown> = {}) {
  return {
    serverId: 101,
    toolName: 'get_status',
    workbenchName: 'ext_101_get_status',
    title: '状态',
    description: '说明',
    granted: false,
    available: true,
    unavailableReason: null as string | null,
    ...overrides,
  };
}

it('9 条不可授权原因逐字与未知兜底', () => {
  expect(EXTERNAL_REASON_LABELS).toEqual({
    agent_disabled: '角色停用',
    server_disabled: '服务器停用',
    transport_unsupported: '传输方式不支持',
    tool_disabled: '工具未启用',
    destructive: '声明可能破坏数据',
    readonly_missing: '未声明只读',
    schema_invalid: '入参结构不支持',
    name_invalid: '工具名称无法映射',
    name_conflict: '工作台工具名冲突',
  });
  expect(externalReasonLabel('agent_disabled')).toBe('角色停用');
  expect(externalReasonLabel('unknown')).toBe('不可授权');
  expect(externalReasonLabel(null)).toBe('不可授权');
});

it('固定文案与「已」例外清单：前端自有新增文案不含已（三处既定例外除外）', () => {
  expect(EXTERNAL_MCP_TEXT.description.includes('已配置')).toBe(true);
  expect(EXTERNAL_MCP_TEXT.agentDisabled).toBe('角色已停用，请先启用后再授权');
  expect(EXTERNAL_MCP_TEXT.truncatedServers).toBe(
    '外部服务器数量超过 100 个，仅显示前 100 个；保存将仅保留已显示服务器的授权',
  );
  const own = [
    EXTERNAL_MCP_TEXT.title,
    EXTERNAL_MCP_TEXT.roleLabel,
    EXTERNAL_MCP_TEXT.roleDisabledHint,
    EXTERNAL_MCP_TEXT.thirdParty,
    EXTERNAL_MCP_TEXT.readonlyBadge,
    EXTERNAL_MCP_TEXT.noCache,
    EXTERNAL_MCP_TEXT.save,
    EXTERNAL_MCP_TEXT.saving,
    EXTERNAL_MCP_TEXT.saveReplaces,
    EXTERNAL_MCP_TEXT.grantsLimit,
    EXTERNAL_MCP_TEXT.saveSuccess,
    EXTERNAL_MCP_TEXT.loading,
    EXTERNAL_MCP_TEXT.loadFailed,
    EXTERNAL_MCP_TEXT.emptyTitle,
    EXTERNAL_MCP_TEXT.goMcp,
    EXTERNAL_MCP_TEXT.loadMore,
    EXTERNAL_MCP_TEXT.expand,
    EXTERNAL_MCP_TEXT.collapse,
    EXTERNAL_MCP_TEXT.refresh,
    EXTERNAL_MCP_TEXT.reasonFallback,
    EXTERNAL_MCP_TEXT.saveFailed,
    EXTERNAL_MCP_TEXT.toolNotEligible,
    EXTERNAL_MCP_TEXT.roleNotFound,
    EXTERNAL_MCP_TEXT.saveRateLimited(30),
    EXTERNAL_MCP_TEXT.loadRateLimited(30),
    EXTERNAL_SOURCE_LABEL,
    ...Object.values(EXTERNAL_FAILURE_TEXT),
  ];
  for (const text of own) expect(text.includes('已')).toBe(false);
});

it('新失败码固定文案优先（hint 为空仍显示），其它失败码透传 hint', () => {
  expect(externalToolFailureText('rate_limited', '')).toBe('外部 MCP 工具调用过于频繁，请稍后再试');
  expect(externalToolFailureText('external_unavailable', 'x')).toBe('外部 MCP 工具当前不可用');
  expect(externalToolFailureText('external_not_readonly', '')).toBe(
    '该外部 MCP 工具未声明为只读，不能调用',
  );
  expect(externalToolFailureText('not_in_policy', '工具不在当前角色可用范围内')).toBe(
    '工具不在当前角色可用范围内',
  );
  expect(externalToolFailureText('timeout', '工具执行超时')).toBe('工具执行超时');
});

it('对象/数组/文本/数字/布尔/空/缺失模板', () => {
  expect(
    formatExternalShape({ shape: 'object', fields: ['title', 'items', 'secret'], items: 2 }),
  ).toBe('对象 · 键 title、items、secret · 列表 2 项');
  expect(formatExternalShape({ shape: 'object', fields: ['a', 'b'] })).toBe('对象 · 键 a、b');
  expect(formatExternalShape({ shape: 'object', fields: [] })).toBe('对象 · 0 键');
  expect(formatExternalShape({ shape: 'array', items: 3 })).toBe('数组 · 3 项');
  expect(formatExternalShape({ shape: 'array' })).toBe('数组');
  expect(formatExternalShape({ shape: 'string' })).toBe('文本');
  expect(formatExternalShape({ shape: 'number' })).toBe('数字');
  expect(formatExternalShape({ shape: 'boolean' })).toBe('布尔');
  expect(formatExternalShape({ shape: 'undefined' })).toBe('空');
  expect(formatExternalShape(null)).toBe('结果');
  expect(formatExternalShape({ shape: 'other' })).toBe('结果');
});

it('键名过滤：URL/IP/凭据前缀/原型键/超 32 码点；≤6 键且整串 ≤120 码点', () => {
  const shape = {
    shape: 'object',
    fields: [
      'ok',
      'https://x.test/a',
      '198.51.100.1',
      'a/b',
      'a@b',
      'a\\b',
      'host:80',
      'sk-fixture-key',
      '__proto__',
      'constructor',
      'x'.repeat(33),
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
    ],
  };
  const text = formatExternalShape(shape);
  expect(text).toBe('对象 · 键 ok、a、b、c、d、e 等 18 键');
  const long = formatExternalShape({
    shape: 'object',
    fields: ['verylongkeynamehere', 'anotherlongkeyname', 'thirdverylongkey', 'fourthverylongkey'],
  });
  expect(Array.from(long).length <= 120).toBe(true);
  expect(long.includes('sk-fixture')).toBe(false);
  expect(long.includes('__proto__')).toBe(false);
  expect(
    formatExternalShape({ shape: 'object', fields: ['https://x.test/a', '198.51.100.1'] }),
  ).toBe('对象 · 2 键');
});

it('分组顺序/ready 空组隐藏/missing-empty 常显/孤儿条目忽略', () => {
  const servers: ServerView[] = [
    makeServer({ serverId: 101 }),
    makeServer({ serverId: 102, cacheState: 'missing' }),
    makeServer({ serverId: 103, cacheState: 'empty' }),
    makeServer({ serverId: 104 }),
  ];
  const items: ToolItem[] = [
    makeItem({ serverId: 102, toolName: 'ignored?' }),
    makeItem({ serverId: 999, toolName: 'orphan' }),
  ];
  const groups = groupExternalServers(servers, items, 'next-cursor');
  // 102 missing 但 items 含其条目（虽然正常 missing 无条目；这里仍显示）；103 empty 显示；101/104 ready 空 + nextCursor 非空 → 隐藏
  expect(groups.map((group) => group.server.serverId)).toEqual([102, 103]);
  expect(groups[0]?.tools.map((tool) => tool.toolName)).toEqual(['ignored?']);
  const finalGroups = groupExternalServers(servers, [], null);
  expect(finalGroups.map((group) => group.server.serverId)).toEqual([101, 102, 103, 104]);
});

it('override 草稿：勾选/取消回原值 dirty=false、计数与上限', () => {
  const items = [
    makeItem({ toolName: 'a', granted: false }),
    makeItem({ toolName: 'b', granted: true }),
  ];
  let overrides = new Map<string, boolean>();
  expect(isDraftDirty(items, overrides)).toBe(false);
  expect(selectedCountOf(items, overrides)).toBe(1);
  overrides = toggleDraft(items, overrides, items[0], true);
  expect(isDraftDirty(items, overrides)).toBe(true);
  expect(selectedCountOf(items, overrides)).toBe(2);
  expect(selectedOf(items[0], overrides)).toBe(true);
  overrides = toggleDraft(items, overrides, items[0], false);
  expect(isDraftDirty(items, overrides)).toBe(false);
  expect(overrides.size).toBe(0);
  const grants = buildLoadedGrants(items, overrides);
  expect(grants).toEqual([{ serverId: 101, toolName: 'b' }]);
  expect(GRANTS_MAX).toBe(100);
});

it('全量替换 grants：排序去重、预取保留集合与合并', () => {
  const loadedKeys = new Set([itemKey(102, 'z'), itemKey(101, 'b')]);
  const unseen = collectUnseenGranted(loadedKeys, [
    makeItem({ serverId: 103, toolName: 'a', granted: true }),
    makeItem({ serverId: 103, toolName: 'b', granted: false }),
    makeItem({ serverId: 101, toolName: 'b', granted: true }),
  ]);
  expect(unseen).toEqual([{ serverId: 103, toolName: 'a' }]);
  const merged = mergeGrants(
    [
      { serverId: 101, toolName: 'b' },
      { serverId: 102, toolName: 'z' },
    ],
    unseen,
  );
  expect(merged).toEqual([
    { serverId: 101, toolName: 'b' },
    { serverId: 102, toolName: 'z' },
    { serverId: 103, toolName: 'a' },
  ]);
  expect(sortGrants([merged[1], merged[0], merged[1]])).toEqual([
    { serverId: 101, toolName: 'b' },
    { serverId: 102, toolName: 'z' },
  ]);
});

it('描述折叠阈值 60/61 码点（按码点计）', () => {
  expect(descriptionNeedsFold('a'.repeat(60))).toBe(false);
  expect(descriptionNeedsFold('a'.repeat(61))).toBe(true);
  expect(descriptionNeedsFold('中'.repeat(60))).toBe(false);
  expect(descriptionNeedsFold('中'.repeat(61))).toBe(true);
});

function err(partial: Record<string, unknown>) {
  return Object.assign(new Error(String(partial.message ?? 'boom')), partial);
}

it('读取 429 / 其它；预取 429 / 其它；保存矩阵', () => {
  expect(loadFailureMessage(err({ status: 429, retryAfterSeconds: 30 }))).toBe(
    '加载过于频繁，请 30 秒后再试',
  );
  expect(loadFailureMessage(err({ status: 429 }))).toBe('加载过于频繁，请 60 秒后再试');
  expect(loadFailureMessage(err({ status: 500 }))).toBe('加载失败，请重试');
  expect(prefetchFailureMessage(err({ status: 429, retryAfterSeconds: 12 }))).toBe(
    '保存过于频繁，请 12 秒后再试',
  );
  expect(prefetchFailureMessage(err({ status: 500 }))).toBe('保存失败，请重试');
  expect(saveFailureOf(err({ status: 422, code: 'agent_disabled' }))).toEqual({
    message: '角色已停用，请先启用后再授权',
    canRefresh: true,
  });
  expect(saveFailureOf(err({ status: 422, code: 'external_tool_not_eligible' }))).toEqual({
    message: '所选外部工具不可授权，请刷新后重试',
    canRefresh: true,
  });
  expect(saveFailureOf(err({ status: 404, code: 'not_found' }))).toEqual({
    message: '角色不存在',
    canRefresh: true,
  });
  expect(
    saveFailureOf(err({ status: 422, code: 'validation_failed', message: '请求参数校验未通过' })),
  ).toEqual({
    message: '请求参数校验未通过',
    canRefresh: false,
  });
  expect(saveFailureOf(err({ status: 422, code: 'validation_failed', message: '' }))).toEqual({
    message: '保存失败，请重试',
    canRefresh: false,
  });
  expect(saveFailureOf(err({ status: 429, retryAfterSeconds: 0 }))).toEqual({
    message: '保存过于频繁，请 60 秒后再试',
    canRefresh: false,
  });
  expect(saveFailureOf(err({ status: 500 }))).toEqual({
    message: '保存失败，请重试',
    canRefresh: false,
  });
});

it('来源判定：优先 source，仅缺失时用 ^ext_ 兜底；内置绝不误判', () => {
  expect(isExternalToolRow({ tool: 'ext_101_get_status', source: 'external-mcp' })).toBe(true);
  expect(isExternalToolRow({ tool: 'ext_101_get_status', source: null })).toBe(true);
  expect(isExternalToolRow({ tool: 'ext_101_get_status', source: '' })).toBe(true);
  expect(isExternalToolRow({ tool: 'ext_101_get_status', source: 'internal-data' })).toBe(false);
  expect(isExternalToolRow({ tool: 'ext_0_bad', source: null })).toBe(false);
  expect(isExternalToolRow({ tool: 'list_resources', source: null })).toBe(false);
  expect(isExternalToolName('ext_1_a')).toBe(true);
  expect(isExternalToolName('ext_a')).toBe(false);
});

it('外部摘要：固定失败文案优先，成功走形状摘要，无 shape 留空', () => {
  expect(externalRowSummary({ failure: 'rate_limited', resultSummary: '', shape: null })).toBe(
    '外部 MCP 工具调用过于频繁，请稍后再试',
  );
  expect(
    externalRowSummary({ failure: 'external_unavailable', resultSummary: '', shape: null }),
  ).toBe('外部 MCP 工具当前不可用');
  expect(
    externalRowSummary({ failure: 'not_in_policy', resultSummary: '工具不在当前角色可用范围内' }),
  ).toBe('工具不在当前角色可用范围内');
  expect(externalRowSummary({ failure: null, shape: { shape: 'object', fields: ['ok'] } })).toBe(
    '对象 · 键 ok',
  );
  expect(externalRowSummary({ failure: null, shape: null })).toBe('');
  expect(externalRowSummaryTone({ failure: 'timeout' })).toBe('danger');
  expect(externalRowSummaryTone({ failure: null })).toBe('muted');
});
