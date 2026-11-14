import { describe, expect, it } from 'vitest';
import { buildReadOnlyPreset, nameTokens, readOnlyState } from '@/components/mcp/tools-readonly';
import type { ToolEntry } from '@/components/mcp/tools-model';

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

describe('read-only detection', () => {
  it('treats an explicit annotation as authoritative', () => {
    expect(
      readOnlyState(makeTool({ name: 'delete_file', annotations: { readOnlyHint: true } })),
    ).toBe('declared');
    expect(
      readOnlyState(makeTool({ name: 'get_user', annotations: { readOnlyHint: false } })),
    ).toBe('none');
  });

  it('maps declared risk kinds before falling back to names', () => {
    expect(readOnlyState(makeTool({ name: 'anything', riskKind: 'read' }))).toBe('declared');
    expect(readOnlyState(makeTool({ name: 'get_user', riskKind: 'network' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'get_user', riskKind: 'write' }))).toBe('none');
  });

  it('infers read-only names with exact token matching', () => {
    expect(readOnlyState(makeTool({ name: 'getUserInfo' }))).toBe('inferred');
    expect(readOnlyState(makeTool({ name: 'list_items' }))).toBe('inferred');
    expect(readOnlyState(makeTool({ name: 'target' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'widget' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'setting' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'getter' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'forget' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'delete_file' }))).toBe('none');
    expect(readOnlyState(makeTool({ name: 'get_or_create' }))).toBe('none');
  });

  it('splits camelCase and separators into name tokens', () => {
    expect(nameTokens('getUserInfo')).toEqual(['get', 'user', 'info']);
    expect(nameTokens('list-items')).toEqual(['list', 'items']);
  });
});

describe('read-only preset', () => {
  it('selects declared and inferred tools and counts unavailable ones', () => {
    const tools = [
      makeTool({ name: 'get_user', annotations: { readOnlyHint: true } }),
      makeTool({ name: 'list_items' }),
      makeTool({ name: 'update_item' }),
      makeTool({ name: 'fetch_remote', riskKind: 'read', available: false }),
      makeTool({ name: 'web_search', riskKind: 'network' }),
    ];
    const result = buildReadOnlyPreset(tools);
    expect(result.draft).toEqual({
      get_user: true,
      list_items: true,
      update_item: false,
      fetch_remote: true,
      web_search: false,
    });
    expect(result.declared).toBe(2);
    expect(result.inferred).toBe(1);
    expect(result.selected).toBe(3);
    expect(result.unavailable).toBe(1);
  });
});
