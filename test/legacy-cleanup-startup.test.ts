/*
 * 遗留清理一次性启动整理（AC-02/03/06/10）：TTS、旧通知渠道/去重、旧 AI 字段与版本快照、
 * 待清理元数据；真实 buildApp 触发 startup cleanup，临时 DATA_DIR，用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { createB3bCrypto } from '../src/modules/b3b/crypto.js';
import {
  cleanupLegacyAiFields,
  cleanupLegacyTtsResources,
} from '../src/modules/b3b/resources/service.js';
import { cleanupLegacyVersionPayloads } from '../src/modules/b3b/resources/versions.js';
import { cleanupLegacyNotificationData } from '../src/modules/b3b/notifications/service.js';
import { normalizePendingCleanupMetadata } from '../src/modules/b3b/subscriptions/engine.js';
import { seedChannel, seedDelivery, seedVersion } from './helpers/b3b-seed.ts';
import { versionPayloadHash } from '../src/modules/b3b/resources/versions/payload.js';
import type { PlatformDatabase } from '../src/types/db.js';

const NOW = '2026-01-02T03:04:05.000Z';
const PENDING_KEY = 'subscription_engine_cleanup_v1';

type StartupContext = {
  db: PlatformDatabase;
  dir: string;
  key: Buffer;
  keyPath: string;
  app: { close?: () => Promise<unknown> };
};

async function openStartupApp(
  t: TestContext,
  seed: ((db: PlatformDatabase, key: Buffer) => void) | null,
  withKey = true,
): Promise<StartupContext> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-cleanup-startup-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = withKey ? generateSecretKey(keyPath) : Buffer.alloc(0);
  const { db } = initDb({ dataDir: dir });
  if (seed) seed(db, key);
  const app = (await buildApp({ db, dataDir: dir })) as { close?: () => Promise<unknown> };
  t.after(async () => {
    try {
      await app.close?.();
    } catch {
      /* ignore close */
    }
    try {
      db.close();
    } catch {
      /* ignore close */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir, key, keyPath, app };
}

function insertAiResource(
  db: PlatformDatabase,
  input: {
    slug: string;
    modelType?: string;
    models: unknown[];
    typeConfig: string;
    enabled?: number;
    capabilities?: string;
    budget?: string;
    endpoints?: unknown[];
  },
): number {
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, content, ai_protocol, ai_base_url, ai_model, ai_model_type,
         ai_models, ai_endpoints, ai_type_config, ai_capabilities, ai_budget, enabled,
         created_at, updated_at)
       VALUES (?, ?, 'ai_model', '', 'openai', 'http://127.0.0.1:1', 'm', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.slug,
      input.slug,
      input.modelType ?? 'tts',
      JSON.stringify(input.models),
      JSON.stringify(input.endpoints ?? []),
      input.typeConfig,
      input.capabilities ?? '[]',
      input.budget ?? '',
      input.enabled ?? 1,
      NOW,
      NOW,
    );
  return Number(result.lastInsertRowid);
}

