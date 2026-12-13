import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

type ApiOptions = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
};
type TvboxInsertOptions = {
  name?: string;
  slug?: string;
  templates?: { epgTemplate?: string; logoTemplate?: string };
};
type TvboxResource = { id: number; slug: string; name: string };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tvbox-checks-api-test-'));
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let db: Database | null = null;
let resourceCounter = 0;

function sha1(value: string) {
  return createHash('sha1').update(String(value)).digest('hex');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const proc = child;
  if (proc === null) throw new Error('临时服务未启动');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`临时服务提前退出（${proc.exitCode}）：\n${serverLog}`);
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
  { method = 'GET', body, auth = true, headers: extraHeaders = {} }: ApiOptions = {},
) {
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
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

async function publicGet(pathname: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${base}${pathname}`, { headers });
  const text = await response.text();
  return { response, text };
}

function requireDb(): Database {
  assert.ok(db, '测试数据库必须已打开');
  return db;
}

function insertTvbox(
  content: string,
  { name = 'API TVBox', slug = '', templates = {} }: TvboxInsertOptions = {},
) {
  resourceCounter += 1;
  const now = new Date().toISOString();
  const finalSlug = slug || `api-tvbox-${resourceCounter}`;
  const info = requireDb()
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         enabled, revision, tvbox_epg_template, tvbox_logo_template,
         created_at, updated_at)
       VALUES (?, ?, 'tvbox_json', 'classical', 'json', 86400, '', ?,
         1, 1, ?, ?, ?, ?)`,
    )
    .run(
      finalSlug,
      name,
      content,
      templates.epgTemplate || '',
      templates.logoTemplate || '',
      now,
      now,
    );
  return { id: Number(info.lastInsertRowid), slug: finalSlug, name };
}

