/* MCP 巡检落库的版本校验：检查期间配置被修改/删除时丢弃旧结果。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { createCheckService } from '../src/modules/b5b/mcp/check-service.js';
import { createMcpRepository } from '../src/modules/b5b/mcp/repository.js';
import { createNotificationDispatcher } from '../src/modules/b6a/notifications.js';
import { createB5bNotificationAdapter } from '../src/composition/b5b-services.js';
import { seedChannel } from './helpers/b3b-seed.ts';
import type { PlatformDatabase } from '../src/types/db.js';

type MutateDuringCheck = (db: PlatformDatabase, key: Buffer) => void;
type NotifyEvent = { eventType: string; eventKey: string; name: string; [key: string]: unknown };
type CryptoFixture = { decryptSecret: (payload: string) => string | null };
type CacheFixture = {
  saves?: unknown[][];
  getToolCache: (...args: unknown[]) => unknown;
  saveToolCache: (...args: unknown[]) => unknown;
};
type CacheRecorder = CacheFixture & { saves: unknown[][] };
type UpstreamFixture = { checkUpstream: (...args: unknown[]) => Promise<unknown> };
type ServiceOptions = {
  repo?: ReturnType<typeof createMcpRepository>;
  crypto?: CryptoFixture;
  cache?: CacheFixture;
  upstream?: UpstreamFixture;
  clock?: () => number;
  notify?: (event: NotifyEvent) => void;
  clearEventState?: (eventType: string, eventKey: string) => void;
};
type CheckServiceFactory = (options: ServiceOptions) => ReturnType<typeof createCheckService>;

function makeEnv(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-check-'));
  fs.chmodSync(dir, 0o700);
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, key };
}

function cipherOf(key: Buffer, url: string) {
  return encryptCiphertext(key, JSON.stringify({ url, timeout: 10 }));
}

function insertServer(db: PlatformDatabase, key: Buffer, id = 1) {
  db.prepare(
    `INSERT INTO mcp_servers
       (id, name, slug, transport, config_cipher, host, enabled, direct_enabled, builtin, locked,
        last_check_status, last_error, last_error_code, created_at, updated_at)
     VALUES (?, 'Fixture MCP', 'fixture-mcp', 'http', ?, '127.0.0.1', 1, 1, 0, 0,
             '', '', '', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z')`,
  ).run(id, cipherOf(key, 'http://127.0.0.1:1/mcp'));
}

function makeService(
  db: PlatformDatabase,
  key: Buffer,
  {
    mutateDuringCheck,
    clearEventState,
    result,
  }: {
    mutateDuringCheck?: MutateDuringCheck;
    clearEventState?: (eventType: string, eventKey: string) => void;
    result?: unknown;
  } = {},
) {
  const cache: CacheRecorder = {
    saves: [],
    getToolCache: () => null,
    saveToolCache: (...args) => cache.saves.push(args),
  };
  const notifications: NotifyEvent[] = [];
  const upstream: UpstreamFixture = {
    async checkUpstream() {
      if (mutateDuringCheck) mutateDuringCheck(db, key);
      return (
        result ?? { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1, durationMs: 5 }
      );
    },
  };
  const service = (createCheckService as CheckServiceFactory)({
    repo: createMcpRepository(db),
    crypto: { decryptSecret: (cipher: string) => decryptCiphertext(key, cipher) },
    cache,
    upstream,
    clock: () => Date.parse('2026-12-07T00:00:00.000Z'),
    notify: (event) => notifications.push(event),
    clearEventState,
  });
  return { service, cache, notifications };
}

function rowOf(db: PlatformDatabase, id = 1) {
  return db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id);
}

test('检查期间配置被修改：不覆盖状态、不写缓存、不删除偏好、不发通知', async (t) => {
  const { db, key } = makeEnv(t);
  insertServer(db, key);
  const { service, cache, notifications } = makeService(db, key, {
    mutateDuringCheck: (database, secretKey) => {
      database
        .prepare('UPDATE mcp_servers SET config_cipher = ?, updated_at = ? WHERE id = 1')
        .run(cipherOf(secretKey, 'http://127.0.0.1:2/mcp'), '2026-12-07T00:00:01.000Z');
    },
  });

  await service.checkResource(1);

  const row = rowOf(db);
  assert.equal(row?.last_check_status, '', '旧检查结果不得覆盖新配置的状态');
  assert.equal(cache.saves.length, 0, '丢弃的结果不得写工具缓存');
  assert.deepEqual(notifications, [], '丢弃的结果不得发工具变更通知');
});

test('检查期间配置被删除：不写缓存、不发通知，也不抛错', async (t) => {
  const { db, key } = makeEnv(t);
  insertServer(db, key);
  const { service, cache, notifications } = makeService(db, key, {
    mutateDuringCheck: (database) => {
      database.prepare('DELETE FROM mcp_servers WHERE id = 1').run();
    },
  });

  const outcome = await service.checkResource(1);
  assert.equal(outcome.result.status, 'on', '本次检查结果仍返回给发起者');
  assert.equal(cache.saves.length, 0);
  assert.deepEqual(notifications, []);
  assert.equal(rowOf(db), undefined);
});

test('配置未变：正常写入状态、缓存和工具变更通知', async (t) => {
  const { db, key } = makeEnv(t);
  insertServer(db, key);
  const { service, cache, notifications } = makeService(db, key);

  await service.checkResource(1);

  const row = rowOf(db);
  assert.equal(row?.last_check_status, 'on');
  assert.equal(row?.last_check_at, '2026-12-07T00:00:00.000Z');
  assert.equal(cache.saves.length, 1);
  assert.equal(notifications[0]?.eventType, 'mcp_tools_changed');
});

/* ------------------------------ C1：A7 恢复清理去重 ------------------------------ */

