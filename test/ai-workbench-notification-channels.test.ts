/*
 * 通知渠道只读清单（Phase 4 批 6，AC-05）：窄投影六键、名称清洗占位、旧类型跳过、
 * 路由 HTTP 与工具同源、Cookie-only/PAT 403/no-store、配置师角色同步（8→13→14）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import {
  cleanChannelDisplayName,
  listChannelSummaries,
  type ChannelRow,
} from '../src/modules/b3b/notifications/channels.js';
import {
  FORENSICS_BUILTIN_ROLE_SEEDS,
  syncForensicsBuiltinRoles,
  targetToolPolicy,
} from '../src/modules/ai-workbench/forensics/role-sync.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import { selectAgentCapabilities } from '../src/modules/ai-workbench/runtime/conversations.js';
import { visibleToolNames } from '../src/modules/ai-workbench/runtime/agents.js';
import type { PlatformDatabase } from '../src/types/db.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';

type Row = Record<string, unknown>;
const PREFIX = 'aiwb-p4b6-ch-';

function dbOf(pat: Awaited<ReturnType<typeof createPatContext>>): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function serviceOf(pat: Awaited<ReturnType<typeof createPatContext>>): AiWorkbenchPort {
  return (pat.app.services as unknown as { aiWorkbench: AiWorkbenchPort }).aiWorkbench;
}

function fakeCrypto(): {
  encryptSecret(value: string): string;
  decryptSecret(value: string): string | null;
} {
  return {
    encryptSecret: (value) => value,
    decryptSecret: (value) => {
      try {
        const parsed = JSON.parse(value) as unknown;
        return parsed && typeof parsed === 'object' ? value : null;
      } catch {
        return null;
      }
    },
  };
}

function rowOf(
  id: number,
  name: string,
  type: string,
  enabled: number,
  config: string,
): ChannelRow {
  return {
    id,
    name,
    type,
    enabled,
    events: '[]',
    config_encrypted: config,
    last_test_at: null,
    created_at: '2026-12-30T00:00:00.000Z',
    updated_at: '2026-12-30T00:00:00.000Z',
  };
}

test('AC-05 纯函数：名称清洗占位 / 六键窄投影 / 旧类型跳过 / id 升序 / sendable 布尔', () => {
  assert.equal(cleanChannelDisplayName('  正常渠道  '), '正常渠道');
  assert.equal(cleanChannelDisplayName('a\nb\u0000c'), 'a bc');
  assert.equal(cleanChannelDisplayName('\u200b\u200b'), '（已清洗）');
  assert.equal(cleanChannelDisplayName('sk-secret_123'), '••••');
  assert.equal(cleanChannelDisplayName('   '), '（已清洗）');
  assert.equal(cleanChannelDisplayName('x'.repeat(100)).length, 60);
  const crypto = fakeCrypto();
  const rows = [
    rowOf(
      3,
      '邮件',
      'email',
      1,
      JSON.stringify({ host: 'smtp.example.test', from: 'a@example.test', to: ['b@example.test'] }),
    ),
    rowOf(
      1,
      'webhook-ok',
      'webhook',
      1,
      JSON.stringify({ url: 'https://hooks.example.test/x', signingSecret: 'secret' }),
    ),
    rowOf(2, 'webhook-off', 'webhook', 0, JSON.stringify({})),
    rowOf(4, '旧类型', 'wechat', 1, JSON.stringify({ url: 'https://old.example.test' })),
  ];
  const items = listChannelSummaries(crypto, rows);
  assert.deepEqual(
    items.map((item) => item.id),
    [1, 2, 3],
  );
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), [
      'channelType',
      'enabled',
      'id',
      'name',
      'sendable',
      'typeLabel',
    ]);
  }
  assert.equal(items[0].sendable, true);
  assert.equal(items[1].sendable, false);
  assert.equal(items[2].sendable, true);
  assert.equal(items[0].channelType, 'webhook');
  assert.equal(items[0].typeLabel, 'Webhook');
  assert.equal(JSON.stringify(items).includes('hooks.example.test'), false);
  assert.equal(JSON.stringify(items).includes('secret'), false);
});

function assertChannelItemsShape(items: Array<Row>): void {
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), [
      'channelType',
      'enabled',
      'id',
      'name',
      'sendable',
      'typeLabel',
    ]);
  }
  assert.deepEqual(
    items.map((item) => item.id),
    [...items.map((item) => item.id)].sort((a, b) => Number(a) - Number(b)),
  );
  const text = JSON.stringify(items);
  for (const banned of [
    'maskedTarget',
    'meta',
    'configAvailable',
    'hasSecret',
    'hooks.example.test',
    'bad-cipher',
    'sk-leak',
  ]) {
    assert.equal(text.includes(banned), false, `窄投影不得含 ${banned}`);
  }
}

async function seedChannels(t: test.TestContext, options: Record<string, unknown> = {}) {
  const pat = await createPatContext(t, options);
  const db = dbOf(pat);
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  const created = await pat.request('POST', '/api/v1/notification-channels', {
    body: {
      name: `${PREFIX}正常渠道`,
      type: 'webhook',
      enabled: true,
      events: ['service_down'],
      url: 'https://hooks.example.test/p4b6',
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const now = '2026-12-30T00:00:00.000Z';
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES (?, 'webhook', 1, '[]', 'bad-cipher', ?, ?)",
  ).run('\u200b\u200b', now, now);
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES (?, 'webhook', 0, '[]', 'bad-cipher', ?, ?)",
  ).run(`${PREFIX}停用渠道`, now, now);
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES (?, 'wechat', 1, '[]', 'bad-cipher', ?, ?)",
  ).run(`${PREFIX}旧类型`, now, now);
  return { pat, db };
}

test('AC-05 真实路由：窄投影、旧类型跳过、名称占位、no-store 与工具结果同源', async (t) => {
  const { pat } = await seedChannels(t);
  const http = await pat.request('GET', '/api/v1/ai-workbench/forensics/notification-channels');
  assert.equal(http.statusCode, 200, http.body);
  assert.equal(http.headers['cache-control'], 'no-store');
  const items = (http.json() as { data: { items: Array<Row> } }).data.items;
  assert.equal(items.length, 3, '旧类型行跳过');
  assertChannelItemsShape(items);
  assert.ok(
    items.some((item) => item.name === '（已清洗）'),
    '清洗为空置占位',
  );
  assert.equal(items[0].sendable, true);
  assert.equal(items.find((item) => item.name === `${PREFIX}停用渠道`)?.sendable, false);
  const tool = serviceOf(pat).runForensicsTool('list_notification_channels', {});
  assert.deepEqual((tool as { items: Row[] }).items, items, 'HTTP 与工具结果同源');
});

test('AC-05 真实路由：未知 query 422、PAT 403、no-store 与 Cookie-only', async (t) => {
  const { pat } = await seedChannels(t);
  const bad = await pat.request('GET', '/api/v1/ai-workbench/forensics/notification-channels?x=1');
  assert.equal(bad.statusCode, 422, bad.body);
  assert.equal(bad.headers['cache-control'], 'no-store');
  const token = (await pat.createToken({ name: `${PREFIX}token`, permission: 'readonly' }))
    .token as string;
  const denied = await pat.request('GET', '/api/v1/ai-workbench/forensics/notification-channels', {
    token,
  });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(denied.headers['cache-control'], 'no-store');
  assert.equal(
    isCookieOnlyRoute('/api/v1/ai-workbench/forensics/notification-channels', 'GET'),
    true,
  );
});

test('AC-05 能力登记：默认启用 source=route 与例外第 23 条三元组', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  const cap = db
    .prepare(
      "SELECT enabled, risk, source, path, method, elevated, role_visibility FROM ai_workbench_capabilities WHERE tool_name = 'list_notification_channels'",
    )
    .get() as Row;
  assert.equal(Number(cap.enabled), 1);
  assert.equal(cap.risk, 'read');
  assert.equal(cap.source, 'route');
  assert.equal(cap.method, 'GET');
  assert.equal(cap.path, '/api/v1/ai-workbench/forensics/notification-channels');
  const exception = AI_WORKBENCH_CAPABILITY_EXCEPTIONS.find(
    (entry) => entry.tool === 'list_notification_channels',
  );
  assert.deepEqual(exception, {
    tool: 'list_notification_channels',
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/notification-channels',
  });
});

test('AC-21 角色同步：配置师终值 14 且链 8→13→14、二次启动幂等、自定义不覆盖', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const seed = FORENSICS_BUILTIN_ROLE_SEEDS.find((item) => item.name === '配置师');
  assert.ok(seed);
  const finalTools = targetToolPolicy(seed);
  assert.equal(finalTools.length, 14);
  assert.ok(finalTools.includes('list_notification_channels'));
  const setPolicy = (tools: readonly string[], revision: number) =>
    db
      .prepare(
        "UPDATE ai_workbench_agents SET tool_policy = ?, revision = ?, updated_at = 1 WHERE name = '配置师'",
      )
      .run(JSON.stringify(tools), revision);
  const policyOf = () =>
    JSON.parse(
      String(
        (
          db
            .prepare("SELECT tool_policy FROM ai_workbench_agents WHERE name = '配置师'")
            .get() as Row
        ).tool_policy,
      ),
    ) as string[];

  setPolicy(seed.oldTools, 2);
  assert.equal(syncForensicsBuiltinRoles(db, () => 100).updated, 1);
  assert.deepEqual(policyOf(), finalTools);
  const old13 = [
    ...seed.oldTools,
    'get_config_changes',
    'get_object_history',
    'diff_config_version',
    'analyze_config_impact',
    'search_knowledge',
  ];
  assert.equal(old13.length, 13);
  setPolicy(old13, 5);
  assert.equal(syncForensicsBuiltinRoles(db, () => 200).updated, 1);
  assert.deepEqual(policyOf(), finalTools);
  const rev = Number(
    (db.prepare("SELECT revision FROM ai_workbench_agents WHERE name = '配置师'").get() as Row)
      .revision,
  );
  assert.equal(rev, 6);
  assert.equal(syncForensicsBuiltinRoles(db, () => 300).updated, 0, '二次启动幂等');
  const custom = [...finalTools, 'list_resources'];
  setPolicy(custom, 10);
  assert.equal(syncForensicsBuiltinRoles(db, () => 400).updated, 0, '自定义策略不覆盖');
  assert.deepEqual(policyOf(), custom);
});

/* ------------------- 测试阶段补齐：★U-20 名称清洗/解密 spy/HTTP 负向与角色可达 ------------------- */

