import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET_PATTERNS = ['hk_', 'spt_', 'sk-', 'Bearer '];
const LEGACY_ROUTE_MARKERS = [
  '/api/resources',
  '/api/aggregates',
  '/api/v1/ping',
  '/api/v1/secure',
];
const SCHEMA_NAMES = [
  'SetupRequest',
  'LoginRequest',
  'AuthUserResponse',
  'MeResponse',
  'ApiError',
  'FieldError',
];
const AUTH_PATHS = [
  '/api/v1/auth/setup',
  '/api/v1/auth/login',
  '/api/v1/auth/logout',
  '/api/v1/auth/me',
];

let tempDirs = [];
let runs = [];

function runGenerator(outDir) {
  return spawnSync(process.execPath, ['scripts/contract/generate.mjs', '--out', outDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function readText(file) {
  return fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
}

before(() => {
  tempDirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-contract-')));
  runs = tempDirs.map((dir) => {
    const result = runGenerator(dir);
    assert.equal(result.status, 0, result.stderr);
    return {
      openApiText: fs.readFileSync(path.join(dir, 'openapi.json'), 'utf8'),
      typesText: fs.readFileSync(path.join(dir, 'generated.ts'), 'utf8'),
    };
  });
});

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('两次生成产物逐字节一致', () => {
  const [first, second] = runs;
  assert.equal(sha256(first.openApiText), sha256(second.openApiText));
  assert.equal(sha256(first.typesText), sha256(second.typesText));
  for (const run of runs) {
    assert.ok(run.openApiText.endsWith('\n'), 'openapi.json 需以换行结尾');
    assert.ok(run.typesText.endsWith('\n'), 'generated.ts 需以换行结尾');
  }
});

test('OpenAPI 3.1 只包含 B1 auth 路由与错误契约', () => {
  const doc = JSON.parse(runs[0].openApiText);
  const pkg = JSON.parse(readText('package.json'));
  assert.match(doc.openapi, /^3\.1/);
  assert.equal(doc.info.title, 'Subdeck API (B1)');
  assert.equal(doc.info.version, pkg.version);
  assert.equal(doc.servers, undefined);

  assert.deepEqual(Object.keys(doc.paths).sort(), [...AUTH_PATHS].sort());
  assert.ok(doc.paths['/api/v1/auth/setup'].post, '缺少 POST /api/v1/auth/setup');
  assert.ok(doc.paths['/api/v1/auth/login'].post, '缺少 POST /api/v1/auth/login');
  assert.ok(doc.paths['/api/v1/auth/logout'].post, '缺少 POST /api/v1/auth/logout');
  assert.ok(doc.paths['/api/v1/auth/me'].get, '缺少 GET /api/v1/auth/me');
  for (const legacy of LEGACY_ROUTE_MARKERS) {
    assert.equal(doc.paths[legacy], undefined, `不应生成旧业务/PoC 路由 ${legacy}`);
  }

  const setup = doc.paths['/api/v1/auth/setup'].post;
  assert.equal(setup.operationId, 'authSetup');
  assert.deepEqual(setup.requestBody.content['application/json'].schema, {
    $ref: '#/components/schemas/SetupRequest',
  });
  assert.deepEqual(setup.responses['201'].content['application/json'].schema, {
    $ref: '#/components/schemas/AuthUserResponse',
  });
  assert.deepEqual(setup.responses['409'].content['application/json'].schema, {
    $ref: '#/components/schemas/ApiError',
  });

  const logout = doc.paths['/api/v1/auth/logout'].post;
  assert.equal(logout.responses['204'].content, undefined, 'logout 204 不得有响应体');
  const me = doc.paths['/api/v1/auth/me'].get;
  assert.deepEqual(me.responses['200'].content['application/json'].schema, {
    $ref: '#/components/schemas/MeResponse',
  });

  for (const name of SCHEMA_NAMES) {
    assert.ok(doc.components.schemas[name], `缺少 components.schemas.${name}`);
  }
  const apiError = doc.components.schemas.ApiError.properties.error;
  assert.deepEqual(apiError.required, ['code', 'message', 'fieldErrors', 'requestId']);
  assert.equal(apiError.properties.fieldErrors.type, 'array');
  assert.deepEqual(apiError.properties.fieldErrors.items, {
    $ref: '#/components/schemas/FieldError',
  });
});

test('前端类型由 OpenAPI 生成并覆盖 B1 schema', () => {
  const types = runs[0].typesText;
  assert.match(types, /contracts\/openapi\.json/);
  assert.match(types, /npm run contract:generate/);
  for (const name of SCHEMA_NAMES) {
    assert.ok(
      types.includes(`export interface ${name} `) || types.includes(`export type ${name} `),
      `缺少类型 ${name}`,
    );
  }
  assert.match(types, /username: string/);
  assert.match(types, /password: string;/);
  assert.match(types, /username: string \| null;/);
  assert.match(types, /fieldErrors: Array<FieldError>;/);
  assert.match(types, /requestId: string;/);
  for (const legacy of LEGACY_ROUTE_MARKERS) {
    assert.ok(!types.includes(legacy), `前端类型不应含旧业务/PoC 路由 ${legacy}`);
  }
});

test('产物不含疑似密钥模式', () => {
  for (const run of runs) {
    for (const text of [run.openApiText, run.typesText]) {
      for (const pattern of SECRET_PATTERNS) {
        assert.ok(!text.includes(pattern), `产物命中疑似密钥模式 ${pattern}`);
      }
    }
  }
});

test('web tsconfig 的 include 覆盖生成类型目录', () => {
  const tsconfig = JSON.parse(readText('web/tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  assert.ok(tsconfig.include.includes('src'));
});

test('生产依赖仍只有 fastify 与 @fastify/cookie', () => {
  const pkg = JSON.parse(readText('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['@fastify/cookie', 'fastify']);
});
