import assert from 'node:assert/strict';
import test from 'node:test';
import {
  abortableFetch,
  cacheRow,
  quietLogger,
  cnDocument,
  holidays,
  insertCache,
  jsonResponse,
  NOW,
  notModifiedResponse,
  offDay,
  onCleanup,
  redirectResponse,
  requestProjection,
  setNow,
  stateRow,
  streamResponse,
  timorDocument,
  world,
} from './helpers/s423-holiday-world.js';

const refresh = (year = 2026, now = NOW) =>
  holidays.refreshHolidayWindow({ years: [year], trigger: 'auto', now, logger: quietLogger });
const hostPaths = () => world.fetchCalls.map((call) => `${call.host}${call.path}`);
const primary200 = () => jsonResponse(cnDocument(2026, [offDay('2026-01-01')]));

test('C1 F01：空缓存 304 不伪造成功，保留 http_error 并取消 body', async () => {
  setNow(NOW);
  const bodies = [];
  world.fetchHandler = () => {
    const body = notModifiedResponse();
    bodies.push(body);
    return body.response;
  };
  const result = await refresh();
  assert.equal(result.ok, false);
  assert.deepEqual(result.results[0], {
    year: 2026,
    status: 'error',
    source: '',
    code: 'http_error',
    host: 'timor.tech',
    httpStatus: 304,
    durationMs: 0,
    bytes: 0,
    entries: 0,
    primaryError: { code: 'http_error', host: 'raw.githubusercontent.com', httpStatus: 304 },
  });
  assert.equal(bodies.length, 3);
  assert.ok(bodies.every((body) => body.wasCancelled()));
  assert.equal(cacheRow(2026), null);
  assert.ok(world.fetchCalls.every((call) => !('if-none-match' in call.headers)));
});

test('C1 F02：异源缓存只向同 source 备用源发送条件头，主源不带条件头', async () => {
  const original = insertCache(2026, { source: 'timor' });
  world.fetchHandler = () => new Response(null, { status: 304 });
  const result = await refresh();
  assert.equal(result.ok, true);
  assert.equal(result.results[0].source, 'timor');
  assert.ok(
    world.fetchCalls
      .filter((call) => call.host !== 'timor.tech')
      .every((call) => !('if-none-match' in call.headers)),
  );
  assert.equal(world.fetchCalls.at(-1).headers['if-none-match'], original.etag);
  const after = cacheRow(2026);
  assert.equal(after.fetched_at, original.fetchedAt);
  assert.equal(after.holidays_json, JSON.stringify(original.holidays));
  assert.equal(after.workdays_json, JSON.stringify(original.workdays));
  assert.equal(after.checked_at, new Date(NOW).toISOString());
  assert.equal(after.source, original.source);
});

test('C1 F02：conflict 缓存不发送条件头，304 不改原缓存内容', async () => {
  const original = insertCache(2026, { status: 'conflict' });
  world.fetchHandler = () => new Response(null, { status: 304 });
  const result = await refresh();
  assert.equal(result.ok, false);
  assert.ok(world.fetchCalls.every((call) => !('if-none-match' in call.headers)));
  const after = cacheRow(2026);
  assert.equal(after.fetched_at, original.fetchedAt);
  assert.deepEqual(JSON.parse(after.holidays_json), original.holidays);
  assert.deepEqual(JSON.parse(after.workdays_json), original.workdays);
  assert.equal(after.status, original.status);
  assert.equal(after.source, original.source);
  assert.equal(stateRow('holiday-cn', 2026).last_error_code, 'http_error');
});

test('C1 F03：同源 304 元数据回退只 touch 新鲜期，cacheVersion 恰增一', async () => {
  const original = insertCache(2026);
  const version = holidays.getHolidayCacheVersion();
  world.fetchHandler = () => new Response(null, { status: 304 });
  const result = await refresh();
  assert.equal(result.ok, true);
  assert.deepEqual(world.fetchCalls[0].headers, {
    'user-agent': holidays.HOLIDAY_UA,
    accept: 'application/json',
    'if-none-match': original.etag,
    'if-modified-since': original.lastModified,
  });
  assert.equal(world.fetchCalls.length, 1);
  const after = cacheRow(2026);
  assert.equal(after.checked_at, new Date(NOW).toISOString());
  assert.equal(after.fetched_at, original.fetchedAt);
  assert.equal(after.holidays_json, JSON.stringify(original.holidays));
  assert.equal(after.workdays_json, JSON.stringify(original.workdays));
  assert.equal(after.etag, original.etag);
  assert.equal(after.last_modified, original.lastModified);
  assert.equal(after.entries, original.entries);
  assert.equal(after.payload_bytes, original.payloadBytes);
  assert.equal(holidays.getHolidayCacheVersion(), version + 1);
});

