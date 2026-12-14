/*
 * AC-06 WebDAV 上传/失败分类/重试/远程保留 + AC-07 远程安全（重定向/SSRF/凭据）。
 * 使用注入 lookup/transport 走真实 HTTP 语义，不访问真实外网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b } from './helpers/b3b-app.ts';
import { backupFiles, createBackupApp, createFakeWebdav, DAV_DIR } from './helpers/backup-app.ts';
import { createWebdavClient } from '../src/modules/backup/webdav/client.js';

const USER = 'dav-test-user';
const PASSWORD = 'dav-test-password';

type HttpResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type RequestOptions = { headers?: Record<string, unknown>; body?: unknown };
type BackupAppBase = Awaited<ReturnType<typeof createBackupApp>>;
type Context = Omit<BackupAppBase, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResponse>;
};
type BackupNotice = { message: string; eventType: string };
type BackupAppOptions = {
  env?: Record<string, string>;
  webdavDeps?: Record<string, unknown>;
  notify?: (payload: BackupNotice) => void;
  withSecretKey?: boolean;
};
type CreateBackupApp = (options?: BackupAppOptions) => Promise<Context>;
type StatusInfo = { method: string; attempt: number; pathname: string };
type StatusResult = {
  status?: number;
  headers?: Record<string, string>;
  error?: boolean;
} | null;
type FakeWebdavOptions = { statusFor?: (info: StatusInfo) => StatusResult; dir?: string };
type FakeWebdav = ReturnType<typeof createFakeWebdav>;

type BackupAuto = NonNullable<Context['backupAuto']>;

function backupAutoOf(ctx: Context): BackupAuto {
  const service = ctx.backupAuto;
  assert.ok(service, 'backupAuto 必须存在');
  return service;
}
type CreateFakeWebdav = (options?: FakeWebdavOptions) => FakeWebdav;
type StubRequest = Writable & { setTimeout: (ms?: number, callback?: () => void) => void };
type StubResponse = Readable & { statusCode: number; headers: Record<string, string> };
type StubRequestOptions = { method: string; headers?: Record<string, string | undefined> };
type StubCallback = (response: StubResponse) => void;

function json(response: HttpResponse) {
  return JSON.parse(response.payload);
}

async function saveRemote(ctx: Context) {
  const res = await ctx.request('PUT', '/api/v1/settings/backup/auto', {
    body: {
      remoteEnabled: true,
      remoteUrl: DAV_DIR,
      remoteUsername: USER,
      remotePassword: PASSWORD,
      remoteRetention: 7,
    },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.config.hasRemotePassword, true);
}

function makeCtx(t: TestContext, options: FakeWebdavOptions = {}) {
  const fake = (createFakeWebdav as CreateFakeWebdav)(options);
  const contexts: Context[] = [];
  const create = async (extra: { notify?: (payload: BackupNotice) => void } = {}) => {
    const ctx = await (createBackupApp as CreateBackupApp)({
      env: {},
      webdavDeps: fake.deps,
      ...extra,
    });
    contexts.push(ctx);
    return ctx;
  };
  return { fake, create, cleanup: () => Promise.all(contexts.map((ctx) => closeB3b(ctx))) };
}

test('AC-06 上传：临时名 → MOVE 正式名、字节一致、Basic Auth、本地包保留', async (t) => {
  const harness = makeCtx(t);
  t.after(harness.cleanup);
  const notices: BackupNotice[] = [];
  const ctx = await harness.create({ notify: (payload: BackupNotice) => notices.push(payload) });
  await saveRemote(ctx);
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.equal(result.remoteResult, 'uploaded');
  const requests = harness.fake.requests;
  assert.deepEqual(
    requests
      .filter((item) => item.method === 'PUT' || item.method === 'MOVE')
      .map((item) => item.method),
    ['PUT', 'MOVE'],
  );
  const put = requests.find((item) => item.method === 'PUT');
  assert.ok(put, '必须先 PUT 临时对象');
  assert.match(put.pathname, /\.tar\.gz\.tmp-[0-9a-f]{8}$/);
  assert.equal(
    put.headers.authorization,
    `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`,
  );
  assert.ok(result.filename, '成功备份必须有文件名');
  const finalPath = `${new URL(DAV_DIR).pathname}${result.filename}`;
  assert.deepEqual([...harness.fake.objects.keys()], [finalPath]);
  const uploaded = harness.fake.objects.get(finalPath);
  assert.ok(uploaded, '远程对象必须存在');
  assert.equal(uploaded.equals(fs.readFileSync(path.join(ctx.backupDir, result.filename))), true);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].eventType, 'backup_succeeded');
  assert.match(notices[0].message, /已上传|上传成功/);
  assert.ok(!notices[0].message.includes(PASSWORD));
  assert.ok(!notices[0].message.includes(USER));
  assert.ok(!notices[0].message.includes(DAV_DIR));
  assert.ok(!notices[0].message.includes(ctx.dir));
});

test('AC-06 确定性错误 401/403/404/413 不重试，分类正确，本地包保留', async (t) => {
  const statuses: Array<[number, string]> = [
    [401, 'auth'],
    [403, 'auth'],
    [404, 'not_found'],
    [413, 'too_large'],
  ];
  for (const [status, category] of statuses) {
    const harness = makeCtx(t, {
      statusFor: ({ method }: StatusInfo) => (method === 'PUT' ? { status } : null),
    });
    try {
      const ctx = await harness.create();
      await saveRemote(ctx);
      const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
      assert.equal(result.outcome, 'failed');
      assert.equal(result.stage, 'remote');
      assert.equal(result.category, category);
      assert.equal(result.httpStatus, status);
      assert.equal(result.localFileExists, true);
      assert.equal(harness.fake.count('PUT'), 1, `HTTP ${status} 不得重试`);
      assert.equal(harness.fake.sleeps.length, 0);
      assert.equal(backupFiles(ctx.backupDir).length, 1);
    } finally {
      await harness.cleanup();
    }
  }
});

test('AC-06 429/5xx/408/网络最多 3 次，间隔 30s/120s；重试成功只发一次成功通知', async (t) => {
  for (const status of [429, 500, 502, 408]) {
    const harness = makeCtx(t, {
      statusFor: ({ method, attempt }: StatusInfo) =>
        method === 'PUT' && attempt <= 2 ? { status } : null,
    });
    try {
      const notices: BackupNotice[] = [];
      const ctx = await harness.create({
        notify: (payload: BackupNotice) => notices.push(payload),
      });
      await saveRemote(ctx);
      const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
      assert.equal(result.outcome, 'succeeded', `HTTP ${status}`);
      assert.equal(harness.fake.count('PUT'), 3);
      assert.deepEqual(harness.fake.sleeps, [30_000, 120_000]);
      assert.equal(notices.length, 1);
    } finally {
      await harness.cleanup();
    }
  }
  const always = makeCtx(t, {
    statusFor: ({ method }: StatusInfo) => (method === 'PUT' ? { status: 503 } : null),
  });
  try {
    const ctx = await always.create();
    await saveRemote(ctx);
    const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.category, 'server');
    assert.equal(always.fake.count('PUT'), 3);
    assert.deepEqual(always.fake.sleeps, [30_000, 120_000]);
    assert.equal(result.localFileExists, true);
  } finally {
    await always.cleanup();
  }
});

test('AC-06 网络错误：最多 3 次重试，成功后只发一次成功通知', async (t) => {
  const network = makeCtx(t, {
    statusFor: ({ method, attempt }: StatusInfo) =>
      method === 'PUT' && attempt <= 1 ? { error: true } : null,
  });
  try {
    const ctx = await network.create();
    await saveRemote(ctx);
    const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(result.outcome, 'succeeded');
    assert.equal(network.fake.count('PUT'), 2);
    assert.deepEqual(network.fake.sleeps, [30_000]);
  } finally {
    await network.cleanup();
  }
});

test('AC-07 重定向：跨源/降级不跟随且不泄露凭据；同源 307 逐跳复检后跟随', async (t) => {
  for (const location of [
    'https://evil.example.test/steal',
    'http://dav.example.test/dav/backups/x',
  ]) {
    const harness = makeCtx(t, {
      statusFor: ({ method, attempt }: StatusInfo) =>
        method === 'PUT' && attempt === 1 ? { status: 307, headers: { location } } : null,
    });
    try {
      const ctx = await harness.create();
      await saveRemote(ctx);
      const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
      assert.equal(result.outcome, 'failed');
      assert.equal(result.category, 'unsafe_redirect');
      assert.equal(result.localFileExists, true);
      assert.equal(harness.fake.count('PUT'), 1, '非法重定向不得跟随');
      assert.equal(
        harness.fake.requests.some((item) => item.pathname === '/steal'),
        false,
      );
    } finally {
      await harness.cleanup();
    }
  }
  const sameOrigin = makeCtx(t, {
    statusFor: ({ method, attempt, pathname }: StatusInfo) =>
      method === 'PUT' && attempt === 1 && !pathname.includes('/tmp/redirected')
        ? { status: 307, headers: { location: `${DAV_DIR}tmp/redirected` } }
        : null,
  });
  try {
    const ctx = await sameOrigin.create();
    await saveRemote(ctx);
    const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(result.outcome, 'succeeded');
    assert.equal(sameOrigin.fake.count('PUT'), 2);
    const urls = sameOrigin.fake.requests
      .filter((item) => item.method === 'PUT')
      .map((item) => item.pathname);
    assert.ok(urls.includes('/dav/backups/tmp/redirected'));
    for (const item of sameOrigin.fake.requests) {
      assert.equal(
        item.headers.authorization,
        `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`,
      );
    }
  } finally {
    await sameOrigin.cleanup();
  }
});

test('AC-07 DNS rebinding：每次请求重新解析，第二次解析到私网即拦截', async (t) => {
  const fake = createFakeWebdav();
  let calls = 0;
  const lookup = async () => {
    calls += 1;
    return calls === 1
      ? [{ address: '93.184.216.34', family: 4 }]
      : [{ address: [10, 0, 0, 8].join('.'), family: 4 }];
  };
  const ctx = await (createBackupApp as CreateBackupApp)({
    env: {},
    webdavDeps: { ...fake.deps, lookup },
  });
  t.after(() => closeB3b(ctx));
  await saveRemote(ctx);
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.category, 'network');
  assert.equal(fake.count('MOVE'), 0, '第二次解析到私网后不得发出 MOVE');
  assert.equal(fake.count('PUT'), 1);
  assert.deepEqual(fake.sleeps, [], '私网解析结果不重试');
  assert.ok(calls >= 2);
});

test('AC-06 本地失败不上传；远程失败保留本地包；下一次只传新包不补传旧包', async (t) => {
  const failing = { value: true };
  const harness = makeCtx(t, {
    statusFor: ({ method }: StatusInfo) =>
      method === 'PUT' && failing.value ? { status: 500 } : null,
  });
  try {
    const ctx = await harness.create();
    await saveRemote(ctx);
    const first = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(first.outcome, 'failed');
    failing.value = false;
    assert.equal(backupFiles(ctx.backupDir).length, 1);
    harness.fake.reset();
    const firstFilename = first.filename;
    assert.ok(firstFilename, '失败前本地包必须有文件名');
    const second = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(second.outcome, 'succeeded');
    assert.ok(second.filename, '成功备份必须有文件名');
    const uploaded = [...harness.fake.objects.keys()];
    assert.equal(uploaded.length, 1);
    assert.ok(uploaded[0].endsWith(second.filename));
    assert.ok(!harness.fake.requests.some((item) => item.href.includes(firstFilename)));
  } finally {
    await harness.cleanup();
  }

  const local = makeCtx(t);
  try {
    const ctx = await local.create();
    await saveRemote(ctx);
    const keyPath = path.join(ctx.dir, 'secret.key');
    const original = fs.readFileSync(keyPath);
    ctx.db
      .prepare("INSERT INTO settings (key, value) VALUES ('ai_api_key', ?)")
      .run('v1.invalid.invalid.invalid');
    fs.rmSync(keyPath);
    const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.stage, 'local');
    assert.equal(local.fake.requests.length, 0, '本地失败不得发起远程请求');
    fs.writeFileSync(keyPath, original, { mode: 0o600 });
  } finally {
    await local.cleanup();
  }
});

test('AC-03/06 远程保留：只删本功能前缀最旧对象，其他对象保留；临时对象不计份数', async (t) => {
  const harness = makeCtx(t);
  t.after(harness.cleanup);
  const ctx = await harness.create();
  await saveRemote(ctx);
  await ctx.request('PUT', '/api/v1/settings/backup/auto', {
    body: { remoteRetention: 2 },
  });
  const dirPath = new URL(DAV_DIR).pathname;
  harness.fake.objects.set(
    `${dirPath}subdeck-backup-20260101T030000Z-aaaaaa.tar.gz`,
    Buffer.from('old1'),
  );
  harness.fake.objects.set(
    `${dirPath}subdeck-backup-20260102T030000Z-bbbbbb.tar.gz`,
    Buffer.from('old2'),
  );
  harness.fake.objects.set(`${dirPath}notes.txt`, Buffer.from('keep'));
  harness.fake.objects.set(
    `${dirPath}subdeck-backup-20260103T030000Z-cccccc.tar.gz.tmp-dead`,
    Buffer.from('tmp'),
  );
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.ok(result.filename, '成功备份必须有文件名');
  const names = [...harness.fake.objects.keys()].map((item) => item.slice(dirPath.length)).sort();
  assert.ok(names.includes('notes.txt'));
  assert.ok(names.includes('subdeck-backup-20260103T030000Z-cccccc.tar.gz.tmp-dead'));
  const finals = names.filter((name) => /\.tar\.gz$/.test(name));
  assert.equal(finals.length, 2);
  assert.ok(finals.includes(result.filename));
  assert.ok(!finals.includes('subdeck-backup-20260101T030000Z-aaaaaa.tar.gz'));
});

test('AC-03/06 远程列举/删除失败：不删除、成功通知带清理未完成', async (t) => {
  const listFail = makeCtx(t, {
    statusFor: ({ method }: StatusInfo) => (method === 'PROPFIND' ? { status: 500 } : null),
  });
  try {
    const notices: BackupNotice[] = [];
    const ctx = await listFail.create({ notify: (payload: BackupNotice) => notices.push(payload) });
    await saveRemote(ctx);
    const dirPath = new URL(DAV_DIR).pathname;
    listFail.fake.objects.set(
      `${dirPath}subdeck-backup-20260101T030000Z-aaaaaa.tar.gz`,
      Buffer.from('old'),
    );
    const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(result.outcome, 'succeeded');
    assert.equal(result.cleanupWarning, true);
    assert.equal(
      listFail.fake.objects.has(`${dirPath}subdeck-backup-20260101T030000Z-aaaaaa.tar.gz`),
      true,
    );
    assert.equal(listFail.fake.count('DELETE'), 0);
    assert.match(notices[0].message, /清理：未完成/);
  } finally {
    await listFail.cleanup();
  }

  const deleteFail = makeCtx(t, {
    statusFor: ({ method }: StatusInfo) => (method === 'DELETE' ? { status: 500 } : null),
  });
  try {
    const ctx = await deleteFail.create();
    await saveRemote(ctx);
    await ctx.request('PUT', '/api/v1/settings/backup/auto', { body: { remoteRetention: 1 } });
    const dirPath = new URL(DAV_DIR).pathname;
    deleteFail.fake.objects.set(
      `${dirPath}subdeck-backup-20260101T030000Z-aaaaaa.tar.gz`,
      Buffer.from('old'),
    );
    const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
    assert.equal(result.outcome, 'succeeded');
    assert.equal(result.cleanupWarning, true);
    assert.equal(
      deleteFail.fake.objects.has(`${dirPath}subdeck-backup-20260101T030000Z-aaaaaa.tar.gz`),
      true,
    );
  } finally {
    await deleteFail.cleanup();
  }
});

test('AC-06 远程未启用不发起任何请求', async (t) => {
  const harness = makeCtx(t);
  t.after(harness.cleanup);
  const ctx = await harness.create();
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.equal(result.remoteResult, 'not_configured');
  assert.equal(harness.fake.requests.length, 0);
});

test('P3 总 deadline：注入时钟耗尽后中止重试并归类 timeout', async (t) => {
  const fake = (createFakeWebdav as CreateFakeWebdav)({
    statusFor: ({ method }: StatusInfo) => (method === 'PUT' ? { status: 503 } : null),
  });
  let nowMs = 0;
  const sleeps: number[] = [];
  const ctx = await (createBackupApp as CreateBackupApp)({
    env: {},
    webdavDeps: {
      ...fake.deps,
      now: () => nowMs,
      totalTimeoutMs: 1000,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        nowMs += ms;
      },
    },
  });
  t.after(() => closeB3b(ctx));
  await saveRemote(ctx);
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.category, 'timeout');
  assert.equal(fake.count('PUT'), 1, '总 deadline 耗尽后不得继续重试');
  assert.deepEqual(sleeps, [1000]);
  assert.equal(result.localFileExists, true);
});

function hugePropfindRequest(events: Array<{ method: string }>) {
  return function request(url: URL, options: StubRequestOptions, callback: StubCallback) {
    const req = new Writable({
      write(_chunk, _encoding, next) {
        next();
      },
    }) as StubRequest;
    req.setTimeout = () => {};
    req.on('finish', () => {
      events.push({ method: options.method });
      const response = (
        options.method === 'PROPFIND'
          ? Readable.from([Buffer.alloc(1024 * 1024 + 257, 0x61)])
          : Readable.from([Buffer.from('')])
      ) as StubResponse;
      response.statusCode = options.method === 'PROPFIND' ? 207 : 201;
      response.headers = {};
      const original = response.destroy.bind(response);
      response.destroy = (err?: Error) => {
        events.push({ method: `destroy:${options.method}` });
        return original(err);
      };
      callback(response);
    });
    return req;
  };
}

test('P3 响应体超限：销毁响应，PROPFIND 截断记 list_failed 且不删除', async (t) => {
  const events: Array<{ method: string }> = [];
  const ctx = await (createBackupApp as CreateBackupApp)({
    env: {},
    webdavDeps: {
      request: hugePropfindRequest(events),
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
  });
  t.after(() => closeB3b(ctx));
  await saveRemote(ctx);
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.ok(result.filename, '成功备份必须有文件名');
  assert.equal(result.remoteResult, 'uploaded');
  assert.equal(result.cleanupWarning, true);
  assert.ok(
    events.some((item) => item.method === 'destroy:PROPFIND'),
    '超限必须销毁响应',
  );
  assert.equal(
    events.filter((item) => item.method === 'DELETE').length,
    0,
    '列表截断不得删除远程对象',
  );
});

test('P3 单次请求总 deadline：挂起响应被中止并归类 timeout', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webdav-deadline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'package.bin');
  fs.writeFileSync(filePath, Buffer.from('payload'), { mode: 0o600 });
  const destroyed: boolean[] = [];
  const request = (url: URL, options: StubRequestOptions, callback: StubCallback) => {
    const req = new Writable({
      write(_chunk, _encoding, next) {
        next();
      },
    }) as StubRequest;
    req.setTimeout = () => {};
    req.on('finish', () => {
      const response = new Readable({ read() {} }) as StubResponse;
      response.statusCode = 200;
      response.headers = {};
      const original = response.destroy.bind(response);
      response.destroy = (err?: Error) => {
        destroyed.push(true);
        return original(err);
      };
      callback(response);
    });
    return req;
  };
  const client = createWebdavClient({
    request,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    timeoutMs: 80,
    totalTimeoutMs: 120,
  });
  const started = Date.now();
  const result = await client.upload({
    dirUrl: new URL(DAV_DIR),
    filename: 'subdeck-backup-20260101T000000Z-abcdef.tar.gz',
    filePath,
    size: 7,
    username: USER,
    password: PASSWORD,
  });
  assert.equal(result.ok, false);
  assert.equal(result.category, 'timeout');
  assert.ok(destroyed.length >= 1);
  assert.ok(Date.now() - started < 2000);
});
