import { describe, expect, it } from 'vitest';
import type { KeyValueRow } from '@/components/common/key-value-editor';
import { asMember } from './aggregation-model';
import {
  buildMemberPayload,
  buildPairPayload,
  initMemberForm,
  type MemberFormState,
} from './member-model';

function member(partial: Record<string, unknown> = {}) {
  return asMember({
    serverId: 7,
    id: 7,
    aggregationId: 1,
    name: 'GitHub',
    slug: 'github',
    transport: 'stdio',
    enabled: true,
    envKeys: ['GITHUB_TOKEN'],
    headerKeys: [],
    timeout: 60,
    ...partial,
  });
}

function stdioForm(partial: Partial<MemberFormState> = {}): MemberFormState {
  return {
    ...initMemberForm(null),
    name: 'GitHub',
    slug: 'github',
    command: 'npx',
    argsText: '-y\nserver-github',
    envRows: [{ key: 'GITHUB_TOKEN', value: 'secret' }],
    ...partial,
  };
}

describe('member payload', () => {
  it('creates a stdio member with command, args and env', () => {
    const result = buildMemberPayload(stdioForm(), null);
    expect(result.errors).toEqual({});
    expect(result.payload).toMatchObject({
      name: 'GitHub',
      slug: 'github',
      transport: 'stdio',
      enabled: true,
      timeout: 60,
      command: 'npx',
      args: ['-y', 'server-github'],
      env: [{ key: 'GITHUB_TOKEN', value: 'secret' }],
    });
    expect(result.payload.url).toBeUndefined();
    expect(result.payload.headers).toBeUndefined();
  });

  it('omits untouched config when editing an existing member', () => {
    const initial = member();
    const form = {
      ...initMemberForm(initial),
      name: 'GitHub',
      slug: 'github',
    };
    const result = buildMemberPayload(form, initial);
    expect(result.payload.name).toBe('GitHub');
    expect(result.payload.command).toBeUndefined();
    expect(result.payload.args).toBeUndefined();
    expect(result.payload.env).toEqual([{ key: 'GITHUB_TOKEN' }]);
  });

  it('builds a remote member payload with headers and private flag', () => {
    const form = {
      ...initMemberForm(null),
      name: 'Weather',
      slug: 'weather',
      transport: 'http' as const,
      url: 'https://example.com/mcp',
      allowPrivate: true,
      headerRows: [{ key: 'Authorization', value: 'Bearer x' }],
    };
    const result = buildMemberPayload(form, null);
    expect(result.payload).toMatchObject({
      transport: 'http',
      url: 'https://example.com/mcp',
      allowPrivate: true,
      headers: [{ key: 'Authorization', value: 'Bearer x' }],
    });
  });

  it('rejects invalid timeout and slug values', () => {
    const result = buildMemberPayload(stdioForm({ timeout: '0', slug: 'Bad Slug' }), null);
    expect(result.errors.timeout).toContain('超时');
    expect(result.errors.slug).toContain('slug');
  });
});

describe('member env/header pair semantics', () => {
  const rows: KeyValueRow[] = [
    { key: 'KEEP', value: '', hasValue: true },
    { key: 'REPLACE', value: 'new' },
    { key: 'NEW', value: 'value' },
  ];

  it('keeps, replaces and adds values in one payload', () => {
    const result = buildPairPayload(rows, ['KEEP', 'REPLACE'], ['CLEAR'], '环境变量', false);
    expect(result.error).toBeNull();
    expect(result.pairs).toEqual([
      { key: 'KEEP' },
      { key: 'REPLACE', value: 'new' },
      { key: 'NEW', value: 'value' },
      { key: 'CLEAR', remove: true },
    ]);
  });

  it('rejects duplicate keys and missing values', () => {
    expect(
      buildPairPayload(
        [
          { key: 'A', value: '1' },
          { key: 'a', value: '2' },
        ],
        [],
        [],
        '请求头',
        true,
      ).error,
    ).toContain('重复');
    expect(buildPairPayload([{ key: 'A', value: '' }], [], [], '环境变量', false).error).toContain(
      '不能为空',
    );
  });
});
