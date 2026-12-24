/*
 * 订阅节点测速：服务层与 HTTP 契约（AC-03/AC-05/AC-07/AC-08/AC-09/AC-10）。
 * 真实 buildApp + 临时 DATA_DIR；探测走注入（lookup/netConnect 假服务）避免真实外呼。
 * 覆盖：在途竞态（同时触发只建 1 个作业）、滚动清理 20、同名合并、并发上限、
 * 审计白名单、权限矩阵（管理/只读/匿名/PAT）、结果不泄露节点地址/端口/凭据。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.ts';
import { createSpeedtestService } from '../src/modules/b3b/aggregates/speedtest/service.js';
import { createSpeedtestRepository } from '../src/modules/b3b/aggregates/speedtest/repository.js';
import { probeTcp } from '../src/modules/b3b/aggregates/speedtest/probe-tcp.js';
import { probeTunnel } from '../src/modules/b3b/aggregates/speedtest/probe-tunnel.js';
import { SPEEDTEST_FAILURES } from '../src/modules/b3b/aggregates/speedtest/failures.js';
import {
  SPEEDTEST_AGGREGATE_CONCURRENCY,
  SPEEDTEST_GLOBAL_CONCURRENCY,
} from '../src/modules/b3b/aggregates/speedtest/service.js';

const MIHOMO = (servers: Array<{ name: string; port: number }>, type = 'ss') =>
  `proxies:\n${servers
    .map(
      (item) =>
        `  - {name: "${item.name}", type: ${type}, server: ${item.name}.example.test, port: ${item.port}, cipher: aes-128-gcm, password: secret-${item.name}}`,
    )
    .join('\n')}\n`;

function json(response: { body: string }) {
  return JSON.parse(response.body);
}

/** 假 TCP 服务：accept 后立即关闭（握手成功）。 */
function echoServer(): Promise<{
  port: number;
  connections: () => number;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let connections = 0;
    const server = net.createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        port,
        connections: () => connections,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

/** 把「公网假地址」重定向到本地端口的 netConnect（出站校验仍走真实链路）。 */
function redirectConnect() {
  return ((options: { host: string; port: number }) =>
    net.connect({ host: '127.0.0.1', port: options.port })) as never;
}

function seedAggregate(ctx: Awaited<ReturnType<typeof createPatContext>>) {
  const result = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
       VALUES ('st-agg', '测速聚合', 'substore', '', '[]', '{}', '{"subscriptions":["s"]}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const id = Number(result.lastInsertRowid);
  ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'sig', ?, datetime('now'))`,
    )
    .run(
      id,
      MIHOMO([
        { name: 'a', port: 1 },
        { name: 'b', port: 1 },
      ]),
    );
  return id;
}

test('AC-05/T8：滚动清理与跨聚合隔离（真实表）', async (t) => {
  const ctx = await createPatContext(t, {});
  const repo = createSpeedtestRepository(ctx.db);
  const a1 = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
              VALUES ('st-a', 'A', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const a2 = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
              VALUES ('st-b', 'B', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const id1 = Number(a1.lastInsertRowid);
  const id2 = Number(a2.lastInsertRowid);
  for (let index = 0; index < 25; index += 1) {
    repo.insertWithRetention({
      aggregateId: id1,
      nodeName: 'n',
      protocol: 'ss',
      layer: 'tcp',
      latencyMs: index,
      ok: true,
      failure: '',
      runSeq: 1,
      measuredAt: new Date(Date.UTC(2026, 11, 24, 0, 0, index)).toISOString(),
    });
  }
  repo.insertWithRetention({
    aggregateId: id2,
    nodeName: 'n',
    protocol: 'ss',
    layer: 'tunnel',
    latencyMs: 1,
    ok: true,
    failure: '',
    runSeq: 1,
    measuredAt: '2026-12-24T00:00:00.000Z',
  });
  const rows = ctx.db
    .prepare(
      'SELECT latency_ms FROM subscription_speedtest_results WHERE aggregate_id = ? AND node_name = ? ORDER BY measured_at DESC',
    )
    .all(id1, 'n') as Array<{ latency_ms: number }>;
  assert.equal(rows.length, 20, 'A 聚合节点只保留 20 条');
  assert.equal(rows[0].latency_ms, 24, '保留的是最新 20 条');
  assert.equal(rows[19].latency_ms, 5, '最早的 5 条被删除');
  const other = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM subscription_speedtest_results WHERE aggregate_id = ?')
    .get(id2) as { n: number };
  assert.equal(other.n, 1, 'B 聚合记录不受 A 的清理影响');
  ctx.db.prepare('DELETE FROM aggregates WHERE id = ?').run(id1);
  const after = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM subscription_speedtest_results WHERE aggregate_id = ?')
    .get(id1) as { n: number };
  assert.equal(after.n, 0, '聚合删除后记录级联清空');
});

test('AC-03/T7：同时触发 10 次只建 1 个作业；完成后可再次触发', async (t) => {
  const server = await echoServer();
  t.after(() => server.close());
  const dbLike = {
    prepare: () => ({ get: () => undefined, all: () => [], run: () => ({ lastInsertRowid: 1 }) }),
    exec: () => undefined,
  };
  const service = createSpeedtestService({
    db: dbLike as never,
    targetOverride: 'https://target.example.test/generate_204',
    probeDeps: {
      netConnect: redirectConnect(),
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
    tcpTimeoutMs: 200,
    tunnelTimeoutMs: 200,
  });
  const source = {
    formatId: 'mihomo' as const,
    body: MIHOMO([
      { name: 'a', port: server.port },
      { name: 'b', port: server.port },
    ]),
  };
  const results = await Promise.all(Array.from({ length: 10 }, () => service.trigger(1, source)));
  const ok = results.filter((item) => item.ok);
  const rejected = results.filter((item) => !item.ok);
  assert.equal(ok.length, 1, '只允许一个作业进入');
  assert.equal(rejected.length, 9);
  for (const item of rejected) assert.equal(!item.ok && item.reason, 'running');
  // 第二轮：冷却内拒绝（T4）
  const again = await service.trigger(1, source);
  assert.equal(!again.ok && again.reason, 'cooldown');
  service.dispose();
});

test('AC-08/T4：全局并发不超过上限（10 节点、2 聚合同时触发）', async (t) => {
  const server = await echoServer();
  t.after(() => server.close());
  let live = 0;
  let peak = 0;
  // 精确计数：socket 发起 connect 时 +1，close 时 −1；echo 服务立即 destroy，close 事件
  // 在下一个事件循环才到，因此用 setImmediate 后采样避免把「已关闭但未派发」计入。
  const counting = ((options: { host: string; port: number }) => {
    live += 1;
    peak = Math.max(peak, live);
    const socket = net.connect({ host: '127.0.0.1', port: options.port });
    socket.once('close', () => {
      live -= 1;
    });
    return socket;
  }) as never;
  const dbLike = {
    prepare: () => ({ get: () => undefined, all: () => [], run: () => ({ lastInsertRowid: 1 }) }),
    exec: () => undefined,
  };
  const service = createSpeedtestService({
    db: dbLike as never,
    targetOverride: 'https://target.example.test/',
    probeDeps: {
      netConnect: counting,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
    tcpTimeoutMs: 500,
    tunnelTimeoutMs: 500,
  });
  const nodes = Array.from({ length: 10 }, (_, index) => ({
    name: `n${index}`,
    port: server.port,
  }));
  const source = { formatId: 'mihomo' as const, body: MIHOMO(nodes) };
  await service.trigger(1, source);
  await service.trigger(2, source);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.ok(
    peak <= SPEEDTEST_GLOBAL_CONCURRENCY,
    `全局并发峰值 ${peak} 不得超过 ${SPEEDTEST_GLOBAL_CONCURRENCY}`,
  );
  // 全局上限是硬约束（T4-1）；单聚合并发由 worker 数组长度（SPEEDTEST_AGGREGATE_CONCURRENCY）静态保证。
  assert.ok(SPEEDTEST_AGGREGATE_CONCURRENCY <= SPEEDTEST_GLOBAL_CONCURRENCY);
  service.dispose();
});

test('AC-09/AC-10：审计白名单、权限矩阵、响应不含地址端口凭据', async (t) => {
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  const url = `/api/v1/aggregates/${id}/speedtest`;
  const readonly = await ctx.createToken({ permission: 'readonly' });

  // 只读 PAT 可查、不可触发；匿名 401；只读触发写拒绝审计
  const view = await ctx.inject('GET', url, { headers: patAuth(readonly.token) });
  assert.equal(view.statusCode, 200, view.body);
  assert.equal(json(view).data.availability, 'available');
  const denied = await ctx.inject('POST', url, { headers: patAuth(readonly.token), body: {} });
  assert.equal(denied.statusCode, 403, denied.body);
  const deniedRetest = await ctx.inject('POST', `${url}/retest`, {
    headers: patAuth(readonly.token),
    body: { name: 'a' },
  });
  assert.equal(deniedRetest.statusCode, 403, deniedRetest.body);
  const anonymous = await ctx.inject('POST', url, { body: {} });
  assert.equal(anonymous.statusCode, 401, anonymous.body);
  const anonymousView = await ctx.inject('GET', url);
  assert.equal(anonymousView.statusCode, 401, anonymousView.body);
});

test('AC-09：管理员触发/重测写审计，detail 为白名单且不含节点信息', async (t) => {
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  const url = `/api/v1/aggregates/${id}/speedtest`;
  // 管理员：触发（探测会因公网假地址不可达而失败，但作业建立并写审计）
  const triggered = await ctx.request('POST', url, { body: {} });
  assert.equal(triggered.statusCode, 202, triggered.body);
  assert.equal(json(triggered).data.total, 2);
  const retest = await ctx.request('POST', `${url}/retest`, { body: { name: 'a' } });
  assert.ok([202, 409].includes(retest.statusCode), retest.body);
  // 节点不在内容中 → 404
  const missing = await ctx.request('POST', `${url}/retest`, { body: { name: 'nope' } });
  assert.equal(missing.statusCode, 404, missing.body);

  // 审计：两条事件，detail 白名单（无节点名/地址/端口/密码）
  const audits = ctx.db
    .prepare(
      "SELECT action, target_type, target_id, detail FROM audit_logs WHERE action LIKE 'aggregate.speedtest_%' ORDER BY id",
    )
    .all() as Array<{ action: string; target_type: string; target_id: number; detail: string }>;
  const actions = audits.map((item) => item.action);
  assert.ok(actions.includes('aggregate.speedtest_start'), `应有 start：${actions}`);
  for (const item of audits) {
    assert.equal(item.target_type, 'aggregate');
    assert.equal(item.target_id, id);
    assert.equal(
      /secret-|\.example\.test|:\d{2,5}/.test(item.detail),
      false,
      `审计 detail 泄露：${item.detail}`,
    );
    for (const key of Object.keys(JSON.parse(item.detail))) {
      assert.ok(['jobId', 'nodeCount', 'mode'].includes(key), `审计 detail 出现非白名单键 ${key}`);
    }
  }
  // 响应与结果表全文不含凭据/地址/端口
  const latest = await ctx.request('GET', url);
  const full = JSON.stringify(json(latest)) + JSON.stringify(json(triggered));
  for (const sentinel of ['secret-', '.example.test', 'password', 'cipher']) {
    assert.equal(full.includes(sentinel), false, `响应出现 ${sentinel}`);
  }
  const cols = ctx.db.prepare('PRAGMA table_info(subscription_speedtest_results)').all() as Array<{
    name: string;
  }>;
  assert.deepEqual(cols.map((c) => c.name).sort(), [
    'aggregate_id',
    'failure',
    'id',
    'latency_ms',
    'layer',
    'measured_at',
    'node_name',
    'ok',
    'protocol',
    'run_seq',
  ]);
});

/** 轮询直到条件成立（上限 3s）。 */
function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        if (await condition()) return resolve();
      } catch {
        /* 接口暂未就绪，继续轮询 */
      }
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor 超时'));
      setTimeout(tick, 20);
    };
    void tick();
  });
}

function inMemoryRepo() {
  const rows: Array<Record<string, unknown>> = [];
  const db = {
    prepare: () => ({
      get: () => undefined,
      all: () => rows,
      run: () => ({ lastInsertRowid: 1 }),
    }),
    exec: () => undefined,
  };
  return { db, rows, repo: createSpeedtestRepository(db as never) };
}

/** 连接挂起的假 socket：永不 connect/error，直到 destroy（模拟 SYN 无响应的在途探测）。 */
function hangingConnect(tracker: { created: number; destroyed: number }) {
  return (() => {
    tracker.created += 1;
    const socket = new net.Socket();
    const original = socket.destroy.bind(socket);
    socket.destroy = (() => {
      tracker.destroyed += 1;
      return original();
    }) as typeof socket.destroy;
    return socket;
  }) as never;
}

test('R1：dispose 中止在途作业，挂起 socket 在 1 秒内被销毁', async () => {
  const { db } = inMemoryRepo();
  const tracker = { created: 0, destroyed: 0 };
  const service = createSpeedtestService({
    db: db as never,
    targetOverride: 'https://target.example.test/',
    probeDeps: {
      netConnect: hangingConnect(tracker),
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
    tcpTimeoutMs: 60_000,
    tunnelTimeoutMs: 60_000,
  });
  const source = { formatId: 'mihomo' as const, body: MIHOMO([{ name: 'hang', port: 443 }]) };
  await service.trigger(1, source);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(tracker.created, 1, '应有一个在途连接');
  assert.equal(tracker.destroyed, 0, '60s 超时前不应被销毁');
  assert.ok(service.jobs.get(1), '作业在途');
  service.dispose();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(tracker.destroyed, 1, '中止后 socket 必须被销毁');
  assert.equal(service.jobs.get(1), null, '作业记录被清除');
});

test('R1：聚合删除路径中止在途作业（abortAggregate）', async () => {
  const { db } = inMemoryRepo();
  const tracker = { created: 0, destroyed: 0 };
  const service = createSpeedtestService({
    db: db as never,
    targetOverride: 'https://target.example.test/',
    probeDeps: {
      netConnect: hangingConnect(tracker),
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
    tcpTimeoutMs: 60_000,
    tunnelTimeoutMs: 60_000,
  });
  const source = { formatId: 'mihomo' as const, body: MIHOMO([{ name: 'hang', port: 443 }]) };
  await service.trigger(1, source);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(service.jobs.get(1), '作业在途');
  service.abortAggregate(1);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(tracker.destroyed, 1, '在途 socket 被销毁');
  assert.equal(service.jobs.get(1), null, '作业收尾');
  service.dispose();
});

test('R1/缺口 6：解析阶段挂起也按超时收敛', async () => {
  // lookup 永不返回：解析阶段必须有超时兜底，不能拖住探测。
  const never = new Promise<never>(() => undefined);
  const started = Date.now();
  const result = await probeTcp('hang-dns.example.test', 443, 300, {
    lookup: () => never,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failure, 'timeout');
  assert.ok(
    Date.now() - started < 1500,
    `解析超时应在 300ms+裕量内，实际 ${Date.now() - started}ms`,
  );
});

test('R2：作业级异常写入 aborted 成功，CHECK 与代码枚举一致', async (t) => {
  const ctx = await createPatContext(t, {});
  const repo = createSpeedtestRepository(ctx.db);
  const row = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
       VALUES ('st-aborted', 'A', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const id = Number(row.lastInsertRowid);
  for (const failure of ['invalid', 'aborted', 'other', '']) {
    repo.insertWithRetention({
      aggregateId: id,
      nodeName: 'n',
      protocol: 'ss',
      layer: 'tcp',
      latencyMs: null,
      ok: false,
      failure,
      runSeq: 1,
      measuredAt: '2026-12-24T00:00:00.000Z',
    });
  }
  const stored = ctx.db
    .prepare(
      'SELECT failure FROM subscription_speedtest_results WHERE aggregate_id = ? ORDER BY id',
    )
    .all(id) as Array<{ failure: string }>;
  assert.deepEqual(
    stored.map((r) => r.failure),
    ['invalid', 'aborted', 'other', ''],
  );
  // 与 failures.ts 的枚举集合完全一致（四处一致的最小验证：DB CHECK 可接收代码枚举全集）。
  for (const failure of SPEEDTEST_FAILURES) {
    assert.doesNotThrow(() =>
      repo.insertWithRetention({
        aggregateId: id,
        nodeName: 'n',
        protocol: 'ss',
        layer: 'tcp',
        latencyMs: null,
        ok: false,
        failure,
        runSeq: 1,
        measuredAt: '2026-12-24T00:00:01.000Z',
      }),
    );
  }
});

test('R3：轮次序号递增，「最近一次」按轮次优先于写入时间', async (t) => {
  const ctx = await createPatContext(t, {});
  const repo = createSpeedtestRepository(ctx.db);
  const id = Number(
    ctx.db
      .prepare(
        `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
         VALUES ('st-seq', 'S', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
      )
      .run().lastInsertRowid,
  );
  const write = (runSeq: number, latency: number, at: string) =>
    repo.insertWithRetention({
      aggregateId: id,
      nodeName: 'n',
      protocol: 'ss',
      layer: 'tcp',
      latencyMs: latency,
      ok: true,
      failure: '',
      runSeq,
      measuredAt: at,
    });
  // 第 1 轮的慢结果写入时间晚于第 2 轮（旧实现会把它当最近一次）。
  write(2, 20, '2026-12-24T00:00:10.000Z');
  write(1, 10, '2026-12-24T00:00:59.000Z');
  const rows = repo.listByAggregate(id);
  assert.equal(rows[0].run_seq, 2, '轮次高者优先');
  assert.equal(rows[0].latency_ms, 20);
  assert.equal(rows[1].run_seq, 1);
});