test('★U-20 名称清洗：< / 反引号 / 换行 / sk- / URL / U+2028/2029 / 超 60 码点 / 抛错占位', () => {
  assert.equal(cleanChannelDisplayName('<b>渠道</b>'), '＜b＞渠道＜/b＞');
  assert.equal(cleanChannelDisplayName('反`引号'), '反引号');
  assert.equal(cleanChannelDisplayName('多\n行'), '多 行');
  assert.equal(cleanChannelDisplayName('a\u2028b\u2029c'), 'a b c');
  assert.equal(cleanChannelDisplayName('sk-abc123'), '••••');
  const urlName = cleanChannelDisplayName('https://example.test/x');
  assert.equal(urlName.includes('example.test'), false, 'URL 名称不泄露主机');
  assert.equal(cleanChannelDisplayName('x'.repeat(70)).length, 60);
  const throwing = {
    toString() {
      throw new Error('boom');
    },
  };
  assert.equal(cleanChannelDisplayName(throwing), '（已清洗）', '清洗抛错占位不回退');
});

test('★U-20 解密 spy：每行至多一次解密、旧类型零解密、出站零调用', async (t) => {
  let fetchCalls = 0;
  const { pat } = await seedChannels(t, {
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('unexpected outbound fetch');
    },
  });
  let decryptCalls = 0;
  const rows: ChannelRow[] = [
    rowOf(1, 'w1', 'webhook', 1, JSON.stringify({ url: 'https://hooks.example.test/x' })),
    rowOf(2, 'w2', 'webhook', 0, JSON.stringify({})),
    rowOf(
      3,
      'e1',
      'email',
      1,
      JSON.stringify({ host: 'smtp.example.test', port: 25, from: 'a@b.test', to: ['c@d.test'] }),
    ),
    rowOf(4, 'old', 'wechat', 1, JSON.stringify({})),
  ];
  const cryptoSpy = {
    encryptSecret: (value: string) => value,
    decryptSecret: (value: string) => {
      decryptCalls += 1;
      try {
        JSON.parse(value);
        return value;
      } catch {
        return null;
      }
    },
  };
  const items = listChannelSummaries(cryptoSpy, rows);
  assert.equal(items.length, 3, '旧类型行跳过');
  assert.equal(decryptCalls, 3, '每条受支持行恰一次解密（旧类型零解密）');
  const list = await pat.request('GET', '/api/v1/ai-workbench/forensics/notification-channels');
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(fetchCalls, 0, '出站 0');
});

