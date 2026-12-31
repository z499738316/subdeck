import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AggregateListResponse } from '@/lib/contracts/generated';
import type { Aggregate, JsonObject } from '@/pages/aggregates/aggregate-types';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { createAggregateForm } from './aggregate-model';
import { deleteAggregateEditor, saveAggregateEditor } from './aggregate-editor-actions';
import { toast } from '@/lib/toast';

const mocks = vi.hoisted(() => ({
  updateAggregate: vi.fn(),
  createAggregate: vi.fn(),
  deleteAggregate: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: mocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const queryClient = new QueryClient();

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 41,
    slug: 'rules-demo',
    name: '规则聚合',
    kind: 'rules',
    collection: 'default',
    config: {},
    ruleIds: [1],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 3,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    subscriptions: [],
    publicPath: '/rules/rules-demo',
    hasAccessToken: false,
    stats: {},
    ...overrides,
  };
}

type SaveArgs = Parameters<typeof saveAggregateEditor>[0];

function saveOptions(
  form: SaveArgs['form'],
  existing: Aggregate,
  overrides: Partial<SaveArgs> = {},
): SaveArgs {
  return {
    form,
    existing,
    queryClient,
    navigate: vi.fn(),
    onOpenChange: vi.fn(),
    setSaving: vi.fn(),
    setErrors: vi.fn(),
    setDirty: vi.fn(),
    setConflictOpen: vi.fn(),
    ...overrides,
  };
}

function seedListRevision(existing: Aggregate, revision: number) {
  queryClient.setQueryData<AggregateListResponse>(queryKeys.aggregates, {
    data: [{ ...existing, revision }],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    meta: {
      formats: [],
      stats: { total: 1, enabled: 1, protected: 0, expired: 0, kinds: { rules: 1 } },
    },
  } as AggregateListResponse);
}

beforeEach(() => {
  mocks.updateAggregate.mockReset();
  mocks.createAggregate.mockReset();
  mocks.deleteAggregate.mockReset();
});

describe('saveAggregateEditor 契约与 If-Match', () => {
  it('更新带 revision；读取 data.aggregate 与 data.warnings', async () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    form.tokenEnabled = false;
    form.tokenKind = 'clear';
    mocks.updateAggregate.mockResolvedValue({
      data: { aggregate: { ...existing, revision: 4 }, warnings: ['已更新'] },
    });
    const options = saveOptions(form, existing);

    await saveAggregateEditor(options);

    expect(mocks.updateAggregate).toHaveBeenCalledTimes(1);
    expect(mocks.updateAggregate.mock.calls[0][0]).toBe(existing.id);
    const payload = mocks.updateAggregate.mock.calls[0][1] as JsonObject;
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload).not.toHaveProperty('revision');
    expect(payload).not.toHaveProperty('force');
    expect(mocks.updateAggregate.mock.calls[0][2]).toBe(3);
    expect(options.onOpenChange).toHaveBeenCalledWith(false);
    expect(options.setDirty).toHaveBeenCalledWith(false);
  });

  it('冲突重试使用列表缓存的最新 revision，body 仍不含 force', async () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    seedListRevision(existing, 9);
    mocks.updateAggregate.mockResolvedValue({
      data: { aggregate: { ...existing, revision: 10 }, warnings: [] },
    });
    const options = saveOptions(form, existing, { conflictRetry: true });

    await saveAggregateEditor(options);

    const payload = mocks.updateAggregate.mock.calls[0][1] as JsonObject;
    expect(payload).not.toHaveProperty('force');
    expect(payload).not.toHaveProperty('revision');
    expect(mocks.updateAggregate.mock.calls[0][2]).toBe(9);
  });

  it('412 视为冲突，不写入普通错误', async () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    mocks.updateAggregate.mockRejectedValue(
      new ApiError({ message: '版本已变化', status: 412, code: 'precondition_failed' }),
    );
    const options = saveOptions(form, existing);

    await saveAggregateEditor(options);

    expect(options.setConflictOpen).toHaveBeenCalledWith(true);
    expect(options.setErrors).toHaveBeenLastCalledWith([]);
    expect(options.onOpenChange).not.toHaveBeenCalled();
  });
});