function insertAggregationMember(db: PlatformDatabase, key: Buffer) {
  const stamp = '2026-01-02T03:04:05.000Z';
  db.prepare(
    `INSERT INTO mcp_aggregations (id, name, slug, created_at, updated_at)
     VALUES (1, 'Fixture 聚合', 'fixture-agg', ?, ?)`,
  ).run(stamp, stamp);
  db.prepare(
    `INSERT INTO mcp_aggregation_servers
       (id, aggregation_id, name, slug, transport, config_cipher, host, enabled,
        last_check_status, last_error, last_error_code, created_at, updated_at)
     VALUES (2, 1, 'Fixture 成员', 'fixture-member', 'http', ?, '127.0.0.1', 1,
             '', '', '', ?, ?)`,
  ).run(cipherOf(key, 'http://127.0.0.1:1/mcp'), stamp, stamp);
}

type ClearCall = [string, string];
type A7Mode = 'fail' | 'on' | 'warn' | 'empty';

async function assertIncompleteNoClear(db: PlatformDatabase, key: Buffer, cleared: ClearCall[]) {
  const incompleteResults = [
    {
      status: 'bad',
      tools: [{ name: 'fixture_tool' }],
      toolCount: 1,
      error: 'connect',
      errorCode: 'connect',
    },
    {
      status: 'warn',
      tools: [{ name: 'fixture_tool' }],
      toolCount: 1,
      error: 'warn',
      errorCode: 'warn',
    },
    { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1, truncated: true },
    { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1, conflicts: ['dup'] },
    { status: 'on', tools: [], toolCount: 0 },
  ];
  for (const result of incompleteResults) {
    const one = makeService(db, key, {
      result,
      clearEventState: (eventType, eventKey) => {
        cleared.push([eventType, eventKey]);
      },
    });
    await one.service.checkResource(1);
    assert.deepEqual(cleared, [], `不完整结果不得清理：${JSON.stringify(result)}`);
    assert.equal(one.notifications[0]?.eventType, 'mcp_check_failed');
  }
}

async function assertDiscardAndThrowNoImpact(
  db: PlatformDatabase,
  key: Buffer,
  cleared: ClearCall[],
) {
  const discarded = makeService(db, key, {
    clearEventState: (eventType, eventKey) => {
      cleared.push([eventType, eventKey]);
    },
    mutateDuringCheck: (database, secretKey) => {
      database
        .prepare('UPDATE mcp_servers SET config_cipher = ?, updated_at = ? WHERE id = 1')
        .run(cipherOf(secretKey, 'http://127.0.0.1:2/mcp'), '2026-12-07T00:00:01.000Z');
    },
  });
  await discarded.service.checkResource(1);
  assert.deepEqual(cleared, [], '因配置变更被丢弃的结果不得清理状态');

  const throwing = makeService(db, key, {
    result: { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1 },
    clearEventState: () => {
      throw new Error('clear failed');
    },
  });
  const outcome = await throwing.service.checkResource(1);
  assert.equal(outcome.result.status, 'on');
  assert.equal(throwing.cache.saves.length, 1, '清理异常不影响缓存更新与巡检结果');
}

test('A7：仅完整恢复成功清理精确基础键，不完整/丢弃/异常均不清理', async (t) => {
  const { db, key } = makeEnv(t);
  insertServer(db, key);
  insertAggregationMember(db, key);
  const cleared: ClearCall[] = [];
  const recordClear = (eventType: string, eventKey: string) => {
    cleared.push([eventType, eventKey]);
  };
  await assertIncompleteNoClear(db, key, cleared);

  const complete = makeService(db, key, {
    result: { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1 },
    clearEventState: recordClear,
  });
  await complete.service.checkResource(1);
  assert.deepEqual(cleared, [['mcp_check_failed', 'resource:1']]);
  cleared.length = 0;
  await assertDiscardAndThrowNoImpact(db, key, cleared);

  const memberClear: ClearCall[] = [];
  const member = makeService(db, key, {
    result: { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1 },
    clearEventState: (eventType, eventKey) => {
      memberClear.push([eventType, eventKey]);
    },
  });
  await member.service.checkMember(1, 2);
  assert.deepEqual(memberClear, [['mcp_check_failed', 'aggregation:1:2']]);
});

