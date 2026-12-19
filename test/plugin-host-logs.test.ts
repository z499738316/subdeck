import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const LOG_ENTRY = `
export async function activate(host) {
  console.log('hello stdout line');
  console.error('hello stderr line');
  await host.log.write({ level: 'debug', message: 'debug line' });
  await host.log.write({
    level: 'warn',
    message: 'Authorization: Bearer abcdef123456 token=rawtoken123 url https://u:p@example.com/x',
  });
}
export async function configChanged(host) {
  const cfg = await host.config.get();
  await host.log.write({ level: 'info', message: 'config token=' + cfg.token });
}
export async function deactivate() {}
`;

const PARTIAL_ENTRY = `
export async function activate() {
  console.log('first line');
  process.stdout.write('partial-without-newline');
}
export async function deactivate() {}
`;

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

async function setupLogsCtx(t: { after(fn: () => unknown): unknown }) {
  const ctx = await createPluginHostContext(t);
  const secret = 'LOG-SECRET-PLAINTEXT-777';
  const manifest = baseManifest({
    id: 'zz-logs',
    configReload: 'live',
    configSchema: [{ key: 'token', label: '令牌', type: 'password' }],
    permissions: { network: [], hostApi: ['log.write', 'config.read'] },
  });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: LOG_ENTRY })));
  assert.equal(res.statusCode, 201, res.payload);
  await ctx.waitFor(async () => {
    const logs = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs'));
    return logs.items.some((item: Record<string, string>) => item.message.includes('debug line'));
  });
  return { ctx, secret };
}

test('日志捕获与脱敏：stdout/stderr/log.write 与常见凭据形态脱敏', async (t) => {
  const { ctx } = await setupLogsCtx(t);
  const all = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs'));
  const items = all.items as Array<Record<string, string>>;
  assert.ok(
    items.some(
      (i) => i.source === 'stdout' && i.level === 'info' && i.message.includes('hello stdout line'),
    ),
  );
  assert.ok(
    items.some(
      (i) =>
        i.source === 'stderr' && i.level === 'error' && i.message.includes('hello stderr line'),
    ),
  );
  assert.ok(
    items.some(
      (i) => i.source === 'log.write' && i.level === 'debug' && i.message === 'debug line',
    ),
  );
  const text = JSON.stringify(items);
  for (const leaked of ['abcdef123456', 'rawtoken123', 'u:p']) {
    assert.equal(text.includes(leaked), false, `leaked ${leaked}`);
  }
  assert.ok(text.includes('[REDACTED]'));
});

test('日志配置密钥脱敏、级别/限量/下载与未知插件 404', async (t) => {
  const { ctx, secret } = await setupLogsCtx(t);
  const cfg = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-logs/config', {
    body: { values: { token: secret } },
  });
  assert.equal(cfg.statusCode, 200, cfg.payload);
  await ctx.waitFor(async () => {
    const logs = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs'));
    return logs.items.some((item: Record<string, string>) =>
      item.message.includes('config token='),
    );
  });
  const after = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs'));
  const afterItems = after.items as Array<Record<string, string>>;
  const configLine = afterItems.find((i) => i.message.includes('config token='));
  assert.ok(configLine);
  assert.equal(configLine?.message, 'config token=[REDACTED]');
  assert.equal(JSON.stringify(afterItems).includes(secret), false);
  const logFile = path.join(ctx.dataDir, 'plugins-data', 'zz-logs', 'logs', 'plugin.log');
  assert.equal(fs.readFileSync(logFile, 'utf8').includes(secret), false);
  const warnOnly = dataOf(
    await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs?level=warn'),
  );
  assert.ok((warnOnly.items as Array<Record<string, string>>).every((i) => i.level === 'warn'));
  assert.ok((warnOnly.items as unknown[]).length >= 1);
  const limited = dataOf(
    await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs?limit=2'),
  );
  assert.equal((limited.items as unknown[]).length, 2);
  const badLevel = await ctx.request(
    'GET',
    '/api/v1/extensions/plugins/zz-logs/logs?level=verbose',
  );
  assert.equal(badLevel.statusCode, 422, badLevel.payload);
  const download = await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs/logs/download');
  assert.equal(download.statusCode, 200, download.payload);
  assert.match(String(download.headers['content-type']), /text\/plain/);
  assert.match(
    String(download.headers['content-disposition']),
    /attachment; filename="zz-logs-logs-/,
  );
  assert.equal(download.headers['cache-control'], 'no-store');
  assert.equal(download.payload.includes(secret), false);
  assert.equal(download.payload.includes('debug line'), true);
  assert.equal(download.payload.includes('abcdef123456'), false);
  const unknown = await ctx.request('GET', '/api/v1/extensions/plugins/zz-not/logs');
  assert.equal(unknown.statusCode, 404, unknown.payload);
});