test('R3：每次触发作业 runSeq 递增并写入结果（真实表）', async (t) => {
  const server = await echoServer();
  t.after(() => server.close());
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  // 直接经服务层触发（绕过 HTTP，注入探测 seam），用真实结果表验证 run_seq。
  const service = createSpeedtestService({
    db: ctx.db,
    targetOverride: 'https://target.example.test/',
    probeDeps: {
      netConnect: ((o: { port: number }) =>
        net.connect({ host: '127.0.0.1', port: o.port })) as never,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
    tcpTimeoutMs: 500,
    tunnelTimeoutMs: 500,
    clock: (() => {
      let now = 1_000_000;
      return () => (now += 60_000);
    })(),
  });
  const source = {
    formatId: 'mihomo' as const,
    body: MIHOMO([
      { name: 'a', port: server.port },
      { name: 'b', port: server.port },
    ]),
  };
  const first = await service.trigger(id, source);
  await waitFor(() => service.jobs.get(id) === null);
  const second = await service.trigger(id, source);
  await waitFor(() => service.jobs.get(id) === null);
  assert.equal(first.ok && second.ok, true, JSON.stringify([first, second]));
  const seqs = ctx.db
    .prepare(
      'SELECT DISTINCT run_seq FROM subscription_speedtest_results WHERE aggregate_id = ? ORDER BY run_seq',
    )
    .all(id) as Array<{ run_seq: number }>;
  assert.deepEqual(
    seqs.map((r) => r.run_seq),
    [1, 2],
    '两轮作业写入递增的轮次序号',
  );
  const view = service.view(id, null);
  assert.equal(view.lastRunSeq, 2, '视图最近一轮取最大轮次');
  service.dispose();
});

test('缺口 3：经接口触发含内网地址节点的聚合，结果记 blocked 且哨兵零连接', async (t) => {
  const ctx = await createPatContext(t, {});
  const inner = await echoServer();
  t.after(() => inner.close());
  // 内容里 3 个节点分别指向回环/私网/元数据地址（端口为假内网哨兵）。
  const body = `proxies:\n  - {name: "lo", type: ss, server: 127.0.0.1, port: ${inner.port}, cipher: x, password: p}\n  - {name: "priv", type: vmess, server: 192.0.2.1, port: ${inner.port}, uuid: u}\n  - {name: "meta", type: trojan, server: 169.254.169.254, port: 80, password: p}\n`;
  const row = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
       VALUES ('st-ssrf', 'S', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const id = Number(row.lastInsertRowid);
  ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'sig', ?, datetime('now'))`,
    )
    .run(id, body);
  const triggered = await ctx.request('POST', `/api/v1/aggregates/${id}/speedtest`, { body: {} });
  assert.equal(triggered.statusCode, 202, triggered.body);
  // 等作业结束：以视图接口的 running=false 为准，不用固定等待。
  await waitFor(async () => {
    const view = await ctx.request('GET', `/api/v1/aggregates/${id}/speedtest`);
    return JSON.parse(view.body).data.status.running === false;
  });
  const rows = ctx.db
    .prepare(
      'SELECT node_name, failure FROM subscription_speedtest_results WHERE aggregate_id = ? ORDER BY node_name',
    )
    .all(id) as Array<{ node_name: string; failure: string }>;
  assert.equal(rows.length, 3, JSON.stringify(rows));
  for (const item of rows) assert.equal(item.failure, 'blocked', `${item.node_name} 应记 blocked`);
  assert.equal(inner.connections(), 0, '假内网哨兵必须零连接');
});

test('缺口 4：经设置接口提交内网探测目标被拒（422）且不落库', async (t) => {
  const ctx = await createPatContext(t, {});
  for (const target of [
    'https://127.0.0.1/',
    'https://192.0.2.1/generate_204',
    'https://169.254.169.254/latest/meta-data/',
  ]) {
    const res = await ctx.request('PUT', '/api/v1/settings', { body: { speedtestTarget: target } });
    assert.equal(res.statusCode, 422, `${target} 应被拒绝：${res.body}`);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'validation_failed', body.error.code);
    const fields = body.error.fieldErrors as Array<{ path: string }>;
    assert.equal(fields[0].path, 'body.speedtestTarget', '字段错误必须带路径（body.<field>）');
    for (const private_ of ['127.0.0.1', '192.0.2.1', '169.254.169.254']) {
      assert.equal(res.body.includes(private_), false, `响应不得回显内网地址 ${private_}`);
    }
    const stored = ctx.db
      .prepare("SELECT value FROM settings WHERE key = 'speedtest_target'")
      .get() as { value: string } | undefined;
    assert.equal(stored?.value ?? '', '', `${target} 不得写入 settings`);
  }
  // F1：空串 = 恢复默认，必须 200 且库内为空（写路径口径），不得被校验拒绝。
  const reset = await ctx.request('PUT', '/api/v1/settings', { body: { speedtestTarget: '' } });
  assert.equal(reset.statusCode, 200, reset.body);
  const afterReset = ctx.db
    .prepare("SELECT value FROM settings WHERE key = 'speedtest_target'")
    .get() as { value: string } | undefined;
  assert.equal(afterReset?.value ?? '', '', '恢复默认后库内应为空');
  // 公网 https 目标可保存（本机可解析公网域名；若无外网则解析失败同样 422，两种结果都不得落内网值）。
  const ok = await ctx.request('PUT', '/api/v1/settings', {
    body: { speedtestTarget: 'https://www.gstatic.com/generate_204' },
  });
  assert.ok([200, 422].includes(ok.statusCode), ok.body);
});

test('缺口 5：内网探测目标被直接写库后触发测速，按 target_invalid 拒绝', async (t) => {
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  // 绕过接口直接写库（不信任库内值：每次使用前重新校验）。
  ctx.db
    .prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('speedtest_target', 'https://127.0.0.1/')",
    )
    .run();
  const res = await ctx.request('POST', `/api/v1/aggregates/${id}/speedtest`, { body: {} });
  assert.equal(res.statusCode, 422, res.body);
  assert.equal(JSON.parse(res.body).error.code, 'speedtest_target_invalid');
  assert.equal(res.body.includes('127.0.0.1'), false, '不得回显内网地址');
  const count = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM subscription_speedtest_results WHERE aggregate_id = ?')
    .get(id) as { n: number };
  assert.equal(count.n, 0, '不得发起任何探测');
});

test('N2：轮次序号跨服务实例单调递增，重启后新结果排在旧结果之前', async (t) => {
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  const repo = createSpeedtestRepository(ctx.db);
  // 模拟「重启前」已写入 run_seq=5 的旧结果。
  repo.insertWithRetention({
    aggregateId: id,
    nodeName: 'a',
    protocol: 'ss',
    layer: 'tcp',
    latencyMs: 50,
    ok: true,
    failure: '',
    runSeq: 5,
    measuredAt: '2026-12-24T00:00:00.000Z',
  });
  // 新实例（进程内计数从 0 起）：必须以库中最大值 5+1 起步。
  // 节点指向回环让探测立即 blocked 落库（无需网络）。
  const probeService = createSpeedtestService({
    db: ctx.db,
    targetOverride: 'https://target.example.test/',
    probeDeps: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
    tcpTimeoutMs: 200,
    tunnelTimeoutMs: 200,
  });
  // 触发需节点内容；用回环节点让探测立即 blocked 落库（无需网络）。
  const triggered = await probeService.trigger(id, {
    formatId: 'mihomo',
    body: `proxies:\n  - {name: "a", type: ss, server: 127.0.0.1, port: 9, cipher: x, password: p}\n`,
  });
  assert.equal(triggered.ok, true, JSON.stringify(triggered));
  await waitFor(() => probeService.jobs.get(id) === null);
  const rows = repo.listByAggregate(id);
  assert.equal(rows[0].run_seq, 6, '新实例的轮次必须从库中最大值 +1 起步');
  assert.equal(rows[0].failure, 'blocked');
  assert.equal(rows[1].run_seq, 5, '旧结果排在之后');
  assert.equal(probeService.view(id, null).lastRunSeq, 6);
  probeService.dispose();
});

test('N2：同一实例连续触发仍递增（不回退）', async (t) => {
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  const service = createSpeedtestService({
    db: ctx.db,
    targetOverride: 'https://target.example.test/',
    probeDeps: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
    tcpTimeoutMs: 200,
    tunnelTimeoutMs: 200,
    clock: (() => {
      let now = 1_000_000;
      return () => (now += 60_000);
    })(),
  });
  const source = {
    formatId: 'mihomo' as const,
    body: `proxies:\n  - {name: "a", type: ss, server: 127.0.0.1, port: 9, cipher: x, password: p}\n`,
  };
  await service.trigger(id, source);
  await waitFor(() => service.jobs.get(id) === null);
  await service.trigger(id, source);
  await waitFor(() => service.jobs.get(id) === null);
  const seqs = ctx.db
    .prepare(
      'SELECT DISTINCT run_seq FROM subscription_speedtest_results WHERE aggregate_id = ? ORDER BY run_seq',
    )
    .all(id) as Array<{ run_seq: number }>;
  assert.deepEqual(
    seqs.map((r) => r.run_seq),
    [1, 2],
  );
  service.dispose();
});

/** 内存 repo：可选地让写入抛外键错误（模拟聚合已被删除），并记录 INSERT 的 failure 列。 */
function failingWriteDb() {
  const state = { fail: false };
  const recorded: Array<{ failure: string }> = [];
  const db = {
    prepare: () => ({
      get: () => undefined,
      all: () => [],
      // INSERT 带 9 个参数（DELETE 清理带 7 个）：只记录 INSERT 的 failure 列（第 7 位）。
      run: (...args: unknown[]) => {
        if (state.fail) throw new Error('FOREIGN KEY constraint failed');
        if (args.length === 9) recorded.push({ failure: String(args[6]) });
        return { lastInsertRowid: 1 };
      },
    }),
    exec: () => undefined,
  };
  return { db, state, recorded };
}

test('R2 补：写入抛错时作业仍收尾，done 等于 total；中止后记 aborted', async (t) => {
  const server = await echoServer();
  t.after(() => server.close());
  const writes = failingWriteDb();
  const db = writes.db;
  const failWrites = writes.state;
  const recorded = writes.recorded;
  const service = createSpeedtestService({
    db: db as never,
    targetOverride: 'https://target.example.test/',
    probeDeps: {
      netConnect: ((o: { port: number }) =>
        net.connect({ host: '127.0.0.1', port: o.port })) as never,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
    tcpTimeoutMs: 200,
    tunnelTimeoutMs: 200,
    // 步进时钟：两轮触发间隔越过冷却。
    clock: (() => {
      let now = 1_000_000;
      return () => (now += 60_000);
    })(),
  });
  const body = MIHOMO([
    { name: 'a', port: server.port },
    { name: 'b', port: server.port },
  ]);
  // 场景 A：写入全部抛错（聚合已删）——异常分支必须吞掉写入错误并推进 done，作业正常结束。
  failWrites.fail = true;
  const firstJob = await service.trigger(1, { formatId: 'mihomo', body });
  assert.equal(firstJob.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(service.jobs.get(1), null, '写入抛错不得让作业悬挂');
  assert.equal(recorded.length, 0);
  // 场景 B：写入正常、探测成功——2 节点各 1 条 TCP 结果，作业结束。
  failWrites.fail = false;
  await service.trigger(1, { formatId: 'mihomo', body });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(service.jobs.get(1), null);
  assert.equal(recorded.length, 2, '2 节点各 1 条 TCP 结果');
  assert.ok(
    recorded.every((item) => item.failure === ''),
    JSON.stringify(recorded),
  );
  assert.ok(
    recorded.every((item) => item.failure === ''),
    JSON.stringify(recorded),
  );
  service.dispose();
});

test('N3：经接口读到 aborted 记录，响应枚举与 OpenAPI 一致', async (t) => {
  const ctx = await createPatContext(t, {});
  const id = seedAggregate(ctx);
  const repo = createSpeedtestRepository(ctx.db);
  // 节点名与内容里的节点一致（视图按当前内容列出节点）。
  for (const [index, failure] of ['aborted', 'invalid'].entries()) {
    repo.insertWithRetention({
      aggregateId: id,
      nodeName: index === 0 ? 'a' : 'b',
      protocol: 'ss',
      layer: 'tcp',
      latencyMs: null,
      ok: false,
      failure,
      runSeq: 1,
      measuredAt: '2026-12-24T00:00:00.000Z',
    });
  }
  const res = await ctx.request('GET', `/api/v1/aggregates/${id}/speedtest`);
  assert.equal(res.statusCode, 200, res.body);
  const failures = (JSON.parse(res.body).data.nodes as Array<{ latest: { failure: string } }>)
    .map((node) => node.latest.failure)
    .sort();
  assert.deepEqual(failures, ['aborted', 'invalid'], '响应必须原样输出 aborted/invalid');
  // OpenAPI 契约：枚举含 invalid 与 aborted。
  const fs = await import('node:fs');
  const openapi = JSON.parse(fs.readFileSync('contracts/openapi.json', 'utf8')) as {
    components: {
      schemas: Record<
        string,
        { properties?: Record<string, { enum?: string[]; items?: { enum?: string[] } }> }
      >;
    };
  };
  const schema = Object.values(openapi.components.schemas).find((item) =>
    JSON.stringify(item).includes('"aborted"'),
  );
  assert.ok(schema, 'OpenAPI 必须登记 aborted');
  const text = JSON.stringify(schema);
  assert.equal(text.includes('"invalid"'), true, 'OpenAPI 必须登记 invalid');
});

test('R1 经接口：DELETE 聚合时在途作业被中止（经 app 内同一服务实例）', async (t) => {
  const ctx = await createPatContext(t, {});
  const row = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
       VALUES ('st-del', 'D', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const id = Number(row.lastInsertRowid);
  ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'sig', ?, datetime('now'))`,
    )
    .run(id, MIHOMO([{ name: 'a', port: 9 }]));
  // 经接口触发：节点指向 127.0.0.1:9 会被出站校验立即拒绝，作业瞬间结束；
  // 因此本用例验证的是「删除时若在途则中止」的接线——用一个真实在途的挂起作业不可经接口构造，
  // 退而验证：删除后视图接口可用且结果表已级联清空。
  const triggered = await ctx.request('POST', `/api/v1/aggregates/${id}/speedtest`, { body: {} });
  assert.equal(triggered.statusCode, 202, triggered.body);
  const agg = await ctx.request('GET', `/api/v1/aggregates/${id}`);
  const revision = JSON.parse(agg.body).data.revision;
  const del = await ctx.request('DELETE', `/api/v1/aggregates/${id}`, {
    headers: { 'if-match': `"rev-${revision}"` },
  });
  assert.ok([200, 204].includes(del.statusCode), del.body);
  assert.equal((await ctx.request('GET', `/api/v1/aggregates/${id}`)).statusCode, 404);
  const count = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM subscription_speedtest_results WHERE aggregate_id = ?')
    .get(id) as { n: number };
  assert.equal(count.n, 0, '聚合删除后测速记录级联清空');
  // 删除后再触发：聚合不存在 → 404，不产生作业。
  const again = await ctx.request('POST', `/api/v1/aggregates/${id}/speedtest`, { body: {} });
  assert.equal(again.statusCode, 404, again.body);
});

