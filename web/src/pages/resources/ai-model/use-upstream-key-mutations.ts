import { useCallback } from 'react';
import type {
  ResourceUpstreamKey,
  ResourceUpstreamKeyCreate,
  ResourceUpstreamKeyTestResponse,
  ResourceUpstreamKeyUpdate,
  ResourceView,
} from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import type {
  UpstreamKeyInput,
  UpstreamKeyItem,
  UpstreamKeyTestErrorKind,
  UpstreamKeyTestResult,
} from './types';
import { useKeyRunner, type KeyRunner } from './use-key-runner';

export interface UpstreamKeyMutations extends Omit<KeyRunner, 'run'> {
  create: (input: UpstreamKeyInput) => Promise<boolean>;
  update: (item: UpstreamKeyItem, input: UpstreamKeyInput) => Promise<boolean>;
  toggle: (item: UpstreamKeyItem) => Promise<boolean>;
  remove: (item: UpstreamKeyItem) => Promise<boolean>;
  /** 排序：按给定 ids 顺序写 sort=0..n-1，成功后刷新列表。 */
  reorder: (ids: Array<number | string>) => Promise<boolean>;
  /** 用这一把密钥发一次最小请求；通过时回调最新密钥并刷新列表。 */
  testKey: (item: UpstreamKeyItem) => Promise<UpstreamKeyTestResult>;
}

function createPayload(input: UpstreamKeyInput): ResourceUpstreamKeyCreate {
  return { name: input.name, key: input.key ?? '' };
}

function updatePayload(input: UpstreamKeyInput): ResourceUpstreamKeyUpdate {
  const payload: ResourceUpstreamKeyUpdate = { name: input.name };
  if (input.enabled !== undefined) payload.enabled = input.enabled;
  if (input.key && input.key.trim()) payload.key = input.key.trim();
  return payload;
}

type KeyMutationCallbacks = Pick<
  UpstreamKeyMutations,
  'create' | 'update' | 'toggle' | 'remove' | 'reorder'
>;

function useKeyMutationCallbacks(
  resourceId: ResourceView['id'],
  run: KeyRunner['run'],
): KeyMutationCallbacks {
  const create = useCallback(
    (input: UpstreamKeyInput) =>
      run(() => api.addResourceUpstreamKey(resourceId, createPayload(input)), '上游密钥已添加'),
    [resourceId, run],
  );
  const update = useCallback(
    (item: UpstreamKeyItem, input: UpstreamKeyInput) =>
      run(
        () => api.updateResourceUpstreamKey(resourceId, item.id, updatePayload(input)),
        '上游密钥已更新',
      ),
    [resourceId, run],
  );
  const toggle = useCallback(
    (item: UpstreamKeyItem) =>
      run(
        () => api.updateResourceUpstreamKey(resourceId, item.id, { enabled: !item.enabled }),
        item.enabled ? '上游密钥停用' : '上游密钥启用',
      ),
    [resourceId, run],
  );
  const remove = useCallback(
    (item: UpstreamKeyItem) =>
      run(() => api.deleteResourceUpstreamKey(resourceId, item.id), '上游密钥已删除'),
    [resourceId, run],
  );
  const reorder = useCallback(
    (ids: Array<number | string>) =>
      run(
        () =>
          api.reorderResourceUpstreamKeys(
            resourceId,
            ids.map((id) => Number(id)).filter((id) => Number.isSafeInteger(id)),
          ),
        '密钥顺序已更新',
      ),
    [resourceId, run],
  );
  return { create, update, toggle, remove, reorder };
}

const ERROR_KINDS = new Set<UpstreamKeyTestErrorKind>([
  'http_4xx',
  'http_5xx',
  'timeout',
  'network',
  'invalid_response',
]);

function errorKindOf(value: unknown): UpstreamKeyTestErrorKind {
  const kind = String(value ?? '') as UpstreamKeyTestErrorKind;
  return ERROR_KINDS.has(kind) ? kind : '';
}

function nonNegativeNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/** 契约密钥行 → 有序列表行；缺 id 时无法定位行，按无数据返回。 */
function toKeyItem(raw: ResourceUpstreamKey | undefined): UpstreamKeyItem | null {
  if (!raw || raw.id === undefined) return null;
  return {
    id: raw.id,
    name: raw.name ?? '未命名密钥',
    mask: raw.keyPrefix ?? '',
    enabled: raw.enabled !== false,
    sort: raw.sort ?? 0,
    createdAt: raw.createdAt ?? '',
    lastUsedAt: raw.lastUsedAt ?? '',
    cooldownUntil: raw.cooldownUntil ?? '',
    cooling: false,
    failureCount: raw.failureCount ?? 0,
    lastErrorCode: raw.lastErrorCode ?? '',
  };
}

/** 200 响应归一：只保留状态码/类别/耗时与最新密钥行，不接受上游文案。 */
function normalizeTestResponse(raw: ResourceUpstreamKeyTestResponse): UpstreamKeyTestResult {
  const data = raw.data;
  return {
    ok: data.ok === true,
    latencyMs: nonNegativeNumber(data.durationMs),
    status: Math.trunc(nonNegativeNumber(data.status)),
    errorKind: errorKindOf(data.errorKind),
    key: toKeyItem(data.key),
  };
}

/** 客户端/接口层失败（未登录、409、400、网络）也落到同一结果形状。 */
function failedTestResult(error: unknown): UpstreamKeyTestResult {
  const status = error instanceof ApiError ? Math.trunc(nonNegativeNumber(error.status)) : 0;
  if (status === 408) {
    return { ok: false, latencyMs: 0, status: 0, errorKind: 'timeout', key: null };
  }
  if (!status) {
    return { ok: false, latencyMs: 0, status: 0, errorKind: 'network', key: null };
  }
  return { ok: false, latencyMs: 0, status, errorKind: '', key: null };
}

function useKeyTest(
  resourceId: ResourceView['id'],
  refetch: () => void,
  onTestPassed?: (item: UpstreamKeyItem) => void,
) {
  return useCallback(
    async (item: UpstreamKeyItem): Promise<UpstreamKeyTestResult> => {
      let result: UpstreamKeyTestResult;
      try {
        result = normalizeTestResponse(await api.testResourceUpstreamKey(resourceId, item.id));
      } catch (error) {
        return failedTestResult(error);
      }
      if (result.ok) {
        onTestPassed?.(
          result.key ?? {
            ...item,
            cooling: false,
            cooldownUntil: '',
            failureCount: 0,
            lastErrorCode: '',
          },
        );
        refetch();
      }
      return result;
    },
    [resourceId, refetch, onTestPassed],
  );
}

export function useUpstreamKeyMutations(
  resourceId: ResourceView['id'],
  refetch: () => void,
  onTestPassed?: (item: UpstreamKeyItem) => void,
): UpstreamKeyMutations {
  const { run, ...state } = useKeyRunner(refetch);
  const callbacks = useKeyMutationCallbacks(resourceId, run);
  const testKey = useKeyTest(resourceId, refetch, onTestPassed);
  return { ...state, ...callbacks, testKey };
}
