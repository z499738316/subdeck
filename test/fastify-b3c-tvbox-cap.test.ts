/* B3c L2 回归：TVBox 批次请求预算固定 1200（不再按目标数放宽），范围截断显式记录。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB3c, createB3cApp, json, makeTempDir } from './helpers/b3c-app.ts';
import { createSubstoreStub, hangingFetch } from './helpers/b3c-stubs.ts';
import { seedTvboxResource } from './helpers/b3c-seed.ts';
import { initDb } from '../src/platform/db.js';
import { createTvboxRuns } from '../src/modules/b3c/tvbox/run.js';
import type { TvboxProbeOptions } from '../src/modules/b3c/tvbox/probe.js';
import type { TvboxScopedTarget } from '../src/modules/b3c/tvbox/universe.js';
import {
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_TARGETS,
} from '../src/modules/b3c/tvbox/constants.js';

type B3cContext = Awaited<ReturnType<typeof createB3cApp>>;
type B3cRequest = (
  method: string,
  url: string,
  options?: { body?: unknown; headers?: Record<string, string>; contentType?: string },
) => Promise<{
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
}>;
type B3cContextWithRequest = Omit<B3cContext, 'request'> & { request: B3cRequest };

function hangingProbe(target: TvboxScopedTarget, options: TvboxProbeOptions = {}): Promise<never> {
  return new Promise((resolve, reject) => {
    const signal = options.signal;
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

function sites(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    name: `站点 ${index}`,
    api: `https://tv.example.test/site/${index}.json`,
  }));
}

function setupRuns(t: TestContext, siteCount: number) {
  const dir = makeTempDir('subdeck-b3c-tvboxcap-');
  const { db } = initDb({ dataDir: dir });
  t.after(() => closeB3c({ db, dir, ownsDir: true }));
  seedTvboxResource(db, { name: '大批次', config: { sites: sites(siteCount) } });
  return createTvboxRuns({
    db,
    probeTarget: hangingProbe,
    fetchImpl: async () => {
      throw new Error('本用例不应发起外呼');
    },
    assertSafeUrl: async () => ({ hostname: 'tv.example.test' }) as URL,
  });
}

test('TVBox 请求上限固定 1200，700 目标不会被放宽到 1400', (t) => {
  const runs = setupRuns(t, 700);
  const result = runs.start({ scope: { mode: 'all' } });
  assert.equal(result.state.queue.length, 700);
  assert.equal(result.state.requestLimit, TVBOX_CHECK_MAX_REQUESTS);
  assert.equal(result.state.requestLimit, 1200);
  assert.equal(result.truncatedTargets, 0);
  runs.cancel(result.state.id);
});

test('TVBox 目标超过 1000 时显式返回截断数量', (t) => {
  const runs = setupRuns(t, TVBOX_CHECK_MAX_TARGETS + 5);
  const result = runs.start({ scope: { mode: 'all' } });
  assert.equal(result.state.total, TVBOX_CHECK_MAX_TARGETS);
  assert.equal(result.truncatedTargets, 5);
  runs.cancel(result.state.id);
});

test('TVBox 目标截断进入创建审计，不静默丢数据', async (t) => {
  const ctx = (await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: hangingFetch().fetchImpl,
  })) as B3cContextWithRequest;
  t.after(() => closeB3c(ctx));
  seedTvboxResource(ctx.db, {
    name: '截断合集',
    config: { sites: sites(TVBOX_CHECK_MAX_TARGETS + 5) },
  });
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'tvbox', scope: { mode: 'all' } },
  });
  assert.equal(create.statusCode, 202, create.payload);
  const view = json(create).data;
  assert.equal(view.progress.total, TVBOX_CHECK_MAX_TARGETS);
  const detail = JSON.parse(auditRows(ctx.db, 'check_run.create')[0].detail);
  assert.equal(detail.truncatedTargets, 5);
  const cancel = await ctx.request('POST', `/api/v1/check-runs/${view.id}/actions/cancel`);
  assert.equal(cancel.statusCode, 200, cancel.payload);
});
