import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import { decryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-profile-api-test-'));
process.env.DATA_DIR = dataDir;

type StubEngine = Awaited<ReturnType<typeof startSubstoreStub>>;

type ApiOptions = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
};

type ApiResult = Awaited<ReturnType<typeof api>>;

type ResourceRef = {
  id: number;
};

type AggregateRef = {
  id: number;
  name?: string;
  accessToken: string;
};

type VersionRef = {
  id: number;
};

type ValidationCase = {
  name: string;
  config: ReturnType<typeof profileConfig>;
  field: string;
};

let db: Database | null = null;
let stub: StubEngine | null = null;

async function setSubscriptionEnabled(name: string, enabled: boolean) {
  const result = await api(`/api/v1/subscriptions/${subscriptionIdForName(name)}/enabled`, {
    method: 'PUT',
    body: { enabled },
  });
  assert.equal(result.response.status, 200, result.text);
}

const SUBSCRIPTION = '主订阅';
const SUBSCRIPTION_TOKEN = 'sub-secret-token';
const PROFILE_SLUG = 'home-profile';
const PROFILE_PUBLIC_PATH = `/profile/${PROFILE_SLUG}`;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';

// 批次 10j：模块级夹具在 before 装配；访问器给出非空视图（未启动即失败）。
function getDb(): Database {
  assert.ok(db, 'db 未打开');
  return db;
}

/**
 * 访问日志走进程内有界队列（满 200 行或最多约 1 秒批量落库），真实进程测试触达不了
 * 进程内 flush：等待 access_logs 行数稳定超过一个批间隔后再断言，
 * 避免「不泄漏」类否定断言在行落库前假通过。
 */
