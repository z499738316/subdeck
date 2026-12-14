import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-rules-path-test-'));

let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';

// 批次 10j：子进程在 before 装配；访问器给出非空视图（未启动即失败）。
function getChild(): ChildProcess {
  assert.ok(child, 'child 未启动');
  return child;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getChild().exitCode !== null) {
      throw new Error(`临时服务提前退出（${getChild().exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(
  pathname: string,
  { method = 'GET', body }: { method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  getChild().stdout?.on('data', (chunk) => {
    serverLog += chunk;
  });
  getChild().stderr?.on('data', (chunk) => {
    serverLog += chunk;
  });

  await waitForServer();

  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'rulespathtest', password: 'rules-path-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
});

test.after(() => {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('代理规则只在 /rules/proxy/ 无后缀发布，旧 /rules/<slug>.list 返回 404', async () => {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '路径测试规则',
      slug: 'path-check-rule',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      content: 'DOMAIN-SUFFIX,path.example,PROXY\n',
      enabled: true,
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const resourceId = resource.json.data.resource.id;

  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '路径测试聚合',
      slug: 'path-check-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
      enabled: true,
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const aggNew = await fetch(`${base}/rules/proxy/path-check-agg`);
  assert.equal(aggNew.status, 200);
  assert.match(await aggNew.text(), /DOMAIN-SUFFIX,path\.example,PROXY/);

  // 资源不再直接发布：即使 slug 与聚合同形，也只查聚合表，资源路径一律 404。
  const resOld = await fetch(`${base}/rules/proxy/path-check-rule`);
  assert.equal(resOld.status, 404);
  assert.equal(await resOld.text(), 'Not Found');
  assert.equal(resOld.headers.get('cache-control'), 'no-store');

  for (const legacy of [
    '/rules/path-check-agg.list',
    '/rules/path-check-rule.list',
    '/rules/proxy/path-check-rule.list?token=any',
    '/rules/proxy/path-check-agg.list',
    '/rules/proxy/path-check-agg.list?token=any',
    '/rules/proxy/path-check-agg.json',
    '/rules/proxy/path-check-agg/extra',
  ]) {
    const response = await fetch(`${base}${legacy}`);
    assert.equal(response.status, 404, `${legacy} 不应再作为兼容别名/资源直链返回 200`);
    assert.equal(response.headers.get('cache-control'), 'no-store', legacy);
    assert.equal(response.headers.get('location'), null, legacy);
  }
});
