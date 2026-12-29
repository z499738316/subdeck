/*
 * AI 暴露声明规则（AC-07 / AC-08 / 安全 prep T1、T2、T4）：
 * - A1–A10 与补充规则（方法—风险一致性 T1-01、声明键白名单 T1-02、inputSchema
 *   递归封闭 T1-06、aiReason 卫生 T4-03）正反用例，反例消息与规范逐字一致；
 * - A8 三段（PAT 形状 / 敏感首段 / 敏感子串）正反 + 三条防漂移断言（M2）；
 * - 门禁侧真实数据：openapi.json 全部操作跑规则 0 违规（AC-07-2）；
 * - 工作台前缀 PAT 登记（规范草案 §3.5）：/api/v1/ai-workbench/** 全路径 ∈ COOKIE_ONLY；
 * - 无豁免：规则模块不读 process.env、无警告模式/白名单参数（T2-04）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  ALLOWED_SCHEMA_PROPERTIES,
  AI_REASON_MAX_LENGTH,
  CREDENTIAL_WRITING_OPERATIONS,
  collectAiExposureViolations,
  forbiddenSchemaPropertyName,
  isCredentialWritingOperation,
  isPatRestrictedShape,
  openApiPathShape,
  sensitiveSubstringOf,
  stripRouteConstraints,
  SENSITIVE_FIRST_SEGMENTS,
  SENSITIVE_PATH_SUBSTRINGS,
  validateAiExposureOperation,
  validateAiReason,
  validateInputSchema,
} from '../src/modules/ai-workbench/rules.js';
import { COOKIE_ONLY_ROUTES, isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENAPI_PATH = path.join(REPO_ROOT, 'contracts/openapi.json');

type OpenApiOperation = Record<string, unknown>;
type OpenApiDoc = { paths?: Record<string, Record<string, OpenApiOperation>> };

function loadOpenApi(): OpenApiDoc {
  return JSON.parse(fs.readFileSync(OPENAPI_PATH, 'utf8')) as OpenApiDoc;
}

/** 与门禁 scanAiExposure 同法：openapi 操作 → 规则上下文。 */
function openApiOperations(doc: OpenApiDoc) {
  const operations: Array<{ method: string; path: string; ai: unknown; aiReason: unknown }> = [];
  for (const [rawPath, item] of Object.entries(doc.paths ?? {})) {
    for (const [method, operation] of Object.entries(item ?? {})) {
      operations.push({
        method: method.toUpperCase(),
        path: openApiPathShape(rawPath),
        ai: operation['x-ai'],
        aiReason: operation['x-ai-reason'],
      });
    }
  }
  return operations;
}

function validDeclaration(overrides: Record<string, unknown> = {}) {
  return {
    tool: 'list_resources',
    description: '按名称与类型检索受管资源列表，返回摘要与统计信息',
    risk: 'read',
    ...overrides,
  };
}

function violationOf(ai: unknown, method = 'GET', path = '/api/v1/resources', aiReason?: unknown) {
  return collectAiExposureViolations([{ method, path, ai, aiReason }]);
}

test('A1：未声明报错且消息逐字一致（AC-07-1 文案）', () => {
  const violations = violationOf(undefined);
  assert.equal(violations.length, 1);
  assert.equal(
    violations[0],
    'GET /api/v1/resources：缺少 AI 暴露声明，须设置 config.ai（声明或 false）',
  );
});

test('A1 补充：null/字符串/数字/数组/空对象都按声明形态违规（T1-05）', () => {
  for (const ai of [null, 'false', 0, [], {}]) {
    const violations = violationOf(ai, 'GET', '/api/v1/resources', '不暴露理由足够长');
    assert.ok(violations.length >= 1, `取值 ${JSON.stringify(ai)} 必须违规`);
  }
  assert.equal(violationOf(false, 'GET', '/api/v1/resources', '内部：仅供健康检查').length, 0);
});