test('日志流：无换行残留停止时 flush；重启后继续追加；日志文件位于插件数据目录且 0600', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-logs-partial' });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: PARTIAL_ENTRY })));
  assert.equal(res.statusCode, 201, res.payload);
  await ctx.waitFor(async () => {
    const logs = dataOf(
      await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs-partial/logs'),
    );
    return (logs.items as Array<Record<string, string>>).some((i) => i.message === 'first line');
  });
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-logs-partial/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
  const logs = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs-partial/logs'));
  assert.ok(
    (logs.items as Array<Record<string, string>>).some(
      (i) => i.message === 'partial-without-newline',
    ),
  );
  const file = path.join(ctx.dataDir, 'plugins-data', 'zz-logs-partial', 'logs', 'plugin.log');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const start = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-logs-partial/actions/start',
  );
  assert.equal(start.statusCode, 200, start.payload);
  await ctx.waitFor(async () => {
    const next = dataOf(
      await ctx.request('GET', '/api/v1/extensions/plugins/zz-logs-partial/logs'),
    );
    return (
      (next.items as Array<Record<string, string>>).filter((i) => i.message === 'first line')
        .length >= 2
    );
  });
});

test('F1/S-03 半行日志无换行：停止与崩溃刷盘时用已知密码脱敏，文件/API/下载无明文', async (t) => {
  const secret = 'HALF-LINE-SECRET-909';
  const stopEntry = `
export async function activate(host) {
  const cfg = await host.config.get();
  process.stdout.write('prefix ' + cfg.token + ' suffix');
}
export async function deactivate() {}
`;
  const crashEntry = `
export async function activate(host) {
  const cfg = await host.config.get();
  process.stdout.write('crash ' + cfg.token + ' tail');
  setTimeout(() => process.exit(1), 40);
}
export async function deactivate() {}
`;
  for (const [id, entry] of [
    ['zz-logs-half-stop', stopEntry],
    ['zz-logs-half-crash', crashEntry],
  ] as const) {
    const ctx = await createPluginHostContext(t);
    const manifest = baseManifest({
      id,
      configReload: 'restart',
      configSchema: [{ key: 'token', label: '令牌', type: 'password', required: true }],
      permissions: { network: [], hostApi: ['config.read', 'log.write'] },
    });
    const installed = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
    assert.equal(installed.statusCode, 201, installed.payload);
    const cfg = await ctx.request('PUT', `/api/v1/extensions/plugins/${id}/config`, {
      body: { values: { token: secret } },
    });
    assert.equal(cfg.statusCode, 200, cfg.payload);
    const enabled = await ctx.request('POST', `/api/v1/extensions/plugins/${id}/actions/enable`);
    assert.equal(enabled.statusCode, 200, enabled.payload);
    const started = await ctx.request('POST', `/api/v1/extensions/plugins/${id}/actions/start`);
    assert.equal(started.statusCode, 200, started.payload);
    if (id === 'zz-logs-half-stop') {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const stopped = await ctx.request('POST', `/api/v1/extensions/plugins/${id}/actions/stop`);
      assert.equal(stopped.statusCode, 200, stopped.payload);
    } else {
      await ctx.waitFor(async () => {
        const detail = dataOf(await ctx.request('GET', `/api/v1/extensions/plugins/${id}`));
        return detail.status === 'error';
      });
    }
    const logs = dataOf(await ctx.request('GET', `/api/v1/extensions/plugins/${id}/logs`));
    const text = JSON.stringify(logs.items);
    assert.equal(text.includes(secret), false, `${id} logs leaked secret`);
    assert.ok(text.includes('[REDACTED]'), `${id} missing redaction`);
    const file = path.join(ctx.dataDir, 'plugins-data', id, 'logs', 'plugin.log');
    assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false, `${id} file leaked`);
    const download = await ctx.request('GET', `/api/v1/extensions/plugins/${id}/logs/download`);
    assert.equal(download.payload.includes(secret), false, `${id} download leaked`);
  }
});
