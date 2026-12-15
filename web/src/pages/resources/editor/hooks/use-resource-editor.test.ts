import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import type { EditorForm } from '../editor-schema';
import { useResourceEditor } from './use-resource-editor';

const mocks = vi.hoisted(() => ({ updateResource: vi.fn(), resource: vi.fn() }));

vi.mock('@/lib/api', () => ({
  api: { updateResource: mocks.updateResource, resource: mocks.resource },
}));

const ID = 7;

function resource(overrides: Partial<ResourceView> = {}): ResourceView {
  return {
    id: ID,
    slug: 'raw-7k2m9q1x',
    name: '演示配置',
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
    content: 'demo',
    ...overrides,
  };
}

const reload = vi.fn(async () => undefined);

const RELOAD_LOCAL_PATCH: Partial<EditorForm> = {
  name: '本地草稿',
  description: '本地描述',
  sourceUrl: 'https://local.example/a.txt',
  sourceAutoUpdate: false,
  sourceIntervalMinutes: 15,
  interval: 120,
  behavior: 'domain',
  format: 'text',
  enabled: true,
};

const RELOAD_SERVER_V3 = resource({
  revision: 3,
  name: '服务端 v3',
  description: '服务端描述',
  sourceUrl: 'https://server.example/v3.txt',
  sourceAutoUpdate: true,
  sourceInterval: 7200,
  interval: 4321,
  behavior: 'ipcidr',
  format: 'yaml',
  enabled: false,
  content: 'server v3 content',
  updatedAt: '2026-01-04T00:00:00.000Z',
});

function conflictError(status = 412) {
  return new ApiError({ message: '资源已更新', status });
}

function savedResponse(next: ResourceView, warnings: string[] = []) {
  return { data: { resource: next, warnings } };
}

async function openConflict(current: ResourceView, server: ResourceView, status = 412) {
  mocks.updateResource.mockRejectedValueOnce(conflictError(status));
  mocks.resource.mockResolvedValueOnce({ data: server });
  const hook = renderHook(() => useResourceEditor(current, reload));
  act(() => hook.result.current.patch({ name: '本地草稿' }));
  act(() => hook.result.current.setContent('本地内容'));
  await act(async () => {
    await hook.result.current.save();
  });
  await waitFor(() => expect(hook.result.current.conflict?.serverLoading).toBe(false));
  return hook;
}

afterEach(() => {
  mocks.updateResource.mockReset();
  mocks.resource.mockReset();
  vi.clearAllMocks();
});

describe('useResourceEditor 保存不再提交资源访问密钥', () => {
  it('payload 不含 accessToken / tokenAction，只提交资源内容与表单字段', async () => {
    const current = resource();
    mocks.updateResource.mockResolvedValue(
      savedResponse({ ...current, name: '新名字', content: 'next' }),
    );
    const { result } = renderHook(() => useResourceEditor(current, reload));

    act(() => result.current.patch({ name: '新名字' }));
    act(() => result.current.setContent('next'));

    let saved = false;
    await act(async () => {
      saved = await result.current.save();
    });

    expect(saved).toBe(true);
    expect(mocks.updateResource).toHaveBeenCalledTimes(1);
    const payload = mocks.updateResource.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.content).toBe('next');
    expect(payload.name).toBe('新名字');
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload).not.toHaveProperty('tokenAction');
    expect(payload).not.toHaveProperty('hasStoredToken');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('不暴露资源密钥状态字段', () => {
    const current = resource();
    const { result } = renderHook(() => useResourceEditor(current, reload));
    expect('hasStoredToken' in result.current).toBe(false);
    expect('oneTimeToken' in result.current).toBe(false);
    expect('dismissOneTimeToken' in result.current).toBe(false);
  });

  it('表单校验失败时不发请求', async () => {
    const current = resource();
    const { result } = renderHook(() => useResourceEditor(current, reload));
    act(() => result.current.patch({ name: '' }));

    let saved = true;
    await act(async () => {
      saved = await result.current.save();
    });

    expect(saved).toBe(false);
    expect(mocks.updateResource).not.toHaveBeenCalled();
    expect(result.current.fieldErrors.name).toBe('名称不能为空');
  });
});

