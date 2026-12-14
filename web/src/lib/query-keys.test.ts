import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { invalidateByResource, queryKeys } from './query-keys';

describe('queryKeys', () => {
  it('参数规范化：同一筛选只有一份 key，顺序/空值不影响', () => {
    expect(queryKeys.accessLogs({ page: 1, kind: 'ai', stream: undefined })).toEqual(
      queryKeys.accessLogs({ kind: 'ai', page: 1 }),
    );
    expect(queryKeys.accessLogs({ page: 1 })).not.toEqual(queryKeys.accessLogs({ page: 2 }));
  });

  it('列表/详情/版本/指标/长任务共用资源前缀', () => {
    expect(queryKeys.resource(3)[0]).toBe('resources');
    expect(queryKeys.resourceVersions(3, 1)[0]).toBe('resources');
    expect(queryKeys.checkRun('run_1')).toEqual(['check-runs', 'detail', 'run_1']);
    expect(queryKeys.subscription('sub_a')).toEqual(['subscriptions', 'detail', 'sub_a']);
  });

  it('invalidateByResource 失效整个资源族（checks 含书源）', async () => {
    const client = new QueryClient();
    client.setQueryData(['resources', 'list', '{}'], { data: [] });
    client.setQueryData(['check-runs', 'detail', 'r1'], { data: {} });
    client.setQueryData(['book-source-checks', 'list', '{}'], { data: [] });
    await invalidateByResource(client, 'checks');
    expect(client.getQueryState(['check-runs', 'detail', 'r1'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['book-source-checks', 'list', '{}'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['resources', 'list', '{}'])?.isInvalidated).toBe(false);
  });
});
