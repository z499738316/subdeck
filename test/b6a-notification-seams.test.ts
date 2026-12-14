/*
 * B6a 返工 F1：通知接线单测（B5b 适配器、来源同步失败/成功、订阅阈值、书源/TVBox 构造）。
 * 注入记录型 dispatcher，不访问真实外网、不写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB5bNotificationAdapter } = await import('../src/composition/b5b-services.js');
const { notifySourceSyncFailure, clearSourceSyncFailureState } =
  await import('../src/modules/b6a/tasks.js');
const { notifySubscriptionThreshold } = await import('../src/modules/b3c/subscription/notify.js');
const bookSourceNotify = await import('../src/modules/b3c/book-source/notify.js');
const tvboxNotify = await import('../src/modules/b3c/tvbox/notify.js');
import type { DispatchFn } from '../src/modules/b6a/host-alert-dispatch.js';
import type {
  SubscriptionProbeFn,
  SubscriptionProbeOutcome,
  SubscriptionUserInfo,
} from '../src/modules/b3c/subscription/probe.js';

type CapturedPayload = {
  eventType?: string;
  eventKey?: string;
  objectName?: string;
  title?: string;
  message?: string;
};
type RecordedCall = {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  wrong?: boolean;
};
type SeamServices = { notificationDelivery?: object };
type SeamContext = Parameters<typeof notifySourceSyncFailure>[0];

function createDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b6a-seams-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  return {
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('B5b 适配器：mcp_check_failed/mcp_tools_changed 转 dispatcher payload 并清洗名称', () => {
  const calls: RecordedCall[] = [];
  // 边界：记录视图字段由生产侧保证；回调入参是宽松负载形状。
  const notify = createB5bNotificationAdapter((payload: CapturedPayload) =>
    calls.push(payload as RecordedCall),
  );
  notify({
    eventType: 'mcp_check_failed',
    eventKey: 'resource:7',
    name: '巡检\u0000对象',
    result: { status: 'bad', errorCode: 'timeout', toolCount: 3 },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].eventType, 'mcp_check_failed');
  assert.equal(calls[0].eventKey, 'resource:7');
  assert.equal(calls[0].objectName, '巡检 对象');
  assert.equal(calls[0].title, 'MCP 巡检失败 · 巡检 对象');
  assert.equal(calls[0].message, '对象：巡检 对象\n类别：超时\n工具数：3');
  notify({
    eventType: 'mcp_tools_changed',
    eventKey: 'resource:7',
    name: '对象A',
    added: ['tool-a'],
    removed: ['tool-b'],
    toolCount: 2,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].title, 'MCP 工具变更 · 对象A');
  // 24h 去重键必须含工具 diff 摘要（与旧实现一致），不同变更不被互相抑制。
  assert.match(calls[1].eventKey, /^resource:7:[0-9a-f]{16}$/);
  assert.match(calls[1].message, /^对象：对象A\n/);
  assert.match(calls[1].message, /新增 1 个工具（默认关闭）：tool-a/);
  assert.match(calls[1].message, /删除 1 个工具（开关已清理）：tool-b/);
  assert.match(calls[1].message, /当前工具总数 2/);
  // 无变更不派发；无 seam 时 no-op。
  notify({ eventType: 'mcp_tools_changed', eventKey: 'k', name: 'x', added: [], removed: [] });
  assert.equal(calls.length, 2);
  createB5bNotificationAdapter(null)({ eventType: 'mcp_check_failed', eventKey: 'k', name: 'x' });
  createB5bNotificationAdapter({ deliverOnce: () => calls.push({ wrong: true } as RecordedCall) })({
    eventType: 'mcp_check_failed',
    eventKey: 'k',
    name: 'x',
  });
  assert.equal(calls.length, 2);
});

test('来源同步：失败派发只含错误类别与 host，成功后清理事件去重状态', () => {
  const world = createDb();
  const calls: RecordedCall[] = [];
  const ctx = {
    dispatch: ((payload: CapturedPayload) => calls.push(payload as RecordedCall)) as DispatchFn,
    log: { warn() {} } as SeamContext['log'],
    services: {
      notificationDelivery: {
        clearEventState: (type: unknown, key: unknown) =>
          world.db
            .prepare('DELETE FROM notification_event_state WHERE event_type = ? AND event_key = ?')
            .run(String(type), String(key)),
      },
    } as SeamServices,
  } as SeamContext;
  try {
    notifySourceSyncFailure(
      ctx,
      {
        id: 7,
        name: '资源\u0007A',
        kind: 'rules',
        source_url: 'https://src.example.test/path?token=super-secret',
      },
      new Error('上游服务超时 https://secret.example/path?token=super-secret'),
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].eventType, 'source_sync_failed');
    assert.equal(calls[0].eventKey, '7');
    assert.equal(calls[0].objectName, '资源 A');
    assert.equal(calls[0].title, '来源同步失败：资源 A');
    assert.match(calls[0].message, /请求超时/);
    assert.match(calls[0].message, /host：src\.example\.test/);
    for (const forbidden of ['super-secret', 'secret.example', '/path', 'https://']) {
      assert.equal(calls[0].message.includes(forbidden), false, `不得透传 ${forbidden}`);
    }
    world.db
      .prepare(
        `INSERT INTO notification_event_state
          (event_type, event_key, object_name, last_dispatched_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run('source_sync_failed', '7', '资源 A', new Date().toISOString());
    clearSourceSyncFailureState(ctx, 7);
    const left = world.db
      .prepare(
        'SELECT COUNT(*) AS n FROM notification_event_state WHERE event_type = ? AND event_key = ?',
      )
      .get('source_sync_failed', '7');
    assert.equal(Number(left?.n), 0, '同步成功后应清理去重状态');
  } finally {
    world.cleanup();
  }
});

test('订阅阈值：流量/到期命中派发 subscription_threshold，noFlow 不派发', () => {
  const world = createDb();
  world.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    .run('subscription_check_flow_threshold', '50');
  world.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    .run('subscription_check_expire_days', '7');
  const calls: RecordedCall[] = [];
  const dispatch = (payload: CapturedPayload) => calls.push(payload as RecordedCall);
  const entry = { name: 'sub-a', displayName: '订阅甲' };
  try {
    notifySubscriptionThreshold({
      db: world.db,
      dispatch,
      entry,
      probe: {
        status: 'ok',
        userinfo: { upload: 60, download: 40, total: 100, expire: 0 },
      } as SubscriptionProbeOutcome,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].eventType, 'subscription_threshold');
    assert.equal(calls[0].eventKey, 'sub-a');
    assert.equal(calls[0].objectName, 'sub-a');
    assert.equal(calls[0].title, '订阅需关注：订阅甲');
    assert.match(calls[0].message, /流量已用 100\.0%/);
    assert.match(calls[0].message, /订阅「订阅甲」/);
    notifySubscriptionThreshold({
      db: world.db,
      dispatch,
      entry: { name: 'sub-b', displayName: '订阅乙' },
      probe: {
        status: 'ok',
        noFlow: true,
        userinfo: { upload: 60, download: 40, total: 100, expire: 0 },
      } as SubscriptionProbeOutcome,
    });
    assert.equal(calls.length, 1, 'noFlow 或未命中阈值不得派发');
    const soon = Date.now() + 3 * 86400_000;
    notifySubscriptionThreshold({
      db: world.db,
      dispatch,
      entry: { name: 'sub-c', displayName: '订阅丙' },
      probe: {
        status: 'ok',
        userinfo: { upload: 0, download: 0, total: 100, expire: soon },
      } as SubscriptionProbeOutcome,
    });
    assert.equal(calls.length, 2);
    assert.match(calls[1].message, /订阅剩余 3 天到期/);
  } finally {
    world.cleanup();
  }
});

function subscriptionProbeStub(): SubscriptionProbeFn {
  return async (url: unknown) =>
    String(url).endsWith('/ok')
      ? {
          status: 'ok',
          kind: '',
          errorCode: '',
          httpStatus: 200,
          ttfbMs: 2,
          host: 'example.test',
          contentType: 'text/yaml',
          redirects: 0,
          userinfo: { upload: 60, download: 40, total: 100, expire: 0 } as SubscriptionUserInfo,
        }
      : {
          status: 'failed',
          kind: 'timeout',
          errorCode: '',
          httpStatus: 0,
          ttfbMs: 0,
          host: 'example.test',
          contentType: '',
          redirects: 0,
          userinfo: {
            upload: null,
            download: null,
            total: null,
            expire: null,
          } as SubscriptionUserInfo,
        };
}

test('订阅体检 run 接线：成功且命中阈值的检查派发，失败检查不派发', async () => {
  const world = createDb();
  world.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    .run('subscription_check_flow_threshold', '50');
  const { createSubscriptionRuns } = await import('../src/modules/b3c/subscription/run.js');
  const calls: RecordedCall[] = [];
  const directory = {
    list: async () => [
      {
        name: 'sub-ok',
        displayName: '订阅甲',
        source: 'remote',
        url: 'https://example.test/ok',
        ua: '',
        noFlow: false,
        enabled: true,
      },
      {
        name: 'sub-bad',
        displayName: '订阅乙',
        source: 'remote',
        url: 'https://example.test/bad',
        ua: '',
        noFlow: false,
        enabled: true,
      },
    ],
  };
  try {
    const runs = createSubscriptionRuns({
      db: world.db,
      directory,
      probe: subscriptionProbeStub(),
      notify: (payload: CapturedPayload) => calls.push(payload as RecordedCall),
      runBudgetMs: 5000,
    });
    const state = await runs.start({ scope: { mode: 'all' } });
    for (let index = 0; index < 200 && !state.finished; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(state.status, 'finished');
    assert.equal(calls.length, 1, '只有成功且命中阈值的检查派发');
    assert.equal(calls[0].eventKey, 'sub-ok');
    assert.equal(calls[0].eventType, 'subscription_threshold');
  } finally {
    world.cleanup();
  }
});

test('书源/TVBox 批次通知构造：阈值、文案与受影响名称', () => {
  assert.equal(bookSourceNotify.shouldNotifyBookSourceRun({ passed: 6, suspect: 3 }), true);
  assert.equal(bookSourceNotify.shouldNotifyBookSourceRun({ passed: 4, suspect: 1 }), false);
  assert.equal(bookSourceNotify.shouldNotifyBookSourceRun({ passed: 6, suspect: 2 }), false);
  const book = bookSourceNotify.buildBookSourceNotification({
    checked: 9,
    passed: 6,
    suspect: 3,
    collectionNames: ['合集A', '合集B', '合集C', '合集D'],
  });
  assert.equal(book.eventType, 'book_source_check_failed');
  assert.equal(book.eventKey, 'book_source_check');
  assert.equal(book.title, '书源大面积失效');
  assert.match(book.message, /疑似失效 3 条（33%）/);
  assert.match(book.message, /受影响合集：合集A、合集B、合集C。/);

  assert.equal(tvboxNotify.shouldNotifyTvboxRun({ passed: 7, suspect: 3 }), true);
  const tvbox = tvboxNotify.buildTvboxNotification({
    checked: 10,
    passed: 7,
    suspect: 3,
    resourceNames: ['资源A'],
  });
  assert.equal(tvbox.eventType, 'tvbox_check_failed');
  assert.equal(tvbox.eventKey, 'tvbox_check');
  assert.equal(tvbox.title, 'TVBox 源大面积疑似失效');
  assert.match(tvbox.message, /疑似失效 3 个（30%）/);
  assert.match(tvbox.message, /受影响资源：资源A。/);
});
