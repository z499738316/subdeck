/*
 * SSE 心跳重校验会话（批次 4 T19-01/T19-02，AC-13）：
 * - 只读复核（auth/core/session-store）：有效不续期、吊销即失效、过期即失效、存储抛错失败关闭并告警；
 * - 事件流绑定会话身份（令牌哈希，不持原始令牌）：复核失效走与五路注销同一幂等关闭（额度归还、
 *   onClose 触发清心跳），另一会话有效不受影响；未绑定/未注入复核一律失败关闭（B-1）；
 * - 总线不新增任何定时器：校验计数 = 心跳数（recheckSession 由路由每跳调用一次）。
 * 使用临时 DATA_DIR（mkdtemp + 0700，用后清理）；不写仓库 data/，不含任何真实令牌。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  hashSessionToken,
  sessionTokenHashActive,
} from '../src/modules/auth/core/session-store.js';
import { createEventBus } from '../src/modules/ai-workbench/runtime/event-bus.js';
import { createAiWorkbenchService } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

interface Fixture {
  db: PlatformDatabase;
  /** 哈希 → 是否有效（模拟 auth_sessions 的吊销/过期）。 */
  active: Map<string, boolean>;
  storageErrors: unknown[];
  warn: unknown[];
  sessionCheck: {
    isSessionActive(tokenHash: string): boolean;
    onSessionCheckError(err: unknown): void;
  };
  insertRun(): number;
  insertSession(expiresAt: string): string;
}

function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-hb-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    // 存储故障用例会在用例内主动关库：close 幂等容忍（T19-02 用例自身的失败关闭前提）。
    try {
      db.close();
    } catch {
      /* 已关闭 */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const active = new Map<string, boolean>();
  const storageErrors: unknown[] = [];
  const warn: unknown[] = [];
  return {
    db,
    active,
    storageErrors,
    warn,
    sessionCheck: {
      isSessionActive(tokenHash) {
        return active.get(tokenHash) === true;
      },
      onSessionCheckError(err) {
        storageErrors.push(err);
      },
    },
    insertRun() {
      const info = db
        .prepare(
          "INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at) VALUES (NULL, '心跳夹具', 'running', '', 0)",
        )
        .run();
      return Number(info.lastInsertRowid);
    },
    insertSession(expiresAt) {
      const token = `fixture-token-${Math.random()}`;
      const hash = hashOf(token);
      db.prepare(
        'INSERT INTO auth_sessions (id, token_hash, username, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        `fixture-session-${Math.random()}`,
        hash,
        'admin',
        '2026-01-01T00:00:00.000Z',
        expiresAt,
        '2026-01-01T00:00:00.000Z',
      );
      return hash;
    },
  };
}

test('hashSessionToken 与会话存储同一口径（SHA-256 hex）', () => {
  assert.equal(hashSessionToken('abc'), hashOf('abc'));
  assert.equal(hashSessionToken('abc'), createHash('sha256').update('abc').digest('hex'));
});

test('只读复核：有效为 true 且不续期、不写库（expires_at 前后不变）', (t) => {
  const f = makeFixture(t);
  const expiresAt = '2026-12-31T00:00:00.000Z';
  const hash = f.insertSession(expiresAt);
  const before = f.db
    .prepare('SELECT expires_at, last_seen_at FROM auth_sessions WHERE token_hash = ?')
    .get(hash) as { expires_at: string; last_seen_at: string };
  const now = Date.parse('2026-06-01T00:00:00.000Z');
  assert.equal(sessionTokenHashActive(f.db, hash, now), true);
  assert.equal(sessionTokenHashActive(f.db, hash, now), true);
  const after = f.db
    .prepare('SELECT expires_at, last_seen_at FROM auth_sessions WHERE token_hash = ?')
    .get(hash) as { expires_at: string; last_seen_at: string };
  assert.equal(after.expires_at, before.expires_at, '复核不得续期（T19-02）');
  assert.equal(after.last_seen_at, before.last_seen_at, '复核不得写 last_seen_at');
});

