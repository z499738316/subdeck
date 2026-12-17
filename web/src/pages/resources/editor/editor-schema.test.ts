import { describe, expect, it } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import {
  buildUpdatePayload,
  formFromResource,
  isEditorDirty,
  validateEditorForm,
} from './editor-schema';

function detail(partial: Partial<ResourceView> = {}): ResourceView {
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

  it('来源间隔缺失或非法时回退 6 小时（360 分钟）', () => {
    expect(formFromResource(detail({ sourceInterval: 60 })).sourceIntervalMinutes).toBe(360);
    expect(formFromResource(detail({ sourceInterval: 0 })).sourceIntervalMinutes).toBe(360);
    expect(formFromResource(detail({ sourceInterval: 0 })).sourceIntervalMinutes).toBe(360);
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

describe('buildUpdatePayload', () => {
  it('资源保存不再提交 accessToken；修订号走 ETag 而非请求体', () => {
    const payload = buildUpdatePayload({
      resource: detail(),
      form: formFromResource(detail({ sourceInterval: 3600 })),
      content: 'abc',
    });
    expect(payload).not.toHaveProperty('revision');
    expect(payload.sourceInterval).toBe(3600);
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload).not.toHaveProperty('tokenAction');
    expect(payload).not.toHaveProperty('force');
    expect(payload).not.toHaveProperty('override');
    expect(payload.content).toBe('abc');
  });

  it('force 不再写入请求体（3.0 用 If-Match 前置条件）', () => {
    const base = { resource: detail(), form: formFromResource(detail()), content: '' };
    expect(buildUpdatePayload({ ...base, force: true })).not.toHaveProperty('force');
    expect(buildUpdatePayload({ ...base, force: false })).not.toHaveProperty('force');
    expect(buildUpdatePayload({ ...base, force: true })).not.toHaveProperty('override');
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
