import { useCallback } from 'react';
import type { JsonObject, ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import type { UpstreamKeyInput, UpstreamKeyItem } from './types';
import { useKeyRunner, type KeyRunner } from './use-key-runner';

export interface UpstreamKeyMutations extends Omit<KeyRunner, 'run'> {
  create: (input: UpstreamKeyInput) => Promise<boolean>;
  update: (item: UpstreamKeyItem, input: UpstreamKeyInput) => Promise<boolean>;
  toggle: (item: UpstreamKeyItem) => Promise<boolean>;
  remove: (item: UpstreamKeyItem) => Promise<boolean>;
  /** 排序：按给定 ids 顺序写 sort=0..n-1，成功后刷新列表。 */
  reorder: (ids: Array<number | string>) => Promise<boolean>;
}

function createPayload(input: UpstreamKeyInput): JsonObject {
  return { name: input.name, key: input.key ?? '' };
}

function updatePayload(input: UpstreamKeyInput): JsonObject {
  const payload: JsonObject = { name: input.name };
  if (input.enabled !== undefined) payload.enabled = input.enabled;
  if (input.key && input.key.trim()) payload.key = input.key.trim();
  return payload;
}

type KeyMutationCallbacks = Pick<
  UpstreamKeyMutations,
  'create' | 'update' | 'toggle' | 'remove' | 'reorder'
>;

function useKeyMutationCallbacks(
  resourceId: ResourceDetail['id'],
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
        item.enabled ? '上游密钥已停用' : '上游密钥已启用',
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
      run(() => api.reorderResourceUpstreamKeys(resourceId, ids), '密钥顺序已更新'),
    [resourceId, run],
  );
  return { create, update, toggle, remove, reorder };
}

export function useUpstreamKeyMutations(
  resourceId: ResourceDetail['id'],
  refetch: () => void,
): UpstreamKeyMutations {
  const { run, ...state } = useKeyRunner(refetch);
  const callbacks = useKeyMutationCallbacks(resourceId, run);
  return { ...state, ...callbacks };
}