describe('useResourceEditor 保存成功后 revision 同步', () => {
  it('保存成功用响应 revision，下一次保存的 If-Match 使用新 revision', async () => {
    const current = resource();
    mocks.updateResource
      .mockResolvedValueOnce(savedResponse({ ...current, revision: 2, name: '第一次' }))
      .mockResolvedValueOnce(savedResponse({ ...current, revision: 3, name: '第二次' }));
    const { result } = renderHook(() => useResourceEditor(current, reload));

    act(() => result.current.patch({ name: '第一次' }));
    await act(async () => {
      await result.current.save();
    });
    act(() => result.current.patch({ name: '第二次' }));
    await act(async () => {
      await result.current.save();
    });

    expect(mocks.updateResource.mock.calls[0][2]).toBe(1);
    expect(mocks.updateResource.mock.calls[1][2]).toBe(2);
  });

  it('props resource.revision 变化时同步当前 base revision', async () => {
    const current = resource();
    mocks.updateResource.mockResolvedValue(savedResponse({ ...current, revision: 3 }));
    const hook = renderHook(({ value }) => useResourceEditor(value, reload), {
      initialProps: { value: current },
    });
    hook.rerender({ value: resource({ revision: 2 }) });
    act(() => hook.result.current.patch({ name: '新名字' }));
    await act(async () => {
      await hook.result.current.save();
    });
    expect(mocks.updateResource.mock.calls[0][2]).toBe(2);
  });
});

it.each([409, 412])('保存返回 %i 时读取服务端最新状态且不关闭/不改草稿', async (status) => {
  const server = resource({
    revision: 2,
    name: '服务端名称',
    updatedAt: '2026-01-03T04:05:06.000Z',
    content: '服务端内容',
  });
  const hook = await openConflict(resource(), server, status);
  const { result } = hook;

  expect(mocks.updateResource).toHaveBeenCalledTimes(1);
  expect(mocks.updateResource.mock.calls[0][2]).toBe(1);
  expect(result.current.conflict?.localRevision).toBe(1);
  expect(result.current.conflict?.serverResource).toMatchObject({
    revision: 2,
    name: '服务端名称',
    updatedAt: '2026-01-03T04:05:06.000Z',
  });
  expect(mocks.resource).toHaveBeenCalledWith(ID);
  expect(result.current.form.name).toBe('本地草稿');
  expect(result.current.content).toBe('本地内容');
});

it('覆盖保存使用弹窗展示的服务端 revision，payload 不含 force/override', async () => {
  const current = resource();
  const server = resource({ revision: 2, name: '服务端名称', content: '服务端内容' });
  const hook = await openConflict(current, server, 409);
  mocks.updateResource.mockResolvedValueOnce(
    savedResponse(resource({ revision: 3, name: '本地草稿', content: '本地内容' }), ['服务端提示']),
  );
  const { result } = hook;

  let overwritten = false;
  await act(async () => {
    overwritten = await result.current.overwrite();
  });

  expect(overwritten).toBe(true);
  expect(mocks.updateResource).toHaveBeenCalledTimes(2);
  expect(mocks.updateResource.mock.calls[1][0]).toBe(ID);
  expect(mocks.updateResource.mock.calls[1][2]).toBe(2);
  const payload = mocks.updateResource.mock.calls[1][1] as Record<string, unknown>;
  expect(payload.name).toBe('本地草稿');
  expect(payload.content).toBe('本地内容');
  expect(payload).not.toHaveProperty('force');
  expect(payload).not.toHaveProperty('override');
  expect(result.current.conflict).toBeNull();
  expect(result.current.form.name).toBe('本地草稿');
  expect(result.current.content).toBe('本地内容');
  expect(result.current.warnings).toEqual(['服务端提示']);
  expect(reload).toHaveBeenCalledTimes(1);

  mocks.updateResource.mockResolvedValueOnce(
    savedResponse(resource({ revision: 4, name: '再次保存', content: '再次' })),
  );
  act(() => result.current.patch({ name: '再次保存' }));
  act(() => result.current.setContent('再次'));
  await act(async () => {
    await result.current.save();
  });
  expect(mocks.updateResource.mock.calls[2][2]).toBe(3);
});

it('覆盖保存再次 409/412 时不自动重试，刷新最新状态并要求再次确认', async () => {
  const current = resource();
  const serverV2 = resource({ revision: 2, name: '服务端 v2', content: 'server v2' });
  const serverV3 = resource({ revision: 3, name: '服务端 v3', content: 'server v3' });
  mocks.updateResource.mockRejectedValueOnce(conflictError(409));
  mocks.updateResource.mockRejectedValueOnce(conflictError(412));
  mocks.resource.mockResolvedValueOnce({ data: serverV2 });
  mocks.resource.mockResolvedValueOnce({ data: serverV3 });
  mocks.updateResource.mockResolvedValueOnce(
    savedResponse(resource({ revision: 4, name: '本地草稿', content: '本地内容' })),
  );
  const { result } = renderHook(() => useResourceEditor(current, reload));
  act(() => result.current.patch({ name: '本地草稿' }));
  act(() => result.current.setContent('本地内容'));
  await act(async () => {
    await result.current.save();
  });
  await waitFor(() => expect(result.current.conflict?.serverResource?.revision).toBe(2));

  let firstOverwrite = true;
  await act(async () => {
    firstOverwrite = await result.current.overwrite();
  });
  expect(firstOverwrite).toBe(false);
  expect(mocks.updateResource).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(mocks.resource).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.conflict?.serverLoading).toBe(false));

  expect(result.current.conflict?.serverResource).toMatchObject({
    revision: 3,
    name: '服务端 v3',
  });
  expect(result.current.conflict?.reconflictedFrom).toBe(2);
  expect(result.current.conflict?.saveError).toBeNull();
  expect(result.current.form.name).toBe('本地草稿');
  expect(result.current.content).toBe('本地内容');
  expect(mocks.updateResource).toHaveBeenCalledTimes(2);

  let secondOverwrite = false;
  await act(async () => {
    secondOverwrite = await result.current.overwrite();
  });
  expect(secondOverwrite).toBe(true);
  expect(mocks.updateResource).toHaveBeenCalledTimes(3);
  expect(mocks.updateResource.mock.calls[2][2]).toBe(3);
  expect(result.current.conflict).toBeNull();
});