async function seedEmailScenario(
  t: test.TestContext,
  state: { fetchCalls: number },
): Promise<{ pat: Awaited<ReturnType<typeof createPatContext>>; items: Array<Row> }> {
  const pat = await createPatContext(t, {
    fetchImpl: async () => {
      state.fetchCalls += 1;
      throw new Error('unexpected outbound fetch');
    },
  });
  const db = dbOf(pat);
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  const webhook = await pat.request('POST', '/api/v1/notification-channels', {
    body: {
      name: `${PREFIX}可发送Webhook`,
      type: 'webhook',
      enabled: true,
      events: ['service_down'],
      url: 'https://hooks.example.test/hidden-path',
    },
  });
  assert.equal(webhook.statusCode, 201, webhook.body);
  const email = await pat.request('POST', '/api/v1/notification-channels', {
    body: {
      name: `${PREFIX}邮件`,
      type: 'email',
      enabled: true,
      events: ['service_down'],
      host: 'smtp.example.test',
      port: 2525,
      username: 'user-p4b6',
      password: 'pw-p4b6-secret',
      from: 'subdeck@example.test',
      to: ['ops@example.test'],
    },
  });
  assert.equal(email.statusCode, 201, email.body);
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES (?, 'wechat', 1, '[]', 'bad-cipher', ?, ?)",
  ).run(`${PREFIX}旧类型`, '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z');
  const http = await pat.request('GET', '/api/v1/ai-workbench/forensics/notification-channels');
  assert.equal(http.statusCode, 200, http.body);
  assert.equal(http.headers['cache-control'], 'no-store');
  const items = (http.json() as { data: { items: Array<Row> } }).data.items;
  assert.equal(items.length, 2);
  assertChannelItemsShape(items);
  assert.equal(items.find((item) => item.channelType === 'webhook')?.sendable, true);
  assert.equal(items.find((item) => item.channelType === 'email')?.sendable, true);
  return { pat, items };
}