test('A2：false 缺理由或少于 8 字违规；理由 ≥8 字通过', () => {
  assert.equal(
    violationOf(false, 'GET', '/api/v1/resources', undefined)[0],
    'GET /api/v1/resources：config.ai 为 false 但未写 aiReason，或理由少于 8 字',
  );
  assert.equal(violationOf(false, 'GET', '/api/v1/resources', '短理由').length, 1);
  assert.ok(violationOf(false, 'GET', '/api/v1/resources', '').length >= 1);
});

test('T4-03：aiReason 含 URL/IP/邮箱/密钥模式/绝对路径或超长即违规', () => {
  for (const reason of [
    '详见 http://example.com/评审记录',
    '联系人 admin@example.com 确认',
    '服务地址 203.0.113.9 上评估',
    '令牌形如 pat_AAAAABBBBCCCCDDDDEEEEFFFFGGGGHHHH',
    '说明见 /tmp/评审记录 内部文件',
    'x'.repeat(AI_REASON_MAX_LENGTH + 1),
  ]) {
    const violations = validateAiReason(reason);
    assert.ok(violations.length >= 1, `理由应违规：${reason.slice(0, 24)}`);
  }
  assert.deepEqual(validateAiReason('敏感：返回密钥掩码，仅供前端展示'), []);
});

test('A3/A5/A6/A7：声明字段正反用例', () => {
  assert.equal(violationOf(validDeclaration()).length, 0);
  assert.ok(
    violationOf(validDeclaration({ tool: 'ListResources' })).some((message) =>
      message.includes('config.ai.tool 缺失或不符合命名规则'),
    ),
  );
  assert.ok(
    violationOf(validDeclaration({ description: '太短' })).some((message) =>
      message.includes('config.ai.description 少于 20 字'),
    ),
  );
  assert.ok(
    violationOf(validDeclaration({ risk: 'network' })).some((message) =>
      message.includes('config.ai.risk 非法，只能取 read/write/delete'),
    ),
  );
  assert.ok(
    violationOf(validDeclaration({ elevated: true })).some((message) =>
      message.includes('elevated 只适用于 write'),
    ),
  );
  assert.equal(violationOf(validDeclaration({ risk: 'write', elevated: true }), 'POST').length, 0);
});

test('A4：tool 全局唯一（重复声明在集合级检查报错）', () => {
  const declaration = validDeclaration();
  const violations = collectAiExposureViolations([
    { method: 'GET', path: '/api/v1/resources', ai: declaration },
    { method: 'GET', path: '/api/v1/aggregates', ai: validDeclaration() },
  ]);
  assert.ok(
    violations.some((message) =>
      message.includes('tool「list_resources」与 GET /api/v1/resources 重复'),
    ),
  );
});

test('T1-01：risk 与 HTTP 方法不一致即违规（门禁与启动同口径）', () => {
  assert.ok(violationOf(validDeclaration({ risk: 'read' }), 'DELETE').length >= 1);
  assert.ok(violationOf(validDeclaration({ risk: 'read' }), 'POST').length >= 1);
  assert.ok(violationOf(validDeclaration({ risk: 'write' }), 'GET').length >= 1);
  assert.ok(violationOf(validDeclaration({ risk: 'delete' }), 'GET').length >= 1);
  assert.equal(violationOf(validDeclaration({ risk: 'delete' }), 'DELETE').length, 0);
  assert.equal(violationOf(validDeclaration({ risk: 'write' }), 'POST').length, 0);
});

test('T1-02：声明对象不接收 method/path/operationId 等身份键', () => {
  const violations = violationOf(
    validDeclaration({ path: '/api/v1/settings/secrets/ai-key/reveal' }),
  );
  assert.ok(violations.some((message) => message.includes('config.ai 含未知键「path」')));
});

