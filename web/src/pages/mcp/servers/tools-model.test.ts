import { describe, expect, it } from 'vitest';
import { buildToolSavePayload } from '@/components/mcp/endpoint';
import {
  changedTools,
  enabledMap,
  filterGroups,
  filterTools,
  groupState,
  groupTools,
  groupsAllTools,
  isDirty,
  resetToDefaults,
  setAllTools,
  toolKey,
  visibleTools,
  type ToolEntry,
} from '@/components/mcp/tools-model';

function makeTool(partial: Partial<ToolEntry> & { name: string }): ToolEntry {
  return {
    title: partial.name,
    label: partial.name,
    description: '',
    category: 'content',
    permission: 'read',
    risk: '',
    riskKind: '',
    riskNotes: '',
    scopes: [],
    mcpExposed: true,
    defaultEnabled: false,
    enabled: false,
    available: true,
    dependencyAvailable: true,
    unavailableReason: '',
    lastUsedAt: '',
    settingsHash: '',
    ...partial,
  };
}

const tools: ToolEntry[] = [
  makeTool({ name: 'list_items', enabled: true, defaultEnabled: true, category: 'content' }),
  makeTool({ name: 'get_item', enabled: false, description: '按 id 查询' }),
  makeTool({ name: 'admin_hidden', mcpExposed: false }),
  makeTool({
    name: 'search',
    enabled: true,
    finalName: 'github__search',
    serverId: 2,
    toolName: 'search',
    memberEnabled: false,
    available: false,
  }),
];

describe('tool draft model', () => {
  it('hides management-only tools and keys by final name', () => {
    expect(visibleTools(tools).map(toolKey)).toEqual(['list_items', 'get_item', 'github__search']);
    expect(toolKey(tools[3])).toBe('github__search');
  });

  it('builds enabled map and diff only changed switches', () => {
    const draft = enabledMap(visibleTools(tools));
    expect(draft).toEqual({ list_items: true, get_item: false, github__search: true });
    draft.get_item = true;
    expect(isDirty(draft, { list_items: true, get_item: false, github__search: true })).toBe(true);
    const changes = changedTools(visibleTools(tools), draft);
    expect(changes).toEqual([
      { name: 'get_item', toolName: 'get_item', serverId: undefined, enabled: true },
    ]);
  });

  it('supports bulk toggles and defaults reset', () => {
    const entries = visibleTools(tools);
    expect(setAllTools({}, entries, true)).toEqual({
      list_items: true,
      get_item: true,
      github__search: true,
    });
    expect(resetToDefaults(entries)).toEqual({
      list_items: true,
      get_item: false,
      github__search: false,
    });
  });
});

describe('tool filtering and grouping', () => {
  it('filters by query and enabled-only without touching draft', () => {
    const draft = { list_items: true, get_item: false, github__search: true };
    expect(filterTools(visibleTools(tools), '查询', false, draft).map(toolKey)).toEqual([
      'get_item',
    ]);
    expect(filterTools(visibleTools(tools), '', true, draft).map(toolKey)).toEqual([
      'list_items',
      'github__search',
    ]);
  });

  it('groups builtin tools by category order and aggregation by member', () => {
    const groups = groupTools({ type: 'server', id: 0, name: 'subdeck' }, visibleTools(tools), [
      { key: 'content', name: '内容' },
      { key: 'admin', name: '管理' },
    ]);
    expect(groups.map((group) => group.key)).toEqual(['content']);
    const aggregation = groupTools(
      { type: 'aggregation', id: 9, name: 'agg' },
      visibleTools(tools),
      [],
    );
    expect(aggregation.map((group) => group.key)).toEqual(['members', '2']);
  });
});

describe('tool prefix grouping', () => {
  it('groups external tools by __ prefix with other last and sorted members', () => {
    const external = [
      makeTool({ name: 'update__c', enabled: true }),
      makeTool({ name: 'get__b' }),
      makeTool({ name: 'plain' }),
      makeTool({ name: 'get__a' }),
    ];
    const groups = groupTools({ type: 'server', id: 2, name: 'ext' }, external, []);
    expect(groups.map((group) => group.label)).toEqual(['get', 'update', '其他']);
    expect(groups[0].tools.map(toolKey)).toEqual(['get__a', 'get__b']);
    expect(groups[2].description).toBe('未按 __ 前缀分组的工具。');
  });

  it('filters only rendered tools while group toggles keep allTools', () => {
    const groups = groupTools(
      { type: 'server', id: 2, name: 'ext' },
      [
        makeTool({ name: 'get__a', enabled: true }),
        makeTool({ name: 'get__b' }),
        makeTool({ name: 'plain' }),
      ],
      [],
    );
    const draft = { get__a: true, get__b: false, plain: false };
    const filtered = filterGroups(groups, draft, 'get__a', false);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].tools.map(toolKey)).toEqual(['get__a']);
    expect(filtered[0].allTools.map(toolKey)).toEqual(['get__a', 'get__b']);
    expect(groupState(filtered[0], draft)).toEqual({
      checked: 'indeterminate',
      enabledCount: 1,
      totalCount: 2,
    });
    expect(groupsAllTools(groups).map(toolKey)).toEqual(['get__a', 'get__b', 'plain']);
  });
});

describe('tool save payload', () => {
  it('uses name-keyed object for servers', () => {
    expect(
      buildToolSavePayload({ type: 'server', id: 2, name: 'x' }, [
        { name: 'a', enabled: true },
        { name: 'b', enabled: false },
      ]),
    ).toEqual({ tools: { a: true, b: false } });
  });

  it('uses serverId/toolName array for aggregations', () => {
    expect(
      buildToolSavePayload({ type: 'aggregation', id: 3, name: 'agg' }, [
        { name: 'prefix__a', toolName: 'a', serverId: 7, enabled: true },
      ]),
    ).toEqual({ tools: [{ serverId: 7, toolName: 'a', enabled: true }] });
  });
});