test('C1 F04：允许主 host 间相对重定向只请求两跳并清理首响应', async () => {
  let cancelled = 0;
  world.fetchHandler = (url) => {
    if (url.hostname === 'cdn.jsdelivr.net') {
      const { response } = notModifiedResponse();
      const original = response.body.cancel;
      response.body.cancel = async (...args) => {
        cancelled += 1;
        return original(...args);
      };
      Object.defineProperty(response, 'status', { value: 302 });
      Object.defineProperty(response, 'headers', {
        value: new Headers({
          location: 'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json',
        }),
      });
      return response;
    }
    return primary200();
  };
  const result = await refresh();
  assert.equal(result.ok, true);
  assert.equal(world.fetchCalls.length, 2);
  assert.equal(cancelled, 1);
  assert.ok(
    world.events.findIndex(
      (event) => event.kind === 'fetch' && event.host === 'raw.githubusercontent.com',
    ) >
      world.events.findIndex(
        (event) => event.kind === 'fetch' && event.host === 'cdn.jsdelivr.net',
      ),
  );
  for (const call of world.fetchCalls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.redirect, 'manual');
    assert.equal(call.hasSignal, true);
    assert.deepEqual(Object.keys(call.headers), ['user-agent', 'accept']);
  }
});

for (const [label, location] of [
  ['缺 Location', null],
  ['HTTP', 'http://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json'],
  ['userinfo', 'https://s423@raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json'],
  [
    '显式非默认 port',
    'https://raw.githubusercontent.com:8443/NateScarlet/holiday-cn/master/2026.json',
  ],
]) {
  test(`C1 F05a：重定向${label}拒绝且不请求目标`, async () => {
    world.fetchHandler = () => redirectResponse(location);
    const result = await refresh();
    assert.equal(result.ok, false);
    assert.equal(result.results[0].primaryError.code, 'blocked_redirect');
    assert.equal(result.results[0].primaryError.host, 'raw.githubusercontent.com');
    assert.equal(hostPaths().filter((path) => path.startsWith('timor.tech')).length, 1);
  });
}

test('C1 F05b：最多跟随三次重定向，第四次 302 停止且不发第五跳', async () => {
  world.fetchHandler = (url) => redirectResponse(url.pathname.replace('2026.json', '2026.json'));
  const result = await refresh(2026);
  assert.equal(result.ok, false);
  assert.equal(result.results[0].primaryError.code, 'redirects');
  const firstHostCalls = world.fetchCalls.filter((call) => call.host === 'cdn.jsdelivr.net');
  assert.equal(firstHostCalls.length, 4);
});

test('C1 F06a：200 空白 body 是未发布并停止主备', async () => {
  world.fetchHandler = () => new Response('  \n', { status: 200 });
  const result = await refresh();
  assert.equal(result.ok, true);
  assert.equal(result.results[0].status, 'not_published');
  assert.equal(result.results[0].bytes, 3);
  assert.equal(world.fetchCalls.length, 1);
  assert.equal(cacheRow(2026), null);
});

test('C1 F06b：无 Content-Length 的流式超限拒绝且不写缓存', async () => {
  const streams = [];
  world.fetchHandler = () => {
    const stream = streamResponse(
      [new Uint8Array(512 * 1024), new Uint8Array(512 * 1024), new Uint8Array(1)],
      { name: 's423-overflow' },
    );
    streams.push(stream);
    return stream.response;
  };
  const result = await refresh();
  assert.equal(result.ok, false);
  assert.equal(result.results[0].primaryError.code, 'payload_too_large');
  assert.equal(world.events.filter((event) => event.kind === 'cancel').length, 3);
  assert.ok(streams.every((stream) => stream.observed.released));
  assert.equal(cacheRow(2026), null);
});

test('C1 F07：AbortError 与普通网络错误分别保持 timeout/connect', async () => {
  for (const [kind, expected] of [
    ['abort', 'timeout'],
    ['ordinary', 'connect'],
  ]) {
    holidays.__holidayFetchTest.resetState();
    world.fetchCalls = [];
    world.fetchHandler = () => {
      if (kind === 'abort') {
        const error = new Error('s423 sensitive text is not returned');
        error.name = 'AbortError';
        throw error;
      }
      throw new Error('s423 sensitive text is not returned');
    };
    const result = await refresh();
    assert.equal(result.results[0].code, expected);
    assert.equal(result.results[0].httpStatus, 0);
    assert.equal(result.results[0].bytes, 0);
    assert.equal(JSON.stringify(result).includes('sensitive'), false);
  }
});

test('C1 F08a：共享 deadline 中途 AbortController 到期，标记 partial 且返回', async () => {
  setNow(NOW);
  world.fetchHandler = abortableFetch();
  const result = await refresh(2026, NOW - holidays.HOLIDAY_REFRESH_TOTAL_MS + 30);
  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.deepEqual(result.incompleteYears, [2026]);
  assert.equal(result.results[0].code, 'timeout');
  assert.equal(world.fetchCalls.length, 3);
});

