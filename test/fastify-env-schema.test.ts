/*
 * AC-06 启动期 env 口径：@fastify/env 只校验 8 个变量、只校验不消费。
 * - app.config 键集合恰为 PORT/HOST/COOKIE_DOMAIN/PROXY_SOCKET/DATA_DIR/TRUST_PROXY/VM_ENABLED/VM_URL；
 * - 非法 PORT（非数字/越界）buildApp 直接 reject；合法默认可监听；
 * - HOST_AGENT_ASSET_DIR/PROXY_SECRET/VM_LATENCY_OFFSET/SUB_DECK_* 不在 schema，设置后不影响启动。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { VERSION } from '../src/infra/config.js';

type TestApp = Omit<Awaited<ReturnType<typeof buildApp>>, 'listen'> & {
  config: Record<string, string | number>;
  listen: (options: { port: number; host: string }) => Promise<string>;
};

const ENV_KEYS = [
  'PORT',
  'HOST',
  'COOKIE_DOMAIN',
  'PROXY_SOCKET',
  'DATA_DIR',
  'TRUST_PROXY',
  'VM_ENABLED',
  'VM_URL',
].sort();
const TOUCHED = [
  'PORT',
  'HOST',
  'COOKIE_DOMAIN',
  'PROXY_SOCKET',
  'TRUST_PROXY',
  'VM_ENABLED',
  'VM_URL',
  'HOST_AGENT_ASSET_DIR',
  'PROXY_SECRET',
  'VM_LATENCY_OFFSET',
  'SUB_DECK_HOLIDAY_SCHEDULER',
  'SUB_DECK_MCP_SCHEDULER',
];

function withEnv(t: TestContext, values: Record<string, string>) {
  const saved = new Map(TOUCHED.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of TOUCHED) delete process.env[name];
  Object.assign(process.env, values);
}

async function closeQuietly(app: TestApp) {
  try {
    await app?.close?.();
  } catch {
    /* 启动失败/已关闭 */
  }
}

test('app.config 恰为 8 个启动校验变量且默认值正确', async (t: TestContext) => {
  const fixture = createStaticFixture('subdeck-env-schema-');
  const dir = fixture.root;
  withEnv(t, { DATA_DIR: dir });
  const app = (await buildApp({ dataDir: dir, staticRoot: fixture.root })) as TestApp;
  t.after(async () => {
    await closeQuietly(app);
    fixture.cleanup();
  });
  assert.deepEqual(Object.keys(app.config).sort(), ENV_KEYS);
  assert.equal(app.config.PORT, 8787);
  assert.equal(app.config.HOST, '0.0.0.0');
  assert.equal(app.config.COOKIE_DOMAIN, '');
  assert.equal(app.config.PROXY_SOCKET, '');
  assert.equal(app.config.TRUST_PROXY, '');
  assert.equal(app.config.VM_ENABLED, '1');
  assert.equal(app.config.VM_URL, '');
  assert.equal(app.config.DATA_DIR, dir);
});

test('合法默认 env 可监听 /health，非法 PORT 在 build 阶段失败', async (t: TestContext) => {
  const fixture = createStaticFixture('subdeck-env-listen-');
  const dir = fixture.root;
  withEnv(t, { DATA_DIR: dir });
  const app = (await buildApp({ dataDir: dir, staticRoot: fixture.root })) as TestApp;
  t.after(async () => {
    await closeQuietly(app);
    fixture.cleanup();
  });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const health = await fetch(new URL('/health', address));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok', version: VERSION });

  for (const value of ['abc', '70000', '0']) {
    process.env.PORT = value;
    await assert.rejects(
      () => buildApp({ dataDir: dir, staticRoot: fixture.root }),
      /env\/PORT/,
      `PORT=${value} 必须启动失败`,
    );
  }
});

test('非 schema 变量不被启动校验，设置后 build 仍成功且不进入 app.config', async (t: TestContext) => {
  const fixture = createStaticFixture('subdeck-env-extra-');
  const dir = fixture.root;
  const values = {
    DATA_DIR: dir,
    HOST_AGENT_ASSET_DIR: '/tmp/not-used-agent-assets',
    PROXY_SECRET: 'synthetic-proxy-secret',
    VM_LATENCY_OFFSET: 'not-a-duration',
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
    SUB_DECK_MCP_SCHEDULER: '0',
  };
  withEnv(t, values);
  const app = (await buildApp({ dataDir: dir, staticRoot: fixture.root })) as TestApp;
  t.after(async () => {
    await closeQuietly(app);
    fixture.cleanup();
  });
  assert.deepEqual(Object.keys(app.config).sort(), ENV_KEYS);
  for (const key of Object.keys(values)) {
    if (key === 'DATA_DIR') continue;
    assert.equal(Object.hasOwn(app.config, key), false, `${key} 不得进入启动 schema`);
  }
});