function insertKey(db: PlatformDatabase, key: Buffer, resourceId: number): void {
  db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, 'k1', ?, 'sk-t', 1, 10, 0, ?)`,
  ).run(resourceId, encryptCiphertext(key, 'cleanup-secret-token'), NOW);
}

function rowOf(db: PlatformDatabase, table: string, id: number) {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown>;
}

function seedTtsWorld(db: PlatformDatabase, key: Buffer): number[] {
  const ttsModels = [{ model: 'tts-1', mappings: ['tts-1'], enabled: true, type: 'tts' }];
  const valid = insertAiResource(db, {
    slug: 'tts-valid',
    models: ttsModels,
    typeConfig: JSON.stringify({
      provider: 'volcengine-v3',
      protocol: 'sse',
      format: 'mp3',
      defaultVoice: 'voice-a',
      sampleRate: 24000,
      authMode: 'new-console',
      resourceId: 'seed-tts-2.0',
      speaker: 'legacy',
      voices: ['old'],
      unknownKey: true,
    }),
  });
  const missing = insertAiResource(db, {
    slug: 'tts-missing',
    models: ttsModels,
    typeConfig: JSON.stringify({ speaker: 'legacy', voices: ['old'], format: 'mp3' }),
  });
  const invalid = insertAiResource(db, {
    slug: 'tts-invalid',
    models: ttsModels,
    typeConfig: JSON.stringify({ provider: 'bad-tts', format: 'mp3' }),
  });
  const legacyStruct = insertAiResource(db, {
    slug: 'tts-legacy-struct',
    models: ttsModels,
    typeConfig: JSON.stringify({ provider: 'openai', format: 'mp3', speaker: 'legacy' }),
  });
  const broken = insertAiResource(db, {
    slug: 'tts-broken-json',
    models: ttsModels,
    typeConfig: '{broken',
  });
  const rejected = insertAiResource(db, {
    slug: 'tts-rejected-endpoint',
    models: ttsModels,
    typeConfig: JSON.stringify({ provider: 'volcengine-v1', format: 'mp3', speaker: 'legacy' }),
    endpoints: [{ name: 'TTS', type: 'volc-tts', path: '/api/v1/tts', method: 'POST' }],
  });
  const chat = insertAiResource(db, {
    slug: 'chat-keep',
    modelType: 'chat',
    models: [{ model: 'chat-1', mappings: ['chat-1'], enabled: true, type: 'chat' }],
    typeConfig: JSON.stringify({ legacyChat: true, speaker: 'keep-for-non-tts' }),
    capabilities: JSON.stringify(['text']),
    budget: JSON.stringify({ enabled: true, dailyCost: 3 }),
  });
  for (const id of [valid, missing, invalid, legacyStruct, broken, rejected]) {
    insertKey(db, key, id);
  }
  return [valid, missing, invalid, legacyStruct, broken, chat, rejected];
}

function assertTtsCleaned(db: PlatformDatabase): void {
  const [valid, missing, invalid, legacyStruct, broken, chat, rejected] = [1, 2, 3, 4, 5, 7, 6];
  const validRow = rowOf(db, 'resources', valid);
  assert.equal(validRow.enabled, 1);
  assert.deepEqual(JSON.parse(String(validRow.ai_type_config)), {
    provider: 'volcengine-v3',
    defaultVoice: 'voice-a',
    format: 'mp3',
    sampleRate: 24000,
    authMode: 'new-console',
    resourceId: 'seed-tts-2.0',
    protocol: 'http-chunked',
  });
  assert.equal(Number(validRow.revision), Number(rowOf(db, 'resources', valid).revision));
  for (const id of [missing, invalid, broken, rejected]) {
    assert.equal(Number(rowOf(db, 'resources', id).enabled), 0, `TTS #${id} 停用`);
  }
  assert.equal(
    Number(rowOf(db, 'resources', legacyStruct).enabled),
    1,
    '合法 provider + 废弃键仅清理',
  );
  assert.deepEqual(JSON.parse(String(rowOf(db, 'resources', missing).ai_type_config)), {});
  assert.deepEqual(JSON.parse(String(rowOf(db, 'resources', invalid).ai_type_config)), {
    provider: 'bad-tts',
  });
  assert.deepEqual(JSON.parse(String(rowOf(db, 'resources', legacyStruct).ai_type_config)), {
    provider: 'openai',
    format: 'mp3',
  });
  assert.deepEqual(JSON.parse(String(rowOf(db, 'resources', broken).ai_type_config)), {});
  assert.deepEqual(JSON.parse(String(rowOf(db, 'resources', rejected).ai_type_config)), {
    provider: 'volcengine-v1',
    format: 'mp3',
  });
  const keys = db
    .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id IN (1,2,3,4,5,6)')
    .get() as { n: number };
  assert.equal(Number(keys.n), 6, 'TTS 清理不误删上游密钥');
  const chatRow = rowOf(db, 'resources', chat);
  assert.deepEqual(JSON.parse(String(chatRow.ai_type_config)), {
    legacyChat: true,
    speaker: 'keep-for-non-tts',
  });
  assert.equal(Number(chatRow.enabled), 1);
  assert.equal(chatRow.ai_budget, '');
  assert.equal(chatRow.ai_capabilities, '[]');
  assert.equal(JSON.parse(String(chatRow.ai_models))[0].model, 'chat-1');
}

test('启动清理 TTS 遗留配置：合法 sse 归一、缺/非法/旧结构停用保留、非 TTS 不动、幂等', async (t) => {
  const opened = await openStartupApp(t, seedTtsWorld);
  assertTtsCleaned(opened.db);
  assert.deepEqual(cleanupLegacyTtsResources(opened.db), { updated: 0, disabled: 0 });
  assert.deepEqual(cleanupLegacyAiFields(opened.db), { updated: 0 });
  const crypto = createB3bCrypto(opened.keyPath);
  const again = cleanupLegacyVersionPayloads(opened.db, crypto);
  assert.equal(again.updated, 0);
});

