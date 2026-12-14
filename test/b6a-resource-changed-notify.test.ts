/*
 * 4.10.0 资源内容变更摘要：计数文案、隐私白名单、冷却、自动同步触发。
 *
 * 不真实外发：dispatch 为本地捕获 seam；资源内容含 canary，扫描通知 payload
 * 不得出现正文/URL/host/条目名/字段值。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  buildResourceChangedPayload,
  formatChangeScale,
  maybeNotifyResourceChanged,
  readCooldownHours,
} from '../src/modules/b6a/resource-changed.js';
import type { ChangeSummary } from '../src/modules/b6a/resource-changed.js';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';
import { runResourceSyncCycle } from '../src/modules/b6a/tasks.js';
import {
  DEFAULT_CHANNEL_EVENTS,
  EVENT_LABELS,
  NOTIFICATION_EVENTS,
} from '../src/modules/b3b/notifications/channels.js';
import type { PlatformDatabase } from '../src/types/db.js';
import { closeB4, createB4App, json } from './helpers/b4-app.ts';

const CANARY = 'CANARY-secret-node.example.com?token=sk-live-123';

type B4Context = Awaited<ReturnType<typeof createB4App>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type AppContext = Omit<B4Context, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type NotifyOutcome = { delivered?: boolean; matched?: number; queued?: number };
type CapturedPayload = {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  minIntervalMinutes?: number;
  onSettled?: ((outcome: NotifyOutcome) => void) | null;
};
type ResourceRow = Parameters<typeof maybeNotifyResourceChanged>[0]['row'];
type TaskContext = Parameters<typeof runResourceSyncCycle>[0];
type Capture = {
  payloads: CapturedPayload[];
  dispatch: TaskContext['dispatch'];
};

async function start(t: TestContext): Promise<AppContext> {
  const ctx = await createB4App();
  t.after(() => closeB4(ctx));
  return ctx;
}

function seedResource(db: PlatformDatabase, overrides: Record<string, unknown> = {}) {
  const nowIso = new Date().toISOString();
  const row = {
    slug: `r-${Math.random().toString(36).slice(2, 10)}`,
    name: '规则源',
    kind: 'rules',
    content: 'a\nb',
    source_url: `https://${CANARY}`,
    source_synced_at: new Date(Date.now() - 7_200_000).toISOString(),
    source_interval: 3600,
    ...overrides,
  };
  const info = db
    .prepare(
      `INSERT INTO resources
         (slug, name, kind, content, source_url, source_auto_update, source_interval,
          source_synced_at, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      row.slug,
      row.name,
      row.kind,
      row.content,
      row.source_url,
      1,
      3600,
      row.source_synced_at,
      nowIso,
      nowIso,
    );
  return Number(info.lastInsertRowid);
}

function capture(): Capture {
  const payloads: CapturedPayload[] = [];
  return {
    payloads,
    dispatch: (payload: NotifyPayload) => {
      // 边界：派发 seam 的负载由生产侧构造；测试记录视图在这里收窄。
      payloads.push(payload as CapturedPayload);
      payload.onSettled?.({ delivered: true, matched: 1, queued: 1 });
      return { queued: 1, matched: 1 };
    },
  };
}

test('变化规模文案：行/条目/两者/截断/AI 模型', () => {
  assert.equal(formatChangeScale({ addedLines: 12, removedLines: 3 }, 'rules'), '+12 行 / −3 行');
  assert.equal(
    formatChangeScale({ added: 2, removed: 1, modified: 4 }, 'legado_book_source'),
    '新增 2 / 删除 1 / 修改 4',
  );
  assert.equal(
    formatChangeScale(
      { addedLines: 1, added: 1, removedLines: 0, removed: 0, modified: 0 },
      'tvbox_json',
    ),
    '+1 行 / −0 行；新增 1 / 删除 0 / 修改 0',
  );
  assert.equal(formatChangeScale({ truncated: true }, 'rules'), '内容大量变化');
  assert.equal(
    formatChangeScale({ changedFields: ['a'] } as ChangeSummary, 'ai_model'),
    '配置已更新',
  );
  assert.equal(formatChangeScale({}, 'raw'), '配置已更新');
});

test('通知事件：20 类、默认仍 10 类、标签与分组末尾追加', () => {
  assert.equal(NOTIFICATION_EVENTS.length, 20);
  assert.equal(NOTIFICATION_EVENTS.at(-1), 'resource_changed');
  assert.equal(EVENT_LABELS.resource_changed, '资源内容变更');
  assert.equal(DEFAULT_CHANNEL_EVENTS.length, 10);
  assert.equal(DEFAULT_CHANNEL_EVENTS.includes('resource_changed'), false);
  assert.deepEqual(DEFAULT_CHANNEL_EVENTS, NOTIFICATION_EVENTS.slice(0, 10));
});

test('摘要隐私：只含名称/类型/计数/时间，不含正文、URL、host、条目名', async (t) => {
  const ctx = await start(t);
  const row = {
    id: 9,
    name: '规则\u0001源',
    kind: 'rules',
    rule_type: 'proxy',
  };
  const payload = buildResourceChangedPayload({
    row,
    summary: { addedLines: 3, removedLines: 1, changedFields: ['content'] } as ChangeSummary,
    nowMs: Date.parse('2026-12-08T12:00:00.000Z'),
  });
  assert.equal(payload.eventType, 'resource_changed');
  assert.equal(payload.eventKey, 'resource-9');
  assert.equal(payload.objectName.includes('\u0001'), false);
  assert.match(payload.message, /\+3 行 \/ −1 行/);
  assert.equal(payload.message.includes('changedFields'), false);
  assert.equal(payload.message.includes('https://'), false);
  assert.equal(payload.message.includes('token='), false);
  assert.equal(payload.message.includes('CANARY'), false);
  assert.ok(payload.objectName.length <= 60);
  assert.ok(ctx);
});

test('自动同步：仅已有基线 + 内容变化 + 冷却外才发送一次', async (t) => {
  const ctx = await start(t);
  const id = seedResource(ctx.db);
  const { payloads, dispatch } = capture();
  const nowMs = Date.now();
  const result = {
    changed: true,
    version: { summary: { addedLines: 4, removedLines: 2 } },
  };
  const row = ctx.db.prepare('SELECT * FROM resources WHERE id = ?').get(id) as ResourceRow;
  const first = maybeNotifyResourceChanged({
    db: ctx.db,
    dispatch,
    row,
    result,
    nowMs,
  });
  assert.equal(first, true);
  assert.equal(payloads.length, 1);
  assert.match(payloads[0].title, /^资源内容变更：/);
  assert.match(payloads[0].message, /变化：\+4 行 \/ −2 行/);

  const within = maybeNotifyResourceChanged({
    db: ctx.db,
    dispatch,
    row,
    result,
    nowMs: nowMs + 3_600_000,
  });
  assert.equal(within, false, '默认 6 小时冷却内不发送');
  const after = maybeNotifyResourceChanged({
    db: ctx.db,
    dispatch,
    row,
    result,
    nowMs: nowMs + 7 * 3_600_000,
  });
  assert.equal(after, true);
  assert.equal(payloads.length, 2);
  assert.equal(readCooldownHours(ctx.db), 6);
});

test('未订阅（queued=0）不记录冷却；内容未变/无摘要/冲突不发送', async (t) => {
  const ctx = await start(t);
  const id = seedResource(ctx.db);
  const row = ctx.db.prepare('SELECT * FROM resources WHERE id = ?').get(id) as ResourceRow;
  const noop = { changed: true, version: { summary: { addedLines: 1 } } };
  assert.equal(
    maybeNotifyResourceChanged({
      db: ctx.db,
      dispatch: () => ({ queued: 0, matched: 0 }),
      row,
      result: noop,
      nowMs: Date.now(),
    }),
    false,
  );
  assert.equal(
    Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM resource_change_notify_state').get()?.n),
    0,
  );
  const { payloads, dispatch } = capture();
  assert.equal(
    maybeNotifyResourceChanged({
      db: ctx.db,
      dispatch,
      row,
      result: { changed: false },
      nowMs: Date.now(),
    }),
    false,
  );
  assert.equal(
    maybeNotifyResourceChanged({
      db: ctx.db,
      dispatch,
      row,
      result: { changed: true, version: null },
      nowMs: Date.now(),
    }),
    false,
  );
  assert.equal(payloads.length, 0);
});

test('自动同步单轮：首次同步不通知，已有基线变化才通知；失败不发变更摘要', async (t) => {
  const ctx = await start(t);
  const firstSyncId = seedResource(ctx.db, { source_synced_at: null, name: '首次' });
  const baselineId = seedResource(ctx.db, { name: '基线' });
  const failId = seedResource(ctx.db, { name: '失败' });
  const { payloads, dispatch } = capture();
  const calls: unknown[] = [];
  const services: TaskContext['services'] = {
    b3b: {
      resources: {
        sync: async (id: unknown, revision: unknown) => {
          calls.push(id);
          if (id === failId) throw new Error('同步失败');
          return {
            changed: true,
            revision,
            version: { summary: { addedLines: 2, removedLines: 0 } },
          };
        },
      },
    },
  };
  const taskCtx = {
    db: ctx.db,
    services,
    dispatch,
    clock: () => Date.now(),
    log: { warn() {} } as TaskContext['log'],
  } as TaskContext;
  const processed = await runResourceSyncCycle(taskCtx);
  assert.equal(processed, 3);
  assert.equal(
    payloads.filter((payload) => payload.eventType === 'resource_changed').length,
    1,
    '只有已有基线的成功变化发送摘要',
  );
  assert.equal(
    payloads.filter((payload) => payload.eventType === 'source_sync_failed').length,
    1,
    '同步失败只发 source_sync_failed',
  );
  assert.equal(payloads[0].objectName, '基线');
  assert.equal(
    payloads.some((payload) => payload.objectName === '首次'),
    false,
  );
  assert.equal(
    payloads.some(
      (payload) => payload.eventType === 'resource_changed' && payload.objectName === '失败',
    ),
    false,
  );
  assert.equal(calls.length, 3);
  assert.ok(firstSyncId && baselineId && failId);
});

test('冷却设置：默认 6，1/168 合法，0/169/非整数 422 且回显', async (t) => {
  const ctx = await start(t);
  const initial = json(await ctx.request('GET', '/api/v1/settings')).data.settings;
  assert.equal(initial.resourceChangeCooldownHours, 6);
  for (const value of [1, 168]) {
    const res = await ctx.request('PUT', '/api/v1/settings', {
      body: { resourceChangeCooldownHours: value },
    });
    assert.equal(res.statusCode, 200, res.payload);
    assert.equal(json(res).data.settings.resourceChangeCooldownHours, value);
  }
  for (const value of [0, 169, 1.5]) {
    const res = await ctx.request('PUT', '/api/v1/settings', {
      body: { resourceChangeCooldownHours: value },
    });
    assert.equal(res.statusCode, 422, `${value}: ${res.payload}`);
    assert.ok(
      json(res).error.fieldErrors.some(
        (item: { path?: string }) => item.path === 'body.resourceChangeCooldownHours',
      ),
      res.payload,
    );
  }
  assert.equal(readCooldownHours(ctx.db), 168);
});

test('渠道事件：新建渠道默认不含资源内容变更；已有渠道事件集合不被追加', async (t) => {
  const ctx = await start(t);
  const created = await ctx.request('POST', '/api/v1/notification-channels', {
    body: { name: '本地 Webhook', type: 'webhook', url: 'http://192.0.2.7:9999/hook' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const events = json(created).data.channel.events;
  assert.equal(events.length, 10);
  assert.equal(events.includes('resource_changed'), false);
  const explicit = await ctx.request('POST', '/api/v1/notification-channels', {
    body: {
      name: '显式',
      type: 'webhook',
      url: 'http://192.0.2.7:9999/hook2',
      events: ['service_down', 'resource_changed'],
    },
  });
  assert.equal(explicit.statusCode, 201, explicit.payload);
  const list = json(await ctx.request('GET', '/api/v1/notification-channels')).data;
  const saved = list.find(
    (channel: { id?: unknown; events: string[] }) => channel.id === json(explicit).data.channel.id,
  );
  assert.deepEqual(saved.events.sort(), ['resource_changed', 'service_down']);
});
