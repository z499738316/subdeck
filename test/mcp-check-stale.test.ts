/* MCP 巡检落库的版本校验：检查期间配置被修改/删除时丢弃旧结果。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { createCheckService } from '../src/modules/b5b/mcp/check-service.js';
import { createMcpRepository } from '../src/modules/b5b/mcp/repository.js';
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
  { mutateDuringCheck }: { mutateDuringCheck?: MutateDuringCheck } = {},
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
      return { status: 'on', tools: [{ name: 'fixture_tool' }], toolCount: 1, durationMs: 5 };
    },
  };
  const service = (createCheckService as CheckServiceFactory)({
    repo: createMcpRepository(db),
    crypto: { decryptSecret: (cipher: string) => decryptCiphertext(key, cipher) },
    cache,
    upstream,
    clock: () => Date.parse('2026-12-07T00:00:00.000Z'),
    notify: (event) => notifications.push(event),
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