function seedNotificationWorld(
  db: PlatformDatabase,
  key: Buffer,
): {
  webhookId: number;
  emailId: number;
  legacyId: number;
} {
  const webhook = seedChannel(db, key, { name: 'hook-ok', type: 'webhook' });
  const email = seedChannel(db, key, { name: 'mail-ok', type: 'email' });
  const legacy = seedChannel(db, key, { name: 'legacy-chat', type: 'legacy-feishu' });
  const insertState = db.prepare(
    `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
     VALUES ('resource.update', ?, 'obj', ?)`,
  );
  insertState.run(`ch${webhook.id}|evt-a`, NOW);
  insertState.run(`ch${email.id}|evt-b`, NOW);
  insertState.run(`ch${legacy.id}|evt-legacy`, NOW);
  insertState.run('legacy-key-without-channel', NOW);
  insertState.run('ch9999|orphan', NOW);
  seedDelivery(db, { channelId: webhook.id, channelName: 'hook-ok' });
  seedDelivery(db, { channelId: legacy.id, channelName: 'legacy-chat', result: 'failed' });
  return { webhookId: webhook.id, emailId: email.id, legacyId: legacy.id };
}

test('启动清理旧通知渠道与去重状态：删除旧类型与孤儿键，有效渠道/历史投递保留且幂等', async (t) => {
  let ids = { webhookId: 0, emailId: 0, legacyId: 0 };
  const opened = await openStartupApp(t, (db, key) => {
    ids = seedNotificationWorld(db, key);
  });
  const channels = opened.db
    .prepare('SELECT name, type FROM notification_channels ORDER BY id')
    .all() as Array<{ name: string; type: string }>;
  assert.deepEqual(
    channels.map((row) => ({ name: row.name, type: row.type })),
    [
      { name: 'hook-ok', type: 'webhook' },
      { name: 'mail-ok', type: 'email' },
    ],
  );
  const states = opened.db
    .prepare('SELECT event_key FROM notification_event_state ORDER BY event_key')
    .all() as Array<{ event_key: string }>;
  assert.deepEqual(
    states.map((row) => row.event_key),
    [`ch${ids.webhookId}|evt-a`, `ch${ids.emailId}|evt-b`].sort(),
  );
  const deliveries = opened.db
    .prepare('SELECT channel_id, channel_name, result FROM notification_deliveries ORDER BY id')
    .all() as Array<Record<string, unknown>>;
  assert.equal(deliveries.length, 2);
  assert.equal(
    deliveries.some((row) => row.channel_name === 'legacy-chat'),
    true,
  );
  assert.deepEqual(cleanupLegacyNotificationData(opened.db), {
    deletedChannels: 0,
    deletedStates: 0,
  });
});

function seedLegacyVersionWorld(db: PlatformDatabase, key: Buffer): void {
  const resourceId = insertAiResource(db, {
    slug: 'version-ai',
    modelType: 'chat',
    models: [{ model: 'm', mappings: ['m'], enabled: true, type: 'chat' }],
    typeConfig: JSON.stringify({ provider: 'openai' }),
    capabilities: JSON.stringify(['text']),
    budget: JSON.stringify({ enabled: true, dailyCost: 1 }),
  });
  const oldPayload = {
    v: 1,
    kind: 'ai_model',
    ai: {
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:1',
      model: 'm',
      models: [{ model: 'm', mappings: ['m'], enabled: true, type: 'tts' }],
      modelType: 'tts',
      typeConfig: { provider: 'volcengine-v3', protocol: 'sse', speaker: 'old', voices: ['v'] },
      limits: {},
      auth: 'auto',
      thinkingPolicy: 'auto',
      capabilities: ['text'],
      budget: { enabled: true, dailyCost: 1 },
    },
  };
  seedVersion(db, key, { resourceId, payload: oldPayload as never, versionNo: 1 });
  db.prepare(
    `INSERT INTO resource_versions
      (resource_id, version_no, created_at, actor, source, content_bytes, content_hash, summary,
       payload_version, ai_flags, payload_encrypted)
     VALUES (?, 2, ?, 'admin', 'manual', 1, 'bad-hash', '{}', 1, NULL, 'not-a-cipher')`,
  ).run(resourceId, NOW);
}