test('C1 F08b：首跳返回后推进 Date，下一跳消费同一 deadline 而非重置', async () => {
  let clock = NOW - holidays.HOLIDAY_REFRESH_TOTAL_MS + 10;
  Date.now = () => clock;
  let calls = 0;
  onCleanup(() => {
    Date.now = () => NOW;
  });
  world.fetchHandler = () => {
    calls += 1;
    if (calls === 1) clock = NOW + 1;
    return new Response('s423', { status: 500 });
  };
  const result = await refresh(2026, NOW - holidays.HOLIDAY_REFRESH_TOTAL_MS + 10);
  assert.equal(result.partial, false);
  assert.equal(result.results[0].code, 'http_error');
  assert.equal(world.fetchCalls.length, 3);
});

test('C1 F09：状态行失败→成功→再失败保留 last_success_at 并重置计数', async () => {
  world.fetchHandler = () => new Response('s423', { status: 500 });
  await refresh();
  assert.equal(stateRow('holiday-cn', 2026).consecutive_failures, 1);
  assert.equal(stateRow('timor', 2026).consecutive_failures, 1);
  world.fetchHandler = primary200;
  await refresh();
  const success = stateRow('holiday-cn', 2026);
  assert.equal(success.consecutive_failures, 0);
  assert.equal(success.last_error_code, '');
  assert.equal(success.next_retry_at, null);
  world.fetchHandler = () => new Response('s423', { status: 500 });
  await refresh();
  const failed = stateRow('holiday-cn', 2026);
  assert.equal(failed.consecutive_failures, 1);
  assert.equal(failed.last_success_at, success.last_success_at);
  assert.ok(holidays.listHolidayFetchStates().every((row) => Object.keys(row).length === 10));
  assert.deepEqual(
    holidays.listHolidayFetchStates().map(({ source, year }) => ({ source, year })),
    [
      { source: 'holiday-cn', year: 2026 },
      { source: 'timor', year: 2026 },
    ],
  );
});

test('C1 F10：自动门 fresh 与未来 nextRetry 零外呼，到期可刷新', async () => {
  insertCache(2025, {
    fetchedAt: new Date(NOW - 2 * 3600_000).toISOString(),
    checkedAt: new Date(NOW - 3600_000).toISOString(),
  });
  insertCache(2026, {
    fetchedAt: new Date(NOW - 25 * 3600_000).toISOString(),
    checkedAt: new Date(NOW - 25 * 3600_000).toISOString(),
  });
  insertCache(2027);
  insertCache(2028);
  holidays.__holidayFetchTest.autoRefreshTick(NOW);
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(holidays.readHolidayCacheSnapshot({ now: NOW }).rows.get(2025).status, 'fresh');
});

test('C1 F10b：失败 nextRetry 未来时节流，到期重新进入既有刷新路径', async () => {
  const window = holidays.holidayWindowYears(NOW);
  const target = window[0];
  for (const year of window.slice(1)) {
    insertCache(year, {
      fetchedAt: new Date(NOW - 3600_000).toISOString(),
      checkedAt: new Date(NOW - 3600_000).toISOString(),
    });
  }
  world.fetchHandler = () => new Response('s423', { status: 500 });
  await refresh(target);
  const before = world.fetchCalls.length;
  await holidays.__holidayFetchTest.autoRefreshTick(NOW + 1_000, quietLogger);
  assert.equal(world.fetchCalls.length, before);
  await holidays.__holidayFetchTest.autoRefreshTick(
    NOW + holidays.HOLIDAY_RETRY_MS + 1_000,
    quietLogger,
  );
  assert.ok(world.fetchCalls.length > before);
});

test('C1 F11：主源异常保留 primaryError，备用成功仍只写备用缓存', async () => {
  world.fetchHandler = (url) =>
    url.hostname === 'timor.tech'
      ? jsonResponse(timorDocument({ '01-01': { holiday: true, name: 's423' } }))
      : new Response('s423', { status: 500 });
  const result = await refresh();
  assert.equal(result.ok, true);
  assert.equal(result.results[0].source, 'timor');
  assert.deepEqual(result.results[0].primaryError, {
    code: 'http_error',
    host: 'raw.githubusercontent.com',
    httpStatus: 500,
  });
  assert.equal(cacheRow(2026).source, 'timor');
});

test('C1 请求安全投影：固定方法、redirect、UA/Accept，不携带凭据', async () => {
  world.fetchHandler = primary200;
  await refresh();
  assert.deepEqual(requestProjection(), [
    {
      host: 'cdn.jsdelivr.net',
      path: '/gh/NateScarlet/holiday-cn@master/2026.json',
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': holidays.HOLIDAY_UA, accept: 'application/json' },
      hasSignal: true,
    },
  ]);
});
