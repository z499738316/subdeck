import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import {
  buildSubmitValues,
  fieldErrorsOf,
  initialDraft,
  type ConfigDraft,
} from './plugin-config-model';

const schema = [
  { key: 'name', label: '名称', type: 'string' as const, required: true },
  { key: 'token', label: '令牌', type: 'password' as const, required: true },
  { key: 'extra', label: '可选', type: 'password' as const },
  { key: 'count', label: '数量', type: 'number' as const, required: false, default: 2 },
  { key: 'enabled', label: '启用', type: 'boolean' as const, required: false, default: true },
  { key: 'tags', label: '标签', type: 'list' as const, required: false, default: ['a'] },
];

const view = {
  schema,
  values: { name: 'demo', count: 3, enabled: false, tags: ['x'] },
  secrets: { token: { isSet: true }, extra: { isSet: false } },
  configReload: 'live' as const,
};

describe('插件配置表单模型', () => {
  it('initialDraft 按 schema 初始化值、默认值与密码保留/编辑状态', () => {
    const draft = initialDraft(view);
    expect(draft.values).toEqual({ name: 'demo', count: 3, enabled: false, tags: ['x'] });
    expect(draft.passwords.token).toEqual({ mode: 'keep', value: '' });
    expect(draft.passwords.extra).toEqual({ mode: 'edit', value: '' });
    const empty = initialDraft({
      ...view,
      values: {},
      secrets: { token: { isSet: false }, extra: { isSet: false } },
    });
    expect(empty.values).toEqual({ name: '', count: undefined, enabled: true, tags: ['a'] });
    expect(empty.passwords.token.mode).toBe('edit');
  });

  it('buildSubmitValues：保留密码省略、编辑提交、清除传 null，列表去空 trim，数字/布尔/空串处理', () => {
    const draft: ConfigDraft = {
      values: { name: 'demo', count: 5, enabled: true, tags: [' x ', '', 'y'] },
      passwords: {
        token: { mode: 'keep', value: 'ignored' },
        extra: { mode: 'edit', value: 'new-secret' },
      },
    };
    expect(buildSubmitValues(schema, draft)).toEqual({
      name: 'demo',
      extra: 'new-secret',
      count: 5,
      enabled: true,
      tags: ['x', 'y'],
    });
    const clearDraft: ConfigDraft = {
      values: { name: '', count: '' as unknown as number, enabled: false, tags: [] },
      passwords: {
        token: { mode: 'clear', value: '' },
        extra: { mode: 'keep', value: '' },
      },
    };
    expect(buildSubmitValues(schema, clearDraft)).toEqual({
      token: null,
      enabled: false,
      tags: [],
    });
  });

  it('fieldErrorsOf 按路径末段映射 ApiError 字段错误', () => {
    const error = new ApiError({
      status: 422,
      code: 'config_invalid',
      message: '配置校验失败',
      fieldErrors: [
        { path: 'body.values.name', message: '必填项不能为空' },
        { path: 'body.values.tags', message: '第 1 项无效' },
      ],
      requestId: 'r1',
    });
    expect(fieldErrorsOf(error)).toEqual({ name: '必填项不能为空', tags: '第 1 项无效' });
    expect(fieldErrorsOf(new Error('x'))).toEqual({});
  });
});