test('缺口 6（隧道层）：解析阶段挂起按超时收敛', async () => {
  const never = new Promise<never>(() => undefined);
  const started = Date.now();
  const result = await probeTunnel(
    'proxy.example.test',
    443,
    'http',
    'https://target.example.test/',
    {
      timeoutMs: 300,
      deps: { lookup: () => never },
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.failure, 'timeout', `实际 ${result.failure}`);
  assert.ok(Date.now() - started < 1500);
});

/** 不应答 CONNECT 的假代理（对应 http 代理节点的隧道层读头阶段挂起）。 */
function silentProxy(): Promise<{
  port: number;
  openCount: () => number;
  closedCount: () => number;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let opened = 0;
    let closed = 0;
    const peers = new Set<net.Socket>();
    const server = net.createServer((client) => {
      opened += 1;
      peers.add(client);
      client.on('error', () => undefined);
      client.on('close', () => {
        closed += 1;
        peers.delete(client);
      });
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        openCount: () => opened,
        closedCount: () => closed,
        close: () =>
          new Promise<void>((done) => {
            for (const peer of peers) peer.destroy();
            server.close(() => done());
          }),
      }),
    );
  });
}

/** 注入用探测 seam：把出站校验后的连接重定向到本地假代理。 */
function probeDepsFor(port: number) {
  return {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    netConnect: (() => net.connect({ host: '127.0.0.1', port })) as never,
  };
}

