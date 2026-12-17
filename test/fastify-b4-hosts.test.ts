/*
 * 3.0-B4 hosts 管理验收测试（B4-AC-01）。
 *
 * 覆盖：创建/校验/分页/meta、详情、更新与 autoUpdate、reveal/rotate、安装命令、
 * 一次性短链、安装脚本与离线包（真实回环端口 GET/HEAD）、删除级联、管理面限流、
 * 无 secret.key 的 503、metrics（VM 关闭/参数/实体优先）。
 *
 * 全部使用临时 DATA_DIR/临时库/临时产物根与回环 0 端口；断言只针对 01 §5.3 契约，
 * 实现缺陷不在此放宽（失败用例原样报告）。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import zlib from 'node:zlib';
import { AGENT_VERSION } from '../src/shared/agent-version.js';
import {
  auditRows,
  closeB4,
  createB4App,
  findForbiddenKeys,
  makeTempDir,
  tableCount,
} from './helpers/b4-app.ts';
import { seedAgentAssets, seedHost, seedHostSample } from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';

const WRITE_BASE = 'https://agents.example.test';
const ASSET_PREFIX = 'subdeck-b4-hosts-assets-';
const FORBIDDEN_KEYS = [
  'token',
  'tokenCipher',
  'tokenHash',
  'token_cipher',
  'token_hash',
  'last_sample_json',
  'lastSampleJson',
];
const HOST_VIEW_KEYS = [
  'id',
  'name',
  'group',
  'status',
  'tokenHint',
  'expiresAt',
  'tags',
  'lastSeenAt',
  'lastRotatedAt',
  'agentVersion',
  'autoUpdate',
  'alertEnabled',
  'alertCpuPct',
  'alertMemoryPct',
  'alertDiskPct',
  'alertLoadPerCore',
  'alertDurationMinutes',
  'lastUpgrade',
  'rateUp',
  'rateDown',
  'last',
  'series',
];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = { body?: unknown; headers?: Record<string, string>; contentType?: string };
type InjectedApp = Awaited<ReturnType<typeof createB4App>>['app'] & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string | Buffer;
  }) => Promise<HttpResult>;
  close: () => Promise<unknown>;
};
type B4Context = Awaited<ReturnType<typeof createB4App>>;
type AppContext = Omit<B4Context, 'request' | 'app'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  app: InjectedApp;
};
type HostView = {
  id: number;
  name: string;
  group: string;
  status: string;
  tokenHint: string;
  expiresAt: string | null;
  tags: string[];
  lastSeenAt: string;
  lastRotatedAt: string;
  agentVersion: string;
  autoUpdate: boolean;
  alertEnabled: boolean;
  alertCpuPct: number;
  alertMemoryPct: number;
  alertDiskPct: number;
  alertLoadPerCore: number;
  alertDurationMinutes: number;
  lastUpgrade: unknown;
  rateUp: unknown;
  rateDown: unknown;
  last: { cpuPct: number };
  series: { up: unknown[]; down: unknown[] };
};
type HostSummary = {
  total: number;
  online: number;
  offline: number;
  pending: number;
  avgCpu: number | null;
  avgMemory: number | null;
  netUp: number | null;
  netDown: number | null;
};
type TarEntry = { name: string; size: number; type: string; content: Buffer };

const HOST_SUMMARY_KEYS: Array<keyof HostSummary> = [
  'total',
  'online',
  'offline',
  'pending',
  'avgCpu',
  'avgMemory',
  'netUp',
  'netDown',
];

function jsonOf(response: { payload: string }) {
  return JSON.parse(response.payload);
}

// 批次 10j：默认 setup 生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(context: AppContext): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(context: AppContext, sql: string, ...params: Array<string | number>) {
  const row = context.db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：审计动作在用例内必存在；缺失即失败（与直接解引用等价的显式守卫）。
function requireAudit(context: AppContext, action: string) {
  const audit = auditRows(context.db, action).at(-1);
  assert.ok(audit, `缺少审计 ${action}`);
  return audit;
}

async function setup(
  t: TestContext,
  {
    withAssets = false,
    withSecretKey = true,
    vmConfig,
  }: { withAssets?: boolean; withSecretKey?: boolean; vmConfig?: Record<string, unknown> } = {},
): Promise<AppContext> {
  const assetRoot = withAssets ? makeTempDir(ASSET_PREFIX) : null;
  if (assetRoot) seedAgentAssets(assetRoot, AGENT_VERSION);
  const context = (await createB4App({
    withSecretKey,
    agentAssetRoots: assetRoot ? [assetRoot] : [],
    b4VmConfig: vmConfig || { enabled: false, latencyOffsetSeconds: 10 },
  })) as AppContext;
  t.after(async () => {
    await closeB4(context);
    if (assetRoot) fs.rmSync(assetRoot, { recursive: true, force: true });
  });
  return context;
}

function assertJson(response: HttpResult, status: number = 200) {
  assert.equal(response.statusCode, status);
  assert.match(String(response.headers['content-type']), /^application\/json; charset=utf-8/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(response.headers['x-request-id']);
  return jsonOf(response);
}

function assertErrorBody(response: HttpResult, status: number, code: string) {
  assert.equal(response.statusCode, status);
  const body = jsonOf(response);
  assert.ok(body.error, '错误体缺少 error');
  assert.equal(body.error.code, code);
  assert.ok(Array.isArray(body.error.fieldErrors), 'fieldErrors 必须是数组');
  assert.equal(body.error.requestId, response.headers['x-request-id']);
  assert.equal(body.data, undefined);
  assert.equal(response.headers['cache-control'], 'no-store');
  return body.error;
}

function assertNoSecret(value: unknown, label: string): void {
  assert.deepEqual(findForbiddenKeys(value, FORBIDDEN_KEYS), [], `${label} 出现禁止字段`);
  assert.doesNotMatch(JSON.stringify(value), /hk_[A-Za-z0-9]{32}/, `${label} 出现完整 token`);
}

function assertHostView(data: HostView): void {
  assert.deepEqual(Object.keys(data).sort(), [...HOST_VIEW_KEYS].sort());
  assert.ok(Number.isInteger(data.id) && data.id > 0);
  assert.ok(['online', 'offline', 'pending'].includes(data.status));
  assert.match(data.tokenHint, /^hk_••••[A-Za-z0-9]{4}$/);
  assert.ok(Array.isArray(data.tags));
  assert.equal(typeof data.autoUpdate, 'boolean');
  assert.equal(typeof data.alertEnabled, 'boolean');
  assert.equal(data.alertCpuPct, 90);
  assert.equal(data.alertMemoryPct, 90);
  assert.equal(data.alertDiskPct, 90);
  assert.equal(data.alertLoadPerCore, 2);
  assert.equal(data.alertDurationMinutes, 5);
  assert.equal(data.series.down.length, 60);
  assert.equal(data.series.up.length, 60);
  assertNoSecret(data, 'HostView');
}

function assertSummary(summary: HostSummary, expected: HostSummary): void {
  assert.deepEqual(Object.keys(summary).sort(), [...HOST_SUMMARY_KEYS].sort());
  for (const key of HOST_SUMMARY_KEYS) assert.equal(summary[key], expected[key], key);
}

function assertPagination(
  pagination: unknown,
  {
    page,
    pageSize,
    total,
    totalPages,
    hasMore,
  }: { page: number; pageSize: number; total: number; totalPages: number; hasMore: boolean },
): void {
  assert.deepEqual(pagination, { page, pageSize, total, totalPages, hasMore });
}

function assertGridSummary(summary: HostSummary): void {
  assertSummary(summary, {
    total: 60,
    online: 1,
    offline: 25,
    pending: 34,
    avgCpu: 40,
    avgMemory: 50,
    netUp: null,
    netDown: null,
  });
}

function detailOf(row: { detail?: string }) {
  return JSON.parse(row.detail || '{}');
}

async function createHost(context: AppContext, body: Record<string, unknown>) {
  const response = await context.request('POST', '/api/v1/hosts', { body });
  const parsed = assertJson(response, 201);
  return { response, data: parsed.data };
}

async function revealToken(context: AppContext, id: number) {
  const response = await context.request('POST', `/api/v1/hosts/${id}/secrets/token/reveal`);
  return assertJson(response).data.token;
}

async function createInstallLink(context: AppContext, id: number, base: string = WRITE_BASE) {
  const response = await context.request('POST', `/api/v1/hosts/${id}/actions/install-link`, {
    body: { base },
  });
  return assertJson(response).data;
}

async function portOf(context: AppContext): Promise<number> {
  const baseUrl = await context.listen();
  return Number(new URL(baseUrl).port);
}

function bulkToken(index: number): string {
  return `hk_${String(1000 + index).padStart(4, '0')}${'A'.repeat(28)}`;
}

function seedHostGrid(context: AppContext): void {
  const now = Date.now();
  for (let index = 1; index <= 60; index += 1) {
    const online = index === 56;
    const offline = index >= 31 && index <= 55;
    seedHost(context.db, requireKey(context), {
      name: `bulk-${String(index).padStart(2, '0')}`,
      token: bulkToken(index),
      lastSeenMs: online ? now - 30_000 : offline ? now - 600_000 : 0,
      lastSample: online
        ? { cpuPct: 40, memTotalBytes: 8_000_000_000, memUsedBytes: 4_000_000_000 }
        : null,
    });
  }
}

function seedFilterHosts(context: AppContext): void {
  const key = requireKey(context);
  const today = new Date();
  const localDate = (offsetDays: number) => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  };
  seedHost(context.db, key, {
    token: bulkToken(1),
    name: 'Alpha-Past',
    group: 'edge',
    tags: ['prod', 'Tokyo'],
    expiresAt: localDate(-2),
    lastSample: { cpuPct: 10 },
    lastSeenMs: Date.now(),
  });
  seedHost(context.db, key, {
    token: bulkToken(2),
    name: 'Beta-Today',
    group: 'edge',
    tags: ['prod'],
    expiresAt: localDate(0),
    lastSample: { cpuPct: 50 },
    lastSeenMs: Date.now(),
  });
  seedHost(context.db, key, {
    token: bulkToken(3),
    name: 'Gamma-Week',
    group: '',
    tags: ['staging'],
    expiresAt: localDate(7),
    lastSample: { cpuPct: 30 },
  });
  seedHost(context.db, key, {
    token: bulkToken(4),
    name: 'Delta-Later',
    group: 'core',
    tags: ['Staging'],
    expiresAt: localDate(8),
  });
  seedHost(context.db, key, {
    token: bulkToken(5),
    name: 'Epsilon-Unset',
    group: 'core',
    tags: ['prod', 'legacy'],
    expiresAt: null,
  });
}

function digest(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function readTarEntries(buffer: Buffer): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const size = Number.parseInt(header.toString('ascii', 124, 136).replace(/\0.*$/, '').trim(), 8);
    const type = header.toString('ascii', 156, 157);
    offset += 512;
    entries.push({ name, size, type, content: buffer.subarray(offset, offset + size) });
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

function assertOfflineSums(entries: TarEntry[]): void {
  const sumsEntry = entries.find((entry) => entry.name === 'SHA256SUMS');
  assert.ok(sumsEntry, '离线包缺少 SHA256SUMS');
  const lines = sumsEntry.content.toString('utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  const names = [];
  for (const line of lines) {
    const [hash, name] = line.split(/\s+/);
    const entry = entries.find((item) => item.name === name);
    assert.ok(entry, `离线包缺少条目 ${name}`);
    assert.equal(digest(entry.content), hash, name);
    names.push(name);
  }
  assert.deepEqual(names.sort(), ['install.sh', 'linux-amd64', 'linux-arm64']);
}

test('B4-AC-01 创建：201 + Location（根路径唯一）+ HostView 白名单 + 审计', async (t) => {
  const context = await setup(t);
  const rootCreate = await context.request('POST', '/api/v1/hosts', {
    body: { name: 'Alpha-Host', group: 'g1', tags: ['alpha'] },
  });
  const rootBody = assertJson(rootCreate, 201);
  assert.deepEqual(Object.keys(rootBody), ['data']);
  assert.equal(rootCreate.headers.location, `/api/v1/hosts/${rootBody.data.id}`);
  assertHostView(rootBody.data);
  assert.deepEqual(
    { name: rootBody.data.name, group: rootBody.data.group, tags: rootBody.data.tags },
    { name: 'Alpha-Host', group: 'g1', tags: ['alpha'] },
  );
  assertNoSecret(rootBody, '创建响应');

  // 旧 /deck 前缀不再挂载管理 API：404 且不落库、不写审计、不回 Location。
  const deckCreate = await context.request('POST', '/deck/api/v1/hosts', {
    body: { name: 'Deck-Host' },
  });
  assert.equal(deckCreate.statusCode, 404);
  assert.equal(deckCreate.headers.location, undefined);
  assert.equal(tableCount(context.db, 'hosts'), 1);

  const audits = auditRows(context.db, 'host.create');
  assert.equal(audits.length, 1);
  const rootAudit = audits.find(
    (row: { target_id: unknown }) => row.target_id === rootBody.data.id,
  );
  assert.ok(rootAudit, '缺少 host.create 审计');
  assert.equal(rootAudit.request_id, rootCreate.headers['x-request-id']);
  assert.deepEqual(detailOf(rootAudit), { group: 'g1', expiresAt: null, tags: ['alpha'] });
  assertNoSecret(detailOf(rootAudit), 'host.create detail');
});

test('B4-AC-01 创建校验：重名 409 与边界 422 且不落库', async (t) => {
  const context = await setup(t);
  await createHost(context, { name: 'Dup-Host' });
  const duplicate = await context.request('POST', '/api/v1/hosts', {
    body: { name: 'dup-host' },
  });
  assertErrorBody(duplicate, 409, 'conflict');

  const invalidBodies = [
    { name: 'a'.repeat(33) },
    { name: 'bad\u0001name' },
    { name: 'bad-date', expiresAt: '2026-02-30' },
    { name: 'four-tags', tags: ['a', 'b', 'c', 'd'] },
    { name: 'empty-tag', tags: [''] },
    { name: 'unknown-field', nope: 1 },
  ];
  for (const body of invalidBodies) {
    const response = await context.request('POST', '/api/v1/hosts', { body });
    assertErrorBody(response, 422, 'validation_failed');
  }
  assert.equal(tableCount(context.db, 'hosts'), 1);
  assert.equal(auditRows(context.db, 'host.create').length, 1);
});

test('B4-AC-01 列表：空集合合法', async (t) => {
  const context = await setup(t);
  const body = assertJson(await context.request('GET', '/api/v1/hosts'));
  assert.deepEqual(Object.keys(body).sort(), ['data', 'meta', 'pagination']);
  assert.deepEqual(body.data, []);
  assert.deepEqual(body.pagination, {
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  assert.deepEqual(Object.keys(body.meta).sort(), [
    'agentLatestVersion',
    'groups',
    'summary',
    'tags',
  ]);
  assert.deepEqual(body.meta.tags, []);
  assert.deepEqual(body.meta.groups, []);
  assertSummary(body.meta.summary, {
    total: 0,
    online: 0,
    offline: 0,
    pending: 0,
    avgCpu: null,
    avgMemory: null,
    netUp: null,
    netDown: null,
  });
  assert.equal(body.meta.agentLatestVersion, AGENT_VERSION);
  assertNoSecret(body, '空列表');
});

test('B4-AC-01 列表：60 台分页、全量 summary 与状态', async (t) => {
  const context = await setup(t);
  seedHostGrid(context);

  const page1 = assertJson(await context.request('GET', '/api/v1/hosts'));
  assert.equal(page1.data.length, 50);
  assertPagination(page1.pagination, {
    page: 1,
    pageSize: 50,
    total: 60,
    totalPages: 2,
    hasMore: true,
  });
  const expectedOrder = [
    56, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    26, 27, 28, 29, 30, 57, 58, 59, 60, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45,
  ];
  assert.deepEqual(
    page1.data.map((item: HostView) => item.id),
    expectedOrder,
  );
  assert.equal(page1.data[0].status, 'online');
  assert.equal(page1.data[40].status, 'offline');
  assertGridSummary(page1.meta.summary);
  assert.equal(page1.meta.agentLatestVersion, AGENT_VERSION);
  page1.data.forEach((item: HostView) => assertHostView(item));
  assertNoSecret(page1, '列表第一页');

  const page2 = assertJson(await context.request('GET', '/api/v1/hosts?page=2'));
  assert.equal(page2.data.length, 10);
  assertPagination(page2.pagination, {
    page: 2,
    pageSize: 50,
    total: 60,
    totalPages: 2,
    hasMore: false,
  });
  assert.deepEqual(
    page2.data.map((item: HostView) => item.id),
    [46, 47, 48, 49, 50, 51, 52, 53, 54, 55],
  );
  assert.equal(page2.data[5].status, 'offline');
  assertGridSummary(page2.meta.summary);

  const page3 = assertJson(await context.request('GET', '/api/v1/hosts?page=3'));
  assert.deepEqual(page3.data, []);
  assertPagination(page3.pagination, {
    page: 3,
    pageSize: 50,
    total: 60,
    totalPages: 2,
    hasMore: false,
  });

  const detail = assertJson(await context.request('GET', '/api/v1/hosts/56'));
  assert.equal(detail.data.status, 'online');
  assert.equal(detail.data.last.cpuPct, 40);
  assertHostView(detail.data);
});

test('B4-AC-01/AC-14 列表：搜索含标签、标签/到期筛选与组合', async (t) => {
  const context = await setup(t);
  seedFilterHosts(context);

  const searchTag = assertJson(await context.request('GET', '/api/v1/hosts?q=tokyo'));
  assert.deepEqual(
    searchTag.data.map((h: HostView) => h.name),
    ['Alpha-Past'],
  );
  assert.equal(searchTag.pagination.total, 1);
  assert.equal(searchTag.meta.summary.total, 5, 'summary 始终为全量主机统计');

  const tagExact = assertJson(await context.request('GET', '/api/v1/hosts?tag=prod'));
  assert.deepEqual(tagExact.data.map((h: HostView) => h.name).sort(), [
    'Alpha-Past',
    'Beta-Today',
    'Epsilon-Unset',
  ]);
  assert.deepEqual(
    new Set(tagExact.meta.tags),
    new Set(['legacy', 'prod', 'staging', 'Staging', 'Tokyo']),
  );

  const expired = assertJson(await context.request('GET', '/api/v1/hosts?expiry=expired'));
  assert.deepEqual(
    expired.data.map((h: HostView) => h.name),
    ['Alpha-Past'],
  );
  const within7 = assertJson(await context.request('GET', '/api/v1/hosts?expiry=within7d'));
  assert.deepEqual(within7.data.map((h: HostView) => h.name).sort(), ['Beta-Today', 'Gamma-Week']);
  const unset = assertJson(await context.request('GET', '/api/v1/hosts?expiry=unset'));
  assert.deepEqual(
    unset.data.map((h: HostView) => h.name),
    ['Epsilon-Unset'],
  );

  const combined = assertJson(
    await context.request('GET', '/api/v1/hosts?tag=prod&expiry=within7d&group=edge'),
  );
  assert.deepEqual(
    combined.data.map((h: HostView) => h.name),
    ['Beta-Today'],
  );
  assert.equal(combined.pagination.total, 1);
});

test('B4-AC-14 列表：排序跨页、未分组与非法参数', async (t) => {
  const context = await setup(t);
  seedFilterHosts(context);

  const sorted = assertJson(
    await context.request('GET', '/api/v1/hosts?sort=cpu&pageSize=2&page=1'),
  );
  assert.deepEqual(
    sorted.data.map((h: HostView) => h.name),
    ['Beta-Today', 'Gamma-Week'],
  );
  const sorted2 = assertJson(
    await context.request('GET', '/api/v1/hosts?sort=cpu&pageSize=2&page=2'),
  );
  assert.deepEqual(
    sorted2.data.map((h: HostView) => h.name),
    ['Alpha-Past', 'Delta-Later'],
  );

  const none = assertJson(await context.request('GET', '/api/v1/hosts?group=__none__'));
  assert.deepEqual(
    none.data.map((h: HostView) => h.name),
    ['Gamma-Week'],
  );

  for (const query of ['status=bad', 'expiry=soon', 'sort=bad', 'tag=' + 'x'.repeat(17)]) {
    const res = await context.request('GET', `/api/v1/hosts?${query}`);
    assert.equal(res.statusCode, 422, query);
    assert.equal(jsonOf(res).error.code, 'validation_failed');
  }
  assert.equal((await context.request('GET', '/api/v1/hosts?foo=1')).statusCode, 422);
});

test('B4-AC-01 详情：200 HostView 与不存在 404', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'detail-host', tags: ['a'] });
  const body = assertJson(await context.request('GET', `/api/v1/hosts/${host.id}`));
  assertHostView(body.data);
  assert.equal(body.data.id, host.id);
  assert.equal(body.data.status, 'pending');
  assert.deepEqual(body.data.tags, ['a']);
  assertNoSecret(body, '详情');
  assertErrorBody(await context.request('GET', '/api/v1/hosts/999999'), 404, 'not_found');
});

test('B4-AC-01 更新：各字段生效且审计 detail 不含密钥', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'edit-me' });
  const response = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { name: 'edited', group: 'G1', expiresAt: '2030-01-01', tags: ['x', 'y'] },
  });
  const body = assertJson(response);
  assertHostView(body.data);
  assert.deepEqual(
    {
      name: body.data.name,
      group: body.data.group,
      expiresAt: body.data.expiresAt,
      tags: body.data.tags,
    },
    { name: 'edited', group: 'G1', expiresAt: '2030-01-01', tags: ['x', 'y'] },
  );
  const row = requireRow(
    context,
    'SELECT name, name_key, group_name, expires_at, tags FROM hosts WHERE id = ?',
    host.id,
  );
  assert.equal(row.name_key, 'edited');
  assert.equal(row.group_name, 'G1');
  assert.equal(row.expires_at, '2030-01-01');
  assert.deepEqual(JSON.parse(row.tags as string), ['x', 'y']);

  const audit = requireAudit(context, 'host.update');
  assert.equal(audit.request_id, response.headers['x-request-id']);
  const detail = detailOf(audit);
  assert.deepEqual([...detail.fields].sort(), ['expiresAt', 'group', 'name', 'tags']);
  assert.equal(detail.expiresAt, '2030-01-01');
  assertNoSecret(detail, 'host.update detail');
  assertErrorBody(
    await context.request('PUT', '/api/v1/hosts/999999', { body: { group: 'x' } }),
    404,
    'not_found',
  );
});

test('B4-AC-01 autoUpdate：实际变化才写 host.auto_update，enabled 422', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'auto-host' });
  const autoRows = () => auditRows(context.db, 'host.auto_update');

  const first = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { autoUpdate: true },
  });
  assert.equal(assertJson(first).data.autoUpdate, true);
  assert.equal(autoRows().length, 1);
  assert.deepEqual(detailOf(autoRows()[0]), { enabled: true });

  const same = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { autoUpdate: true },
  });
  assert.equal(assertJson(same).data.autoUpdate, true);
  assert.equal(autoRows().length, 1);

  const off = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { autoUpdate: false },
  });
  assert.equal(assertJson(off).data.autoUpdate, false);
  assert.equal(autoRows().length, 2);
  assert.deepEqual(detailOf(autoRows()[1]), { enabled: false });

  const enabled = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { enabled: true },
  });
  const error = assertErrorBody(enabled, 422, 'validation_failed');
  assert.equal(error.fieldErrors[0].path, 'body.enabled');
  assert.equal(autoRows().length, 2);
  const row = requireRow(context, 'SELECT auto_update FROM hosts WHERE id = ?', host.id);
  assert.equal(row.auto_update, 0);
});

test('B4-AC-01 reveal：完整 token、no-store 与审计不含 token', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'reveal-host' });
  const response = await context.request('POST', `/api/v1/hosts/${host.id}/secrets/token/reveal`);
  const body = assertJson(response);
  const token = body.data.token;
  assert.deepEqual(Object.keys(body.data), ['token']);
  assert.match(token, /^hk_[A-Za-z0-9]{32}$/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(host.tokenHint, `hk_••••${token.slice(-4)}`);

  const audit = requireAudit(context, 'host.reveal_token');
  assert.equal(audit.request_id, response.headers['x-request-id']);
  assert.equal(JSON.stringify(audit).includes(token), false);
  assert.equal((await context.request('GET', '/api/v1/hosts')).payload.includes(token), false);
  assert.equal(
    (await context.request('GET', `/api/v1/hosts/${host.id}`)).payload.includes(token),
    false,
  );
});

test('B4-AC-01 rotate：lastRotatedAt 无 token，旧 token 与旧短链立即失效', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'rotate-host' });
  const oldToken = await revealToken(context, host.id);
  const link = await createInstallLink(context, host.id);
  const linkId = link.url.split('/install/')[1];

  const rotate = await context.request('POST', `/api/v1/hosts/${host.id}/actions/rotate-token`);
  const rotateBody = assertJson(rotate);
  assert.deepEqual(Object.keys(rotateBody.data), ['lastRotatedAt']);
  assert.ok(!Number.isNaN(Date.parse(rotateBody.data.lastRotatedAt)));
  assert.equal(JSON.stringify(rotateBody).includes(oldToken), false);
  assert.equal(JSON.stringify(rotateBody).includes('hk_'), false);
  const newToken = await revealToken(context, host.id);
  assert.notEqual(newToken, oldToken);

  const report = await context.app.inject({
    method: 'POST',
    url: '/api/v1/host/report',
    headers: { authorization: `Bearer ${oldToken}`, 'content-type': 'application/json' },
    payload: JSON.stringify({ ts: Math.floor(Date.now() / 1000) }),
  });
  assert.equal(report.statusCode, 401);
  assert.deepEqual(JSON.parse(report.payload), { error: { message: '主机凭据无效' } });

  const linkResponse = await context.app.inject({ method: 'GET', url: `/install/${linkId}` });
  assert.equal(linkResponse.statusCode, 404);
  assert.equal(linkResponse.payload, 'Not Found');
  const redeem = requireAudit(context, 'host.install_link.redeem');
  assert.deepEqual(detailOf(redeem), { result: 'token_mismatch' });
});

test('B4-AC-01 install-command：命令结构、版本、非法 base 与审计', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'cmd-host' });
  const response = await context.request(
    'POST',
    `/api/v1/hosts/${host.id}/actions/install-command`,
    { body: { base: WRITE_BASE } },
  );
  const body = assertJson(response);
  assert.deepEqual(Object.keys(body.data).sort(), ['root', 'sudo', 'uninstall', 'version']);
  assert.equal(body.data.version, AGENT_VERSION);
  for (const key of ['root', 'sudo', 'uninstall']) {
    assert.equal(typeof body.data[key], 'string');
    assert.ok(body.data[key].includes(AGENT_VERSION), `${key} 缺少版本`);
    assert.ok(body.data[key].includes(WRITE_BASE), `${key} 缺少基地址`);
    assert.ok(body.data[key].includes(`/api/v1/host/agent/${AGENT_VERSION}/install.sh`), key);
  }
  assert.notEqual(body.data.root, body.data.sudo);

  const audit = requireAudit(context, 'host.install_command');
  assert.equal(audit.request_id, response.headers['x-request-id']);
  assert.deepEqual(detailOf(audit), { version: AGENT_VERSION });
  assert.equal(JSON.stringify(audit).includes(WRITE_BASE), false);

  const before = auditRows(context.db, 'host.install_command').length;
  const badBases = [
    'https://user:pw@agents.example.test',
    'https://agents.example.test?x=1',
    'https://agents.example.test/a/../b',
    'https://agents.example.test/\u0001',
  ];
  for (const base of badBases) {
    const bad = await context.request('POST', `/api/v1/hosts/${host.id}/actions/install-command`, {
      body: { base },
    });
    assertErrorBody(bad, 422, 'validation_failed');
  }
  assert.equal(auditRows(context.db, 'host.install_command').length, before);
});

test('B4-AC-01 install-link：短链、30 分钟 TTL 与重新生成失效', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'link-host' });
  const token = await revealToken(context, host.id);
  const first = await createInstallLink(context, host.id);
  assert.match(first.url, /^https:\/\/agents\.example\.test\/install\/[A-Za-z0-9]{32}$/);
  assert.equal(first.url.includes(token), false);
  assert.equal(first.version, AGENT_VERSION);
  for (const key of ['compat', 'root', 'sudo']) {
    assert.ok(first[key].includes(first.url), `${key} 缺少短链`);
  }
  const ttlMs = Date.parse(first.expiresAt) - Date.now();
  assert.ok(ttlMs >= 29 * 60_000 && ttlMs <= 31 * 60_000, `TTL=${ttlMs}ms`);

  const second = await createInstallLink(context, host.id);
  const oldId = first.url.split('/install/')[1];
  const oldResponse = await context.app.inject({ method: 'GET', url: `/install/${oldId}` });
  assert.equal(oldResponse.statusCode, 404);
  assert.equal(oldResponse.payload, 'Not Found');
  const newResponse = await context.app.inject({
    method: 'GET',
    url: `/install/${second.url.split('/install/')[1]}`,
  });
  assert.equal(newResponse.statusCode, 200);

  const rows = auditRows(context.db, 'host.install_link');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(detailOf(row), { version: AGENT_VERSION, ttlSeconds: 1800 });
    assert.equal(row.detail.includes('https://'), false);
    assert.equal(row.detail.includes(token), false);
  }
});

test('B4-AC-01 install-script：GET/HEAD 头、精确长度与非法 base', async (t) => {
  const context = await setup(t, { withAssets: true });
  const { data: host } = await createHost(context, { name: 'web 01' });
  const port = await portOf(context);
  const requestPath = `/api/v1/hosts/${host.id}/install-script`;
  const headers = { cookie: context.cookie, 'x-subdeck-base': WRITE_BASE };

  const get = await rawRequest(port, { method: 'GET', path: requestPath, headers });
  assert.equal(get.status, 200);
  assert.equal(get.headers['content-type'], 'text/x-shellscript; charset=utf-8');
  assert.equal(
    get.headers['content-disposition'],
    'attachment; filename="subdeck-agent-web-01.sh"',
  );
  assert.equal(Number(get.headers['content-length']), get.raw.length);
  assert.ok(get.raw.length > 0);
  assert.equal(get.headers['cache-control'], 'no-store');
  assert.equal(get.headers['x-content-type-options'], 'nosniff');
  assert.ok(get.text.startsWith('#!/bin/sh'));
  assert.ok(get.text.includes(AGENT_VERSION) && get.text.includes(WRITE_BASE));

  const head = await rawRequest(port, { method: 'HEAD', path: requestPath, headers });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  for (const key of [
    'content-type',
    'content-disposition',
    'content-length',
    'cache-control',
    'x-content-type-options',
  ]) {
    assert.equal(head.headers[key], get.headers[key], key);
  }

  const before = auditRows(context.db, 'host.install_script').length;
  const invalid = await rawRequest(port, {
    method: 'GET',
    path: requestPath,
    headers: { cookie: context.cookie, 'x-subdeck-base': 'http://agents.example.test' },
  });
  assert.equal(invalid.status, 422);
  const missing = await rawRequest(port, {
    method: 'GET',
    path: requestPath,
    headers: { cookie: context.cookie },
  });
  assert.equal(missing.status, 422);
  const rows = auditRows(context.db, 'host.install_script');
  assert.equal(rows.length, before);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(detailOf(row), { version: AGENT_VERSION });
});

test('B4-AC-01 offline-package：GET/HEAD 头、无 Content-Length、tar 4 条目与哈希', async (t) => {
  const context = await setup(t, { withAssets: true });
  const { data: host } = await createHost(context, { name: 'pkg host' });
  const port = await portOf(context);
  const requestPath = `/api/v1/hosts/${host.id}/offline-package`;
  const headers = { cookie: context.cookie, 'x-subdeck-base': WRITE_BASE };

  const get = await rawRequest(port, { method: 'GET', path: requestPath, headers });
  assert.equal(get.status, 200);
  assert.equal(get.headers['content-type'], 'application/gzip');
  assert.equal(
    get.headers['content-disposition'],
    `attachment; filename="subdeck-agent-pkg-host-${AGENT_VERSION}.tar.gz"`,
  );
  assert.equal(get.headers['content-length'], undefined);
  assert.equal(get.headers['transfer-encoding'], 'chunked');
  assert.equal(get.headers['cache-control'], 'no-store');
  assert.equal(get.headers['x-content-type-options'], 'nosniff');
  const entries = readTarEntries(zlib.gunzipSync(get.raw));
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['install.sh', 'linux-amd64', 'linux-arm64', 'SHA256SUMS'],
  );
  for (const entry of entries) assert.equal(entry.type, '0');
  assertOfflineSums(entries);

  const head = await rawRequest(port, { method: 'HEAD', path: requestPath, headers });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-type'], get.headers['content-type']);
  assert.equal(head.headers['content-disposition'], get.headers['content-disposition']);
  assert.equal(head.headers['content-length'], undefined);
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.equal(head.headers['x-content-type-options'], 'nosniff');

  const rows = auditRows(context.db, 'host.offline_package');
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(detailOf(row), { version: AGENT_VERSION });
});

test('B4-AC-01 更新原子性：普通字段与 autoUpdate 单条 UPDATE，失败不留下部分状态（C9）', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'atomic-host' });
  context.db.exec(
    'CREATE TRIGGER b4_fail_auto BEFORE UPDATE OF auto_update ON hosts ' +
      'WHEN NEW.auto_update != OLD.auto_update ' +
      "BEGIN SELECT RAISE(ABORT, 'auto update failed'); END;",
  );
  const failed = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { name: 'atomic-renamed', autoUpdate: true },
  });
  assertErrorBody(failed, 500, 'internal_error');
  const row = requireRow(context, 'SELECT name, auto_update FROM hosts WHERE id = ?', host.id);
  assert.equal(row.name, 'atomic-host');
  assert.equal(row.auto_update, 0);
  assert.equal(auditRows(context.db, 'host.update').length, 0);
  assert.equal(auditRows(context.db, 'host.auto_update').length, 0);

  context.db.exec('DROP TRIGGER b4_fail_auto');
  const ok = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { name: 'atomic-renamed', autoUpdate: true },
  });
  assert.equal(assertJson(ok).data.name, 'atomic-renamed');
  assert.equal(auditRows(context.db, 'host.update').length, 1);
});

test('B4-AC-01 删除：confirmName 不匹配 422、匹配 204 与级联', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'delete me' });
  seedHostSample(context.db, host.id);
  await createInstallLink(context, host.id);
  assert.equal(tableCount(context.db, 'host_samples'), 1);
  assert.equal(tableCount(context.db, 'host_install_links'), 1);

  const wrong = await context.request('DELETE', `/api/v1/hosts/${host.id}?confirmName=wrong`);
  const error = assertErrorBody(wrong, 422, 'validation_failed');
  assert.equal(error.fieldErrors[0].path, 'query.confirmName');
  assert.equal(tableCount(context.db, 'hosts'), 1);

  const ok = await context.request(
    'DELETE',
    `/api/v1/hosts/${host.id}?confirmName=${encodeURIComponent(host.name)}`,
  );
  assert.equal(ok.statusCode, 204);
  assert.equal(ok.payload, '');
  assert.equal(tableCount(context.db, 'hosts'), 0);
  assert.equal(tableCount(context.db, 'host_samples'), 0);
  assert.equal(tableCount(context.db, 'host_install_links'), 0);
  assertErrorBody(await context.request('GET', `/api/v1/hosts/${host.id}`), 404, 'not_found');

  const audit = requireAudit(context, 'host.delete');
  assert.equal(audit.target_id, host.id);
  assert.deepEqual(detailOf(audit), {});
});

test('B4-AC-01 限流：第 31 次 reveal 429 且无业务/审计副作用', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'rate-host' });
  for (let index = 0; index < 30; index += 1) {
    const response = await context.request('POST', `/api/v1/hosts/${host.id}/secrets/token/reveal`);
    assertJson(response, 200);
  }
  const auditBefore = auditRows(context.db, 'host.reveal_token').length;
  const hostsBefore = tableCount(context.db, 'hosts');
  const blocked = await context.request('POST', `/api/v1/hosts/${host.id}/secrets/token/reveal`);
  const error = assertErrorBody(blocked, 429, 'rate_limited');
  assert.equal(error.requestId, blocked.headers['x-request-id']);
  const retryAfter = Number(blocked.headers['retry-after']);
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0, 'Retry-After 必须是正整数秒');
  assert.equal(auditRows(context.db, 'host.reveal_token').length, auditBefore);
  assert.equal(tableCount(context.db, 'hosts'), hostsBefore);
});

test('B4-AC-01 无 secret.key：创建 503 unavailable 且不生成 key', async (t) => {
  const context = await setup(t, { withSecretKey: false });
  assert.equal(context.key, null);
  const response = await context.request('POST', '/api/v1/hosts', { body: { name: 'no-key' } });
  const error = assertErrorBody(response, 503, 'unavailable');
  assert.equal(error.message, '服务不可用');
  assert.equal(fs.existsSync(path.join(context.dir, 'secret.key')), false);
  assert.equal(tableCount(context.db, 'hosts'), 0);
});

test('B4-AC-01 metrics：VM 关闭 200、参数 422、未知 id 404 与 no-store', async (t) => {
  const context = await setup(t);
  const { data: host } = await createHost(context, { name: 'metrics-host' });
  const base = `/api/v1/hosts/${host.id}/metrics`;
  const ok = assertJson(await context.request('GET', base));
  assert.deepEqual(ok.data, {
    enabled: false,
    range: '1h',
    step: 60,
    latencyOffsetSeconds: 10,
    series: [],
  });
  assert.equal(ok.data.series.length, 0);
  const day = assertJson(await context.request('GET', `${base}?range=24h&step=300`));
  assert.deepEqual(day.data, {
    enabled: false,
    range: '24h',
    step: 300,
    latencyOffsetSeconds: 10,
    series: [],
  });
  for (const query of ['range=2h', 'step=29', 'step=abc']) {
    assertErrorBody(await context.request('GET', `${base}?${query}`), 422, 'validation_failed');
  }
  assertErrorBody(await context.request('GET', '/api/v1/hosts/999999/metrics'), 404, 'not_found');
});

test('B4-AC-01 metrics 未知 id 优先于非法 range（404 优先）', async (t) => {
  const context = await setup(t);
  const response = await context.request('GET', '/api/v1/hosts/999999/metrics?range=bogus');
  assert.equal(
    response.statusCode,
    404,
    `未知 id + 非法 range 期望 404（实体优先），实际 ${response.statusCode}`,
  );
  assert.equal(jsonOf(response).error.code, 'not_found');
});
