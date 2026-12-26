/**
 * W4-2 静态 API 参考内容与入口契约：OpenAPI 全覆盖、认证/错误模型、示例与无运行期依赖。
 * 纯静态读取，不写仓库、不访问网络；可在公开导出树运行。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { renderApiReference } from '../scripts/lib/api-reference.ts';
import type { OpenApiDocument } from '../scripts/lib/api-reference.ts';
import { OPENAPI_OPERATIONS, OPENAPI_PATHS } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const openApi = JSON.parse(read('contracts/openapi.json')) as OpenApiDocument;
const doc = read('docs/api-reference.md');
const pkg = JSON.parse(read('package.json')) as {
  version: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

type DocOp = { method: string; path: string; operationId: string };

function docOperations(text: string): DocOp[] {
  return [...text.matchAll(/^#### `([A-Z]+) ([^`]+)` — `([^`]+)`$/gm)].map((match) => ({
    method: match[1],
    path: match[2],
    operationId: match[3],
  }));
}

function openApiOperations(docText: OpenApiDocument): DocOp[] {
  const out: DocOp[] = [];
  for (const [apiPath, item] of Object.entries(docText.paths || {})) {
    for (const [method, operation] of Object.entries(item || {})) {
      if (!operation?.operationId) continue;
      out.push({ method: method.toUpperCase(), path: apiPath, operationId: operation.operationId });
    }
  }
  return out;
}

function frontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, '缺少 frontmatter');
  return Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
      .filter((item): item is RegExpExecArray => item !== null)
      .map((item) => [
        item[1],
        item[2]
          .trim()
          .replace(/^\[|\]$/g, '')
          .replace(/"/g, ''),
      ]),
  );
}

test('API 参考 frontmatter、生成声明、索引与 README 可达', () => {
  const meta = frontmatter(doc);
  assert.equal(meta.status, 'current');
  assert.equal(meta.canonical_for, 'api-reference');
  assert.ok(meta.owner && meta.updated);
  assert.match(doc, /scripts\/api-reference\.ts/);
  assert.match(doc, /contracts\/openapi\.json/);
  assert.match(doc, /npm run api-reference:generate/);
  assert.match(read('docs/README.md'), /docs\/api-reference\.md/);
  assert.match(read('README.md'), /docs\/api-reference\.md/);
  assert.ok(pkg.version.length > 0);
  assert.equal(renderApiReference(openApi), doc, '提交的 API 参考必须与生成器输出一致');
});

test('认证章节与 OpenAPI 描述一致并覆盖 Cookie/PAT 边界', () => {
  const info = openApi.info || {};
  assert.ok(info.description && doc.includes(info.description));
  const schemes = openApi.components?.securitySchemes || {};
  for (const name of Object.keys(schemes)) {
    assert.ok(doc.includes(`### 方案：\`${name}\``), `缺少认证方案 ${name}`);
    assert.ok(doc.includes(String(schemes[name].description)), `认证方案 ${name} 描述不一致`);
  }
  for (const needle of [
    'sessionCookie',
    'patBearer',
    'cd_session',
    'Authorization: Bearer pat_<token>',
    '401',
    '不回落 Cookie',
    '只读 PAT',
    '高敏感路由',
    'CSRF',
    'Origin',
    'Sec-Fetch-Site',
  ]) {
    assert.ok(doc.includes(needle), `认证章节缺少：${needle}`);
  }
});

test('错误模型覆盖 ApiError 字段与常见状态码', () => {
  for (const needle of [
    'ApiError',
    'error.code',
    'error.message',
    'error.fieldErrors',
    'error.requestId',
    'error.details',
    'FieldError',
    'Retry-After',
    '响应头',
  ]) {
    assert.ok(doc.includes(needle), `错误模型缺少：${needle}`);
  }
  for (const status of [
    '400',
    '401',
    '403',
    '405',
    '409',
    '413',
    '415',
    '422',
    '429',
    '500',
    '502',
    '504',
  ]) {
    assert.ok(doc.includes(`\`${status}\``), `错误模型缺少状态码 ${status}`);
  }
  assert.ok(doc.includes('`429` 的 `Retry-After` 只通过响应头返回'));
});

test('操作摘要逐条覆盖 OpenAPI 全部 path/method 且无多余操作', () => {
  const expected = openApiOperations(openApi);
  const actual = docOperations(doc);
  const key = (op: DocOp) => `${op.method} ${op.path} ${op.operationId}`;
  assert.equal(actual.length, expected.length, '操作数量应与 OpenAPI 一致');
  assert.deepEqual(actual.map(key).sort(), expected.map(key).sort());
  const paths = Object.keys(openApi.paths || {});
  assert.equal(actual.length, OPENAPI_OPERATIONS);
  assert.equal(paths.length, OPENAPI_PATHS);
  assert.equal((doc.match(/^- 摘要：/gm) || []).length, actual.length);
  assert.equal((doc.match(/^- 参数：/gm) || []).length, actual.length);
  assert.equal((doc.match(/^- 请求体：/gm) || []).length, actual.length);
  assert.ok((doc.match(/^- 响应：/gm) || []).length >= actual.length);
  for (const moduleName of [
    'auth',
    'resources',
    'aggregates',
    'ai',
    'mcp',
    'hosts',
    'monitors',
    'settings',
  ]) {
    assert.match(doc, new RegExp(`^### ${moduleName}`, 'm'), `缺少模块分节 ${moduleName}`);
  }
});

test('Schema 摘要覆盖全部 components.schemas', () => {
  const names = Object.keys(openApi.components?.schemas || {});
  assert.ok(names.length > 0);
  for (const name of names) assert.ok(doc.includes(`- \`${name}\`（`), `Schema 摘要缺少 ${name}`);
  assert.ok(doc.includes('## 4. Schema 摘要'));
});

test('示例覆盖认证/错误/主要类别且路径与状态码来自 OpenAPI', () => {
  for (const needle of [
    '### Cookie 会话认证（`sessionCookie`）',
    '### PAT 认证（`patBearer`）',
    '### 错误响应（`ApiError`）',
    '### 类别示例：资源',
    '### 类别示例：聚合',
    '### 类别示例：AI 工作台',
    '### 类别示例：MCP',
    '### 类别示例：监控',
    '### 类别示例：设置',
  ]) {
    assert.ok(doc.includes(needle), `示例缺少：${needle}`);
  }
  assert.ok(doc.includes('Cookie: cd_session=<admin-session>'));
  assert.ok(doc.includes('Authorization: Bearer pat_<token>'));
  const known = new Set(openApiOperations(openApi).map((op) => `${op.method} ${op.path}`));
  for (const match of doc.matchAll(/```http\n([A-Z]+) (\/api\/v1\S+)/g)) {
    assert.ok(
      known.has(`${match[1]} ${match[2]}`),
      `示例请求不在 OpenAPI：${match[1]} ${match[2]}`,
    );
  }
  assert.match(doc, /"error": \{/);
  // 批次 5：旧 ai/chat 示例（messages 数组）随下线移除；类别示例改用工作台会话创建。
  assert.match(doc, /"title": /);
  assert.match(doc, /"pagination": \{/);
  assert.match(doc, /"data": \{/);
});

test('生成文档无敏感信息、无 servers、无运行期文档依赖/路由', () => {
  assert.ok(!doc.includes('"servers"'));
  assert.ok(!/https?:\/\//.test(doc), '文档不得含绝对 URL/域名');
  assert.doesNotMatch(doc, /\b\d{1,3}(?:\.\d{1,3}){3}\b/, '文档不得含 IP');
  assert.doesNotMatch(doc, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, '文档不得含邮箱');
  assert.doesNotMatch(doc, /sk-[A-Za-z0-9]{20,}|pat_[A-Za-z0-9]{48}|BEGIN [A-Z ]*PRIVATE KEY/);
  assert.doesNotMatch(doc, /\/(?:opt|root|var\/lib|etc\/feishu)\//);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of Object.keys(deps)) {
    assert.doesNotMatch(name, /swagger-ui|@fastify\/swagger|swagger-ui-dist/i);
  }
  const runtimeFiles = ['src/http/fastify', 'web/src'];
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      const rel = `${dir}/${entry.name}`;
      return entry.isDirectory() ? walk(rel) : [rel];
    });
  for (const file of runtimeFiles.flatMap(walk)) {
    if (!/\.(ts|tsx)$/.test(file) || file.includes('.test.')) continue;
    const source = read(file);
    assert.doesNotMatch(
      source,
      /swagger-ui|@fastify\/swagger/,
      `${file} 不得引入运行期 API 文档服务`,
    );
  }
});