async function startA7Hook(t: TestContext) {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/hook`, count: () => requests };
}

function seedA7Channel(db: PlatformDatabase, key: Buffer, name: string, url: string) {
  return seedChannel(db, key, {
    name,
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url },
  });
}

function a7ResultFor(mode: A7Mode) {
  if (mode === 'fail') {
    return {
      status: 'bad',
      tools: [],
      toolCount: 0,
      error: 'connect failed',
      errorCode: 'connect',
      durationMs: 1,
    };
  }
  if (mode === 'warn') {
    return {
      status: 'warn',
      tools: [{ name: 'fixture_tool' }],
      toolCount: 1,
      error: 'warn',
      errorCode: 'warn',
      durationMs: 1,
    };
  }
  if (mode === 'empty') return { status: 'on', tools: [], toolCount: 0, durationMs: 1 };
  return { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1, durationMs: 1 };
}

function createA7Upstream(db: PlatformDatabase, key: Buffer) {
  let mode: A7Mode = 'fail';
  let mutateNext = false;
  return {
    setMode(next: A7Mode) {
      mode = next;
    },
    mutateNext() {
      mutateNext = true;
    },
    upstream: {
      async checkUpstream() {
        if (mutateNext) {
          mutateNext = false;
          db.prepare('UPDATE mcp_servers SET config_cipher = ? WHERE id = 1').run(
            cipherOf(key, 'http://127.0.0.1:9/mcp'),
          );
        }
        return a7ResultFor(mode);
      },
    },
  };
}

async function createA7Harness(t: TestContext) {
  const { db, key } = makeEnv(t);
  insertServer(db, key);
  insertAggregationMember(db, key);
  const hook = await startA7Hook(t);
  const channelA = seedA7Channel(db, key, 'A7-Hook-A', hook.url);
  const channelB = seedA7Channel(db, key, 'A7-Hook-B', hook.url);
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = createNotificationDispatcher({
    db,
    crypto: { decryptSecret: (payload: unknown) => decryptCiphertext(key, String(payload)) },
    clock: () => nowRef.value,
  });
  const notify = createB5bNotificationAdapter(dispatcher);
  const controller = createA7Upstream(db, key);
  const cache: CacheRecorder = {
    saves: [],
    getToolCache: () => null,
    saveToolCache: (...args) => cache.saves.push(args),
  };
  const service = (
    createCheckService as unknown as (
      options: Record<string, unknown>,
    ) => ReturnType<typeof createCheckService>
  )({
    repo: createMcpRepository(db),
    crypto: { decryptSecret: (cipher: string) => decryptCiphertext(key, cipher) },
    cache,
    upstream: controller.upstream,
    clock: () => Date.parse('2026-12-07T00:00:00.000Z'),
    notify: (event: NotifyEvent) => notify(event),
    clearEventState: (eventType: string, eventKey: string) =>
      dispatcher.clearEventState(eventType, eventKey),
  });
  return {
    db,
    service,
    dispatcher,
    channelA,
    channelB,
    hookCount: hook.count,
    setMode: controller.setMode,
    mutateNext: controller.mutateNext,
  };
}

type A7Harness = Awaited<ReturnType<typeof createA7Harness>>;

function eventStateKeys(db: PlatformDatabase, eventType: string) {
  return (
    db
      .prepare(
        'SELECT event_key FROM notification_event_state WHERE event_type = ? ORDER BY event_key',
      )
      .all(eventType) as Array<{ event_key: string }>
  ).map((row) => row.event_key);
}

function notificationDeliveryCount(db: PlatformDatabase, eventType = 'mcp_check_failed') {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM notification_deliveries WHERE event_type = ?')
        .get(eventType) as { n: number }
    ).n,
  );
}

function channelKey(channelId: number, base: string) {
  return `ch${channelId}|${encodeURIComponent(base)}`;
}

async function runResourceFirstFailure(h: A7Harness) {
  await h.service.checkResource(1);
  await h.dispatcher.flush(2000);
  assert.equal(h.hookCount(), 2, '两个渠道各投递一次');
  assert.equal(notificationDeliveryCount(h.db), 2);
  assert.deepEqual(
    eventStateKeys(h.db, 'mcp_check_failed'),
    [channelKey(h.channelA.id, 'resource:1'), channelKey(h.channelB.id, 'resource:1')].sort(),
  );
  const stamp = '2026-12-16T00:00:00.000Z';
  const insertState = h.db.prepare(
    `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
     VALUES (?, ?, ?, ?)`,
  );
  insertState.run('mcp_check_failed', 'resource:1', 'base-key', stamp);
  insertState.run(
    'mcp_check_failed',
    channelKey(h.channelA.id, 'resource:2'),
    'other-object',
    stamp,
  );
  insertState.run(
    'mcp_tools_changed',
    channelKey(h.channelA.id, 'resource:1'),
    'other-event',
    stamp,
  );
}

async function runResourceRecoverAndSecondFailure(h: A7Harness) {
  h.setMode('on');
  const recovered = await h.service.checkResource(1);
  await h.dispatcher.flush(500);
  assert.equal(recovered.result.status, 'on');
  assert.equal(h.hookCount(), 2, '恢复成功不发恢复通知');
  assert.equal(notificationDeliveryCount(h.db), 2, '恢复不新增失败投递记录');
  assert.deepEqual(eventStateKeys(h.db, 'mcp_check_failed').sort(), [
    channelKey(h.channelA.id, 'resource:2'),
  ]);
  assert.ok(
    eventStateKeys(h.db, 'mcp_tools_changed').includes(channelKey(h.channelA.id, 'resource:1')),
    '其他事件类型状态不得清理',
  );
  h.setMode('fail');
  await h.service.checkResource(1);
  await h.dispatcher.flush(2000);
  assert.equal(h.hookCount(), 4, '再次失败立即重新派发，不被去重吞掉');
  assert.equal(notificationDeliveryCount(h.db), 4);
  assert.ok(
    eventStateKeys(h.db, 'mcp_check_failed').includes(channelKey(h.channelA.id, 'resource:1')),
  );
  assert.ok(
    eventStateKeys(h.db, 'mcp_check_failed').includes(channelKey(h.channelB.id, 'resource:1')),
  );
}

async function runResourceNoClearCases(h: A7Harness) {
  h.setMode('warn');
  await h.service.checkResource(1);
  await h.dispatcher.flush(1000);
  assert.equal(notificationDeliveryCount(h.db), 4, 'warn 不清理，窗口内仍被去重');
  assert.ok(
    eventStateKeys(h.db, 'mcp_check_failed').includes(channelKey(h.channelA.id, 'resource:1')),
  );
  h.setMode('empty');
  await h.service.checkResource(1);
  await h.dispatcher.flush(1000);
  assert.equal(notificationDeliveryCount(h.db), 4, '工具为空不清理');
  assert.ok(
    eventStateKeys(h.db, 'mcp_check_failed').includes(channelKey(h.channelA.id, 'resource:1')),
  );
  h.setMode('fail');
  const keysBeforeDiscard = eventStateKeys(h.db, 'mcp_check_failed');
  h.mutateNext();
  await h.service.checkResource(1);
  await h.dispatcher.flush(1000);
  assert.equal(notificationDeliveryCount(h.db), 4, '配置变更丢弃不清理也不派发');
  assert.deepEqual(eventStateKeys(h.db, 'mcp_check_failed'), keysBeforeDiscard);
}

async function runAggregationCycle(h: A7Harness) {
  await h.service.checkMember(1, 2);
  await h.dispatcher.flush(2000);
  assert.equal(h.hookCount(), 6, '聚合成员失败正常派发');
  assert.equal(notificationDeliveryCount(h.db), 6);
  assert.ok(
    eventStateKeys(h.db, 'mcp_check_failed').includes(channelKey(h.channelA.id, 'aggregation:1:2')),
  );
  h.setMode('on');
  const recovered = await h.service.checkMember(1, 2);
  await h.dispatcher.flush(500);
  assert.equal(recovered.result.status, 'on');
  assert.equal(h.hookCount(), 6, '聚合成员恢复不发恢复通知');
  assert.equal(
    eventStateKeys(h.db, 'mcp_check_failed').some((key) => key.includes('aggregation%3A1%3A2')),
    false,
    '聚合成员恢复清理全部渠道去重键',
  );
  h.setMode('fail');
  await h.service.checkMember(1, 2);
  await h.dispatcher.flush(2000);
  assert.equal(h.hookCount(), 8, '聚合成员再次失败立即重新派发');
  assert.equal(notificationDeliveryCount(h.db), 8);
}

test('A7：真实 dispatcher 去重状态清理——失败→恢复→再失败立即重投、资源与聚合成员均生效', async (t) => {
  const h = await createA7Harness(t);
  await runResourceFirstFailure(h);
  await runResourceRecoverAndSecondFailure(h);
  await runResourceNoClearCases(h);
  await runAggregationCycle(h);
});
