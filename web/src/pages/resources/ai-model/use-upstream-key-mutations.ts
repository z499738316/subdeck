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
}

function createPayload(input: UpstreamKeyInput): JsonObject {
  return { ...input, key: input.key ?? '' } as JsonObject;
}

function updatePayload(input: UpstreamKeyInput): JsonObject {
  const payload: JsonObject = {
    name: input.name,
    weight: input.weight,
    enabled: input.enabled,
  };
  if (input.key && input.key.trim()) payload.key = input.key.trim();
  return payload;
}

export function useUpstreamKeyMutations(
  resourceId: ResourceDetail['id'],
  refetch: () => void,
): UpstreamKeyMutations {
  const { run, ...state } = useKeyRunner(refetch);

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
    (item: UpstreamKeyItem) => {
      if (item.isDefault) return Promise.resolve(false);
      return run(
        () => api.updateResourceUpstreamKey(resourceId, item.id, { enabled: !item.enabled }),
        item.enabled ? '上游密钥已停用' : '上游密钥已启用',
      );
    },
    [resourceId, run],
  );

  const remove = useCallback(
    (item: UpstreamKeyItem) => {
      if (item.isDefault) return Promise.resolve(false);
      return run(() => api.deleteResourceUpstreamKey(resourceId, item.id), '上游密钥已吊销');
    },
    [resourceId, run],
  );

  return { ...state, create, update, toggle, remove };
}