test('T1-06：inputSchema 递归封闭、禁 $ref、属性名黑名单', () => {
  assert.ok(
    validateInputSchema({ type: 'object', additionalProperties: false, properties: {} }).length ===
      0,
  );
  // 顶层未封闭
  assert.ok(validateInputSchema({ type: 'object' }).length >= 1);
  // 嵌套对象未封闭
  const nested = validateInputSchema({
    type: 'object',
    additionalProperties: false,
    properties: { filter: { type: 'object', properties: {} } },
  });
  assert.ok(nested.some((message) => message.includes('嵌套对象未封闭')));
  // $ref
  assert.ok(
    validateInputSchema({
      type: 'object',
      additionalProperties: false,
      properties: { q: { $ref: '#/components/schemas/X' } },
    }).some((message) => message.includes('不允许 $ref')),
  );
  // 属性名黑名单
  for (const name of ['apiKey', 'access_token', 'secret', 'allowPrivate', 'base_url']) {
    assert.ok(
      validateInputSchema({
        type: 'object',
        additionalProperties: false,
        properties: { [name]: { type: 'string' } },
      }).some((message) => message.includes('属敏感字段')),
      `属性名 ${name} 应被拒绝`,
    );
  }
});

test('MAJ-4：属性名黑名单「含」匹配——凭据 / 出站地址变体全拦，显式白名单按完整名放行', () => {
  const rejected = (name: string): boolean =>
    validateInputSchema({
      type: 'object',
      additionalProperties: false,
      properties: { [name]: { type: 'string' } },
    }).some((message) => message.includes('属敏感字段'));
  for (const name of [
    'key',
    'upstreamKey',
    'clientSecret',
    'webhookUrl',
    'privateKey',
    'apiSecret',
    'tokenValue',
    'authHeader',
    'callbackUrl',
    'endpoint',
    'proxyUrl',
    'hostName',
  ]) {
    assert.equal(rejected(name), true, `属性名 ${name} 含黑名单词根，应被拒绝`);
  }
  // 白名单：归一化后完整属性名相等才放行（大小写 / 下划线不敏感）。
  for (const name of [
    'maxTokens',
    'token_count',
    'sortKey',
    'idempotencyKey',
    'keyword',
    'hostId',
  ]) {
    assert.equal(rejected(name), false, `无害属性名 ${name} 应放行`);
    assert.ok(
      [...ALLOWED_SCHEMA_PROPERTIES].includes(name.replaceAll('_', '').toLowerCase()),
      `白名单应登记 ${name}`,
    );
  }
  // 白名单不做前缀 / 后缀匹配：拼接送别后仍按词根拒绝。
  for (const name of ['maxTokensUrl', 'prefixMaxTokens', 'hostIdKey', 'keyId']) {
    assert.equal(rejected(name), true, `属性名 ${name} 不在白名单，应被拒绝`);
  }
  assert.equal(forbiddenSchemaPropertyName('page'), undefined);
  assert.equal(forbiddenSchemaPropertyName('kind'), undefined);
});

test('A10：tool/description 不得含内部路径或敏感词', () => {
  assert.ok(
    violationOf(validDeclaration({ description: '调用 /api/v1/resources 接口返回列表' })).some(
      (message) => message.includes('config.ai 描述含内部路径或敏感词'),
    ),
  );
  assert.ok(
    violationOf(validDeclaration({ tool: 'get_token' })).some((message) =>
      message.includes('config.ai 描述含内部路径或敏感词'),
    ),
  );
});

test('A8-a：能力声明落在 PAT Cookie-only / 只读拒绝面即违规', () => {
  assert.ok(isPatRestrictedShape('POST', '/api/v1/aggregates/:id/keys'));
  assert.ok(isPatRestrictedShape('GET', '/api/v1/settings/backup/export'));
  assert.ok(isPatRestrictedShape('GET', '/api/v1/ai/usage/export'));
  assert.ok(
    violationOf(validDeclaration(), 'POST', '/api/v1/aggregates/:id/keys').some((message) =>
      message.includes('该路由在 PAT 策略中属 Cookie-only 或只读拒绝面，不得暴露给 AI 工作台'),
    ),
  );
  assert.equal(isPatRestrictedShape('GET', '/api/v1/resources'), false);
});