test('只读复核：行缺失与过期均为 false；存储抛错失败关闭并告警', (t) => {
  const f = makeFixture(t);
  const now = Date.parse('2026-06-01T00:00:00.000Z');
  assert.equal(sessionTokenHashActive(f.db, hashOf('missing'), now), false);
  const expiredHash = f.insertSession('2020-01-01T00:00:00.000Z');
  assert.equal(sessionTokenHashActive(f.db, expiredHash, now), false, '过期会话复核为 false');
  f.db.close();
  let warned = 0;
  const active = sessionTokenHashActive(f.db, 'x', now, (err) => {
    warned += 1;
    f.storageErrors.push(err);
  });
  assert.equal(active, false, '存储故障失败关闭（T19-02）');
  assert.ok(warned >= 1, '存储故障触发告警回调');
  assert.ok(f.storageErrors.length >= 1);
});

test('心跳复核：会话有效时多次心跳不断流（≥2 跳），校验不放大计数', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun();
  const hash = hashOf('token-a');
  f.active.set(hash, true);
  const bus = createEventBus(f.db, f.sessionCheck);
  let closed = 0;
  let delivered = 0;
  const opened = bus.openStream(
    runId,
    0,
    () => {
      delivered += 1;
    },
    () => {
      closed += 1;
    },
    hash,
  );
  assert.ok(opened && opened.ok);
  for (let hop = 0; hop < 2; hop += 1) {
    assert.equal(opened.handle.recheckSession(), true, `第 ${hop + 1} 跳复核通过`);
  }
  assert.equal(bus.counts().instance, 1, '有效会话流不被关闭');
  assert.equal(closed, 0);
  // 校验计数 = 心跳数：总线不产生额外定时器，复核只由调用方逐跳触发；复核后仍正常投递。
  bus.publish(runId, { seq: 1, type: 'run.round', at: 1, data: {} });
  assert.equal(delivered, 1);
});

test('心跳复核：吊销后下一跳关流，额度归还、onClose 触发且幂等', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun();
  const hash = hashOf('token-revoked');
  f.active.set(hash, true);
  const bus = createEventBus(f.db, f.sessionCheck);
  let closed = 0;
  let delivered = 0;
  const opened = bus.openStream(
    runId,
    0,
    () => {
      delivered += 1;
    },
    () => {
      closed += 1;
    },
    hash,
  );
  assert.ok(opened && opened.ok);
  assert.equal(bus.counts().instance, 1);
  f.active.set(hash, false); // 会话吊销
  assert.equal(opened.handle.recheckSession(), false, '吊销后下一跳复核失效');
  assert.equal(closed, 1, '与五路注销同一 onClose 路径（路由清心跳/结束响应）');
  assert.equal(bus.counts().instance, 0, '连接额度已归还');
  assert.equal(bus.counts().runs, 0);
  // 关流后再复核与再关闭都幂等，不再触发 onClose。
  assert.equal(opened.handle.recheckSession(), false);
  opened.handle.close();
  assert.equal(closed, 1);
  // 关流后不再投递任何帧（不得再写响应）。
  bus.publish(runId, { seq: 1, type: 'run.round', at: 1, data: {} });
  assert.equal(delivered, 0);
});

test('心跳复核：另一会话有效不影响（只关吊销会话自己的流）', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun();
  const hashA = hashOf('token-a');
  const hashB = hashOf('token-b');
  f.active.set(hashA, true);
  f.active.set(hashB, true);
  const bus = createEventBus(f.db, f.sessionCheck);
  let closedA = 0;
  const openedA = bus.openStream(
    runId,
    0,
    () => {},
    () => {
      closedA += 1;
    },
    hashA,
  );
  let closedB = 0;
  const framesB: unknown[] = [];
  const openedB = bus.openStream(
    runId,
    0,
    (frame) => framesB.push(frame),
    () => {
      closedB += 1;
    },
    hashB,
  );
  assert.ok(openedA && openedA.ok && openedB && openedB.ok);
  f.active.set(hashA, false);
  assert.equal(openedA.handle.recheckSession(), false);
  assert.equal(openedB.handle.recheckSession(), true, '另一会话有效则不受影响');
  assert.equal(bus.counts().instance, 1);
  bus.publish(runId, { seq: 1, type: 'run.round', at: 1, data: {} });
  assert.equal(framesB.length, 1, '存活流继续投递');
  assert.equal(closedA + closedB, 1);
});

