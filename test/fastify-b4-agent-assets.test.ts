/*
 * 3.0-B4 B4-AC-03：采集器产物外部契约（P0，真实回环端口）。
 *
 * 冻结旧实现的产物查找与逐字节响应：版本/文件名白名单、根优先 + 回退根、
 * Content-Type 精确（install.sh 无 charset）、Cache-Control、Content-Length、
 * GET 流式哈希、HEAD 同头空 body、404 纯文本、静态 /agent/** 不公开、
 * 非 GET/HEAD 旧 404 JSON、大文件 HEAD 不读整文件。
 * 全部使用临时产物根；不读取仓库 public/agent、不联网、不写生产数据。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type http from 'node:http';
import { createB4App, closeB4, makeTempDir } from './helpers/b4-app.ts';
import { seedAgentAssets, seedAgentVersionDir } from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';
import { AGENT_VERSION } from '../src/shared/agent-version.js';

const OLD_VERSION = '2.10.2';
const IMMUTABLE = 'public, max-age=31536000, immutable';
const FILES = ['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64'];
const CONTENT_TYPES: Record<string, string> = {
  'install.sh': 'text/x-shellscript',
  SHA256SUMS: 'text/plain',
  'linux-amd64': 'application/octet-stream',
  'linux-arm64': 'application/octet-stream',
};
const VERSION_PARTS = AGENT_VERSION.split('.');

type RawResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  text: string;
};
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
};

function makeRoot(t: TestContext, prefix: string = 'subdeck-b4-assets-'): string {
  const root = makeTempDir(prefix);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

async function startAssetApp(
  t: TestContext,
  roots: string[],
): Promise<{ ctx: Awaited<ReturnType<typeof createB4App>>; port: number }> {
  const ctx = await createB4App({ agentAssetRoots: roots });
  const baseUrl = await ctx.listen();
  t.after(() => closeB4(ctx));
  return { ctx, port: Number(new URL(baseUrl).port) };
}

function assetPath(version: string, file: string): string {
  return `/api/v1/host/agent/${version}/${file}`;
}

function readFixture(root: string, version: string, file: string): Buffer {
  return fs.readFileSync(path.join(root, version, file));
}

function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function assertAssetHeaders(response: RawResponse, file: string, size: number): void {
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], CONTENT_TYPES[file]);
  assert.equal(response.headers['content-length'], String(size));
  assert.equal(response.headers['cache-control'], file === 'SHA256SUMS' ? 'no-store' : IMMUTABLE);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-disposition'], undefined);
}

function assertNotFound(response: RawResponse): void {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-disposition'], undefined);
  assert.equal(response.headers['content-length'], '9');
  assert.equal(response.text, 'Not Found');
}

function assertJsonNotFound(response: RawResponse): void {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.text, JSON.stringify({ error: { message: '接口不存在' } }));
}

async function fetchAsset(
  port: number,
  version: string,
  file: string,
  method: string = 'GET',
): Promise<RawResponse> {
  return rawRequest(port, { method, path: assetPath(version, file) });
}

test('GET/HEAD 四件：Content-Type/Cache-Control/Content-Length 精确，GET 哈希一致，HEAD 空 body', async (t) => {
  const root = makeRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const { port } = await startAssetApp(t, [root]);
  for (const file of FILES) {
    const fixture = readFixture(root, AGENT_VERSION, file);
    const got = await fetchAsset(port, AGENT_VERSION, file);
    assertAssetHeaders(got, file, fixture.length);
    assert.equal(got.raw.length, fixture.length);
    assert.equal(sha256(got.raw), sha256(fixture));
    const head = await fetchAsset(port, AGENT_VERSION, file, 'HEAD');
    assertAssetHeaders(head, file, fixture.length);
    assert.equal(head.raw.length, 0);
    assert.equal(head.headers['content-type'], got.headers['content-type']);
    assert.equal(head.headers['cache-control'], got.headers['cache-control']);
  }
});

test('旧版本只在回退根时仍可下载；旧 /deck 前缀 404', async (t) => {
  const primary = makeRoot(t);
  const fallback = makeRoot(t);
  seedAgentAssets(primary, AGENT_VERSION);
  seedAgentAssets(fallback, OLD_VERSION);
  const { port } = await startAssetApp(t, [primary, fallback]);
  for (const file of FILES) {
    const fixture = readFixture(fallback, OLD_VERSION, file);
    const got = await fetchAsset(port, OLD_VERSION, file);
    assertAssetHeaders(got, file, fixture.length);
    assert.equal(sha256(got.raw), sha256(fixture));
    const deck = await rawRequest(port, {
      path: `/deck${assetPath(OLD_VERSION, file)}`,
    });
    assertNotFound(deck);
    assert.equal(deck.headers.location, undefined);
  }
});

test('查找顺序：同版本两处都有时主根胜出', async (t) => {
  const primary = makeRoot(t);
  const fallback = makeRoot(t);
  for (const file of FILES) {
    seedAgentVersionDir(primary, AGENT_VERSION, { [file]: `PRIMARY:${file}` });
    seedAgentVersionDir(fallback, AGENT_VERSION, { [file]: `FALLBACK:${file}` });
  }
  const { port } = await startAssetApp(t, [primary, fallback]);
  for (const file of FILES) {
    const got = await fetchAsset(port, AGENT_VERSION, file);
    assertAssetHeaders(got, file, Buffer.byteLength(`PRIMARY:${file}`));
    assert.equal(got.text, `PRIMARY:${file}`);
  }
});

test('404 版本/文件名/子路径/穿越矩阵：统一纯文本且不回显路径', async (t) => {
  const root = makeRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  seedAgentVersionDir(root, `${AGENT_VERSION}-alpha.1`, { 'install.sh': 'pre' });
  const { port } = await startAssetApp(t, [root]);
  const badPaths = [
    assetPath(`${AGENT_VERSION}-alpha.1`, 'install.sh'),
    assetPath(`${VERSION_PARTS[0]}.${VERSION_PARTS[1]}`, 'install.sh'),
    assetPath(`v${AGENT_VERSION}`, 'install.sh'),
    assetPath(`${AGENT_VERSION}.0`, 'install.sh'),
    assetPath('9.9.9', 'install.sh'),
    assetPath(AGENT_VERSION, 'linux-amd64.sig'),
    assetPath(AGENT_VERSION, 'linux-arm64.sig'),
    assetPath(AGENT_VERSION, 'install.sh.bak'),
    assetPath(AGENT_VERSION, 'foo'),
    assetPath(AGENT_VERSION, 'foo/bar'),
    assetPath(AGENT_VERSION, '..%2f..%2fsecret'),
    assetPath(AGENT_VERSION, '%2e%2e%2f%2e%2e%2fsecret'),
    assetPath(AGENT_VERSION, ''),
    `/api/v1/host/agent/${AGENT_VERSION}`,
    '/api/v1/host/agent',
    '/api/v1/host/agent/',
  ];
  for (const requestPath of badPaths) {
    const response = await rawRequest(port, { path: requestPath });
    assertNotFound(response);
    assert.equal(response.text.includes(AGENT_VERSION), false);
    assert.equal(response.text.includes('api/host'), false);
  }
});

test('404 符号链接文件、父目录符号链接、目录与缺文件', async (t) => {
  const root = makeRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  seedAgentVersionDir(root, '8.0.1', {});
  fs.mkdirSync(path.join(root, '8.0.1', 'install.sh'));
  seedAgentVersionDir(root, '8.0.2', { 'install.sh': 'only-install' });
  seedAgentVersionDir(root, '8.0.3', { 'target.txt': 'SYMLINK-TARGET' });
  fs.symlinkSync(path.join(root, '8.0.3', 'target.txt'), path.join(root, '8.0.3', 'install.sh'));
  fs.mkdirSync(path.join(root, 'real-8.0.4'));
  fs.writeFileSync(path.join(root, 'real-8.0.4', 'install.sh'), 'REAL-DIR');
  fs.symlinkSync(path.join(root, 'real-8.0.4'), path.join(root, '8.0.4'));
  const { port } = await startAssetApp(t, [root]);
  const badPaths = [
    assetPath('8.0.1', 'install.sh'),
    assetPath('8.0.2', 'install.sh'),
    assetPath('8.0.2', 'linux-amd64'),
    assetPath('8.0.3', 'install.sh'),
    assetPath('8.0.4', 'install.sh'),
  ];
  for (const requestPath of badPaths) {
    const response = await rawRequest(port, { path: requestPath });
    assertNotFound(response);
    const leaked = ['SYMLINK-TARGET', 'REAL-DIR', 'only-install'];
    for (const marker of leaked) assert.equal(response.text.includes(marker), false);
  }
});

test('静态 /agent/** 一律 404；旧 /deck/api/v1/host/agent 同样 404；新路径可用', async (t) => {
  const root = makeRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const { port } = await startAssetApp(t, [root]);
  const fixture = readFixture(root, AGENT_VERSION, 'linux-amd64');
  for (const requestPath of [
    `/agent/${AGENT_VERSION}/linux-amd64`,
    `/deck/agent/${AGENT_VERSION}/linux-amd64`,
    `/agent/${AGENT_VERSION}/install.sh`,
  ]) {
    const response = await rawRequest(port, { path: requestPath });
    assertNotFound(response);
    assert.equal(response.raw.includes(fixture), false);
  }
  // 旧 /deck 前缀不再有产物副本，统一 404 纯文本。
  const legacy = await rawRequest(port, {
    path: `/deck${assetPath(AGENT_VERSION, 'linux-amd64')}`,
  });
  assertNotFound(legacy);
  assert.equal(legacy.raw.includes(fixture), false);

  const response = await rawRequest(port, {
    path: assetPath(AGENT_VERSION, 'linux-amd64'),
  });
  assertAssetHeaders(response, 'linux-amd64', fixture.length);
  assert.equal(sha256(response.raw), sha256(fixture));
});

test('非 GET/HEAD：返回 404 JSON 旧体，不返回产物', async (t) => {
  const root = makeRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const { port } = await startAssetApp(t, [root]);
  const fixture = readFixture(root, AGENT_VERSION, 'linux-amd64');
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const response = await rawRequest(port, {
      method,
      path: assetPath(AGENT_VERSION, 'linux-amd64'),
      headers: { 'content-type': 'application/json' },
      body: '{}',
    } as RawRequestOptions);
    assertJsonNotFound(response);
    assert.equal(response.raw.includes(fixture), false);
  }
});

test('≥8MiB 产物 HEAD 快速返回：Content-Length 精确、body 空', async (t) => {
  const root = makeRoot(t);
  const big = Buffer.alloc(8 * 1024 * 1024 + 321, 7);
  seedAgentVersionDir(root, '8.1.0', {
    'install.sh': '#!/bin/sh\n',
    SHA256SUMS: 'manifest',
    'linux-amd64': big,
    'linux-arm64': Buffer.from('arm'),
  });
  const { port } = await startAssetApp(t, [root]);
  const startedAt = process.hrtime.bigint();
  const head = await rawRequest(port, { method: 'HEAD', path: assetPath('8.1.0', 'linux-amd64') });
  const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
  assert.ok(big.length >= 8 * 1024 * 1024);
  assertAssetHeaders(head, 'linux-amd64', big.length);
  assert.equal(head.raw.length, 0);
  assert.ok(elapsedMs < 2000, `大文件 HEAD 耗时 ${elapsedMs}ms`);
});