test('A8-b：敏感首段误声明即违规', () => {
  for (const segment of SENSITIVE_FIRST_SEGMENTS) {
    assert.ok(
      violationOf(validDeclaration(), 'GET', `/api/v1/${segment}/items`).some((message) =>
        message.includes(`首段「${segment}」属敏感面`),
      ),
      `首段 ${segment} 应拒绝声明`,
    );
  }
});

test('A8-c：敏感子串误声明即违规（每个子串独立探针 + 真实路径复核）', () => {
  const probes: Record<string, string> = {
    secrets: '/api/v1/probes/secrets/list',
    reveal: '/api/v1/probes/reveal',
    tokens: '/api/v1/probes/tokens',
    keys: '/api/v1/probes/keys',
    'actions/test': '/api/v1/probes/actions/test',
    'actions/check': '/api/v1/probes/actions/check',
    'install-': '/api/v1/probes/install-package',
    rotate: '/api/v1/probes/rotate',
  };
  for (const [substring, path] of Object.entries(probes)) {
    assert.ok(SENSITIVE_PATH_SUBSTRINGS.includes(substring), `清单缺少子串 ${substring}`);
    assert.ok(
      violationOf(validDeclaration(), 'POST', path).some((message) =>
        message.includes(`路径含敏感子串「${substring}」`),
      ),
      `子串 ${substring} 应拒绝声明`,
    );
  }
  // 真实路径复核：「含」匹配不要求前后斜杠——ai-upstream-keys 命中 keys（MAJ-2）。
  const real: Array<[string, string]> = [
    ['/api/v1/resources/:id/ai-upstream-keys', 'keys'],
    ['/api/v1/resources/:id/secrets/ai-key/reveal', 'secrets'],
    ['/api/v1/hosts/:id/actions/rotate-token', 'rotate'],
    ['/api/v1/settings/access-tokens', 'tokens'],
  ];
  for (const [path, substring] of real) {
    assert.equal(sensitiveSubstringOf(path), substring, `${path} 应命中「${substring}」`);
  }
});

test('MAJ-2：上游密钥 CRUD 五条真实操作（ai-upstream-keys）全部被 A8-c「含」匹配拒绝', () => {
  const operations: Array<[string, string]> = [
    ['GET', '/api/v1/resources/{id}/ai-upstream-keys'],
    ['POST', '/api/v1/resources/{id}/ai-upstream-keys'],
    ['PUT', '/api/v1/resources/{id}/ai-upstream-keys/{keyId}'],
    ['DELETE', '/api/v1/resources/{id}/ai-upstream-keys/{keyId}'],
    ['PUT', '/api/v1/resources/{id}/ai-upstream-keys/order'],
  ];
  for (const [method, rawPath] of operations) {
    const path = openApiPathShape(rawPath);
    assert.ok(
      violationOf(validDeclaration(), method, path).some((message) =>
        message.includes('路径含敏感子串「keys」'),
      ),
      `${method} ${rawPath} 应被拒绝（请求体含上游 API Key 明文）`,
    );
  }
});

test('A8-d：请求体可写凭据的登记操作（聚合创建 / 更新）拒绝声明，同路径其余方法不受影响', () => {
  assert.equal(CREDENTIAL_WRITING_OPERATIONS.length, 2);
  assert.equal(isCredentialWritingOperation('POST', '/api/v1/aggregates'), true);
  assert.equal(
    isCredentialWritingOperation('PUT', openApiPathShape('/api/v1/aggregates/{id}')),
    true,
  );
  assert.equal(isCredentialWritingOperation('PUT', '/api/v1/aggregates/:id(^[0-9]+$)'), true);
  assert.equal(isCredentialWritingOperation('GET', '/api/v1/aggregates'), false);
  assert.equal(isCredentialWritingOperation('PUT', '/api/v1/aggregates/:id/enabled'), false);
  assert.ok(
    violationOf(validDeclaration({ risk: 'write' }), 'POST', '/api/v1/aggregates').some((message) =>
      message.includes('该操作请求体可写凭据（访问令牌），不得暴露给 AI 工作台'),
    ),
  );
  assert.equal(violationOf(validDeclaration(), 'GET', '/api/v1/aggregates').length, 0);
});