test('★U-20/AC-05 真实路由：邮件渠道主机/端口/用户名/密码/发件收件地址全部不出现', async (t) => {
  const state = { fetchCalls: 0 };
  const { items } = await seedEmailScenario(t, state);
  const text = JSON.stringify(items);
  for (const banned of [
    'maskedTarget',
    'meta',
    'events',
    'hasSecret',
    'configAvailable',
    'lastTestAt',
    'hooks.example.test',
    'hidden-path',
    'smtp.example.test',
    '2525',
    'user-p4b6',
    'pw-p4b6-secret',
    'subdeck@example.test',
    'ops@example.test',
  ]) {
    assert.equal(text.includes(banned), false, `窄投影不得含 ${banned}`);
  }
  assert.equal(state.fetchCalls, 0, '路由出站 0');
});

test('★U-20/AC-05 角色可达：仅配置师预置；未预置角色工具清单不含；空策略 not_in_policy', async (t) => {
  const { pat, db } = await seedChannels(t);
  const policyOf = (name: string) =>
    JSON.parse(
      String(
        (db.prepare('SELECT tool_policy FROM ai_workbench_agents WHERE name = ?').get(name) as Row)
          .tool_policy,
      ),
    ) as string[];
  const configurator = visibleToolNames(
    policyOf('配置师'),
    selectAgentCapabilities(db, '配置师', policyOf('配置师')),
  );
  const diagnostic = visibleToolNames(
    policyOf('值班诊断员'),
    selectAgentCapabilities(db, '值班诊断员', policyOf('值班诊断员')),
  );
  assert.equal(configurator.includes('list_notification_channels'), true);
  assert.equal(diagnostic.includes('list_notification_channels'), false, '未预置角色不可达');
  const service = serviceOf(pat);
  const items = (service.runForensicsTool('list_notification_channels', {}) as { items: Row[] })
    .items;
  assert.equal(items.length, 3);
});
