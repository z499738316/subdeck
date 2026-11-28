import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, JsonObject } from '@/lib/api-types';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { createAggregateForm } from './aggregate-model';
import { deleteAggregateEditor, saveAggregateEditor } from './aggregate-editor-actions';

const mocks = vi.hoisted(() => ({
  updateAggregate: vi.fn(),
  createAggregate: vi.fn(),
  deleteAggregate: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: mocks }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
    cachedAt: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    subscriptions: [],
    publicPath: '/rules/rules-demo',
    // 非 profile 聚合后端不下发 hasAccessToken，密钥只存在于 vault。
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
    force: false,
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

beforeEach(() => {
  mocks.updateAggregate.mockReset();
  mocks.createAggregate.mockReset();
  mocks.deleteAggregate.mockReset();
  secretVault.clear();
});

describe('saveAggregateEditor 密钥 vault 生命周期（N4）', () => {
  it('清除成功后才从 vault 删除旧密钥', async () => {
    const existing = aggregate();
    secretVault.set(aggregateSecretKey(existing.id), 'old-secret');
    const form = createAggregateForm(existing);
    form.tokenEnabled = false;
    form.tokenKind = 'clear';
    mocks.updateAggregate.mockResolvedValue({
      aggregate: { ...existing, accessToken: '' },
    });

    await saveAggregateEditor(saveOptions(form, existing));

    expect(mocks.updateAggregate).toHaveBeenCalledTimes(1);
    const payload = mocks.updateAggregate.mock.calls[0][1] as JsonObject;
    expect(payload.accessToken).toBe('');
    expect(secretVault.has(aggregateSecretKey(existing.id))).toBe(false);
  });

  it('保存失败时不删除 vault 里的旧密钥', async () => {
    const existing = aggregate();
    secretVault.set(aggregateSecretKey(existing.id), 'old-secret');
    const form = createAggregateForm(existing);
    form.tokenEnabled = false;
    form.tokenKind = 'clear';
    mocks.updateAggregate.mockRejectedValue(new Error('network down'));
    const options = saveOptions(form, existing);

    await saveAggregateEditor(options);

    expect(secretVault.get(aggregateSecretKey(existing.id))).toBe('old-secret');
    expect(options.setErrors).toHaveBeenCalled();
    expect(options.onOpenChange).not.toHaveBeenCalled();
  });

  it('轮换成功后用本次提交的新密钥更新 vault，即使响应不回显 token', async () => {
    const existing = aggregate();
    secretVault.set(aggregateSecretKey(existing.id), 'old-secret');
    const form = createAggregateForm(existing);
    form.tokenKind = 'set';
    form.tokenValue = '  new-secret  ';
    mocks.updateAggregate.mockResolvedValue({ aggregate: { ...existing } });

    await saveAggregateEditor(saveOptions(form, existing));

    expect(secretVault.get(aggregateSecretKey(existing.id))).toBe('new-secret');
  });
});

describe('deleteAggregateEditor 密钥 vault 生命周期（N4）', () => {
  it('删除聚合成功后清理 vault', async () => {
    const existing = aggregate();
    secretVault.set(aggregateSecretKey(existing.id), 'old-secret');
    mocks.deleteAggregate.mockResolvedValue({ ok: true });

    await deleteAggregateEditor({
      existing,
      queryClient,
      onOpenChange: vi.fn(),
      setDeleting: vi.fn(),
      setDeleteOpen: vi.fn(),
      setDirty: vi.fn(),
    });

    expect(secretVault.has(aggregateSecretKey(existing.id))).toBe(false);
  });
});

describe('saveAggregateEditor 文件聚合校验', () => {
  function fileForm() {
    const form = createAggregateForm(null, 'file');
    form.name = '文件聚合';
    return form;
  }

  it('空选择被本地校验拦截且不发请求', async () => {
    const options = saveOptions(fileForm(), aggregate({ kind: 'file' }));
    await saveAggregateEditor(options);
    expect(options.setErrors).toHaveBeenCalledWith(
      expect.arrayContaining(['请至少选择一个 OPML 资源']),
    );
    expect(mocks.updateAggregate).not.toHaveBeenCalled();
    expect(mocks.createAggregate).not.toHaveBeenCalled();
  });

  it('已删除资源阻断保存；缺失 resources 时不误判', async () => {
    const form = fileForm();
    form.fileResourceIds = [404];
    const blocked = saveOptions(form, aggregate({ kind: 'file' }), { resources: [] });
    await saveAggregateEditor(blocked);
    expect(blocked.setErrors).toHaveBeenCalledWith(
      expect.arrayContaining(['该资源已删除，保存前请移除。']),
    );
    expect(mocks.updateAggregate).not.toHaveBeenCalled();

    const unknown = saveOptions(form, aggregate({ kind: 'file' }), { resources: null });
    mocks.updateAggregate.mockResolvedValue({
      aggregate: { ...aggregate({ kind: 'file' }), config: { format: 'opml', resourceIds: [404] } },
    });
    await saveAggregateEditor(unknown);
    expect(mocks.updateAggregate).toHaveBeenCalledTimes(1);
  });

  it('保存载荷使用去重保序的 resourceIds 与文件 format', async () => {
    const form = fileForm();
    form.fileResourceIds = [5, 2, 5];
    mocks.updateAggregate.mockResolvedValue({
      aggregate: {
        ...aggregate({ kind: 'file' }),
        config: { format: 'opml', resourceIds: [5, 2] },
      },
    });
    await saveAggregateEditor(saveOptions(form, aggregate({ kind: 'file' })));
    const payload = mocks.updateAggregate.mock.calls[0][1] as JsonObject;
    expect(payload.config).toEqual({ format: 'opml', resourceIds: [5, 2] });
  });
});

describe('saveAggregateEditor AI 聚合校验', () => {
  function aiForm() {
    const form = createAggregateForm(null, 'ai');
    form.name = 'AI 聚合';
    return form;
  }

  it('无目标时本地阻断且不发请求', async () => {
    const options = saveOptions(aiForm(), aggregate({ kind: 'ai' }));
    await saveAggregateEditor(options);
    expect(options.setErrors).toHaveBeenCalledWith(expect.arrayContaining(['请至少添加一个目标']));
    expect(mocks.updateAggregate).not.toHaveBeenCalled();
  });

  it('已加载资源中目标失效时阻断并给出序号', async () => {
    const form = aiForm();
    form.aiTargets = [
      { resourceId: 61, model: 'chat-a', type: 'chat', priority: '10', weight: '10' },
    ];
    const options = saveOptions(form, aggregate({ kind: 'ai' }), { resources: [] });
    await saveAggregateEditor(options);
    expect(options.setErrors).toHaveBeenCalledWith(
      expect.arrayContaining(['目标 #1：资源已删除或不是 AI 模型，保存前请移除或修复']),
    );
    expect(mocks.updateAggregate).not.toHaveBeenCalled();
  });

  it('资源未加载时只做形状校验，交给服务端终检', async () => {
    const form = aiForm();
    form.aiTargets = [
      { resourceId: 61, model: 'chat-a', type: 'chat', priority: '10', weight: '10' },
    ];
    mocks.updateAggregate.mockResolvedValue({
      aggregate: { ...aggregate({ kind: 'ai' }), config: { mode: 'primary_backup', targets: [] } },
    });
    const options = saveOptions(form, aggregate({ kind: 'ai' }), { resources: null });
    await saveAggregateEditor(options);
    expect(mocks.updateAggregate).toHaveBeenCalledTimes(1);
  });
});