test('MAJ-1 / T1-04：非 /api/v1 路由携带 config.ai 即违规；未声明不强制', () => {
  const message = '非 /api/v1 前缀路由不得携带 config.ai 声明';
  assert.deepEqual(
    validateAiExposureOperation({ method: 'POST', path: '/plugin-api/x/y/call', ai: undefined }),
    [],
    '非管理前缀不强制声明',
  );
  for (const [method, path] of [
    ['POST', '/plugin-api/x/y/call'],
    ['GET', '/i/abc'],
    ['POST', '/mcp'],
    ['GET', '/sub/slug'],
  ] as const) {
    assert.ok(
      violationOf(validDeclaration(), method, path).some((item) => item.includes(message)),
      `${method} ${path} 声明能力应被拒绝`,
    );
    assert.ok(
      violationOf(false, method, path, '内部：仅供协议端点使用').some((item) =>
        item.includes(message),
      ),
      `${method} ${path} 携带 config.ai:false 同样违规（声明只对 /api/v1 操作有意义）`,
    );
  }
  assert.equal(violationOf(validDeclaration(), 'GET', '/api/v1/resources').length, 0);
});

test('交叉锁定（审查 MAJ-2/MAJ-3）：理由为「敏感」的操作 ⇔ 机器判定不可声明', () => {
  const machineRejection =
    /属敏感面，不得暴露|路径含敏感子串|Cookie-only 或只读拒绝面|请求体可写凭据/;
  const doc = loadOpenApi();
  let sensitive = 0;
  for (const operation of openApiOperations(doc)) {
    // 批次 3 助理裁决 2 + Phase 3 批 2：挂工作台前缀的精确例外（知识检索 + 7 取证 / 诊断只读路由）
    // 由 ai-workbench-declarations 逐条断言，不参与「敏感理由 ⇔ 机器拒绝」交叉锁定。
    if (
      AI_WORKBENCH_CAPABILITY_EXCEPTIONS.some(
        (entry) =>
          entry.method === operation.method &&
          openApiPathShape(entry.path) === openApiPathShape(operation.path),
      )
    ) {
      continue;
    }
    // 把该操作假设声明为能力，看机器是否拒绝；与留痕理由的类别必须一致。
    const rejected = validateAiExposureOperation({
      ...operation,
      ai: validDeclaration(),
    }).some((message) => machineRejection.test(message));
    const labeled = typeof operation.aiReason === 'string' && operation.aiReason.startsWith('敏感');
    assert.equal(
      rejected,
      labeled,
      `${operation.method} ${operation.path}：理由类别与机器判定不一致（理由=${String(operation.aiReason)}）`,
    );
    if (labeled) sensitive += 1;
  }
  assert.ok(sensitive > 0, '存在敏感类操作');
});

test('防漂移（M2）：A8-b 首段都是真实首段、A8-c 子串都命中真实路径、PAT 名单非空', () => {
  const doc = loadOpenApi();
  const firstSegments = new Set<string>();
  const joinedPaths: string[] = [];
  for (const rawPath of Object.keys(doc.paths ?? {})) {
    firstSegments.add(rawPath.split('/')[3] ?? '');
    joinedPaths.push(rawPath);
  }
  for (const segment of SENSITIVE_FIRST_SEGMENTS) {
    assert.ok(firstSegments.has(segment), `敏感首段「${segment}」必须是 openapi.json 真实首段`);
  }
  const normalized = joinedPaths.map((item) => item.replace(/\{[^}]+\}/g, ':param'));
  for (const substring of SENSITIVE_PATH_SUBSTRINGS) {
    assert.ok(
      normalized.some((item) => item.includes(substring)),
      `敏感子串「${substring}」至少命中一条真实路径`,
    );
  }
  assert.ok(COOKIE_ONLY_ROUTES.length > 0, 'PAT Cookie-only 名单非空');
});

