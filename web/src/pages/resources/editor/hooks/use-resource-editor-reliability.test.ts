import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { useResourceEditor } from './use-resource-editor';

const mocks = vi.hoisted(() => ({ updateResource: vi.fn(), resource: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  api: { updateResource: mocks.updateResource, resource: mocks.resource },
}));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function resource(overrides: Partial<ResourceView> = {}): ResourceView {
  return {
    id: 7,
    slug: 'opml-demo',
    name: '演示清单',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    stats: {},
    content: '',
    ...overrides,
  };
}

const reload = vi.fn(async () => undefined);

afterEach(() => {
  mocks.updateResource.mockReset();
  mocks.resource.mockReset();
  toastMocks.error.mockReset();
  vi.clearAllMocks();
});

describe('资源编辑器保存错误映射（R1/R19）', () => {
  it('body.slug 422 映射到内部标识字段并保留表单与内容', async () => {
    const current = resource({ content: 'old content' });
    mocks.updateResource.mockRejectedValueOnce(
      new ApiError({
        message: '请求参数校验未通过',
        status: 422,
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.slug', message: '公开链接创建后不可修改' }],
      }),
    );
    const { result } = renderHook(() => useResourceEditor(current, reload));
    act(() => result.current.patch({ name: '新名称' }));
    act(() => result.current.setContent('new content'));
    let saved = true;
    await act(async () => {
      saved = await result.current.save();
    });
    expect(saved).toBe(false);
    expect(result.current.fieldErrors.slug).toBe('公开链接创建后不可修改');
    expect(result.current.error).toBe('公开链接创建后不可修改');
    expect(result.current.form.name).toBe('新名称');
    expect(result.current.content).toBe('new content');
    expect(toastMocks.error).toHaveBeenCalledWith('保存失败', '公开链接创建后不可修改');
  });
  it('已有非空 OPML 被清空时阻止保存，添加 Feed 后清除内容错误', async () => {
    const feeds = JSON.stringify({
      version: 1,
      title: '清单',
      feeds: [{ title: '源', xmlUrl: 'https://example.com/feed.xml' }],
    });
    const current = resource({ kind: 'opml', content: feeds });
    const { result } = renderHook(() => useResourceEditor(current, reload));
    act(() => result.current.setContent(JSON.stringify({ version: 1, title: '', feeds: [] })));
    let saved = true;
    await act(async () => {
      saved = await result.current.save();
    });
    expect(saved).toBe(false);
    expect(mocks.updateResource).not.toHaveBeenCalled();
    expect(result.current.fieldErrors.content).toBe('至少保留 1 个 Feed；现有清单不能清空。');
    expect(result.current.error).toBe('至少保留 1 个 Feed；现有清单不能清空。');
    expect(toastMocks.error).toHaveBeenCalledWith(
      '保存失败',
      '至少保留 1 个 Feed；现有清单不能清空。',
    );
    act(() =>
      result.current.setContent(
        JSON.stringify({
          version: 1,
          title: '清单',
          feeds: [{ title: '新源', xmlUrl: 'https://example.com/new.xml' }],
        }),
      ),
    );
    await waitFor(() => expect(result.current.fieldErrors.content).toBeUndefined());
  });
});
