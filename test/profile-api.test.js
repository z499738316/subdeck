import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-profile-api-test-'));
process.env.DATA_DIR = dataDir;

const { db, setSubscriptionAccessToken, setSubscriptionEnabled } = await import('../src/db.js');

const SUBSCRIPTION = '主订阅';
const SUBSCRIPTION_TOKEN = 'sub-secret-token';
const PROFILE_SLUG = 'home-profile';
const PROFILE_PUBLIC_PATH = `/profile/${PROFILE_SLUG}.yaml`;
let child = null;
let base = '';
let cookie = '';
let serverLog = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 等就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (auth && cookie) requestHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: requestHeaders,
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

async function publicGet(pathname, headers = {}, method = 'GET') {
  const response = await fetch(`${base}${pathname}`, { method, headers });
  const text = method === 'HEAD' ? '' : await response.text();
  return { response, text };
}

async function createResource(body) {
  const result = await api('/api/resources', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.resource;
}

function profileConfig(ruleIds, patch = {}) {
  return {
    subscriptions: [{ name: SUBSCRIPTION, interval: 3600 }],
    rules: ruleIds.map((id) => ({ type: 'resource', id, interval: 86400 })),
    groups: [
      {
        name: 'PROXY',
        type: 'select',
        members: [
          { type: 'group', name: 'AUTO' },
          { type: 'builtin', name: 'DIRECT' },
        ],
      },
      {
        name: 'AUTO',
        type: 'url-test',
        members: [{ type: 'subscription', name: SUBSCRIPTION }],
      },
      { name: 'DIRECT', type: 'select' },
      { name: 'REJECT', type: 'select' },
    ],
    settings: {
      'mixed-port': 7890,
      'allow-lan': false,
      mode: 'rule',
      'log-level': 'info',
      ipv6: false,
      'unified-delay': true,
      'tcp-concurrent': true,
    },
    final: 'PROXY',
    ...patch,
  };
}

test.before(async () => {
  setSubscriptionAccessToken(SUBSCRIPTION, SUBSCRIPTION_TOKEN);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
      TRUST_PROXY: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'profiletest', password: 'profile-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createProfileAggregate() {
  const r1 = await createResource({
    name: 'D1 规则一',
    slug: 'd1-rule-one',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,one.example,REJECT',
  });
  const r2 = await createResource({
    name: 'D1 规则二',
    slug: 'd1-rule-two',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'domain',
    format: 'text',
    content: 'DOMAIN-SUFFIX,two.example',
  });
  const created = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '家庭整包',
      slug: PROFILE_SLUG,
      kind: 'profile',
      config: profileConfig([r2.id, r1.id]),
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const aggregate = created.json.aggregate;
  assert.equal(aggregate.kind, 'profile');
  assert.equal(aggregate.publicPath, `/profile/${PROFILE_SLUG}.yaml`);
  assert.ok(aggregate.accessToken.length >= 6);
  assert.equal(aggregate.stats.subscriptions, 1);
  assert.equal(aggregate.stats.rules, 2);
  assert.equal(aggregate.stats.groups, 4);
  assert.equal(aggregate.config.final, 'PROXY');
  assert.match(created.json.warnings.join('\n'), /自动生成/);
  return { r1, r2, aggregate };
}

async function assertProfilePreviewAndDownload(aggregate) {
  const versionList = await api(`/api/aggregates/${aggregate.id}/profile/versions`);
  assert.equal(versionList.response.status, 200, versionList.text);
  assert.equal(versionList.json.total, 1);

  const preview = await api(`/api/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.tokensMasked, true);
  assert.match(preview.json.contentType, /text\/yaml/);
  const content = preview.json.content;
  assert.match(content, /^proxy-providers:/m);
  assert.match(content, /^proxy-groups:/m);
  // 订阅 provider URL 统一为无后缀 /sub/<slug>，不得再出现旧 .yaml 订阅链接。
  assert.ok(!/\/sub\/[^"\s]*\.ya?ml/.test(content), 'profile provider URL 不得含订阅 .yaml');
  assert.match(content, /\/sub\/[a-z0-9-]+\?token=\*\*\*\*/, 'provider URL 使用无后缀订阅链接');
  assert.match(content, /^rule-providers:/m);
  assert.match(content, /^rules:/m);
  assert.ok(!content.includes(SUBSCRIPTION_TOKEN));
  assert.match(content, /token=\*\*\*\*/);
  const previewAgain = await api(`/api/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(previewAgain.json.content, content);

  const download = await api(`/api/aggregates/${aggregate.id}/profile/download`);
  assert.equal(download.response.status, 200, download.text);
  assert.match(download.response.headers.get('content-type'), /text\/yaml/);
  assert.match(
    download.response.headers.get('content-disposition'),
    new RegExp(`${PROFILE_SLUG}\\.yaml`),
  );
  assert.equal(download.response.headers.get('cache-control'), 'no-store');
  assert.ok(download.text.includes(SUBSCRIPTION_TOKEN));
}

async function assertProfilePublicAccess(aggregate) {
  const publicPath = PROFILE_PUBLIC_PATH;
  const anonymous = await publicGet(publicPath);
  assert.equal(anonymous.response.status, 404);
  const wrong = await publicGet(`${publicPath}?token=wrong-token`);
  assert.equal(wrong.response.status, 404);

  const authed = await publicGet(
    `${publicPath}?token=${encodeURIComponent(aggregate.accessToken)}`,
  );
  assert.equal(authed.response.status, 200, authed.text);
  assert.match(authed.response.headers.get('content-type'), /^text\/yaml/);
  assert.equal(authed.response.headers.get('access-control-allow-origin'), '*');
  assert.equal(authed.response.headers.get('cache-control'), 'no-cache');
  assert.ok(authed.text.includes(SUBSCRIPTION_TOKEN));
  const etag = authed.response.headers.get('etag');
  assert.ok(etag);
  const cached = await publicGet(
    `${publicPath}?token=${encodeURIComponent(aggregate.accessToken)}`,
    {
      'if-none-match': etag,
    },
  );
  assert.equal(cached.response.status, 304);
  const head = await publicGet(
    `${publicPath}?token=${encodeURIComponent(aggregate.accessToken)}`,
    {},
    'HEAD',
  );
  assert.equal(head.response.status, 200);
  const headerAuth = await publicGet(publicPath, {
    'x-access-token': aggregate.accessToken,
  });
  assert.equal(headerAuth.response.status, 200);
  const headerAuth2 = await publicGet(publicPath, { 'x-token': aggregate.accessToken });
  assert.equal(headerAuth2.response.status, 200);
}

async function assertProfileEnabledToggle(aggregate) {
  // 停用后公开链接 404，恢复后可用。
  const publicPath = PROFILE_PUBLIC_PATH;
  const disabled = await api(`/api/aggregates/${aggregate.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  const disabledPublic = await publicGet(
    `${publicPath}?token=${encodeURIComponent(aggregate.accessToken)}`,
  );
  assert.equal(disabledPublic.response.status, 404);
  await api(`/api/aggregates/${aggregate.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: true },
  });
}

async function assertProfileMemberDisabledPreview(r1, r2, aggregate) {
  // 成员停用：预览仍可用但出现警告；全部停用 409。
  db.prepare('UPDATE resources SET enabled = 0 WHERE id IN (?, ?)').run(r1.id, r2.id);
  const partial = await api(`/api/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(partial.response.status, 200, partial.text);
  assert.ok(partial.json.warnings.some((message) => message.includes('停用')));
  assert.equal(partial.json.stats.enabledRules, 0);
  setSubscriptionEnabled(SUBSCRIPTION, false);
  const allDisabled = await api(`/api/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(allDisabled.response.status, 409, allDisabled.text);
  assert.match(allDisabled.json.error.message, /没有可用成员/);
  setSubscriptionEnabled(SUBSCRIPTION, true);
  db.prepare('UPDATE resources SET enabled = 1 WHERE id IN (?, ?)').run(r1.id, r2.id);
}

async function updateProfileVersions(r1, r2, aggregate) {
  // 版本、diff、恢复。
  const getCurrent = await api(`/api/aggregates/${aggregate.id}`);
  const currentRevision = getCurrent.json.aggregate.revision;
  const updateOne = await api(`/api/aggregates/${aggregate.id}`, {
    method: 'PUT',
    body: {
      revision: currentRevision,
      config: profileConfig([r2.id, r1.id], {
        settings: {
          ...profileConfig([]).settings,
          'mixed-port': 7891,
        },
      }),
    },
  });
  assert.equal(updateOne.response.status, 200, updateOne.text);
  const updateTwo = await api(`/api/aggregates/${aggregate.id}`, {
    method: 'PUT',
    body: {
      revision: updateOne.json.aggregate.revision,
      config: profileConfig([r2.id, r1.id], {
        settings: { ...profileConfig([]).settings, 'mixed-port': 7892 },
      }),
    },
  });
  assert.equal(updateTwo.response.status, 200, updateTwo.text);
  const versionsAfter = await api(`/api/aggregates/${aggregate.id}/profile/versions`);
  assert.equal(versionsAfter.json.total, 3);
  const newest = versionsAfter.json.items[0];
  const oldest = versionsAfter.json.items[2];
  return { oldest, newest, updateTwo };
}

async function assertProfileVersionDiffAndRestore(aggregate, oldest, newest, updateTwo) {
  const diff = await api(
    `/api/aggregates/${aggregate.id}/profile/versions/diff?from=${oldest.id}&to=${newest.id}`,
  );
  assert.equal(diff.response.status, 200, diff.text);
  assert.equal(diff.json.identical, false);
  assert.match(diff.json.toText, /7892/);
  assert.ok(!diff.json.toText.includes(aggregate.accessToken));
  assert.ok(!diff.json.toText.includes(SUBSCRIPTION_TOKEN));

  const restored = await api(
    `/api/aggregates/${aggregate.id}/profile/versions/${oldest.id}/restore`,
    {
      method: 'POST',
      body: { revision: updateTwo.json.aggregate.revision },
    },
  );
  assert.equal(restored.response.status, 200, restored.text);
  assert.equal(restored.json.aggregate.slug, PROFILE_SLUG);
  assert.equal(restored.json.aggregate.accessToken, aggregate.accessToken);
  assert.equal(restored.json.aggregate.config.settings['mixed-port'], 7890);
  assert.equal(restored.json.version.source, 'restore');
  assert.equal(restored.json.version.versionNo, 4);
  assert.equal(restored.json.restoredFromVersionNo, 1);
}

async function assertProfileVersionAfterMemberDelete(r1, aggregate, oldest, newest) {
  // 删除成员后旧版本仍可查看与恢复。
  const deleted = await api(`/api/resources/${r1.id}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  const afterDelete = await api(`/api/aggregates/${aggregate.id}/profile/versions`);
  assert.equal(afterDelete.response.status, 200, afterDelete.text);
  assert.equal(afterDelete.json.total, 4);
  const diffAfterDelete = await api(
    `/api/aggregates/${aggregate.id}/profile/versions/diff?from=${oldest.id}&to=${newest.id}`,
  );
  assert.equal(diffAfterDelete.response.status, 200, diffAfterDelete.text);
  const restoreAfterDelete = await api(
    `/api/aggregates/${aggregate.id}/profile/versions/${oldest.id}/restore`,
    { method: 'POST', body: {} },
  );
  assert.equal(restoreAfterDelete.response.status, 200, restoreAfterDelete.text);
  assert.equal(restoreAfterDelete.json.version.restoredFromVersionNo, 1);
}

async function assertProfileLogsNoTokenLeak(aggregate) {
  // 审计/访问日志/版本配置不出现订阅 token 或聚合访问密钥。
  await new Promise((resolve) => setTimeout(resolve, 300));
  const auditRows = db.prepare('SELECT detail FROM audit_logs').all();
  const accessRows = db.prepare('SELECT path FROM access_logs').all();
  const versionRows = db.prepare('SELECT config_json, summary FROM aggregate_versions').all();
  const blob = JSON.stringify({ auditRows, accessRows, versionRows });
  assert.ok(!blob.includes(SUBSCRIPTION_TOKEN));
  assert.ok(!blob.includes(aggregate.accessToken));
  assert.ok(!accessRows.some((row) => String(row.path).includes('token=')));
}

test('AC-D1-01/02/03 创建、预览、下载、公开访问与鉴权', async () => {
  const { r1, r2, aggregate } = await createProfileAggregate();
  await assertProfilePreviewAndDownload(aggregate);
  await assertProfilePublicAccess(aggregate);
  await assertProfileEnabledToggle(aggregate);
  await assertProfileMemberDisabledPreview(r1, r2, aggregate);
  const { oldest, newest, updateTwo } = await updateProfileVersions(r1, r2, aggregate);
  await assertProfileVersionDiffAndRestore(aggregate, oldest, newest, updateTwo);
  await assertProfileVersionAfterMemberDelete(r1, aggregate, oldest, newest);
  await assertProfileLogsNoTokenLeak(aggregate);
});

async function createProfileValidationAggregate() {
  const r1 = await createResource({
    name: 'D1 校验规则',
    slug: 'd1-validate-rule',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,validate.example,REJECT',
  });
  const created = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '校验整包',
      slug: 'validate-profile',
      kind: 'profile',
      config: profileConfig([r1.id]),
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const id = created.json.aggregate.id;
  const before = await api(`/api/aggregates/${id}`);
  const revision = before.json.aggregate.revision;
  return { r1, id, before, revision };
}

function buildProfileValidationCases(r1) {
  return [
    {
      name: '重复组名',
      config: profileConfig([r1.id], {
        groups: [
          { name: 'A', type: 'select', members: [] },
          { name: 'A', type: 'select', members: [] },
          { name: 'DIRECT', type: 'select' },
          { name: 'REJECT', type: 'select' },
        ],
        final: 'A',
      }),
      field: 'groups.1.name',
    },
    {
      name: '非法端口',
      config: profileConfig([r1.id], {
        settings: { ...profileConfig([]).settings, 'mixed-port': 0 },
      }),
      field: 'settings.mixed-port',
    },
    {
      name: '循环引用',
      config: profileConfig([r1.id], {
        groups: [
          { name: 'A', type: 'select', members: [{ type: 'group', name: 'B' }] },
          { name: 'B', type: 'select', members: [{ type: 'group', name: 'A' }] },
          { name: 'DIRECT', type: 'select' },
          { name: 'REJECT', type: 'select' },
        ],
        final: 'A',
      }),
      field: 'groups.0.members',
    },
    {
      name: '最终规则缺失',
      config: profileConfig([r1.id], { final: 'NOPE' }),
      field: 'final',
    },
    {
      name: '成员不存在',
      config: profileConfig([199999]),
      field: 'rules.0.id',
    },
  ];
}

async function assertProfileValidationRejects(id, revision, before, cases) {
  for (const item of cases) {
    const result = await api(`/api/aggregates/${id}`, {
      method: 'PUT',
      body: { revision, config: item.config },
    });
    assert.equal(result.response.status, 400, `${item.name}: ${result.text}`);
    assert.ok(
      Array.isArray(result.json.error.fieldErrors) &&
        result.json.error.fieldErrors.some((field) => field.field === item.field),
      `${item.name}: ${result.text}`,
    );
    const after = await api(`/api/aggregates/${id}`);
    assert.equal(after.json.aggregate.revision, revision, `${item.name} 不应写库`);
    assert.deepEqual(after.json.aggregate.config, before.json.aggregate.config);
  }
}

test('AC-D1-04 非法配置 400、字段错误且不写库', async () => {
  const { r1, id, before, revision } = await createProfileValidationAggregate();
  const cases = buildProfileValidationCases(r1);
  await assertProfileValidationRejects(id, revision, before, cases);
});

test('AC-D1-07 旧规则资源直链停止发布，聚合链接仍可用', async () => {
  const rule = await createResource({
    name: '旧规则兼容',
    slug: 'legacy-rule-stable',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,legacy.example,REJECT',
  });
  // 资源 API 不再下发公开路径；同名资源路径直接 404，不回落、不重定向、无缓存。
  assert.equal(Object.hasOwn(rule, 'publicPath'), false);
  const denied = await publicGet('/rules/proxy/legacy-rule-stable.list');
  assert.equal(denied.response.status, 404);
  assert.equal(denied.text, 'Not Found');
  assert.equal(denied.response.headers.get('cache-control'), 'no-store');
  assert.equal(denied.response.headers.get('etag'), null);
  assert.equal(denied.response.headers.get('location'), null);

  // 发布出口只在聚合：同内容规则聚合路径 200 且带公开响应头。
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '旧规则聚合',
      slug: 'legacy-rule-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [rule.id],
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  const response = await publicGet('/rules/proxy/legacy-rule-agg.list');
  assert.equal(response.response.status, 200);
  assert.match(response.text, /DOMAIN,legacy\.example,REJECT/);
  assert.equal(response.response.headers.get('access-control-allow-origin'), '*');
});