test('门禁侧真实数据：openapi.json 全部操作跑规则 0 违规，声明数 = 操作数（AC-07）', () => {
  const doc = loadOpenApi();
  const operations = openApiOperations(doc);
  let operationCount = 0;
  let declared = 0;
  for (const item of Object.values(doc.paths ?? {})) {
    for (const operation of Object.values(item ?? {})) {
      operationCount += 1;
      if (operation && typeof operation === 'object' && 'x-ai' in operation) declared += 1;
    }
  }
  assert.equal(declared, operationCount, '每个操作都有 x-ai 扩展字段');
  assert.deepEqual(collectAiExposureViolations(operations), [], '全部操作通过 AI 暴露规则');
});

test('C5/D4：/api/v1/ai-workbench/** 全部路径都在 PAT Cookie-only 名单内', () => {
  const doc = loadOpenApi();
  const prefixPaths = Object.keys(doc.paths ?? {}).filter((item) =>
    item.startsWith('/api/v1/ai-workbench'),
  );
  assert.ok(prefixPaths.length >= 1, '工作台前缀至少有一条真实路径');
  for (const rawPath of prefixPaths) {
    const shape = openApiPathShape(rawPath);
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.ok(
        isCookieOnlyRoute(shape, method),
        `${method} ${rawPath} 应登记为 Cookie-only（所有 PAT 403）`,
      );
    }
  }
});

test('C11/T1-03：扫描与规则实现不读取设置、密钥或环境值', () => {
  const moduleDir = path.join(REPO_ROOT, 'src/modules/ai-workbench');
  for (const name of ['rules.ts', 'registry.ts', 'service.ts']) {
    const source = fs.readFileSync(path.join(moduleDir, name), 'utf8');
    assert.ok(!source.includes('process.env'), `${name} 不得读取环境变量`);
    assert.ok(!source.includes('settingsService'), `${name} 不得读取设置服务`);
    assert.ok(!source.includes('decryptSecret'), `${name} 不得解密凭据`);
    assert.ok(!source.includes('secret.key'), `${name} 不得读取密钥文件`);
  }
  const startup = fs.readFileSync(
    path.join(REPO_ROOT, 'src/composition/ai-workbench-startup.ts'),
    'utf8',
  );
  assert.ok(!startup.includes('process.env'), '启动同步不得读取环境变量');
  assert.ok(!startup.includes('settingsService'), '启动同步不得读取设置服务');
});

test('T2-04：规则实现无豁免开关/警告模式/白名单文件', () => {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'src/modules/ai-workbench/rules.ts'), 'utf8');
  for (const keyword of ['--skip', 'whitelist', 'warning', '豁免', 'warn(']) {
    assert.ok(!source.includes(keyword), `规则模块不得包含旁路关键字：${keyword}`);
  }
});

test('形状归一：OpenAPI {id} 与 Fastify :param/:id(约束) 折叠同形（T2-03）', () => {
  assert.equal(
    openApiPathShape('/api/v1/hosts/{id}/install-script'),
    '/api/v1/hosts/:param/install-script',
  );
  assert.equal(
    stripRouteConstraints('/api/v1/hosts/:id(^[0-9]{1,12}$)/install-script'),
    '/api/v1/hosts/:id/install-script',
  );
  assert.equal(
    isCookieOnlyRoute(openApiPathShape('/api/v1/hosts/{id}/install-script'), 'GET'),
    true,
  );
  assert.equal(isCookieOnlyRoute('/api/v1/hosts/:id(^[0-9]{1,12}$)/install-script', 'GET'), true);
});