async function waitForRun(runId: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await api(`/api/v1/check-runs/${encodeURIComponent(runId)}`);
    assert.equal(result.response.status, 200, result.text);
    const view = result.json.data;
    if (view.status !== 'queued' && view.status !== 'running') return view;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`批次 ${runId} 未完成`);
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
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout?.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr?.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();

  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'tvboxchecktest', password: 'tvbox-check-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);

  const database = new Database(path.join(dataDir, 'subdeck.db'));
  database.exec('PRAGMA journal_mode = WAL;');
  // 临时服务进程也在写同一个库（审计/访问日志），全量并行时避免瞬时 SQLITE_BUSY。
  database.exec('PRAGMA busy_timeout = 5000;');
  db = database;
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  const proc = child;
  if (proc && proc.exitCode === null) {
    proc.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (proc.exitCode === null) proc.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createTvboxPublicOutputResource() {
  const content = `{\n  "sites": [\n    {"key": "site", "name": "站点", "api": "https://api.example/config"}\n  ],\n  "lives": [\n    {"name": "CCTV1", "url": "https://live.example/1.m3u8", "epg": "", "logo": ""},\n    {"name": "CCTV2", "url": "https://live.example/2.m3u8", "epg": "https://old.example/epg.xml"}\n  ]\n}`;
  const resource = insertTvbox(content, { name: '公开输出测试' });
  const aggregate = await createTvboxAggregate('api-tvbox-pub', [resource.id]);
  // 资源直链已停用；公开出口是 TVBox 聚合的兼容单仓输出。
  assert.equal((await publicGet(`/tvbox/${resource.slug}.json`)).response.status, 404);

  const first = await publicGet(`/tvbox/${aggregate.slug}?format=single`);
  assert.equal(first.response.status, 200, first.text);
  const firstConfig = JSON.parse(first.text);
  assert.deepEqual(firstConfig, JSON.parse(content));
  const etag1 = first.response.headers.get('etag');
  assert.ok(etag1);
  assert.equal(etag1, `"${sha1(first.text)}"`);

  const repeat = await publicGet(`/tvbox/${aggregate.slug}?format=single`);
  assert.equal(repeat.text, first.text, '无模板时同一聚合输出逐字节一致');
  // 旧 .json 后缀即使聚合存在也 404；资源直链上方已断言 404。
  assert.equal(
    (await publicGet(`/tvbox/${aggregate.slug}.json?format=single`)).response.status,
    404,
  );
  return { resource, aggregate, etag1 };
}

async function createTvboxAggregate(slug: string, resourceIds: number[]) {
  const result = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `TVBox 公开聚合 ${slug}`,
      slug,
      kind: 'tvbox',
      config: { customResourceIds: resourceIds },
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.data.aggregate;
}

async function assertTvboxTemplateValidationAndSave(resource: TvboxResource) {
  const invalidCases = [
    { epgTemplate: 'ftp://epg.example/{name}.xml', field: 'epgTemplate' },
    { epgTemplate: 'https://epg.example/fixed.xml', field: 'epgTemplate' },
    { logoTemplate: `https://logo.example/{name}/${'a'.repeat(500)}`, field: 'logoTemplate' },
    { logoTemplate: 'http://127.0.0.1/{name}.png', field: 'logoTemplate' },
  ];
  const current = await api(`/api/v1/resources/${resource.id}`);
  const currentEtag = current.response.headers.get('etag');
  assert.ok(currentEtag, '详情响应必须带 ETag');
  for (const item of invalidCases) {
    const { field, ...payload } = item;
    const result = await api(`/api/v1/resources/${resource.id}/tvbox-templates`, {
      method: 'PUT',
      headers: { 'if-match': currentEtag },
      body: payload,
    });
    assert.equal(result.response.status, 422, result.text);
    assert.ok(
      result.json.error.fieldErrors.some(
        (entry: { path: string }) => entry.path === `body.${field}`,
      ),
      result.text,
    );
  }

  const saved = await api(`/api/v1/resources/${resource.id}/tvbox-templates`, {
    method: 'PUT',
    headers: { 'if-match': currentEtag },
    body: {
      epgTemplate: 'https://epg.example/{name}.xml?token=secret',
      logoTemplate: 'https://logo.example/{name}.png',
    },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(
    saved.json.data.resource.tvbox.epgTemplate,
    'https://epg.example/{name}.xml?token=secret',
  );
  assert.equal(saved.json.data.resource.tvbox.logoTemplate, 'https://logo.example/{name}.png');
}

async function assertTvboxTemplateApplied(
  resource: TvboxResource,
  aggregate: { slug: string },
  etag1: string | null,
) {
  const second = await publicGet(`/tvbox/${aggregate.slug}?format=single`);
  assert.equal(second.response.status, 200);
  const parsed = JSON.parse(second.text);
  assert.equal(parsed.sites[0].api, 'https://api.example/config');
  assert.equal(parsed.lives[0].epg, 'https://epg.example/CCTV1.xml?token=secret');
  assert.equal(parsed.lives[0].logo, 'https://logo.example/CCTV1.png');
  assert.equal(parsed.lives[1].epg, 'https://old.example/epg.xml');
  assert.equal(parsed.lives[1].logo, 'https://logo.example/CCTV2.png');
  const etag2 = second.response.headers.get('etag');
  assert.ok(etag2);
  assert.notEqual(etag2, etag1);

  const notModified = await publicGet(`/tvbox/${aggregate.slug}?format=single`, {
    'if-none-match': etag2,
  });
  assert.equal(notModified.response.status, 304);

  const nonTvbox = requireDb()
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         enabled, revision, created_at, updated_at)
       VALUES ('api-raw', '普通资源', 'raw', 'classical', 'text', 86400, '', 'raw', 1, 1, ?, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString());
  const rawId = Number(nonTvbox.lastInsertRowid);
  const rawDetail = await api(`/api/v1/resources/${rawId}`);
  const rawEtag = rawDetail.response.headers.get('etag');
  assert.ok(rawEtag, '详情响应必须带 ETag');
  const wrong = await api(`/api/v1/resources/${rawId}/tvbox-templates`, {
    method: 'PUT',
    headers: { 'if-match': rawEtag },
    body: { epgTemplate: 'https://epg.example/{name}.xml' },
  });
  // 非 TVBox 资源是类型不匹配（400 validation_failed），不是字段校验 422。
  assert.equal(wrong.response.status, 400);
}

test('未设置模板时公开 JSON 逐字节一致，模板保存后 ETag 变化', async () => {
  const { resource, aggregate, etag1 } = await createTvboxPublicOutputResource();
  await assertTvboxTemplateValidationAndSave(resource);
  await assertTvboxTemplateApplied(resource, aggregate, etag1);
});

test('多仓索引设置模板后公开内容不变', async () => {
  const content = `{\n  "urls": [\n    {"name": "A", "url": "https://a.example/tvbox.json"}\n  ]\n}`;
  const resource = insertTvbox(content, { name: '多仓公开' });
  const aggregate = await createTvboxAggregate('api-tvbox-multi', [resource.id]);
  const before = await publicGet(`/tvbox/${aggregate.slug}`);
  assert.equal(before.response.status, 200, before.text);
  assert.deepEqual(JSON.parse(before.text), JSON.parse(content));
  await api(`/api/v1/resources/${resource.id}/tvbox-templates`, {
    method: 'PUT',
    body: { epgTemplate: 'https://epg.example/{name}.xml' },
  });
  const result = await publicGet(`/tvbox/${aggregate.slug}`);
  assert.equal(result.response.status, 200);
  assert.equal(result.text, before.text, '多仓索引只透传外部 urls，不受资源模板影响');
  assert.equal((await publicGet(`/tvbox/${resource.slug}.json`)).response.status, 404);
  assert.equal((await publicGet(`/tvbox/${aggregate.slug}.json`)).response.status, 404);
});

test('体检 API：summary、启动、取消与详情', async () => {
  const content = JSON.stringify({
    sites: [{ name: '内网站点', api: 'http://127.0.0.1/site.json' }],
    lives: [{ name: '内网直播', url: 'http://127.0.0.1/live.m3u' }],
  });
  const resource = insertTvbox(content, { name: '体检 API 资源' });

  const summary = await api('/api/v1/tvbox-checks/summary');
  assert.equal(summary.response.status, 200, summary.text);
  assert.equal(summary.json.data.autoEnabled, false);
  assert.ok(summary.json.data.resources >= 1);
  assert.ok(summary.json.data.targets >= 2);
  assert.equal(summary.json.data.limits.maxResources, 50);

  const unauth = await api('/api/v1/tvbox-checks/summary', { auth: false });
  assert.equal(unauth.response.status, 401);

  const empty = await api('/api/v1/check-runs', {
    method: 'POST',
    body: { type: 'tvbox', scope: { mode: 'selected', resourceIds: [] } },
  });
  assert.equal(empty.response.status, 422);

  const started = await api('/api/v1/check-runs', {
    method: 'POST',
    body: {
      type: 'tvbox',
      scope: { mode: 'selected', resourceIds: [resource.id], sampleChannels: false },
    },
  });
  assert.equal(started.response.status, 202, started.text);
  assert.equal(started.json.data.progress.total, 2);
  const run = await waitForRun(started.json.data.id);
  assert.equal(run.status, 'finished');
  assert.equal(run.summary.unknown, 2);

  const detail = await api(`/api/v1/check-runs/${encodeURIComponent(run.id)}`);
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.json.data.summary.unknown, 2);
  assert.equal(detail.json.data.summary.sampleChannels, false);
  assert.ok(!JSON.stringify(detail.json.data).includes('127.0.0.1/site.json'));
  assert.ok(!JSON.stringify(detail.json.data).includes('127.0.0.1/live.m3u'));

  const list = await api('/api/v1/check-runs?type=tvbox&pageSize=5');
  assert.equal(list.response.status, 200);
  assert.ok(list.json.data.some((item: { id: string }) => item.id === run.id));

  const cancelFinished = await api(
    `/api/v1/check-runs/${encodeURIComponent(run.id)}/actions/cancel`,
    { method: 'POST' },
  );
  assert.equal(cancelFinished.response.status, 409);
  const cancelMissing = await api('/api/v1/check-runs/not-exists/actions/cancel', {
    method: 'POST',
  });
  assert.equal(cancelMissing.response.status, 404);
});

async function seedTvboxChannelCache() {
  const content = JSON.stringify({
    lives: [{ name: '直播', url: 'https://live.example/list.m3u' }],
  });
  const resource = insertTvbox(content, {
    name: '模板预览资源',
    templates: {
      epgTemplate: 'https://epg.example/{name}.xml',
      logoTemplate: 'https://logo.example/{name}.png',
    },
  });
  const now = new Date().toISOString();
  const runId = 'api-cache-run';
  requireDb()
    .prepare(
      `INSERT INTO tvbox_check_runs
      (run_id, started_at, finished_at, total, checked, passed, suspect, unknown,
       live_lists, channels, bad_lines, duration_ms, created_at)
     VALUES (?, ?, ?, 1, 1, 1, 0, 0, 1, 25, 0, 20, ?)`,
    )
    .run(runId, now, now, now);
  requireDb()
    .prepare(
      `INSERT INTO tvbox_checks
      (run_id, resource_id, resource_name, target_hash, target_type, target_name,
       host, status, reason_code, http_status, elapsed_ms, channel_count,
       group_count, bad_line_count, parse_status, checked_at, created_at)
     VALUES (?, ?, ?, 'cache-target', 'live', '直播', 'live.example', 'pass', '',
             200, 12, 25, 2, 0, 'ok', ?, ?)`,
    )
    .run(runId, resource.id, resource.name, now, now);
  const stmt = requireDb().prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name,
       tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, 'cache-target', ?, ?, ?, '测试', ?, 'live.example', 'pass', ?, ?)`,
  );
  for (let index = 0; index < 25; index += 1) {
    stmt.run(resource.id, runId, index, `频道${index + 1}`, `c${index + 1}`, now, now);
  }
  return { resource, runId };
}

async function assertTvboxDetailUsesChannelCache(resource: TvboxResource, runId: string) {
  const detail = await api(`/api/v1/check-runs/${runId}`);
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.json.data.summary.liveLists, 1);
  assert.equal(detail.json.data.summary.channels, 25);

  const preview = await api(`/api/v1/resources/${resource.id}/tvbox-templates/preview`, {
    method: 'POST',
    body: {
      epgTemplate: 'https://epg.example/{name}.xml?key=secret',
      logoTemplate: 'https://logo.example/{name}.png',
    },
  });
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.data.source, 'cache');
  assert.equal(preview.json.data.channelCount, 25);
  assert.equal(preview.json.data.channels.length, 20);
  assert.equal(preview.json.data.truncated, true);
  assert.equal(
    preview.json.data.channels[0].epg,
    'https://epg.example/%E9%A2%91%E9%81%931.xml?****',
  );
  assert.ok(!preview.text.includes('key=secret'));

  const invalidPreview = await api(`/api/v1/resources/${resource.id}/tvbox-templates/preview`, {
    method: 'POST',
    body: { epgTemplate: 'javascript:alert(1)' },
  });
  assert.equal(invalidPreview.response.status, 422);
}

test('详情与模板预览使用频道缓存并脱敏', async () => {
  const { resource, runId } = await seedTvboxChannelCache();
  await assertTvboxDetailUsesChannelCache(resource, runId);
});
