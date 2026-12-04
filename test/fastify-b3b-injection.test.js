/*
 * B3b 装配根注入 seam：buildApp({db, authService, crypto, fetchImpl, notificationDelivery})
 * 必须全链路生效，不能回退到旧 src/auth.js / 平台 crypto / DATA_DIR / 全局 fetch。
 * 全部使用临时 DATA_DIR 与进程内 stub；0 真实外网、0 真实 secret.key。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { json, requestWith } from './helpers/b3b-app.js';
import { textResponse } from './helpers/b3b-resources-fixtures.js';

const NOW = '2026-01-02T03:04:05.000Z';
const PUBLIC_TEST_URL = 'http://1.1.1.1/fixture-source';
const AI_BODY = {
  name: 'Seam AI',
  kind: 'ai_model',
  ai: {
    protocol: 'openai',
    baseUrl: 'https://api.example.test/v1',
    model: 'fixture-model',
    modelType: 'chat',
    auth: 'bearer',
    models: [{ model: 'fixture-model', enabled: true, type: 'chat' }],
    apiKey: 'sk-seam-resource-key-sentinel',
  },
};

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function stubCrypto(calls) {
  const prefix = 'stub-cipher.';
  return {
    keyPresent: false,
    encryptSecret(plain) {
      calls.encrypt += 1;
      return `${prefix}${Buffer.from(String(plain), 'utf8').toString('base64')}`;
    },
    decryptSecret(payload) {
      calls.decrypt += 1;
      const text = String(payload || '');
      if (!text.startsWith(prefix)) return null;
      return Buffer.from(text.slice(prefix.length), 'base64').toString('utf8');
    },
  };
}

function stubAuthService(calls) {
  return {
    SESSION_COOKIE: 'stub_session',
    SESSION_MAX_AGE: 3600,
    getSession(token) {
      calls.getSession += 1;
      return token === 'stub-token' ? { username: 'stub-admin' } : null;
    },
    getAdminUsername() {
      calls.getAdminUsername += 1;
      return 'stub-admin';
    },
    isInitialized() {
      return true;
    },
    dispose() {},
  };
}

function seedStubChannel(db, crypto) {
  const config = {
    type: 'webhook',
    url: 'https://hooks.example.test/notify',
    headerName: 'X-Seam-Token',
    headerValue: 'seam-header-secret',
  };
  db.prepare(
    `INSERT INTO notification_channels
      (name, type, enabled, events, allow_private, config_encrypted, created_at, updated_at)
     VALUES (?, 'webhook', 1, ?, 0, ?, ?, ?)`,
  ).run(
    'Seam Channel',
    JSON.stringify(['source_sync_failed']),
    crypto.encryptSecret(JSON.stringify(config)),
    NOW,
    NOW,
  );
  return Number(
    db.prepare('SELECT id FROM notification_channels ORDER BY id DESC LIMIT 1').get().id,
  );
}

async function setupInjected(t, overrides = {}) {
  const dir = makeTempDir('subdeck-b3b-inject-');
  const poison = makeTempDir('subdeck-b3b-inject-poison-');
  const savedDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = poison;
  const calls = {
    encrypt: 0,
    decrypt: 0,
    getSession: 0,
    getAdminUsername: 0,
    fetch: 0,
    deliver: 0,
  };
  const crypto = stubCrypto(calls);
  const fetchImpl =
    overrides.fetchImpl ||
    (async () => {
      calls.fetch += 1;
      return textResponse('DOMAIN,seam.example.test,PROXY\n');
    });
  const notificationDelivery = async () => {
    calls.deliver += 1;
    return { ok: true, kind: '', status: 200 };
  };
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({
    db,
    dataDir: dir,
    authService: stubAuthService(calls),
    crypto,
    fetchImpl,
    notificationDelivery,
  });
  t.after(async () => {
    if (savedDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = savedDataDir;
    await app.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(poison, { recursive: true, force: true });
  });
  return {
    app,
    db,
    dir,
    poison,
    calls,
    crypto,
    request: requestWith(app, 'stub_session=stub-token'),
  };
}

test('注入 seam：db/authService/crypto 全链路生效', async (t) => {
  const { app, db, dir, poison, calls, request } = await setupInjected(t);

  // authService：未带 stub 会话 401；带 stub 会话放行（默认 src/auth.js 不认识该 token）。
  const anonymous = await app.inject({ method: 'GET', url: '/api/v1/resources' });
  assert.equal(anonymous.statusCode, 401);
  const authorized = await request('GET', '/api/v1/resources');
  assert.equal(authorized.statusCode, 200, authorized.payload);
  assert.ok(calls.getSession >= 1);

  // db：写入落在注入连接，poison DATA_DIR 不产生文件；不读/不生成 secret.key。
  const created = await request('POST', '/api/v1/resources', {
    body: { name: 'Seam Resource', kind: 'rules', content: 'DOMAIN,seam.example.test,PROXY' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.equal(
    Number(db.prepare("SELECT COUNT(*) AS n FROM resources WHERE name = 'Seam Resource'").get().n),
    1,
  );
  assert.deepEqual(fs.readdirSync(poison), []);
  assert.equal(fs.existsSync(path.join(dir, 'secret.key')), false);

  // crypto：创建 AI 密钥与 reveal 都走注入实现，库里是 stub 密文。
  const aiCreated = await request('POST', '/api/v1/resources', { body: AI_BODY });
  assert.equal(aiCreated.statusCode, 201, aiCreated.payload);
  const aiId = json(aiCreated).data.resource.id;
  const keyRow = db
    .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ?')
    .get(aiId);
  assert.match(keyRow.key_cipher, /^stub-cipher\./);
  const beforeReveal = calls.decrypt;
  const revealed = await request('POST', `/api/v1/resources/${aiId}/secrets/ai-key/reveal`);
  assert.equal(revealed.statusCode, 200, revealed.payload);
  assert.equal(json(revealed).data.apiKey, AI_BODY.ai.apiKey);
  assert.ok(calls.decrypt > beforeReveal);

  // 审计用户名也来自注入 authService（B3a/B3b 共享同一注入服务）。
  const audit = db
    .prepare("SELECT username FROM audit_logs WHERE action = 'resource.create' ORDER BY id LIMIT 1")
    .get();
  assert.equal(audit.username, 'stub-admin');
  assert.ok(calls.getAdminUsername > 0);
});

test('注入 seam：fetchImpl/notificationDelivery 全链路生效', async (t) => {
  const { db, calls, crypto, request } = await setupInjected(t);

  // fetchImpl：导入预览使用注入 fetch，不发真实请求。
  const imported = await request('POST', '/api/v1/resources/import', {
    body: { url: PUBLIC_TEST_URL, kind: 'rules' },
  });
  assert.equal(imported.statusCode, 200, imported.payload);
  assert.equal(calls.fetch, 1);
  assert.match(json(imported).data.content, /seam\.example\.test/);

  // notificationDelivery：渠道读取走注入 crypto，测试投递走注入 seam。
  const channelId = seedStubChannel(db, crypto);
  const list = await request('GET', '/api/v1/notification-channels');
  assert.equal(list.statusCode, 200, list.payload);
  assert.equal(json(list).data[0].maskedTarget, 'https://hooks.example.test/****');
  const tested = await request('POST', `/api/v1/notification-channels/${channelId}/actions/test`);
  assert.equal(tested.statusCode, 200, tested.payload);
  assert.equal(json(tested).data.ok, true);
  assert.equal(calls.deliver, 1);
});
