/*
 * T14 跨库/跨应用隔离：同一进程内两个不同 DATA_DIR 的 initDb/buildApp 实例，
 * 会话、设置、日志、密钥互不串库；3.0 路由/服务不得 import 旧 src/db.js。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { inject, makeTempDir, sessionCookie } from './helpers/b3a-app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY_SENTINEL = 'sk-b3a-isolation-bravo-1234567890';

function readJson(response) {
  return JSON.parse(response.payload);
}

async function createInstance({ username, password }) {
  const dir = makeTempDir('subdeck-b3a-iso-');
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  assert.equal(setup.statusCode, 201, setup.payload);
  return { dir, key, db, app, cookie: sessionCookie(setup) };
}

async function disposeInstance(instance) {
  try {
    await instance.app.close();
  } finally {
    try {
      instance.db.close();
    } finally {
      fs.rmSync(instance.dir, { recursive: true, force: true });
    }
  }
}

async function setupTwo(t) {
  const alpha = await createInstance({ username: 'alpha', password: 'alpha-pass-123' });
  const bravo = await createInstance({ username: 'bravo', password: 'bravo-pass-123' });
  t.after(async () => {
    await disposeInstance(alpha);
    await disposeInstance(bravo);
  });
  return { alpha, bravo };
}

function setting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
}

function auditDetails(db, action) {
  return db
    .prepare('SELECT detail FROM audit_logs WHERE action = ?')
    .all(action)
    .map((row) => String(row.detail));
}

test('会话隔离：各自 Cookie 只在本实例有效，跨实例受保护接口 401', async (t) => {
  const { alpha, bravo } = await setupTwo(t);
  assert.notDeepEqual(alpha.key, bravo.key, '两个实例的 secret.key 必须不同');

  const alphaMe = await alpha.app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie: alpha.cookie },
  });
  assert.equal(readJson(alphaMe).data.username, 'alpha');
  const crossMe = await bravo.app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie: alpha.cookie },
  });
  assert.equal(readJson(crossMe).data.authenticated, false);
  assert.equal(readJson(crossMe).data.username, null);
  const crossSettings = await bravo.app.inject({
    method: 'GET',
    url: '/api/v1/settings',
    headers: { cookie: alpha.cookie },
  });
  assert.equal(crossSettings.statusCode, 401, '旧实例会话不得在新 app 通过');
  // 会话持久化：各自实例的 setup 会话只写本库，各 1 条。
  assert.equal(alpha.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
  assert.equal(bravo.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
});

test('设置与密钥隔离：写入/密文/视图/reveal 均只读本库', async (t) => {
  const { alpha, bravo } = await setupTwo(t);
  const alphaPut = await inject(alpha.app, alpha.cookie)('PUT', '/api/v1/settings', {
    aiModel: 'model-alpha',
  });
  assert.equal(alphaPut.statusCode, 200, alphaPut.payload);
  const bravoPut = await inject(bravo.app, bravo.cookie)('PUT', '/api/v1/settings', {
    aiModel: 'model-bravo',
    aiApiKey: KEY_SENTINEL,
  });
  assert.equal(bravoPut.statusCode, 200, bravoPut.payload);

  assert.equal(setting(alpha.db, 'ai_model'), 'model-alpha');
  assert.equal(setting(bravo.db, 'ai_model'), 'model-bravo');
  assert.equal(setting(alpha.db, 'ai_api_key'), undefined);
  const bravoCipher = setting(bravo.db, 'ai_api_key');
  assert.match(bravoCipher, /^v1\./);
  assert.ok(!bravoCipher.includes(KEY_SENTINEL));
  assert.equal(decryptCiphertext(bravo.key, bravoCipher), KEY_SENTINEL);
  assert.equal(decryptCiphertext(alpha.key, bravoCipher), null, '另一实例 key 不得解密');

  const alphaView = readJson(await inject(alpha.app, alpha.cookie)('GET', '/api/v1/settings'));
  const bravoView = readJson(await inject(bravo.app, bravo.cookie)('GET', '/api/v1/settings'));
  assert.equal(alphaView.data.settings.aiModel, 'model-alpha');
  assert.equal(alphaView.data.settings.aiApiKeySet, false);
  assert.equal(bravoView.data.settings.aiModel, 'model-bravo');
  assert.equal(bravoView.data.settings.aiApiKeySet, true);

  const revealPath = '/api/v1/settings/secrets/ai-key/reveal';
  const alphaReveal = await inject(alpha.app, alpha.cookie)('POST', revealPath);
  assert.equal(readJson(alphaReveal).data.apiKey, '');
  const bravoReveal = await inject(bravo.app, bravo.cookie)('POST', revealPath);
  assert.equal(readJson(bravoReveal).data.apiKey, KEY_SENTINEL);
});

test('日志隔离：审计只记录本实例变更，不含另一实例值', async (t) => {
  const { alpha, bravo } = await setupTwo(t);
  await inject(alpha.app, alpha.cookie)('PUT', '/api/v1/settings', { aiModel: 'model-alpha' });
  await inject(bravo.app, bravo.cookie)('PUT', '/api/v1/settings', {
    aiModel: 'model-bravo',
    aiApiKey: KEY_SENTINEL,
  });

  const alphaAudit = auditDetails(alpha.db, 'settings.update');
  const bravoAudit = auditDetails(bravo.db, 'settings.update');
  assert.equal(alphaAudit.length, 1);
  assert.equal(bravoAudit.length, 1);
  assert.ok(alphaAudit[0].includes('model-alpha'));
  assert.ok(!alphaAudit[0].includes('model-bravo'));
  assert.ok(bravoAudit[0].includes('model-bravo'));
  assert.ok(!bravoAudit[0].includes('model-alpha'));
  assert.ok(!bravoAudit[0].includes(KEY_SENTINEL));
});

function listJsFiles(target) {
  const absolute = path.join(ROOT, target);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.statSync(absolute);
  if (stat.isFile()) return [absolute];
  const files = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const child = path.join(absolute, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(path.relative(ROOT, child)));
    else if (entry.name.endsWith('.js')) files.push(child);
  }
  return files;
}

const B3A_SERVICE_FILES = [
  'src/http/fastify',
  'src/composition/b3a-services.js',
  'src/modules/auth/core/service.js',
  'src/modules/auth/core/sessions.js',
  'src/modules/auth/core/attempts.js',
  'src/modules/settings/core/service.js',
  'src/modules/settings/core/read-service.js',
  'src/modules/settings/core/read-helpers.js',
  'src/modules/settings/core/validate-update.js',
  'src/modules/settings/pricing-service.js',
  'src/modules/logs/queries/service.js',
  'src/modules/logs/audit/service.js',
  'src/modules/logs/traffic-stats/service.js',
  'src/modules/holidays/calendar.js',
  'src/modules/holidays/calendar-service.js',
  'src/modules/holidays/describe.js',
  'src/modules/holidays/core/service.js',
  'src/modules/holidays/remote-config.js',
  'src/modules/ai-assistant/chat-client.js',
  'src/modules/ai-assistant/test-service.js',
  'src/modules/audit-detail/core/settings-only.js',
];

test('3.0 路由与服务不 import 旧 src/db.js', () => {
  const legacyPatterns = [
    /(?:from|import)\s*\(\s*['"](?:\.\.\/)+db\.js['"]/,
    /(?:from|import)\s+['"](?:\.\.\/)+db\.js['"]/,
    /['"][^'"]*\bsrc\/db\.js['"]/,
  ];
  const files = B3A_SERVICE_FILES.flatMap((target) => listJsFiles(target));
  assert.ok(files.length > 20, `扫描文件过少：${files.length}`);
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const pattern of legacyPatterns) {
      assert.ok(
        !pattern.test(source),
        `${path.relative(ROOT, file)} 命中断言模式 ${pattern}（不得 import 旧 src/db.js）`,
      );
    }
    assert.ok(
      !/runMigrations\s*\(/.test(source),
      `${path.relative(ROOT, file)} 不得触发旧 legacy 迁移`,
    );
  }
});