test('启动清理旧 AI 字段与版本快照：剥离旧字段、损坏快照跳过、重复执行幂等', async (t) => {
  const opened = await openStartupApp(t, seedLegacyVersionWorld);
  const row = opened.db
    .prepare("SELECT id, ai_budget, ai_capabilities FROM resources WHERE slug = 'version-ai'")
    .get() as { id: number; ai_budget: string; ai_capabilities: string };
  assert.equal(row.ai_budget, '');
  assert.equal(row.ai_capabilities, '[]');
  const versions = opened.db
    .prepare(
      'SELECT version_no, payload_encrypted, content_hash, summary FROM resource_versions WHERE resource_id = ? ORDER BY version_no',
    )
    .all(row.id) as Array<{
    version_no: number;
    payload_encrypted: string;
    content_hash: string;
    summary: string;
  }>;
  assert.equal(versions.length, 2);
  const plain = decryptCiphertext(opened.key, versions[0].payload_encrypted);
  assert.ok(plain);
  const payload = JSON.parse(plain) as { ai: Record<string, unknown> };
  assert.equal(Object.hasOwn(payload.ai, 'capabilities'), false);
  assert.equal(Object.hasOwn(payload.ai, 'budget'), false);
  assert.deepEqual(payload.ai.typeConfig, { provider: 'volcengine-v3', protocol: 'http-chunked' });
  assert.equal(versions[0].content_hash, versionPayloadHash(payload as never));
  assert.equal(versions[1].content_hash, 'bad-hash', '损坏/不可解密快照保持原样');
  const crypto = createB3bCrypto(opened.keyPath);
  const again = cleanupLegacyVersionPayloads(opened.db, crypto);
  assert.equal(again.updated, 0);
  assert.equal(again.skipped, 1);
});

test('启动整理旧/损坏待清理元数据：旧格式/损坏直接清空，当前精确格式保留且幂等', async (t) => {
  const opened = await openStartupApp(t, (db) => {
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      PENDING_KEY,
      JSON.stringify({ names: ['ghost', 123, '', 'ghost'], hiddenIds: ['x', 7, 7], extra: 1 }),
      NOW,
    );
  });
  const raw = opened.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(PENDING_KEY) as
    { value?: string } | undefined;
  assert.equal(raw, undefined, '旧格式/含额外键/非法条目直接清空，避免误删引擎有效订阅');
  assert.equal(normalizePendingCleanupMetadata(opened.db, NOW), false);

  const canonical = JSON.stringify({ names: ['ghost'], hiddenIds: [7] });
  const preserved = await openStartupApp(t, (db) => {
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      PENDING_KEY,
      canonical,
      NOW,
    );
  });
  const kept = preserved.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(PENDING_KEY) as
    { value?: string } | undefined;
  assert.equal(kept?.value, canonical, '当前精确格式保留');
  assert.equal(normalizePendingCleanupMetadata(preserved.db, NOW), false);

  const corrupt = await openStartupApp(t, (db) => {
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      PENDING_KEY,
      '{not-json',
      NOW,
    );
  });
  const gone = corrupt.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(PENDING_KEY) as
    { value?: string } | undefined;
  assert.equal(gone, undefined, '损坏元数据直接清空');
  assert.equal(normalizePendingCleanupMetadata(corrupt.db, NOW), false);
});

test('缺 secret.key 时启动清理仍完成 TTS/通知整理，旧版本快照安全跳过', async (t) => {
  const opened = await openStartupApp(
    t,
    (db) => {
      insertAiResource(db, {
        slug: 'tts-no-key',
        models: [{ model: 'tts-1', mappings: ['tts-1'], enabled: true, type: 'tts' }],
        typeConfig: JSON.stringify({ provider: 'volcengine-v3', protocol: 'sse' }),
      });
      insertAiResource(db, {
        slug: 'tts-no-key-missing',
        models: [{ model: 'tts-1', mappings: ['tts-1'], enabled: true, type: 'tts' }],
        typeConfig: JSON.stringify({ format: 'mp3' }),
      });
      seedChannel(db, Buffer.alloc(32, 1), { name: 'legacy-no-key', type: 'legacy-chat' });
    },
    false,
  );
  const rows = opened.db
    .prepare('SELECT slug, enabled, ai_type_config FROM resources ORDER BY id')
    .all() as Array<{ slug: string; enabled: number; ai_type_config: string }>;
  assert.equal(rows[0].enabled, 1);
  assert.equal(JSON.parse(rows[0].ai_type_config).protocol, 'http-chunked');
  assert.equal(rows[1].enabled, 0);
  const channels = opened.db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get() as {
    n: number;
  };
  assert.equal(Number(channels.n), 0);
  const crypto = createB3bCrypto(path.join(opened.dir, 'secret.key'));
  assert.deepEqual(cleanupLegacyVersionPayloads(opened.db, crypto), { updated: 0, skipped: 0 });
});
