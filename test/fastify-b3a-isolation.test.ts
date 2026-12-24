/*
 * T14 跨库/跨应用隔离：同一进程内两个不同 DATA_DIR 的 initDb/buildApp 实例，
 * 会话、设置、日志、密钥互不串库；3.0 路由/服务不得 import 旧 src/db.js。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { inject, makeTempDir, sessionCookie } from './helpers/b3a-app.ts';
import type { PlatformDatabase } from '../src/types/db.js';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY_SENTINEL = 'sk-b3a-isolation-bravo-1234567890';

type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: unknown;
  }) => Promise<{ statusCode: number; payload: string }>;
  close: () => Promise<unknown>;
};
type Instance = {
  dir: string;
  key: Buffer;
  db: PlatformDatabase;
  app: InjectedApp;
  cookie: string;
};
type JsonBody = {
  data: {
    username?: string | null;
    authenticated?: boolean;
    settings?: { aiModel?: string; aiApiKeySet?: boolean };
    apiKey?: string;
  };
};

function readJson(response: { payload: string }): JsonBody {
  return JSON.parse(response.payload);
}

async function createInstance({
  username,
  password,
}: {
  username: string;
  password: string;
}): Promise<Instance> {
  const dir = makeTempDir('subdeck-b3a-iso-');
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = (await buildApp({ db, dataDir: dir })) as InjectedApp;
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  assert.equal(setup.statusCode, 201, setup.payload);
  return { dir, key, db, app, cookie: sessionCookie(setup) };
}

async function disposeInstance(instance: Instance): Promise<void> {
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

async function setupTwo(t: TestContext): Promise<{ alpha: Instance; bravo: Instance }> {
  const alpha = await createInstance({ username: 'alpha', password: 'alpha-pass-123' });
  const bravo = await createInstance({ username: 'bravo', password: 'bravo-pass-123' });
  t.after(async () => {
    await disposeInstance(alpha);
    await disposeInstance(bravo);
  });
  return { alpha, bravo };
}

function setting(db: PlatformDatabase, key: string): string {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value as string;
}

function auditDetails(db: PlatformDatabase, action: string): string[] {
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
  const alphaSessions = alpha.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(alphaSessions);
  assert.equal(alphaSessions.n, 1);
  const bravoSessions = bravo.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(bravoSessions);
  assert.equal(bravoSessions.n, 1);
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
  const alphaSettings = alphaView.data.settings;
  assert.ok(alphaSettings);
  const bravoSettings = bravoView.data.settings;
  assert.ok(bravoSettings);
  assert.equal(alphaSettings.aiModel, 'model-alpha');
  assert.equal(alphaSettings.aiApiKeySet, false);
  assert.equal(bravoSettings.aiModel, 'model-bravo');
  assert.equal(bravoSettings.aiApiKeySet, true);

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

function listJsFiles(target: string): string[] {
  const absolute = path.join(ROOT, target);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.statSync(absolute);
  if (stat.isFile()) return [absolute];
  const files: string[] = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const child = path.join(absolute, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(path.relative(ROOT, child)));
    // 全量 TS 迁移期：.ts 与 .js 一并扫描，避免 rename 后静默缩水（批次 4a）。
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.ts')) files.push(child);
  }
  return files;
}

const B3A_SERVICE_FILES = [
  'src/http/fastify',
  'src/composition/b3a-services.ts',
  // 批次 4a/4b/4c：auth/settings/audit-detail/logs/holidays 已迁 .ts 的装配入口必须仍被扫描。
  'src/modules/auth/core/service.ts',
  'src/modules/auth/core/sessions.ts',
  'src/modules/auth/core/attempts.ts',
  'src/modules/settings/core/service.ts',
  'src/modules/settings/core/read-service.ts',
  'src/modules/settings/core/read-helpers.ts',
  'src/modules/settings/core/validate-update.ts',
  'src/modules/settings/pricing-service.ts',
  'src/modules/logs/queries/service.ts',
  'src/modules/logs/audit/service.ts',
  'src/modules/logs/traffic-stats/service.ts',
  'src/modules/holidays/calendar.ts',
  'src/modules/holidays/calendar-service.ts',
  'src/modules/holidays/describe.ts',
  'src/modules/holidays/core/service.ts',
  'src/modules/holidays/remote-config.ts',
  // 批次 5a：b4 服务入口已迁 .ts，必须仍被扫描（只增不减）。
  'src/modules/b4/hosts/service.ts',
  'src/modules/b4/monitors/service.ts',
  'src/modules/b4/status-page/service.ts',
  'src/modules/b4/status-events/service.ts',
  'src/modules/b4/maintenance/service.ts',
  'src/modules/b4/metrics/service.ts',
  'src/modules/b4/report/service.ts',
  'src/modules/b4/report/upgrade.ts',
  'src/modules/b4/install-links/store.ts',
  'src/modules/b4/agent/assets.ts',
  // 批次 5b：b3b notifications/subscriptions/顶层服务入口已迁 .ts，必须仍被扫描（只增不减）。
  'src/modules/b3b/notifications/service.ts',
  'src/modules/b3b/notifications/delivery.ts',
  'src/modules/b3b/notifications/delivery/deliver.ts',
  'src/modules/b3b/notifications/delivery/errors.ts',
  'src/modules/b3b/notifications/delivery/request.ts',
  'src/modules/b3b/notifications/delivery/timing.ts',
  'src/modules/b3b/notifications/channels.ts',
  'src/modules/b3b/notifications/normalize/index.ts',
  'src/modules/b3b/notifications/normalize/readers.ts',
  'src/modules/b3b/notifications/repository.ts',
  'src/modules/b3b/subscriptions/service.ts',
  'src/modules/b3b/subscriptions/repository.ts',
  'src/modules/b3b/subscriptions/input.ts',
  'src/modules/b3b/subscriptions/links.ts',
  'src/modules/b3b/subscriptions/engine.ts',
  'src/modules/b3b/subscriptions/views.ts',
  'src/modules/b3b/service.ts',
  'src/modules/b3b/crypto.ts',
  'src/modules/b3b/etag.ts',
  'src/modules/b3b/pagination.ts',
  'src/modules/b3b/settings.ts',
  'src/modules/b3b/subscription-id.ts',
  'src/modules/b3b/substore-client.ts',
  'src/modules/b3b/text.ts',
  // 批次 5c：aggregates 顶层 13 + access-keys 6 + config-build 6 服务入口已迁 .ts（只增不减）。
  // 批次 5d：node-stats/normalize/stats/tvbox-index 29 个入口已迁 .ts（只增不减）。
  'src/modules/b3b/aggregates/access-keys/auth.ts',
  'src/modules/b3b/aggregates/access-keys/migrate.ts',
  'src/modules/b3b/aggregates/access-keys/model.ts',
  'src/modules/b3b/aggregates/access-keys/repository.ts',
  'src/modules/b3b/aggregates/access-keys/service.ts',
  'src/modules/b3b/aggregates/access-keys/support.ts',
  'src/modules/b3b/aggregates/bind.ts',
  'src/modules/b3b/aggregates/config-build/collection-core.ts',
  'src/modules/b3b/aggregates/config-build/file-content-core.ts',
  'src/modules/b3b/aggregates/config-build/generate-core.ts',
  'src/modules/b3b/aggregates/config-build/preview-core.ts',
  'src/modules/b3b/aggregates/config-build/rules-content-core.ts',
  'src/modules/b3b/aggregates/config-build/yaml.ts',
  'src/modules/b3b/aggregates/content.ts',
  'src/modules/b3b/aggregates/gateway.ts',
  'src/modules/b3b/aggregates/links.ts',
  'src/modules/b3b/aggregates/normalize.ts',
  'src/modules/b3b/aggregates/preview.ts',
  'src/modules/b3b/aggregates/repository-data.ts',
  'src/modules/b3b/aggregates/repository.ts',
  'src/modules/b3b/aggregates/service-mutations.ts',
  'src/modules/b3b/aggregates/service-profile.ts',
  'src/modules/b3b/aggregates/service.ts',
  'src/modules/b3b/aggregates/versions.ts',
  'src/modules/b3b/aggregates/views.ts',
  // 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3 服务入口已迁 .ts。
  'src/modules/b3b/aggregates/node-stats/decision.ts',
  'src/modules/b3b/aggregates/node-stats/parse-singbox.ts',
  'src/modules/b3b/aggregates/node-stats/parse-yaml.ts',
  'src/modules/b3b/aggregates/node-stats/parser.ts',
  'src/modules/b3b/aggregates/node-stats/payload.ts',
  'src/modules/b3b/aggregates/node-stats/record.ts',
  'src/modules/b3b/aggregates/node-stats/regions.ts',
  'src/modules/b3b/aggregates/node-stats/repository.ts',
  'src/modules/b3b/aggregates/node-stats/sequence.ts',
  'src/modules/b3b/aggregates/node-stats/service.ts',
  'src/modules/b3b/aggregates/node-stats/summarize.ts',
  'src/modules/b3b/aggregates/node-stats/view.ts',
  'src/modules/b3b/aggregates/normalize/ai-weights.ts',
  'src/modules/b3b/aggregates/normalize/ai.ts',
  'src/modules/b3b/aggregates/normalize/book-source.ts',
  'src/modules/b3b/aggregates/normalize/common.ts',
  'src/modules/b3b/aggregates/normalize/constants.ts',
  'src/modules/b3b/aggregates/normalize/core.ts',
  'src/modules/b3b/aggregates/normalize/file.ts',
  'src/modules/b3b/aggregates/normalize/profile.ts',
  'src/modules/b3b/aggregates/normalize/rules.ts',
  'src/modules/b3b/aggregates/normalize/substore.ts',
  'src/modules/b3b/aggregates/normalize/tvbox.ts',
  'src/modules/b3b/aggregates/stats/formats.ts',
  'src/modules/b3b/aggregates/stats/rows.ts',
  'src/modules/b3b/aggregates/stats/stats.ts',
  'src/modules/b3b/aggregates/tvbox-index/build.ts',
  'src/modules/b3b/aggregates/tvbox-index/entries.ts',
  'src/modules/b3b/aggregates/tvbox-index/resources.ts',
  // 批次 5e：b3b resources 顶层 23 个入口已迁 .ts，必须仍被扫描（只增不减）。
  'src/modules/b3b/resources/service.ts',
  'src/modules/b3b/resources/operations.ts',
  'src/modules/b3b/resources/ai.ts',
  'src/modules/b3b/resources/repository.ts',
  'src/modules/b3b/resources/import.ts',
  'src/modules/b3b/resources/import-preview.ts',
  'src/modules/b3b/resources/versions.ts',
  'src/modules/b3b/resources/versions-service.ts',
  'src/modules/b3b/resources/view.ts',
  'src/modules/b3b/resources/content.ts',
  'src/modules/b3b/resources/tvbox.ts',
  'src/modules/b3b/resources/validation-message-rules.ts',
  'src/modules/b3b/resources/validation-message.ts',
  'src/modules/b3b/resources/validation.ts',
  'src/modules/b3b/resources/availability.ts',
  'src/modules/b3b/resources/live-parse.ts',
  'src/modules/b3b/resources/window.ts',
  'src/modules/b3b/resources/write.ts',
  'src/modules/b3b/resources/key-change.ts',
  'src/modules/b3b/resources/normalize.ts',
  'src/modules/b3b/resources/constants.ts',
  'src/modules/b3b/resources/kind-info.ts',
  'src/modules/b3b/resources/context.ts',
  'src/modules/b3b/resources/intervals.ts',
  'src/modules/b3b/resources/version-diff.ts',
  // 批次 5f：resources 子目录 22 个 .ts 入口（b3b 123/123）。
  'src/modules/b3b/resources/ai-config/common.ts',
  'src/modules/b3b/resources/ai-config/endpoint-fields.ts',
  'src/modules/b3b/resources/ai-config/endpoints.ts',
  'src/modules/b3b/resources/ai-config/model-config.ts',
  'src/modules/b3b/resources/ai-config/model-endpoints.ts',
  'src/modules/b3b/resources/ai-config/model-fields.ts',
  'src/modules/b3b/resources/ai-config/models.ts',
  'src/modules/b3b/resources/ai-config/pricing-number.ts',
  'src/modules/b3b/resources/ai-config/pricing.ts',
  'src/modules/b3b/resources/ai-config/type-config-specs.ts',
  'src/modules/b3b/resources/normalize/ai-model.ts',
  'src/modules/b3b/resources/normalize/checks.ts',
  'src/modules/b3b/resources/normalize/documents.ts',
  'src/modules/b3b/resources/normalize/fields.ts',
  'src/modules/b3b/resources/normalize/index.ts',
  'src/modules/b3b/resources/normalize/tvbox.ts',
  'src/modules/b3b/resources/versions/diff.ts',
  'src/modules/b3b/resources/versions/payload.ts',
  'src/modules/b3b/resources/versions/redact.ts',
  'src/modules/b3b/resources/versions/restore.ts',
  'src/modules/b3b/resources/versions/shared.ts',
  'src/modules/b3b/resources/versions/summary.ts',
  'src/modules/ai-assistant/chat-client.ts',
  'src/modules/ai-assistant/test-service.ts',
  'src/modules/audit-detail/core/settings-only.ts',
  // 批次 5g/5h：b3c 递归 51/51 入口已迁 .ts，必须仍被扫描（只增不减）。
  'src/modules/b3c/book-source/challenge.ts',
  'src/modules/b3c/book-source/constants.ts',
  'src/modules/b3c/book-source/execute.ts',
  'src/modules/b3c/book-source/export.ts',
  'src/modules/b3c/book-source/fetch.ts',
  'src/modules/b3c/book-source/notify.ts',
  'src/modules/b3c/book-source/outcome.ts',
  'src/modules/b3c/book-source/probe.ts',
  'src/modules/b3c/book-source/rows.ts',
  'src/modules/b3c/book-source/run.ts',
  'src/modules/b3c/book-source/service.ts',
  'src/modules/b3c/book-source/single.ts',
  'src/modules/b3c/book-source/universe.ts',
  'src/modules/b3c/book-source/views.ts',
  'src/modules/b3c/subscription/directory.ts',
  'src/modules/b3c/subscription/helpers.ts',
  'src/modules/b3c/subscription/item.ts',
  'src/modules/b3c/subscription/notify.ts',
  'src/modules/b3c/subscription/probe.ts',
  'src/modules/b3c/subscription/rows.ts',
  'src/modules/b3c/subscription/run.ts',
  'src/modules/b3c/subscription/service.ts',
  'src/modules/b3c/subscription/views.ts',
  'src/modules/b3c/ai/models.ts',
  'src/modules/b3c/ai/service.ts',
  'src/modules/b3c/ai/usage-export.ts',
  'src/modules/b3c/ai/usage.ts',
  'src/modules/b3c/check-run-view.ts',
  'src/modules/b3c/check-runs/service.ts',
  'src/modules/b3c/hash.ts',
  'src/modules/b3c/ids.ts',
  'src/modules/b3c/repository.ts',
  'src/modules/b3c/safe-url.ts',
  'src/modules/b3c/settings.ts',
  'src/modules/b3c/tvbox/channel-sample.ts',
  'src/modules/b3c/tvbox/constants.ts',
  'src/modules/b3c/tvbox/execute.ts',
  'src/modules/b3c/tvbox/fetch-domain.ts',
  'src/modules/b3c/tvbox/fetch.ts',
  'src/modules/b3c/tvbox/judge.ts',
  'src/modules/b3c/tvbox/live-parse.ts',
  'src/modules/b3c/tvbox/notify.ts',
  'src/modules/b3c/tvbox/outcome.ts',
  'src/modules/b3c/tvbox/preview.ts',
  'src/modules/b3c/tvbox/probe.ts',
  'src/modules/b3c/tvbox/rows.ts',
  'src/modules/b3c/tvbox/run.ts',
  'src/modules/b3c/tvbox/service.ts',
  'src/modules/b3c/tvbox/summary.ts',
  'src/modules/b3c/tvbox/targets.ts',
  'src/modules/b3c/tvbox/universe.ts',
  // 批次 6a：b5a 8 个运行期入口已迁 .ts，必须仍被扫描（只增不减）。
  'src/modules/b5a/gateway/runtime.ts',
  'src/modules/b5a/gateway/dispatch.ts',
  'src/modules/b5a/gateway/dispatch-routes.ts',
  'src/modules/b5a/gateway/plugin.ts',
  'src/modules/b5a/gateway/access-log.ts',
  'src/modules/b5a/gateway/body.ts',
  'src/modules/b5a/ai-chat/service.ts',
  'src/modules/b5a/ai-chat/tool-data.ts',
  // 批次 6e：b6a 递归 22 个 .ts 必须仍被扫描（只增不减；顶层 15 + public 7）。
  'src/modules/b6a/access-log.ts',
  'src/modules/b6a/cert-notices.ts',
  'src/modules/b6a/expiry-notices.ts',
  'src/modules/b6a/host-alert-dispatch.ts',
  'src/modules/b6a/host-alert-format.ts',
  'src/modules/b6a/host-alerts.ts',
  'src/modules/b6a/host-offline-alerts.ts',
  'src/modules/b6a/lifecycle.ts',
  'src/modules/b6a/maintenance-notify.ts',
  'src/modules/b6a/monitor-notify.ts',
  'src/modules/b6a/notifications.ts',
  'src/modules/b6a/resource-changed.ts',
  'src/modules/b6a/tasks-monitor.ts',
  'src/modules/b6a/tasks-support.ts',
  'src/modules/b6a/tasks.ts',
  'src/modules/b6a/public/access.ts',
  'src/modules/b6a/public/cache.ts',
  'src/modules/b6a/public/content.ts',
  'src/modules/b6a/public/plugin.ts',
  'src/modules/b6a/public/source.ts',
  'src/modules/b6a/public/tvbox-builder.ts',
  'src/modules/b6a/public/util.ts',
  // 批次 6c：b5b/mcp 递归 47 个 .ts 必须仍被扫描（只增不减；b5b 收口）。
  'src/modules/b5b/mcp/admin-service.ts',
  'src/modules/b5b/mcp/aggregation-service.ts',
  'src/modules/b5b/mcp/builtin-config.ts',
  'src/modules/b5b/mcp/builtin-view.ts',
  'src/modules/b5b/mcp/cache.ts',
  'src/modules/b5b/mcp/check-service.ts',
  'src/modules/b5b/mcp/config.ts',
  'src/modules/b5b/mcp/constants.ts',
  'src/modules/b5b/mcp/crypto.ts',
  'src/modules/b5b/mcp/export-service.ts',
  'src/modules/b5b/mcp/normalize-server.ts',
  'src/modules/b5b/mcp/normalize-validation.ts',
  'src/modules/b5b/mcp/normalize.ts',
  'src/modules/b5b/mcp/profiles.ts',
  'src/modules/b5b/mcp/repository.ts',
  'src/modules/b5b/mcp/resource-service.ts',
  'src/modules/b5b/mcp/serialize.ts',
  'src/modules/b5b/mcp/slug.ts',
  'src/modules/b5b/mcp/test-call-service.ts',
  'src/modules/b5b/mcp/text.ts',
  'src/modules/b5b/mcp/token-scope.ts',
  'src/modules/b5b/mcp/token-service.ts',
  'src/modules/b5b/mcp/tools-service.ts',
  'src/modules/b5b/mcp/gateway/audit.ts',
  'src/modules/b5b/mcp/gateway/handler.ts',
  'src/modules/b5b/mcp/gateway/headers.ts',
  'src/modules/b5b/mcp/gateway/index.ts',
  'src/modules/b5b/mcp/gateway/messages.ts',
  'src/modules/b5b/mcp/gateway/paths.ts',
  'src/modules/b5b/mcp/gateway/plugin.ts',
  'src/modules/b5b/mcp/gateway/rpc.ts',
  'src/modules/b5b/mcp/gateway/state-rate-limit.ts',
  'src/modules/b5b/mcp/gateway/state-streams.ts',
  'src/modules/b5b/mcp/gateway/state.ts',
  'src/modules/b5b/mcp/gateway/tools-call.ts',
  'src/modules/b5b/mcp/gateway/tools-list.ts',
  'src/modules/b5b/mcp/upstream/api.ts',
  'src/modules/b5b/mcp/upstream/constants.ts',
  'src/modules/b5b/mcp/upstream/index.ts',
  'src/modules/b5b/mcp/upstream/messages.ts',
  'src/modules/b5b/mcp/upstream/session-http.ts',
  'src/modules/b5b/mcp/upstream/session-sse-stream.ts',
  'src/modules/b5b/mcp/upstream/session-sse.ts',
  'src/modules/b5b/mcp/upstream/session-stdio.ts',
  'src/modules/b5b/mcp/upstream/session-ws.ts',
  'src/modules/b5b/mcp/upstream/tools.ts',
  'src/modules/b5b/mcp/upstream/upstream-http.ts',
];

test('3.0 路由与服务不 import 旧 src/db.js', () => {
  const legacyPatterns = [
    /(?:from|import)\s*\(\s*['"](?:\.\.\/)+db\.js['"]/,
    /(?:from|import)\s+['"](?:\.\.\/)+db\.js['"]/,
    /['"][^'"]*\bsrc\/db\.js['"]/,
  ];
  for (const target of B3A_SERVICE_FILES) {
    assert.equal(
      fs.existsSync(path.join(ROOT, target)),
      true,
      `${target} 必须存在（不得 rename 后漏扫）`,
    );
  }
  const files = B3A_SERVICE_FILES.flatMap((target) => listJsFiles(target));
  assert.ok(files.length > 20, `扫描文件过少：${files.length}`);
  const scanned = files.map((file) => path.relative(ROOT, file).split(path.sep).join('/'));
  assertScannedHttpFamilies(scanned);
  for (const rel of B3A_SERVICE_FILES.filter((target) => target.endsWith('.ts'))) {
    assert.ok(scanned.includes(rel), `${rel} 必须进入 3.0 隔离扫描集合（.ts walker 不得漏扫）`);
  }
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

// contracts 50 + routes 42 + fastify 顶层 22 进入 src/http/fastify walker（批次 7a/7b/7c/7d/7e）。
function assertScannedHttpFamilies(scanned: string[]): void {
  const contractsTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    contractsTs.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个）',
  );
  for (const name of contractsTs) {
    const rel = `src/http/fastify/contracts/${name}`;
    assert.ok(scanned.includes(rel), `${rel} 必须进入 3.0 隔离扫描集合（.ts walker 不得漏扫）`);
  }
  const routesTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个 + 015 测速路由）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(scanned.includes(rel), `${rel} 必须进入 3.0 隔离扫描集合（.ts walker 不得漏扫）`);
  }
  const fastifyTopTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    fastifyTopTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const name of fastifyTopTs) {
    const rel = `src/http/fastify/${name}`;
    assert.ok(scanned.includes(rel), `${rel} 必须进入 3.0 隔离扫描集合（.ts walker 不得漏扫）`);
  }
}