test('心跳复核：复核实现抛错按存储故障失败关闭并告警', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun();
  const bus = createEventBus(f.db, {
    isSessionActive() {
      throw new Error('session storage unavailable');
    },
    onSessionCheckError(err) {
      f.warn.push(err);
    },
  });
  let closed = 0;
  const opened = bus.openStream(
    runId,
    0,
    () => {},
    () => {
      closed += 1;
    },
    hashOf('token-throw'),
  );
  assert.ok(opened && opened.ok);
  assert.equal(opened.handle.recheckSession(), false, '存储故障失败关闭（T19-02）');
  assert.equal(closed, 1);
  assert.equal(f.warn.length, 1, '告警恰好一次');
  assert.equal(bus.counts().instance, 0);
});

test('返工-B-1：未绑定会话身份一律失败关闭（不再「未绑定即恒通过」）', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun();
  // 未注入复核 + 未绑定哈希：失败关闭（关流并归还额度）——装配缺陷不得让流绕过吊销复核。
  const busNoCheck = createEventBus(f.db);
  let closedNoCheck = 0;
  const opened = busNoCheck.openStream(
    runId,
    0,
    () => {},
    () => {
      closedNoCheck += 1;
    },
  );
  assert.ok(opened && opened.ok);
  assert.equal(opened.handle.recheckSession(), false, '未绑定 + 无复核缝：失败关闭');
  assert.equal(closedNoCheck, 1, 'onClose 已触发（幂等关闭同路）');
  // 注入复核但未绑定哈希：同样失败关闭（身份绑定是复核前提，缺身份即关流）。
  const busCheck = createEventBus(f.db, f.sessionCheck);
  let closedCheck = 0;
  const opened2 = busCheck.openStream(
    runId,
    0,
    () => {},
    () => {
      closedCheck += 1;
    },
  );
  assert.ok(opened2 && opened2.ok);
  assert.equal(opened2.handle.recheckSession(), false, '注入复核但未绑定哈希：失败关闭');
  assert.equal(closedCheck, 1);
  // close 幂等 + 额度归还，无残留登记（进程可自然退出，无总线侧定时器）。
  opened.handle.close();
  opened.handle.close();
  opened2.handle.close();
  assert.equal(busNoCheck.counts().instance, 0);
  assert.equal(busCheck.counts().instance, 0);
});

test('服务端口：openEventStream 绑定哈希后 recheckSession 透传（关流路径与 close 一致）', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun();
  const hash = hashOf('token-port');
  f.active.set(hash, true);
  const service = createAiWorkbenchService({
    db: f.db,
    readAiConfig: () => ({ baseUrl: '', model: '', apiKey: '' }),
    callTool: {} as Parameters<typeof createAiWorkbenchService>[0]['callTool'],
    sessionCheck: f.sessionCheck,
  });
  const opened = service.openEventStream(
    runId,
    0,
    () => {},
    () => {},
    hash,
  );
  assert.ok('close' in opened);
  assert.equal(service.runtimeStats().streams, 1);
  assert.equal(opened.recheckSession(), true);
  f.active.set(hash, false);
  assert.equal(opened.recheckSession(), false, '吊销经端口透传关流');
  assert.equal(service.runtimeStats().streams, 0, '额度经端口路径归还');
  opened.close();
  assert.equal(service.runtimeStats().streams, 0);
});