describe('saveAggregateEditor 字段与删除', () => {
  it('客户端校验失败时展示错误、toast 首条且不发请求', async () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    form.name = '';
    const options = saveOptions(form, existing);

    await saveAggregateEditor(options);

    expect(options.setErrors).toHaveBeenCalledWith(['名称不能为空']);
    expect(toast.error).toHaveBeenCalledWith('名称不能为空');
    expect(mocks.updateAggregate).not.toHaveBeenCalled();
  });

  it('字段错误按 fieldErrors[].message 展示', async () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    mocks.updateAggregate.mockRejectedValue(
      new ApiError({
        message: '请求参数校验未通过',
        status: 422,
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.name', message: '名称不能为空' }],
      }),
    );
    const options = saveOptions(form, existing);

    await saveAggregateEditor(options);

    expect(options.setErrors).toHaveBeenCalledWith(['名称不能为空']);
  });

  it('删除带 revision', async () => {
    const existing = aggregate();
    const options = {
      existing,
      queryClient,
      onOpenChange: vi.fn(),
      setDeleting: vi.fn(),
      setDeleteOpen: vi.fn(),
      setDirty: vi.fn(),
    };
    await deleteAggregateEditor(options);
    expect(mocks.deleteAggregate).toHaveBeenCalledWith(existing.id, 3);
  });
});
describe('规则聚合成员顺序保存', () => {
  it('调整成员顺序后保存：payload.ruleIds 为新数组且 If-Match 走第三参', async () => {
    const existing = aggregate({ ruleIds: [1, 2] });
    const form = createAggregateForm(existing);
    form.ruleIds = [3, 2, 1];
    mocks.updateAggregate.mockResolvedValue({
      data: { aggregate: { ...existing, ruleIds: [3, 2, 1], revision: 4 }, warnings: [] },
    });
    const options = saveOptions(form, existing);

    await saveAggregateEditor(options);

    const payload = mocks.updateAggregate.mock.calls[0][1] as JsonObject;
    expect(payload.ruleIds).toEqual([3, 2, 1]);
    expect(payload).not.toHaveProperty('force');
    expect(payload).not.toHaveProperty('rulePolicies');
    expect(mocks.updateAggregate.mock.calls[0][2]).toBe(3);
  });
});

describe('saveAggregateEditor 完整配置 422 行错误', () => {
  it('解析 templates.<client> 路径透传 setter，错误列表保留全部 message', async () => {
    const existing = aggregate({ kind: 'substore', subscriptions: ['节点'], ruleIds: [] });
    const form = createAggregateForm(existing);
    form.name = '订阅';
    mocks.updateAggregate.mockRejectedValue(
      new ApiError({
        message: '请求参数校验未通过',
        status: 422,
        code: 'validation_failed',
        fieldErrors: [
          { path: 'body.config.fullConfig.templates.mihomo', message: '地址格式无效' },
          { path: 'config.fullConfig.templates.loon', message: '地址过长（最多 2048 个字符）' },
          { path: 'body.config.fullConfig', message: '完整配置无效' },
          { path: 'body.name', message: '名称重复' },
        ],
      }),
    );
    const setFullConfigRowErrors = vi.fn();
    const options = saveOptions(form, existing, { setFullConfigRowErrors });
    await saveAggregateEditor(options);
    expect(setFullConfigRowErrors).toHaveBeenLastCalledWith({
      mihomo: '地址格式无效',
      loon: '地址过长（最多 2048 个字符）',
    });
    expect(options.setErrors).toHaveBeenCalledWith([
      '地址格式无效',
      '地址过长（最多 2048 个字符）',
      '完整配置无效',
      '名称重复',
    ]);
  });
});
