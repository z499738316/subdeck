/*
 * PAT 契约（AC-11）：4 个操作、路径/方法/字段、生成物同步，路由全部受保护。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { initDb } from '../src/platform/db.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const PAT_OPERATIONS: Record<string, [string, string]> = {
  accessTokensList: ['GET', '/api/v1/settings/access-tokens'],
  accessTokensCreate: ['POST', '/api/v1/settings/access-tokens'],
  accessTokensRevoke: ['DELETE', '/api/v1/settings/access-tokens/:id'],
  accessTokensPurge: ['POST', '/api/v1/settings/access-tokens/:id/actions/purge'],
};

type HttpResult = { statusCode: number; body: string };
type AppWithInject = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: { method: string; url: string }) => Promise<HttpResult>;
  ready: () => Promise<unknown>;
};
type ManifestRoute = {
  url: string;
  config: { auth?: unknown; csrf?: unknown; accessLog?: unknown };
};
type SchemaView = {
  required: string[];
  properties: Record<string, { const?: unknown; enum?: unknown }>;
  additionalProperties?: boolean;
};

test('registry：PAT 4 操作/3 路径，schema 字段与固定掩码', () => {
  const routes = API_ROUTES.filter((route) => route.operationId in PAT_OPERATIONS);
  assert.equal(routes.length, 4);
  for (const route of routes) {
    const [method, url] = PAT_OPERATIONS[route.operationId];
    assert.equal(route.method, method);
    assert.equal(route.path, url);
  }
  const view = API_SCHEMAS.PatTokenView as SchemaView;
  assert.deepEqual(view.required.sort(), [
    'createdAt',
    'expiresAt',
    'id',
    'lastUsedAt',
    'mask',
    'name',
    'permission',
    'revokedAt',
    'status',
  ]);
  assert.equal(view.properties.mask.const, 'pat_****');
  assert.deepEqual(view.properties.permission.enum, ['readonly', 'readwrite']);
  assert.deepEqual(view.properties.status.enum, ['active', 'expired', 'revoked']);
  assert.equal(Object.hasOwn(view.properties, 'token'), false);
  assert.equal(Object.hasOwn(view.properties, 'tokenHash'), false);
  const create = API_SCHEMAS.PatTokenCreateRequest as SchemaView;
  assert.deepEqual(Object.keys(create.properties).sort(), ['expiresInDays', 'name', 'permission']);
  assert.equal(create.additionalProperties, false);
});

test('OpenAPI/TS 生成物包含 PAT 操作与类型', () => {
  const openApi = fs.readFileSync(path.join(REPO_ROOT, 'contracts', 'openapi.json'), 'utf8');
  const doc = JSON.parse(openApi);
  assert.equal(doc.paths['/api/v1/settings/access-tokens'].get.operationId, 'accessTokensList');
  assert.equal(doc.paths['/api/v1/settings/access-tokens'].post.operationId, 'accessTokensCreate');
  assert.equal(
    doc.paths['/api/v1/settings/access-tokens/{id}'].delete.operationId,
    'accessTokensRevoke',
  );
  const purgePath = doc.paths['/api/v1/settings/access-tokens/{id}/actions/purge'];
  assert.equal(purgePath.post.operationId, 'accessTokensPurge');
  assert.deepEqual(Object.keys(purgePath.post.responses).sort(), [
    '204',
    '401',
    '403',
    '404',
    '405',
    '409',
    '413',
    '415',
    '422',
    '500',
  ]);
  assert.equal(purgePath.post.responses['204'].content, undefined, 'purge 204 无响应体');
  assert.equal(doc.components.schemas.PatTokenView.properties.mask.const, 'pat_****');
  const types = fs.readFileSync(
    path.join(REPO_ROOT, 'web', 'src', 'lib', 'contracts', 'generated.ts'),
    'utf8',
  );
  assert.match(types, /export type PatTokenView =/);
  assert.match(types, /export type PatTokenCreateResponse =/);
});

test('路由 manifest：PAT 路由全部受保护、无 csrf:false/accessLog', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-pat-contract-'));
  let appRef: AppWithInject | null = null;
  let dbRef: { close?: () => unknown } | null = null;
  t.after(async () => {
    await appRef?.close?.();
    dbRef?.close?.();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const result = initDb({ dataDir });
  dbRef = result.db;
  const app = (await buildApp({ db: result.db, dataDir })) as AppWithInject;
  appRef = app;
  await app.ready();
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const health = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(JSON.parse(health.body).version, pkg.version);
  const patRoutes = (app.routeManifest as ManifestRoute[]).filter((route) =>
    String(route.url).startsWith('/api/v1/settings/access-tokens'),
  );
  assert.equal(patRoutes.length, 4);
  for (const route of patRoutes) {
    assert.notEqual(route.config.auth, false, `${route.url} 不得公开`);
    assert.notEqual(route.config.csrf, false, `${route.url} 不得跳过 CSRF`);
    assert.notEqual(route.config.accessLog, true);
  }
});
