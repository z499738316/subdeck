import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const STORE_URL = pathToFileURL(path.join(ROOT, 'src/modules/monitor-services/store.js')).href;
const HANDLERS_URL = pathToFileURL(
  path.join(ROOT, 'src/modules/monitor-services/handlers.js'),
).href;

const PROTECTED = [
  ['GET', '/api/monitors'],
  ['POST', '/api/monitors'],
  ['GET', '/api/monitors/status-page'],
  ['PUT', '/api/monitors/status-page'],
  ['POST', '/api/monitors/status-page/token'],
  ['POST', '/api/monitors/status-page/rotate-token'],
  ['POST', '/api/monitors/status-page/reset-slug'],
  ['POST', '/api/monitors/1/pause'],
  ['POST', '/api/monitors/1/resume'],
  ['POST', '/api/monitors/1/target'],
  ['GET', '/api/monitors/1'],
  ['PUT', '/api/monitors/1'],
  ['DELETE', '/api/monitors/1'],
];

test('安全：未登录/各类 token 不能访问服务监控 API；旧状态页与关闭状态页 404；DB 无目标明文', async () => {
  const instance = await startSyntheticInstance({ cleanup: false });
  const marker = `sec-${Math.random().toString(36).slice(2, 10)}`;
  try {
    for (const [method, pathname] of PROTECTED) {
      const response = await instance.request(pathname, { method, auth: false });
      assert.equal(response.status, 401, `${method} ${pathname} 应 401`);
    }
    const bearer = await instance.request('/api/monitors', {
      auth: false,
      headers: { authorization: 'Bearer sk-abcdefghijklmnopqrstuvwxyz0123456789' },
    });
    assert.equal(bearer.status, 401);
    const hk = await instance.request('/api/monitors', {
      auth: false,
      headers: { authorization: 'Bearer hk_abcdefghijklmnopqrstuvwxyz0123456789' },
    });
    assert.equal(hk.status, 401);
    for (const pathname of [
      '/status-page/sp-unknown',
      '/deck/status-page/sp-unknown',
      '/status/old-family',
    ]) {
      const response = await instance.request(pathname, { auth: false });
      assert.equal(response.status, 404, `${pathname} 应 404`);
      if (pathname.startsWith('/status-page')) {
        assert.equal(response.headers['cache-control'], 'no-store');
      }
    }
    await instance.login();
    const created = await instance.request('/api/monitors', {
      method: 'POST',
      body: {
        name: `R2-T-MON-sec-${Math.random().toString(36).slice(2, 10)}`,
        type: 'http',
        target: `http://10.9.8.7:8123/${marker}?q=${marker}`,
        timeoutSeconds: 1,
        retries: 0,
      },
    });
    assert.equal(created.status, 201);
    const list = await instance.request('/api/monitors');
    assert.equal(list.status, 200);
    const text = list.text;
    assert.ok(!text.includes(marker), '列表响应不应包含目标 path/query');
    assert.equal(list.body.monitors[0].targetSummary, 'http://10.9.8.7:8123');
    await instance.dispose();
    const files = fs.readdirSync(instance.dataDir).filter((name) => name.startsWith('subdeck.db'));
    for (const name of files) {
      const raw = fs.readFileSync(path.join(instance.dataDir, name));
      assert.equal(raw.includes(marker), false, `${name} 不应出现目标明文`);
      assert.equal(raw.includes('10.9.8.7'), false, `${name} 不应出现目标 host`);
    }
  } finally {
    await instance.dispose();
    fs.rmSync(instance.dataDir, { recursive: true, force: true });
  }
});

function runChild(script, dataDir) {
  return execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
    env: { ...process.env, DATA_DIR: dataDir },
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

test('安全：secret.key 缺失时列表降级「无法解密」、查看目标 503，不回显密文', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-key-'));
  try {
    const createScript = `
      import * as store from ${JSON.stringify(STORE_URL)};
      const cipher = store.encryptTargetFields('http://10.9.8.7/secret', 'http://10.9.8.7');
      const id = store.insertMonitorRow({
        name: 'R2-T-MON-key', nameKey: 'r2-t-mon-key', type: 'http', group: '',
        targetCipher: cipher.targetCipher, targetSummaryCipher: cipher.targetSummaryCipher,
        method: 'GET', expectedStatus: 200, intervalSeconds: 60, timeoutSeconds: 10,
        retries: 0, notifyEnabled: 1, enabled: 1, status: 'pending', targetVersion: 1,
        nowIso: new Date().toISOString(),
      });
      console.log(id);
    `;
    const id = runChild(createScript, dataDir);
    assert.match(id, /^\d+$/);
    fs.rmSync(path.join(dataDir, 'secret.key'));
    const inspectScript = `
      import * as store from ${JSON.stringify(STORE_URL)};
      import { createMonitorHandlers } from ${JSON.stringify(HANDLERS_URL)};
      const row = store.listMonitorRows()[0];
      const summary = store.targetSummaryOf(row);
      const target = store.decryptMonitorTarget(row);
      const handlers = createMonitorHandlers({
        sendJson: (res, status, data) => { res.out = { status, data }; },
        readJson: async () => ({}),
        audit: () => {},
      });
      const res = {};
      try {
        await handlers.handleViewMonitorTarget({ method: 'POST', headers: {} }, res, {
          params: [String(row.id)], query: new URLSearchParams(),
        });
        res.out = { status: 200, data: res.out?.data };
      } catch (err) {
        res.out = { status: err.status, message: err.message };
      }
      const listRes = {};
      await handlers.handleListMonitors({ method: 'GET', headers: {} }, listRes, { params: [] });
      console.log(JSON.stringify({ summary, target, view: res.out, listStatus: listRes.out?.status,
        listSummary: listRes.out?.data?.monitors?.[0]?.targetSummary }));
    `;
    const output = JSON.parse(runChild(inspectScript, dataDir));
    assert.equal(output.summary, '无法解密');
    assert.equal(output.target, null);
    assert.equal(output.view.status, 503);
    assert.match(output.view.message, /secret\.key/);
    assert.equal(output.listStatus, 200);
    assert.equal(output.listSummary, '无法解密');
    assert.equal(JSON.stringify(output).includes('v1.'), false, '不回显密文');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