it('覆盖前本地表单无效时关闭冲突态并回到字段错误，不发 PUT', async () => {
  const server = resource({ revision: 2, name: '服务端' });
  const hook = await openConflict(resource(), server);
  act(() => hook.result.current.patch({ name: '   ' }));

  let overwritten = true;
  await act(async () => {
    overwritten = await hook.result.current.overwrite();
  });

  expect(overwritten).toBe(false);
  expect(mocks.updateResource).toHaveBeenCalledTimes(1);
  expect(hook.result.current.conflict).toBeNull();
  expect(hook.result.current.fieldErrors.name).toBe('名称不能为空');
});

it('覆盖非冲突失败保留弹窗与草稿，并同步 422 字段错误', async () => {
  const server = resource({ revision: 2, name: '服务端' });
  const hook = await openConflict(resource(), server);
  mocks.updateResource.mockRejectedValueOnce(
    new ApiError({
      message: '请求参数校验未通过',
      status: 422,
      fieldErrors: [{ path: 'body.name', message: '名称重复' }],
    }),
  );
  const { result } = hook;

  let overwritten = true;
  await act(async () => {
    overwritten = await result.current.overwrite();
  });

  expect(overwritten).toBe(false);
  expect(result.current.conflict?.saveError).toBe('请求参数校验未通过');
  expect(result.current.conflict?.serverResource?.revision).toBe(2);
  expect(result.current.fieldErrors.name).toBe('名称重复');
  expect(result.current.form.name).toBe('本地草稿');
  expect(result.current.content).toBe('本地内容');
  expect(reload).not.toHaveBeenCalled();
});

it('覆盖失败（500）在弹窗内显示错误，不关闭弹窗', async () => {
  const server = resource({ revision: 2, name: '服务端' });
  const hook = await openConflict(resource(), server);
  mocks.updateResource.mockRejectedValueOnce(
    new ApiError({ message: '服务暂时不可用', status: 500 }),
  );

  let overwritten = true;
  await act(async () => {
    overwritten = await hook.result.current.overwrite();
  });

  expect(overwritten).toBe(false);
  expect(hook.result.current.conflict?.saveError).toBe('服务暂时不可用');
  expect(hook.result.current.conflict?.serverResource?.revision).toBe(2);
});

it('取消关闭弹窗，保留本地草稿且不发额外请求', async () => {
  const server = resource({ revision: 2, name: '服务端' });
  const hook = await openConflict(resource(), server);
  const { result } = hook;

  act(() => result.current.dismissConflict());

  expect(result.current.conflict).toBeNull();
  expect(result.current.form.name).toBe('本地草稿');
  expect(result.current.content).toBe('本地内容');
  expect(mocks.updateResource).toHaveBeenCalledTimes(1);
  expect(mocks.resource).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
});

it('重新加载重新 GET 最新资源并全量重置表单、内容与 revision', async () => {
  const current = resource();
  const serverV2 = resource({ revision: 2, name: '服务端 v2', content: 'server v2' });
  const serverV3 = RELOAD_SERVER_V3;
  mocks.updateResource.mockRejectedValueOnce(conflictError(412));
  mocks.resource.mockResolvedValueOnce({ data: serverV2 });
  mocks.resource.mockResolvedValueOnce({ data: serverV3 });
  const { result } = renderHook(() => useResourceEditor(current, reload));
  act(() => result.current.patch(RELOAD_LOCAL_PATCH));
  act(() => result.current.setContent('本地内容'));
  await act(async () => {
    await result.current.save();
  });
  await waitFor(() => expect(result.current.conflict?.serverResource?.revision).toBe(2));

  let reloaded = false;
  await act(async () => {
    reloaded = await result.current.reloadConflict();
  });

  expect(reloaded).toBe(true);
  expect(result.current.conflict).toBeNull();
  expect(result.current.form).toEqual({
    name: '服务端 v3',
    description: '服务端描述',
    sourceUrl: 'https://server.example/v3.txt',
    sourceAutoUpdate: true,
    sourceIntervalMinutes: 120,
    interval: 4321,
    behavior: 'ipcidr',
    format: 'yaml',
    enabled: false,
  });
  expect(result.current.content).toBe('server v3 content');
  expect(mocks.updateResource).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);

  mocks.updateResource.mockResolvedValueOnce(
    savedResponse(resource({ revision: 4, name: '服务端 v3', content: 'server v3 content' })),
  );
  act(() => result.current.patch({ name: '基于 v3 保存' }));
  await act(async () => {
    await result.current.save();
  });
  expect(mocks.updateResource.mock.calls[1][2]).toBe(3);
});

