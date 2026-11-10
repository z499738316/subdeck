import { describe, expect, it } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import {
  buildUpdatePayload,
  formFromResource,
  isEditorDirty,
  tokenActionFor,
  tokenEnabledError,
  tokenErrorMessage,
  validateEditorForm,
} from './editor-schema';

function detail(partial: Partial<ResourceDetail> = {}): ResourceDetail {
  return {
    id: 7,
    slug: 'demo',
    name: '演示资源',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: true,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    publicPath: '/raw/demo.txt',
    stats: {},
    content: 'abc\n',
    ...partial,
  };
}

describe('formFromResource', () => {
  it('把秒级来源间隔换算为分钟并保留默认值', () => {
    const form = formFromResource(
      detail({ sourceInterval: 7200, sourceAutoUpdate: undefined as never }),
    );
    expect(form.sourceIntervalMinutes).toBe(120);
    expect(form.sourceAutoUpdate).toBe(true);
    expect(form.interval).toBe(86400);
    expect(form.enabled).toBe(true);
  });

  it('来源间隔小于 5 分钟时抬到下限，缺失时回退 60 分钟', () => {
    expect(formFromResource(detail({ sourceInterval: 60 })).sourceIntervalMinutes).toBe(5);
    expect(formFromResource(detail({ sourceInterval: 0 })).sourceIntervalMinutes).toBe(60);
  });

  it('停用资源保持 enabled=false', () => {
    expect(formFromResource(detail({ enabled: false })).enabled).toBe(false);
  });
});

describe('validateEditorForm', () => {
  function form(partial: Record<string, unknown> = {}) {
    return { ...formFromResource(detail()), ...partial } as ReturnType<typeof formFromResource>;
  }

  it('名称必填且不能超过 80 字', () => {
    expect(validateEditorForm(form({ name: '  ' })).name).toBe('名称不能为空');
    expect(validateEditorForm(form({ name: 'x'.repeat(81) })).name).toBe('名称不能超过 80 个字符');
    expect(validateEditorForm(form({ name: 'x'.repeat(80) })).name).toBeUndefined();
  });

  it('来源地址必须是 http(s) 且不含凭据', () => {
    expect(
      validateEditorForm(form({ sourceUrl: 'https://u:p@example.com/a' })).sourceUrl,
    ).toContain('不能包含用户名或密码');
    expect(validateEditorForm(form({ sourceUrl: 'ftp://example.com/a' })).sourceUrl).toContain(
      'http(s)',
    );
    expect(
      validateEditorForm(form({ sourceUrl: 'https://example.com/a' })).sourceUrl,
    ).toBeUndefined();
    expect(validateEditorForm(form({ sourceUrl: '' })).sourceUrl).toBeUndefined();
  });

  it('校验拉取与来源间隔的边界', () => {
    expect(validateEditorForm(form({ interval: 59 })).interval).toContain('60–2592000');
    expect(validateEditorForm(form({ interval: 2592001 })).interval).toContain('60–2592000');
    expect(validateEditorForm(form({ sourceIntervalMinutes: 4 })).sourceIntervalMinutes).toContain(
      '5–43200',
    );
    expect(
      validateEditorForm(form({ sourceIntervalMinutes: 43201 })).sourceIntervalMinutes,
    ).toContain('5–43200');
    expect(validateEditorForm(form({ interval: 60, sourceIntervalMinutes: 5 }))).toEqual({});
  });
});

describe('tokenErrorMessage 与 tokenActionFor', () => {
  it('校验新密钥长度与空白', () => {
    expect(tokenErrorMessage('')).toBe('请输入新的访问密钥');
    expect(tokenErrorMessage('12345')).toBe('访问密钥至少需要 6 个字符');
    expect(tokenErrorMessage('abc def')).toBe('访问密钥不能包含空白字符');
    expect(tokenErrorMessage('abcdef')).toBeNull();
  });

  it('D-1：开关关闭时清除已存密钥，否则保持', () => {
    expect(tokenActionFor(false, true, '')).toEqual({ kind: 'clear' });
    expect(tokenActionFor(false, false, 'anything')).toEqual({ kind: 'keep' });
    expect(tokenActionFor(true, true, '')).toEqual({ kind: 'keep' });
    expect(tokenActionFor(true, true, '  new-secret  ')).toEqual({
      kind: 'set',
      value: 'new-secret',
    });
  });

  it('D-1：开关开启但既无已存密钥也无新密钥时阻止保存', () => {
    expect(
      tokenEnabledError({ enabled: true, hasStored: false, newToken: '', rotating: false }),
    ).toBe('已启用访问密钥，请填写密钥或关闭开关');
    expect(
      tokenEnabledError({ enabled: true, hasStored: true, newToken: '', rotating: false }),
    ).toBeNull();
    expect(
      tokenEnabledError({
        enabled: true,
        hasStored: true,
        newToken: 'new-secret',
        rotating: false,
      }),
    ).toBeNull();
    expect(
      tokenEnabledError({ enabled: false, hasStored: false, newToken: '', rotating: false }),
    ).toBeNull();
    expect(
      tokenEnabledError({ enabled: true, hasStored: true, newToken: '', rotating: true }),
    ).toBe('请输入新的访问密钥');
    expect(
      tokenEnabledError({ enabled: true, hasStored: false, newToken: '12345', rotating: false }),
    ).toBe('访问密钥至少需要 6 个字符');
  });
});

describe('buildUpdatePayload', () => {
  it('keep 时不携带 accessToken，来源间隔按秒提交', () => {
    const payload = buildUpdatePayload({
      resource: detail(),
      form: formFromResource(detail({ sourceInterval: 3600 })),
      content: 'abc',
    });
    expect(payload.revision).toBe(3);
    expect(payload.sourceInterval).toBe(3600);
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload).not.toHaveProperty('force');
    expect(payload.content).toBe('abc');
  });

  it('clear 写空字符串，set 写入去掉首尾空白的值', () => {
    const base = { resource: detail(), form: formFromResource(detail()), content: '' };
    expect(buildUpdatePayload({ ...base, tokenAction: { kind: 'clear' } }).accessToken).toBe('');
    expect(
      buildUpdatePayload({ ...base, tokenAction: { kind: 'set', value: '  s3cret ' } }).accessToken,
    ).toBe('s3cret');
  });

  it('force 只显式开启时附加', () => {
    const base = { resource: detail(), form: formFromResource(detail()), content: '' };
    expect(buildUpdatePayload({ ...base, force: true }).force).toBe(true);
    expect(buildUpdatePayload({ ...base, force: false })).not.toHaveProperty('force');
  });
});

describe('isEditorDirty', () => {
  it('内容或字段变化才算脏', () => {
    const resource = detail();
    const form = formFromResource(resource);
    expect(isEditorDirty(form, resource, 'abc\n')).toBe(false);
    expect(isEditorDirty(form, resource, 'abc\nextra')).toBe(true);
    expect(isEditorDirty({ ...form, name: '改过' }, resource, 'abc\n')).toBe(true);
  });
});