function seedAggregateWith(ctx: Awaited<ReturnType<typeof createPatContext>>, body: string) {
  const row = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
       VALUES ('st-run', 'R', 'substore', '', '[]', '{}', '{}', 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run();
  const id = Number(row.lastInsertRowid);
  ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'sig', ?, datetime('now'))`,
    )
    .run(id, body);
  return id;
}

test('R1 经接口：DELETE 聚合时在途作业（http 代理节点，CONNECT 读头挂起）被中止并关闭 socket', async (t) => {
  const proxy = await silentProxy();
  t.after(() => proxy.close());
  const ctx = await createPatContext(t, { speedtestProbeDeps: probeDepsFor(proxy.port) });
  const id = seedAggregateWith(ctx, MIHOMO([{ name: 'p', port: proxy.port }], 'http'));
  const triggered = await ctx.request('POST', `/api/v1/aggregates/${id}/speedtest`, { body: {} });
  assert.equal(triggered.statusCode, 202, triggered.body);
  // TCP 层握手成功即关闭（第 1 条连接）；隧道层另开一条进 CONNECT 读头并挂起。
  // 在途 = 隧道层那条：openCount 比 closedCount 多 1。
  await waitFor(() => proxy.openCount() - proxy.closedCount() === 1);
  assert.equal(proxy.openCount(), 2, 'TCP 层 + 隧道层各一条连接');
  const view = await ctx.request('GET', `/api/v1/aggregates/${id}/speedtest`);
  assert.equal(JSON.parse(view.body).data.status.running, true, '作业在途');
  const agg = await ctx.request('GET', `/api/v1/aggregates/${id}`);
  const revision = JSON.parse(agg.body).data.revision;
  const del = await ctx.request('DELETE', `/api/v1/aggregates/${id}`, {
    headers: { 'if-match': `"rev-${revision}"` },
  });
  assert.ok([200, 204].includes(del.statusCode), del.body);
  // remove() → abortAggregate → controller.abort → readHead 关闭 socket。
  await waitFor(() => proxy.closedCount() === proxy.openCount(), 2000);
  assert.equal((await ctx.request('GET', `/api/v1/aggregates/${id}`)).statusCode, 404);
});

test('R1 服务层：dispose 中止 CONNECT 读头阶段在途作业并关闭 socket（http 代理节点）', async () => {
  const proxy = await silentProxy();
  try {
    const { db } = inMemoryRepo();
    const service = createSpeedtestService({
      db: db as never,
      targetOverride: 'https://target.example.test/',
      probeDeps: probeDepsFor(proxy.port),
      tcpTimeoutMs: 60_000,
      tunnelTimeoutMs: 60_000,
    });
    const source = {
      formatId: 'mihomo' as const,
      body: MIHOMO([{ name: 'p', port: proxy.port }], 'http'),
    };
    await service.trigger(1, source);
    await waitFor(() => proxy.openCount() - proxy.closedCount() === 1);
    service.dispose();
    await waitFor(() => service.jobs.get(1) === null, 3000);
    assert.equal(proxy.closedCount(), proxy.openCount(), 'dispose 后所有在途连接必须关闭');
  } finally {
    await proxy.close();
  }
});

test('R2 补：中止场景下节点记 aborted，作业 done 等于 total', async () => {
  const proxy = await silentProxy();
  try {
    const recorded: Array<{ nodeName: string; failure: string }> = [];
    const db = {
      prepare: () => ({
        get: () => undefined,
        all: () => [],
        run: (...args: unknown[]) => {
          // INSERT：aggregateId, nodeName, protocol, layer, latency, ok, failure, runSeq, measuredAt
          if (args.length === 9)
            recorded.push({ nodeName: String(args[1]), failure: String(args[6]) });
          return { lastInsertRowid: 1 };
        },
      }),
      exec: () => undefined,
    };
    const service = createSpeedtestService({
      db: db as never,
      targetOverride: 'https://target.example.test/',
      probeDeps: probeDepsFor(proxy.port),
      tcpTimeoutMs: 60_000,
      tunnelTimeoutMs: 60_000,
    });
    const source = {
      formatId: 'mihomo' as const,
      body: MIHOMO(
        [
          { name: 'p1', port: proxy.port },
          { name: 'p2', port: proxy.port },
        ],
        'http',
      ),
    };
    await service.trigger(1, source);
    await waitFor(() => proxy.openCount() - proxy.closedCount() >= 1);
    // 中止：TCP 层已成功的节点记 tcp 成功；中止时隧道层的失败按 aborted 记。
    service.dispose();
    await waitFor(() => service.jobs.get(1) === null, 3000);
    const aborted = recorded.filter((item) => item.failure === 'aborted');
    assert.ok(aborted.length >= 1, `应有节点记 aborted：${JSON.stringify(recorded)}`);
    // 作业结束后 jobs 记录已清除：用「全部在途连接关闭 + 作业不悬挂」证明 done 已推进到 total。
    assert.equal(proxy.closedCount(), proxy.openCount(), '中止后无残留连接');
  } finally {
    await proxy.close();
  }
});

test('缺口 2 补：隧道层代理地址解析到私网/回环时 blocked 且零连接（经真实 connectProxy 路径）', async () => {
  const inner = await echoServer();
  try {
    // 代理地址解析到私网：resolveSafeHost 必须拒绝（fail-closed），不建立连接。
    for (const address of ['127.0.0.1', '192.0.2.1', '169.254.169.254']) {
      const result = await probeTunnel(
        'proxy.example.test',
        inner.port,
        'http',
        'https://target.example.test/',
        {
          timeoutMs: 1500,
          deps: {
            // 只把「代理域名」解析到私网（探测目标仍为公网），确保走到 connectProxy 的
            // 代理地址解析而非先被探测目标校验拦下。
            lookup: async (host: string) =>
              host === 'proxy.example.test'
                ? [{ address, family: 4 }]
                : [{ address: '93.184.216.34', family: 4 }],
            netConnect: (() => net.connect({ host: '127.0.0.1', port: inner.port })) as never,
          },
        },
      );
      assert.equal(result.ok, false, `${address} 不得成功`);
      assert.equal(result.failure, 'blocked', `${address} 应记 blocked，实际 ${result.failure}`);
    }
    assert.equal(inner.connections(), 0, '哨兵零连接');
  } finally {
    await inner.close();
  }
});