it('读取服务端状态失败显示错误并禁用操作，重试后恢复', async () => {
  const current = resource();
  const server = resource({ revision: 2, name: '服务端' });
  mocks.updateResource.mockRejectedValueOnce(conflictError(409));
  mocks.resource
    .mockRejectedValueOnce(new ApiError({ message: '网关错误', status: 500 }))
    .mockResolvedValueOnce({ data: server });
  const { result } = renderHook(() => useResourceEditor(current, reload));
  await act(async () => {
    await result.current.save();
  });
  await waitFor(() => expect(result.current.conflict?.serverLoading).toBe(false));

  expect(result.current.conflict?.serverError).toBe('网关错误');
  expect(result.current.conflict?.serverResource).toBeNull();

  let overwritten = true;
  await act(async () => {
    overwritten = await result.current.overwrite();
  });
  expect(overwritten).toBe(false);
  expect(mocks.updateResource).toHaveBeenCalledTimes(1);

  let reloaded = true;
  await act(async () => {
    reloaded = await result.current.reloadConflict();
  });
  expect(reloaded).toBe(false);
  expect(mocks.resource).toHaveBeenCalledTimes(1);

  await act(async () => {
    await result.current.retryConflict();
  });
  await waitFor(() => expect(result.current.conflict?.serverLoading).toBe(false));
  expect(result.current.conflict?.serverError).toBeNull();
  expect(result.current.conflict?.serverResource?.revision).toBe(2);
});

it('GET 404 标记资源已删除并禁用覆盖保存与重新加载', async () => {
  const current = resource();
  mocks.updateResource.mockRejectedValueOnce(conflictError(412));
  mocks.resource.mockRejectedValueOnce(new ApiError({ message: '资源不存在', status: 404 }));
  const { result } = renderHook(() => useResourceEditor(current, reload));
  await act(async () => {
    await result.current.save();
  });
  await waitFor(() => expect(result.current.conflict?.serverLoading).toBe(false));

  expect(result.current.conflict?.serverDeleted).toBe(true);
  expect(result.current.conflict?.serverError).toBeNull();
  let overwritten = true;
  await act(async () => {
    overwritten = await result.current.overwrite();
  });
  expect(overwritten).toBe(false);
  let reloaded = true;
  await act(async () => {
    reloaded = await result.current.reloadConflict();
  });
  expect(reloaded).toBe(false);
  expect(mocks.updateResource).toHaveBeenCalledTimes(1);
  expect(mocks.resource).toHaveBeenCalledTimes(1);
});

it('重新加载读取失败保留弹窗错误，重试后可再次重新加载', async () => {
  const current = resource();
  const serverV2 = resource({ revision: 2, name: '服务端 v2', content: 'server v2' });
  const serverV3 = resource({ revision: 3, name: '服务端 v3', content: 'server v3' });
  mocks.updateResource.mockRejectedValueOnce(conflictError(409));
  mocks.resource
    .mockResolvedValueOnce({ data: serverV2 })
    .mockRejectedValueOnce(new ApiError({ message: '读取失败', status: 500 }))
    .mockResolvedValueOnce({ data: serverV3 });
  const { result } = renderHook(() => useResourceEditor(current, reload));
  act(() => result.current.patch({ name: '本地草稿' }));
  act(() => result.current.setContent('本地内容'));
  await act(async () => {
    await result.current.save();
  });
  await waitFor(() => expect(result.current.conflict?.serverResource?.revision).toBe(2));

  let reloaded = true;
  await act(async () => {
    reloaded = await result.current.reloadConflict();
  });
  expect(reloaded).toBe(false);
  expect(result.current.conflict?.serverError).toBe('读取失败');
  expect(result.current.form.name).toBe('本地草稿');
  expect(result.current.content).toBe('本地内容');

  await act(async () => {
    await result.current.retryConflict();
  });
  await waitFor(() => expect(result.current.conflict).toBeNull());
  expect(result.current.form.name).toBe('服务端 v3');
  expect(result.current.content).toBe('server v3');
  expect(reload).toHaveBeenCalledTimes(1);
});
