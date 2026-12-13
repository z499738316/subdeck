/* B3b-AC-03 resources 版本分页/diff/restore 与来源同步并发。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoStore,
  auditRows,
  closeB3b,
  createB3bApp,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { seedResource } from './helpers/b3b-seed.ts';
import { PUBLIC_TEST_URL, fetchFailing, fetchReturning } from './helpers/b3b-resources-fixtures.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};

async function createVersioned(context: Context) {
  const created = await context.request('POST', '/api/v1/resources', {
    body: { name: 'Versioned', kind: 'rules', content: 'DOMAIN,v1.example.test,PROXY\n' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id;
  for (const version of ['v2', 'v3']) {
    const current = await context.request('GET', `/api/v1/resources/${id}`);
    const res = await context.request('PUT', `/api/v1/resources/${id}`, {
      body: { name: 'Versioned', content: `DOMAIN,${version}.example.test,PROXY\n` },
      ifMatch: current.headers.etag,
    });
    assert.equal(res.statusCode, 200, res.payload);
  }
  return id;
}

test('版本列表分页/meta/空集合与参数校验', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await createVersioned(context);
  const res = await context.request('GET', `/api/v1/resources/${id}/versions`);
  assert.equal(res.statusCode, 200, res.payload);
  const body = json(res);
  assert.equal(body.data.length, 3);
  assert.equal(body.pagination.pageSize, 50);
  assert.equal(body.pagination.total, 3);
  assert.deepEqual(Object.keys(body.meta).sort(), [
    'currentVersionId',
    'currentVersionNo',
    'note',
    'retention',
  ]);
  assert.equal(body.meta.currentVersionNo, 3);
  assert.equal(body.data[0].isCurrent, true);
  assert.equal(body.data[0].versionNo, 3);
  assert.ok(body.data[0].contentHash);
  assertNoStore(assert, res);

  const emptyId = seedResource(context.db, { name: 'No Versions', slug: 'no-versions' });
  const empty = json(await context.request('GET', `/api/v1/resources/${emptyId}/versions`));
  assert.deepEqual(empty.data, []);
  assert.equal(empty.pagination.totalPages, 1);
  assert.equal(empty.meta.currentVersionNo, null);

  assert.equal(
    (await context.request('GET', `/api/v1/resources/${id}/versions?pageSize=201`)).statusCode,
    422,
  );
  assert.equal((await context.request('GET', '/api/v1/resources/9999/versions')).statusCode, 404);
});

test('版本 diff：合法/缺参/同版本/跨资源/不存在', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await createVersioned(context);
  const versions = json(await context.request('GET', `/api/v1/resources/${id}/versions`)).data;
  const older = versions[2];
  const newest = versions[0];
  const res = await context.request(
    'GET',
    `/api/v1/resources/${id}/versions/diff?from=${older.id}&to=${newest.id}`,
  );
  assert.equal(res.statusCode, 200, res.payload);
  const diff = json(res).data;
  assert.equal(diff.identical, false);
  assert.ok(Array.isArray(diff.fields));
  assert.ok(Array.isArray(diff.lines));
  assert.ok(diff.counts.addedLines >= 1);
  assert.equal(typeof diff.redaction.applied, 'boolean');
  assertNoStore(assert, res);

  const identical = await context.request(
    'GET',
    `/api/v1/resources/${id}/versions/diff?from=${newest.id}&to=${newest.id}`,
  );
  assert.equal(identical.statusCode, 422);
  assert.equal(json(identical).error.code, 'invalid_range');
  assert.equal(
    (await context.request('GET', `/api/v1/resources/${id}/versions/diff`)).statusCode,
    422,
  );
  assert.equal(
    (
      await context.request(
        'GET',
        `/api/v1/resources/${id}/versions/diff?from=9999&to=${newest.id}`,
      )
    ).statusCode,
    404,
  );
  const otherId = seedResource(context.db, { name: 'Other', slug: 'other-version' });
  const cross = await context.request(
    'GET',
    `/api/v1/resources/${otherId}/versions/diff?from=${older.id}&to=${newest.id}`,
  );
  assert.equal(cross.statusCode, 404);
});

test('版本 restore：no_change/CAS 412/新 ETag 与审计', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await createVersioned(context);
  const versions = json(await context.request('GET', `/api/v1/resources/${id}/versions`)).data;
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  const currentEtag = detail.headers.etag;
  const auditsBefore = tableCount(context.db, 'audit_logs');

  const noChange = await context.request(
    'POST',
    `/api/v1/resources/${id}/versions/${versions[0].id}/actions/restore`,
    { ifMatch: currentEtag },
  );
  assert.equal(noChange.statusCode, 409, noChange.payload);
  assert.equal(json(noChange).error.code, 'no_change');
  assert.equal(tableCount(context.db, 'audit_logs'), auditsBefore);

  const stale = await context.request(
    'POST',
    `/api/v1/resources/${id}/versions/${versions[2].id}/actions/restore`,
  );
  assert.equal(stale.statusCode, 412);
  assert.equal(stale.headers.etag, currentEtag);

  const restored = await context.request(
    'POST',
    `/api/v1/resources/${id}/versions/${versions[2].id}/actions/restore`,
    { ifMatch: currentEtag },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  const data = json(restored).data;
  assert.equal(data.resourceId, id);
  assert.ok(data.revision > 3);
  assert.equal(data.version.source, 'restore');
  assert.ok(Array.isArray(data.warnings));
  assert.notEqual(restored.headers.etag, currentEtag);
  assert.equal(auditRows(context.db, 'resource.restore').length, 1);
  assert.equal(
    (
      await context.request('POST', `/api/v1/resources/${id}/versions/9999/actions/restore`, {
        ifMatch: restored.headers.etag,
      })
    ).statusCode,
    404,
  );
});

test('来源同步：无来源 409、变化写版本/审计、无变化不写、412 不外呼', async (t) => {
  const fetchImpl = fetchReturning('DOMAIN,synced.example.test,PROXY\n');
  const context = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(context));
  const noSourceId = seedResource(context.db, { name: 'No Source', slug: 'no-source' });
  const noSource = await context.request('GET', `/api/v1/resources/${noSourceId}`);
  const noSourceSync = await context.request(
    'POST',
    `/api/v1/resources/${noSourceId}/actions/sync`,
    { ifMatch: noSource.headers.etag },
  );
  assert.equal(noSourceSync.statusCode, 409);
  assert.equal(json(noSourceSync).error.code, 'resource_no_source');

  const id = seedResource(context.db, {
    name: 'Sync Source',
    slug: 'sync-source',
    content: 'DOMAIN,old.example.test,PROXY\n',
    source_url: PUBLIC_TEST_URL,
  });
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  const stale = await context.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: '"rev-99"',
  });
  assert.equal(stale.statusCode, 412);
  assert.ok(fetchImpl.calls);
  assert.equal(fetchImpl.calls.length, 0);

  const changed = await context.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: detail.headers.etag,
  });
  assert.equal(changed.statusCode, 200, changed.payload);
  const changedBody = json(changed).data;
  assert.equal(changedBody.changed, true);
  assert.ok(changedBody.resource.content.includes('synced.example.test'));
  assert.equal(auditRows(context.db, 'resource.sync').length, 1);
  const versionCount = tableCount(context.db, 'resource_versions');

  const unchanged = await context.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: changed.headers.etag,
  });
  assert.equal(unchanged.statusCode, 200);
  assert.equal(json(unchanged).data.changed, false);
  assert.equal(auditRows(context.db, 'resource.sync').length, 1);
  assert.equal(tableCount(context.db, 'resource_versions'), versionCount);

  const bodyRevision = await context.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: unchanged.headers.etag,
    body: { revision: 1 },
  });
  assert.equal(bodyRevision.statusCode, 422);
});

test('同步失败：502/504 保留旧内容', async (t) => {
  for (const [name, fetchImpl, status] of [
    ['failing', fetchReturning('nope', { status: 500 }), 502],
    ['timeout', fetchFailing('timeout'), 504],
  ]) {
    const context = (await createB3bApp({ fetchImpl })) as Context;
    t.after(() => closeB3b(context));
    const id = seedResource(context.db, {
      name: `Sync ${name}`,
      slug: `sync-${name}`,
      content: 'DOMAIN,keep.example.test,PROXY\n',
      source_url: PUBLIC_TEST_URL,
    });
    const detail = await context.request('GET', `/api/v1/resources/${id}`);
    const res = await context.request('POST', `/api/v1/resources/${id}/actions/sync`, {
      ifMatch: detail.headers.etag,
    });
    assert.equal(res.statusCode, status, `${name}: ${res.payload}`);
    const contentRow = context.db.prepare('SELECT content FROM resources WHERE id = ?').get(id);
    assert.ok(contentRow);
    assert.equal(contentRow.content, 'DOMAIN,keep.example.test,PROXY\n');
    assert.equal(auditRows(context.db, 'resource.sync').length, 0);
  }
});