async function waitForAccessLogsSettled(budgetMs = 5000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  let last = -1;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const count = Number(getDb().prepare('SELECT COUNT(*) AS n FROM access_logs').get()?.n ?? 0);
    if (count !== last) {
      last = count;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= 1200) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function getChild(): ChildProcess {
  assert.ok(child, 'child 未启动');
  return child;
}

// 边界：测试响应必需 ETag；缺失即失败，等价于原先解引用 undefined。
function ifMatchOf(result: ApiResult): Record<string, string> {
  const etag = result.response.headers.get('etag');
  assert.ok(etag, '缺少 ETag');
  return { 'if-match': etag };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs: number = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getChild().exitCode !== null) {
      throw new Error(`临时服务提前退出（${getChild().exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 等就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(
  pathname: string,
  { method = 'GET', body, auth = true, headers = {} }: ApiOptions = {},
) {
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

async function publicGet(
  pathname: string,
  headers: Record<string, string> = {},
  method: string = 'GET',
) {
  const response = await fetch(`${base}${pathname}`, { method, headers });
  const text = method === 'HEAD' ? '' : await response.text();
  return { response, text };
}

async function createResource(body: unknown) {
  const result = await api('/api/v1/resources', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.data.resource;
}

function profileConfig(ruleIds: number[], patch: Record<string, unknown> = {}) {
  return {
    subscriptions: [SUBSCRIPTION],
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
  generateSecretKey(path.join(dataDir, 'secret.key'));
  stub = await startSubstoreStub();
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
      SUBSTORE_API_URL: stub.origin,
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
      TRUST_PROXY: '127.0.0.1',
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
    auth: false,
    body: { username: 'profiletest', password: 'profile-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  db = new Database(path.join(dataDir, 'subdeck.db'));
  const subscription = await api('/api/v1/subscriptions', {
    method: 'POST',
    body: {
      name: SUBSCRIPTION,
      source: 'remote',
      url: 'https://upstream.example/profile-sub',
      accessToken: SUBSCRIPTION_TOKEN,
    },
  });
  assert.equal(subscription.response.status, 201, subscription.text);
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  if (stub) await stub.close();
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      getChild().once('exit', () => {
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
  const created = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '家庭整包',
      slug: PROFILE_SLUG,
      kind: 'profile',
      config: profileConfig([r2.id, r1.id]),
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const aggregate = created.json.data.aggregate;
  const legacyRow = getDb()
    .prepare('SELECT access_token FROM aggregates WHERE id = ?')
    .get(aggregate.id) as { access_token: string | null } | undefined;
  assert.ok(legacyRow, '缺少聚合行');
  assert.equal(legacyRow.access_token, null, '自动生成密钥不写旧列明文');
  const keyRow = getDb()
    .prepare(
      `SELECT key_cipher FROM aggregate_access_keys
        WHERE aggregate_id = ? AND enabled = 1
        ORDER BY is_legacy DESC, created_at ASC, id ASC LIMIT 1`,
    )
    .get(aggregate.id) as { key_cipher?: string } | undefined;
  assert.ok(keyRow?.key_cipher, '缺少密钥表默认密钥');
  aggregate.accessToken = decryptCiphertext(
    fs.readFileSync(path.join(dataDir, 'secret.key')),
    keyRow.key_cipher,
  );
  assert.equal(aggregate.kind, 'profile');
  assert.equal(aggregate.publicPath, `/profile/${PROFILE_SLUG}`);
  assert.ok(aggregate.accessToken.length >= 6);
  assert.equal(aggregate.stats.subscriptions, 1);
  assert.equal(aggregate.stats.rules, 2);
  assert.equal(aggregate.stats.groups, 4);
  assert.equal(aggregate.config.final, 'PROXY');
  assert.match(created.json.data.warnings.join('\n'), /自动生成/);
  return { r1, r2, aggregate };
}

async function assertProfilePreviewAndDownload(aggregate: AggregateRef) {
  const versionList = await api(`/api/v1/aggregates/${aggregate.id}/versions`);
  assert.equal(versionList.response.status, 200, versionList.text);
  assert.equal(versionList.json.pagination.total, 1);

  const preview = await api(`/api/v1/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.data.tokensMasked, true);
  assert.match(preview.json.data.contentType, /text\/yaml/);
  const content = preview.json.data.content;
  assert.match(content, /^proxy-providers:/m);
  assert.match(content, /^proxy-groups:/m);
  // 订阅 provider URL 统一为无后缀 /sub/<slug>，不得再出现旧 .yaml 订阅链接。
  assert.ok(!/\/sub\/[^"\s]*\.ya?ml/.test(content), 'profile provider URL 不得含订阅 .yaml');
  assert.match(content, /\/sub\/[a-z0-9-]+\?token=\*\*\*\*/, 'provider URL 使用无后缀订阅链接');
  assert.match(content, /^rule-providers:/m);
  assert.match(content, /^rules:/m);
  assert.ok(!content.includes(SUBSCRIPTION_TOKEN));
  assert.match(content, /token=\*\*\*\*/);
  const previewAgain = await api(`/api/v1/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(previewAgain.json.data.content, content);

  const prepared = await api(`/api/v1/aggregates/${aggregate.id}/actions/prepare-links`, {
    method: 'POST',
    body: {},
  });
  assert.equal(prepared.response.status, 200, prepared.text);
  const download = await api(`/api/v1/aggregates/${aggregate.id}/profile/download`);
  assert.equal(download.response.status, 200, download.text);
  const downloadContentType = download.response.headers.get('content-type');
  assert.ok(downloadContentType, '缺少 content-type');
  assert.match(downloadContentType, /text\/yaml/);
  const contentDisposition = download.response.headers.get('content-disposition');
  assert.ok(contentDisposition, '缺少 content-disposition');
  assert.match(contentDisposition, new RegExp(`${PROFILE_SLUG}\\.yaml`));
  assert.equal(download.response.headers.get('cache-control'), 'no-store');
  assert.ok(download.text.includes(SUBSCRIPTION_TOKEN));
}

async function assertProfilePublicAccess(aggregate: AggregateRef) {
  const publicPath = PROFILE_PUBLIC_PATH;
  const anonymous = await publicGet(publicPath);
  assert.equal(anonymous.response.status, 404);
  const wrong = await publicGet(`${publicPath}?token=wrong-token`);
  assert.equal(wrong.response.status, 404);

  const authed = await publicGet(
    `${publicPath}?token=${encodeURIComponent(aggregate.accessToken)}`,
  );
  assert.equal(authed.response.status, 200, authed.text);
  const authedContentType = authed.response.headers.get('content-type');
  assert.ok(authedContentType, '缺少 content-type');
  assert.match(authedContentType, /^text\/yaml/);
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

async function assertProfileEnabledToggle(aggregate: AggregateRef) {
  // 停用后公开链接 404，恢复后可用。
  const publicPath = PROFILE_PUBLIC_PATH;
  const current = await api(`/api/v1/aggregates/${aggregate.id}`);
  const disabled = await api(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    headers: ifMatchOf(current),
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  const disabledPublic = await publicGet(
    `${publicPath}?token=${encodeURIComponent(aggregate.accessToken)}`,
  );
  assert.equal(disabledPublic.response.status, 404);
  const disabledNow = await api(`/api/v1/aggregates/${aggregate.id}`);
  await api(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    headers: ifMatchOf(disabledNow),
    body: { enabled: true },
  });
}

async function assertProfileMemberDisabledPreview(
  r1: ResourceRef,
  r2: ResourceRef,
  aggregate: AggregateRef,
) {
  // 成员停用：预览仍可用但出现警告；全部停用 409。
  getDb().prepare('UPDATE resources SET enabled = 0 WHERE id IN (?, ?)').run(r1.id, r2.id);
  const partial = await api(`/api/v1/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(partial.response.status, 200, partial.text);
  assert.ok(partial.json.data.warnings.some((message: string) => message.includes('停用')));
  assert.equal(partial.json.data.stats.enabledRules, 0);
  await setSubscriptionEnabled(SUBSCRIPTION, false);
  const allDisabled = await api(`/api/v1/aggregates/${aggregate.id}/profile/preview`);
  assert.equal(allDisabled.response.status, 409, allDisabled.text);
  assert.equal(allDisabled.json.error.code, 'profile_no_members');
  assert.match(allDisabled.json.error.message, /没有可用成员/);
  await setSubscriptionEnabled(SUBSCRIPTION, true);
  getDb().prepare('UPDATE resources SET enabled = 1 WHERE id IN (?, ?)').run(r1.id, r2.id);
}

async function updateProfileVersions(r1: ResourceRef, r2: ResourceRef, aggregate: AggregateRef) {
  // 版本、diff、恢复。
  const getCurrent = await api(`/api/v1/aggregates/${aggregate.id}`);

  const updateOne = await api(`/api/v1/aggregates/${aggregate.id}`, {
    method: 'PUT',
    headers: ifMatchOf(getCurrent),
    body: {
      name: aggregate.name,
      config: profileConfig([r2.id, r1.id], {
        settings: {
          ...profileConfig([]).settings,
          'mixed-port': 7891,
        },
      }),
    },
  });
  assert.equal(updateOne.response.status, 200, updateOne.text);
  const afterOne = await api(`/api/v1/aggregates/${aggregate.id}`);
  const updateTwo = await api(`/api/v1/aggregates/${aggregate.id}`, {
    method: 'PUT',
    headers: ifMatchOf(afterOne),
    body: {
      name: aggregate.name,
      config: profileConfig([r2.id, r1.id], {
        settings: { ...profileConfig([]).settings, 'mixed-port': 7892 },
      }),
    },
  });
  assert.equal(updateTwo.response.status, 200, updateTwo.text);
  const versionsAfter = await api(`/api/v1/aggregates/${aggregate.id}/versions`);
  assert.equal(versionsAfter.json.pagination.total, 3);
  const newest = versionsAfter.json.data[0];
  const oldest = versionsAfter.json.data[2];
  return { oldest, newest };
}

async function assertProfileVersionDiffAndRestore(
  aggregate: AggregateRef,
  oldest: VersionRef,
  newest: VersionRef,
) {
  const diff = await api(
    `/api/v1/aggregates/${aggregate.id}/versions/diff?from=${oldest.id}&to=${newest.id}`,
  );
  assert.equal(diff.response.status, 200, diff.text);
  assert.equal(diff.json.data.identical, false);
  assert.match(diff.json.data.toText, /7892/);
  assert.ok(!diff.json.data.toText.includes(aggregate.accessToken));
  assert.ok(!diff.json.data.toText.includes(SUBSCRIPTION_TOKEN));

  const updateTwoDetail = await api(`/api/v1/aggregates/${aggregate.id}`);
  const restored = await api(
    `/api/v1/aggregates/${aggregate.id}/versions/${oldest.id}/actions/restore`,
    {
      method: 'POST',
      headers: ifMatchOf(updateTwoDetail),
    },
  );
  assert.equal(restored.response.status, 200, restored.text);
  assert.equal(restored.json.data.aggregate.slug, PROFILE_SLUG);
  assert.equal(restored.json.data.aggregate.id, aggregate.id);
  assert.equal(restored.json.data.aggregate.config.settings['mixed-port'], 7890);
  assert.equal(restored.json.data.version.source, 'restore');
  assert.equal(restored.json.data.version.versionNo, 4);
  assert.equal(restored.json.data.restoredFromVersionNo, 1);
}

async function assertProfileVersionAfterMemberDelete(
  r1: ResourceRef,
  aggregate: AggregateRef,
  oldest: VersionRef,
  newest: VersionRef,
) {
  // 删除成员后旧版本仍可查看与恢复。
  const resourceDetail = await api(`/api/v1/resources/${r1.id}`);
  const deleted = await api(`/api/v1/resources/${r1.id}`, {
    method: 'DELETE',
    headers: ifMatchOf(resourceDetail),
  });
  assert.equal(deleted.response.status, 204, deleted.text);
  const afterDelete = await api(`/api/v1/aggregates/${aggregate.id}/versions`);
  assert.equal(afterDelete.response.status, 200, afterDelete.text);
  assert.equal(afterDelete.json.pagination.total, 4);
  const diffAfterDelete = await api(
    `/api/v1/aggregates/${aggregate.id}/versions/diff?from=${oldest.id}&to=${newest.id}`,
  );
  assert.equal(diffAfterDelete.response.status, 200, diffAfterDelete.text);
  const currentForRestore = await api(`/api/v1/aggregates/${aggregate.id}`);
  const restoreAfterDelete = await api(
    `/api/v1/aggregates/${aggregate.id}/versions/${oldest.id}/actions/restore`,
    {
      method: 'POST',
      headers: ifMatchOf(currentForRestore),
      body: {},
    },
  );
  assert.equal(restoreAfterDelete.response.status, 200, restoreAfterDelete.text);
  assert.equal(restoreAfterDelete.json.data.restoredFromVersionNo, 1);
}

async function assertProfileLogsNoTokenLeak(aggregate: AggregateRef) {
  // 审计/访问日志/版本配置不出现订阅 token 或聚合访问密钥。
  await waitForAccessLogsSettled();
  const auditRows = getDb().prepare('SELECT detail FROM audit_logs').all();
  const accessRows = getDb().prepare('SELECT path FROM access_logs').all();
  const versionRows = getDb().prepare('SELECT config_json, summary FROM aggregate_versions').all();
  // 非空守卫：公开 profile 访问（accessLog 路由）必产生访问日志行，否则下面的否定断言空转。
  assert.ok(accessRows.length > 0, '公开访问应已落库访问日志行');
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
  const { oldest, newest } = await updateProfileVersions(r1, r2, aggregate);
  await assertProfileVersionDiffAndRestore(aggregate, oldest, newest);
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
  const created = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '校验整包',
      slug: 'validate-profile',
      kind: 'profile',
      config: profileConfig([r1.id]),
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const id = created.json.data.aggregate.id;
  const before = await api(`/api/v1/aggregates/${id}`);
  const revision = before.json.data.revision;
  return { r1, id, before, revision };
}

function buildProfileValidationCases(r1: ResourceRef) {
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

async function assertProfileValidationRejects(
  id: number,
  revision: number,
  before: ApiResult,
  cases: ValidationCase[],
) {
  for (const item of cases) {
    const result = await api(`/api/v1/aggregates/${id}`, {
      method: 'PUT',
      headers: ifMatchOf(before),
      body: { name: before.json.data.name, config: item.config },
    });
    assert.equal(result.response.status, 422, `${item.name}: ${result.text}`);
    assert.ok(
      Array.isArray(result.json.error.fieldErrors) &&
        result.json.error.fieldErrors.some((field: { path: string }) =>
          String(field.path).endsWith(item.field),
        ),
      `${item.name}: ${result.text}`,
    );
    const after = await api(`/api/v1/aggregates/${id}`);
    assert.equal(after.json.data.revision, revision, `${item.name} 不应写库`);
    assert.deepEqual(after.json.data.config, before.json.data.config);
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
  for (const pathname of [
    '/rules/proxy/legacy-rule-stable',
    '/rules/proxy/legacy-rule-stable.list',
  ]) {
    const denied = await publicGet(pathname);
    assert.equal(denied.response.status, 404, pathname);
    assert.equal(denied.text, 'Not Found', pathname);
    assert.equal(denied.response.headers.get('cache-control'), 'no-store', pathname);
    assert.equal(denied.response.headers.get('location'), null, pathname);
  }

  // 发布出口只在聚合：同内容规则聚合路径 200 且带公开响应头。
  const aggregate = await api('/api/v1/aggregates', {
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
  const response = await publicGet('/rules/proxy/legacy-rule-agg');
  assert.equal(response.response.status, 200);
  assert.match(response.text, /DOMAIN,legacy\.example,REJECT/);
  assert.equal(response.response.headers.get('access-control-allow-origin'), '*');
  // 旧 .list 后缀即使聚合存在也 404。
  const legacy = await publicGet('/rules/proxy/legacy-rule-agg.list');
  assert.equal(legacy.response.status, 404);
  assert.equal(legacy.text, 'Not Found');
  assert.equal(legacy.response.headers.get('cache-control'), 'no-store');
});
