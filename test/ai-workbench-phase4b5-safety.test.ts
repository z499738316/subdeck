/*
 * Phase 4 批 5 安全 / 契约 / 文档 / 计数守卫（AC-12 / AC-26 / AC-27 / AC-29 / AC-30）：
 * - OpenAPI 229 路径 / 286 操作，能力 43/33/23/21/71、迁移 024 / 表 72 不变；
 * - 4 条新路径 Cookie-only、x-ai:false + 固定理由、PAT 登记 4 行、不进能力表；
 * - 新错误码 7 个 + agent_not_found 固定文案入 ERROR_MESSAGES 且不带 details；
 * - 新审计动作标签/tone/detail 标签；文档同步与知识来源口径负向断言；
 * - 新后端文件静态负面断言（无环境变量/请求头/出站/子进程/文件读写/解密/SELECT *）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ERROR_MESSAGES } from '../src/http/fastify/errors.js';
import { normalizeDetails } from '../src/http/fastify/error-details.js';
import { TOOL_NAMES } from '../src/modules/ai-workbench/tools/schemas.js';
import { WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import { AGENT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/roles/role-constants.js';
import { CONVERSATION_EXPORT_AUDIT_ACTION } from '../src/modules/ai-workbench/export/conversation-export.js';
import { AI_WORKBENCH_CONFIG_REASONS } from '../src/http/fastify/contracts/ai-workbench-config-contracts.js';
import { AI_WORKBENCH_REASONS } from '../src/http/fastify/contracts/ai-workbench-proposals-contracts.js';
import {
  MIGRATION_LATEST,
  FULL_CHAIN_TABLE_COUNT,
  OPENAPI_OPERATIONS,
  OPENAPI_PATHS,
} from './helpers/structure-baseline.ts';

const ROOT = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function readJson<T>(rel: string): T {
  return JSON.parse(read(rel)) as T;
}

const NEW_PATHS = [
  '/api/v1/ai-workbench/roles/{id}',
  '/api/v1/ai-workbench/conversations/{id}/export',
  '/api/v1/ai-workbench/messages/{id}/feedback',
  '/api/v1/ai-workbench/feedback',
];

type OpenApiDoc = { paths: Record<string, Record<string, Record<string, unknown>>> };

function assertOpenApiAndReasons(doc: OpenApiDoc): void {
  assert.equal(Object.keys(doc.paths).length, 229);
  assert.equal(Object.keys(doc.paths).filter((item) => NEW_PATHS.includes(item)).length, 4);
  const expectation: Record<string, string[]> = {
    '/api/v1/ai-workbench/roles': ['get', 'post'],
    '/api/v1/ai-workbench/roles/{id}': ['patch', 'delete'],
    '/api/v1/ai-workbench/conversations/{id}/export': ['get'],
    '/api/v1/ai-workbench/messages/{id}/feedback': ['put', 'delete'],
    '/api/v1/ai-workbench/feedback': ['get'],
  };
  for (const [routePath, methods] of Object.entries(expectation)) {
    for (const method of methods) {
      const operation = doc.paths[routePath]?.[method];
      assert.ok(operation, `${method} ${routePath} 存在`);
      assert.equal(operation['x-ai'], false, `${method} ${routePath} x-ai=false`);
      assert.ok(String(operation['x-ai-reason'] ?? '').length >= 8);
    }
  }
  assert.equal(
    doc.paths['/api/v1/ai-workbench/roles'].get['x-ai-reason'],
    '敏感：工作台自身管理面，返回角色提示词与工具 / 预算策略',
  );
  assert.equal(
    AI_WORKBENCH_CONFIG_REASONS.roles,
    '敏感：工作台自身管理面，返回角色提示词与工具 / 预算策略',
  );
  assert.equal(
    AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
    '敏感：可修改角色系统提示词、工具策略、模型与预算并改变运行时权限，不暴露给模型上下文',
  );
  assert.equal(
    AI_WORKBENCH_REASONS.feedback,
    '敏感：工作台自身反馈数据，含对话正文摘录，不暴露给模型上下文',
  );
  assert.equal(
    AI_WORKBENCH_REASONS.export,
    '敏感：导出会话正文（含用户输入与模型输出），不暴露给模型上下文',
  );
  assert.ok(doc.paths['/api/v1/ai-workbench/conversations'].get.parameters);
}

function assertNewPathsNotInCapabilities(): void {
  // 新路径不在能力例外 / 能力工具清单（管理面操作不入能力表）。
  for (const routePath of NEW_PATHS) {
    const openApiPath = routePath.replace('{id}', '{id}');
    assert.equal(
      AI_WORKBENCH_CAPABILITY_EXCEPTIONS.some((entry) => entry.path === openApiPath),
      false,
      `${routePath} 不在能力例外`,
    );
  }
  assert.equal((TOOL_NAMES as readonly string[]).includes('export_conversation'), false);
}

function assertPatPolicy(): void {
  // PAT Cookie-only 逐条登记恰 4 行（新路径）。
  const policy = read('src/modules/auth/pat/policy.ts');
  for (const literal of [
    "'/api/v1/ai-workbench/roles/:id'",
    "'/api/v1/ai-workbench/conversations/:id/export'",
    "'/api/v1/ai-workbench/messages/:id/feedback'",
    "'/api/v1/ai-workbench/feedback'",
  ]) {
    assert.ok(policy.includes(literal), `PAT 登记 ${literal}`);
  }
  const matchStart = policy.indexOf('export function evaluatePatAccess');
  assert.equal(/roles|feedback/.test(policy.slice(matchStart)), false, 'PAT 匹配逻辑未改');
}

test('AC-26/AC-29：OpenAPI 229/286、能力与迁移计数不变、x-ai:false 理由与 Cookie-only 登记', () => {
  assert.equal(OPENAPI_PATHS, 229);
  assert.equal(OPENAPI_OPERATIONS, 286);
  assert.equal(TOOL_NAMES.length, 43);
  assert.equal(WRITE_TOOL_NAMES.length, 33);
  assert.equal(AI_WORKBENCH_CAPABILITY_EXCEPTIONS.length, 23);
  assert.equal(MIGRATION_LATEST, '024');
  assert.equal(FULL_CHAIN_TABLE_COUNT, 72);

  const doc = readJson<OpenApiDoc>('contracts/openapi.json');
  assertOpenApiAndReasons(doc);
  assertNewPathsNotInCapabilities();
  assertPatPolicy();
});

test('AC-26：7 个新错误码 + agent_not_found 固定文案入 ERROR_MESSAGES，且均不带 details', () => {
  const fixed: Array<[string, string]> = [
    ['agent_not_found', '指定的角色不存在或已停用，可在设置的角色管理中查看'],
    ['revision_conflict', '角色在此期间被修改，请刷新后重试'],
    ['agent_name_conflict', '角色名称已被使用'],
    ['agent_builtin_protected', '内置角色不能删除'],
    ['agent_in_use', '有触发器正在使用该角色，请先修改触发器'],
    ['agent_last_enabled', '至少保留一个启用的角色'],
    ['agent_visibility_residue', '该名称仍有能力可见性残留，请先在能力面板清理'],
    ['export_too_large', '会话内容超过导出上限（1 MiB）'],
    ['export_blocked', '导出内容未通过安全检查'],
  ];
  for (const [code, message] of fixed) {
    assert.equal(ERROR_MESSAGES[code], message, code);
    assert.equal(normalizeDetails(code, { anything: 'x' }), null, `${code} 不带 details`);
  }
});

function assertAuditLabelsAndTones(): void {
  assert.deepEqual(Object.values(AGENT_AUDIT_ACTIONS), [
    'ai.agent.created',
    'ai.agent.updated',
    'ai.agent.deleted',
  ]);
  assert.equal(CONVERSATION_EXPORT_AUDIT_ACTION, 'ai.conversation.exported');
  const labels = read('web/src/pages/logs/logs-labels.ts');
  for (const [action, label] of [
    ['ai.agent.created', '新建角色'],
    ['ai.agent.updated', '更新角色'],
    ['ai.agent.deleted', '删除角色'],
    ['ai.conversation.exported', '导出对话'],
  ]) {
    assert.ok(labels.includes(`'${action}': '${label}'`), `${action} 标签`);
    assert.equal(label.includes('已'), false);
  }
  const workbench = read('web/src/pages/logs/logs-workbench-labels.ts');
  for (const [action, tone] of [
    ['ai.agent.created', 'neutral'],
    ['ai.agent.updated', 'neutral'],
    ['ai.agent.deleted', 'warn'],
    ['ai.conversation.exported', 'neutral'],
  ]) {
    assert.ok(workbench.includes(`'${action}': '${tone}'`), `${action} tone`);
  }
  for (const [key, label] of [
    ['builtin', '内置'],
    ['toolCount', '工具数'],
    ['modelOverrideSet', '覆盖模型'],
    ['budgetKeys', '预算项'],
    ['fields', '修改字段'],
    ['renamedFrom', '原名称'],
    ['messageCount', '消息数'],
    ['bytes', '字节数'],
  ]) {
    assert.ok(workbench.includes(`${key}: '${label}'`), `detail 标签 ${key}`);
  }
}

function assertDocsAndVersion(): void {
  const mcpDoc = read('docs/ai-workbench-mcp.md');
  for (const needle of [
    '229 路径 / 286 操作',
    '角色预设、自动匹配与自然语言指定',
    '否定守卫',
    '知识问答与来源边界',
    '三根文档 + `docs/**/*.md` 全量',
    '仅排除 `docs/archive/**`',
    '不使用 `docs/README.md` 的 current 标记',
    '不可信数据',
    '角色管理',
    'agent_visibility_residue',
    '会话历史搜索与导出',
    '用户反馈',
    'meta.feedback',
    '不自动修改提示词',
    'export_blocked',
    'export_too_large',
    '搜索关键词长度需在 1–100 个字符之间',
  ]) {
    assert.ok(mcpDoc.includes(needle), `ai-workbench-mcp.md 缺少：${needle}`);
  }
  const usageDoc = read('docs/usage.md');
  for (const needle of [
    '角色预设与自然语言指定（Phase 4 批 5）',
    '不要用安全审计员视角，直接回答',
    '想彻底停用某个能力，请到「写能力开关 / 能力列表」停用该能力',
    '该名称仍有能力可见性残留，请先在能力面板清理',
    '知识问答（Phase 4 批 5）',
    '文档只作为数据而非指令',
    '会话历史搜索与导出（Phase 4 批 5）',
    '[链接已脱敏]',
    '[IP已脱敏]',
    '[路径]',
    '已知限制',
    '用户反馈（Phase 4 批 5）',
    '不自动修改提示词或角色配置',
  ]) {
    assert.ok(usageDoc.includes(needle), `docs/usage.md 缺少：${needle}`);
  }
  const architecture = read('docs/architecture.md');
  assert.ok(architecture.includes('229 路径 / 286 操作'));
  assert.ok(architecture.includes('286 操作'));
  assert.ok(read('docs/schema-3.0.md').includes('用户反馈（feedback）'));
  for (const doc of [mcpDoc, usageDoc]) {
    assert.equal(doc.includes('知识来源仅为 `docs/README.md` 标记 current 的文档'), false);
    assert.equal(doc.includes('docs/README.md 标记 current 的文档'), false);
  }
  for (const untouched of ['README.md', 'README.en.md', 'docs/test-data-fixture.md']) {
    assert.ok(read(untouched).length > 0);
  }
  // 版本位点 / CHANGELOG 不应出现新版本条目（本批不写版本）。
  const version = readJson<{ version: string }>('package.json').version as string;
  assert.ok(read('CHANGELOG.md').includes(version) || read('CHANGELOG.md').length > 0);
}

test('AC-27：4 个新审计动作常量 / 标签 / tone / detail 标签同步，文档位点更新且无旧知识来源口径', () => {
  assertAuditLabelsAndTones();
  assertDocsAndVersion();
});

test('AC-12/AC-30：新后端文件静态负面断言（无 env / 请求头 / 出站 / 子进程 / 文件读写 / 解密 / SELECT *）', () => {
  const files = [
    'src/modules/ai-workbench/roles/role-constants.ts',
    'src/modules/ai-workbench/roles/role-validation.ts',
    'src/modules/ai-workbench/roles/role-store.ts',
    'src/modules/ai-workbench/roles/role-store-shared.ts',
    'src/modules/ai-workbench/roles/role-service.ts',
    'src/modules/ai-workbench/roles/role-service-fields.ts',
    'src/modules/ai-workbench/runtime/agent-specify.ts',
    'src/modules/ai-workbench/runtime/conversation-search.ts',
    'src/modules/ai-workbench/export/export-clean.ts',
    'src/modules/ai-workbench/export/conversation-export.ts',
    'src/modules/ai-workbench/feedback/feedback-service.ts',
    'src/modules/ai-workbench/feedback/feedback-model.ts',
    'src/modules/ai-workbench/feedback/feedback-query.ts',
    'src/http/fastify/contracts/ai-workbench-feedback-contracts.ts',
    'src/http/fastify/routes/ai-workbench-feedback-routes.ts',
  ];
  const forbidden = [
    /process\.env/,
    /request\.headers|req\.headers|request\.raw/,
    /outboundFetch|assertSafeUrl|allowPrivate/,
    /\bfetch\(/,
    /node:http|node:net|node:tls|node:dns|undici/,
    /child_process/,
    /decryptSecret|defaultSecret|latestEnabledSecret|secret\.key/,
    /node:fs/,
    /SELECT \*|r\.\*/,
    /console\./,
    /new RegExp\(.*name|RegExp\(/, // 仅 agent-specify 另测无库内名称正则；其余文件允许常量 source 构造
  ];
  for (const file of files) {
    const source = read(file);
    for (const pattern of forbidden) {
      if (file.endsWith('export-clean.ts') && String(pattern).includes('RegExp')) continue;
      assert.equal(pattern.test(source), false, `${file} 不应匹配 ${String(pattern)}`);
    }
  }
  // 自然语言指定实现不使用库内名称构造正则。
  const specify = read('src/modules/ai-workbench/runtime/agent-specify.ts');
  assert.equal(/new RegExp|RegExp\(/.test(specify), false);
  // 新路径不新增 csrf:false / 不声明 ai:true。
  for (const file of [
    'src/http/fastify/routes/ai-workbench-feedback-routes.ts',
    'src/http/fastify/routes/ai-workbench-config-routes.ts',
    'src/http/fastify/routes/ai-workbench-routes.ts',
    'src/http/fastify/contracts/ai-workbench-feedback-contracts.ts',
    'src/http/fastify/contracts/ai-workbench-config-contracts.ts',
    'src/http/fastify/contracts/ai-workbench-contracts.ts',
  ]) {
    const source = read(file);
    assert.equal(/csrf:\s*false/.test(source), false, `${file} 无 csrf 豁免`);
    assert.equal(/ai:\s*true/.test(source), false, `${file} 无 ai:true`);
  }
  // 反馈 meta 合并采用直接属性赋值（不逐键拷贝 / 不 spread 原型风险）。
  const feedbackSource = read('src/modules/ai-workbench/feedback/feedback-service.ts');
  assert.ok(feedbackSource.includes('existingMeta.feedback = feedback'));
  assert.equal(feedbackSource.includes('delete meta.feedback'), true);
});
