/*
 * OpenAPI 认证契约：根级与逐操作 security 必须与运行期 PAT 策略一致。
 * 公开认证端点（契约 auth:false）security: []；Cookie-only 路由仅 sessionCookie；其余 sessionCookie 或 patBearer。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { API_ROUTES } from '../src/http/fastify/contracts/index.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const OPENAPI_REL = 'contracts/openapi.json';
const COPIED = [OPENAPI_REL, 'web/src/lib/contracts/generated.ts', 'docs/api-reference.md'];
const doc = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, OPENAPI_REL), 'utf8')) as {
  security?: unknown;
  paths?: Record<string, Record<string, { operationId?: string; security?: unknown }>>;
};
const PUBLIC_AUTH_OPERATIONS = new Set(
  API_ROUTES.filter((route) => (route as { auth?: boolean }).auth === false).map(
    (route) => route.operationId,
  ),
);
const EXPECTED_PUBLIC_AUTH = [
  'authLogin',
  'authLoginTwoFactor',
  'authLogout',
  'authMe',
  'authSetup',
];

test('OpenAPI security：根默认与逐操作声明与 PAT 策略一致', () => {
  assert.deepEqual(doc.security, [{ sessionCookie: [] }, { patBearer: [] }], '根级默认认证');
  const seenPublic = new Set<string>();
  let total = 0;
  let cookieOnly = 0;
  for (const [rawPath, item] of Object.entries(doc.paths ?? {})) {
    const routePath = rawPath.replace(/\{([A-Za-z0-9_]+)\}/g, ':$1');
    for (const [method, operation] of Object.entries(item ?? {})) {
      total += 1;
      const operationId = String(operation.operationId ?? '');
      const label = `${method.toUpperCase()} ${rawPath}`;
      if (PUBLIC_AUTH_OPERATIONS.has(operationId)) {
        seenPublic.add(operationId);
        assert.deepEqual(operation.security, [], `${label} 公开认证端点必须无认证`);
        continue;
      }
      assert.notDeepEqual(operation.security, [], `${label} 非公开认证端点不得声明空 security`);
      if (isCookieOnlyRoute(routePath, method)) {
        cookieOnly += 1;
        assert.deepEqual(operation.security, [{ sessionCookie: [] }], `${label} Cookie-only`);
        continue;
      }
      assert.deepEqual(
        operation.security,
        [{ sessionCookie: [] }, { patBearer: [] }],
        `${label} 受保护路由允许 Cookie 或 PAT`,
      );
    }
  }
  assert.deepEqual([...seenPublic].sort(), EXPECTED_PUBLIC_AUTH, '五个公开认证端点齐全');
  assert.deepEqual(
    [...PUBLIC_AUTH_OPERATIONS].sort(),
    EXPECTED_PUBLIC_AUTH,
    '契约 auth:false 声明必须恰为五个公开认证端点',
  );
  assert.ok(total > 0 && cookieOnly > 0, '契约包含受保护与 Cookie-only 操作');
});

function copyCommittedRoot(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-contract-security-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const rel of COPIED) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), target);
  }
  return dir;
}

test('contract:check 负向：security 与策略不一致时退出 1 并定位操作', (t) => {
  const dir = copyCommittedRoot(t);
  const docPath = path.join(dir, OPENAPI_REL);
  const tampered = JSON.parse(fs.readFileSync(docPath, 'utf8')) as {
    security?: unknown;
    paths: Record<string, Record<string, { security?: unknown }>>;
  };
  delete tampered.security;
  tampered.paths['/api/v1/auth/me'].get.security = [{ sessionCookie: [] }];
  tampered.paths['/api/v1/settings/password'].put.security = [
    { sessionCookie: [] },
    { patBearer: [] },
  ];
  fs.writeFileSync(docPath, `${JSON.stringify(tampered, null, 2)}\n`);
  const result = spawnSync(
    process.execPath,
    ['--no-warnings', 'scripts/contract/check.ts', '--root', dir],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(result.status, 1, 'security 漂移必须阻断');
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /openapi\.json 根级默认 security 缺失或与策略不一致/);
  assert.match(output, /GET \/api\/v1\/auth\/me: 公开认证端点必须声明 security: \[\]/);
  assert.match(output, /PUT \/api\/v1\/settings\/password: Cookie-only 路由只能声明 sessionCookie/);
});
