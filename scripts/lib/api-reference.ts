// 静态 API 参考渲染器：只消费 contracts/openapi.json 的解析结果，输出确定性 Markdown。
// 不读环境变量、系统时间、网络或仓库外路径；两次生成必须逐字节一致。
export const API_REFERENCE_REL = 'docs/api-reference.md';
const UPDATED = '2026-12-17';
import {
  cmp,
  collectOperations,
  contentSchema,
  resolveSchema,
  schemaLabel,
  sortedStatuses,
} from './api-reference-common.ts';
import type {
  OpenApiDocument,
  OperationEntry,
  OperationNode,
  ParameterNode,
  SchemaNode,
} from './api-reference-common.ts';
import { exampleForSchema, renderExamplesSections } from './api-reference-examples.ts';

export type { OpenApiDocument, SchemaNode } from './api-reference-common.ts';
export { collectOperations } from './api-reference-common.ts';

const MODULE_LABELS: Record<string, string> = {
  auth: '认证',
  resources: '资源',
  aggregates: '聚合',
  subscriptions: '订阅',
  ai: 'AI 网关与 AI 助手',
  mcp: 'MCP',
  hosts: '主机监控',
  monitors: '服务监控',
  'monitor-maintenance-windows': '维护窗口',
  'status-pages': '状态页',
  'status-page-events': '状态页事件',
  logs: '日志',
  settings: '设置',
  'notification-channels': '通知渠道',
  'notification-deliveries': '通知记录',
  stats: '统计',
  'check-runs': '检查任务',
  'book-source-checks': '书源体检',
  'subscription-checks': '订阅体检',
  'tvbox-checks': 'TVBox 体检',
  tvbox: 'TVBox',
  'rule-formats': '规则格式',
};

const STATUS_NOTES: Record<string, string> = {
  '400': '请求格式错误',
  '401': '未认证或凭据无效（会话/PAT 无效、过期、吊销或格式错误）',
  '403': '来源校验失败、权限不足或 PAT 访问高敏感路由',
  '405': '方法不被允许（响应带 Allow）',
  '409': '状态冲突',
  '413': '请求体过大',
  '415': '不支持的内容类型',
  '422': '参数校验失败（fieldErrors 给出字段路径）',
  '429': '请求过于频繁；Retry-After 仅在响应头，不进入响应体',
  '500': '服务器内部错误',
  '502': '上游服务错误（固定安全文案）',
  '504': '上游服务超时（固定安全文案）',
};

function parameterType(parameter: ParameterNode): string {
  const schema = parameter.schema;
  if (!schema) return 'unknown';
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  return schema.type || (schema.enum ? 'enum' : 'unknown');
}

function renderParameter(parameter: ParameterNode): string {
  const location = parameter.in || 'query';
  const required = parameter.required === true ? '必填' : '可选';
  return `\`${location}\` 参数 \`${parameter.name}\`（${parameterType(parameter)}，${required}）`;
}

function renderResponses(operation: OperationNode): string[] {
  const responses = operation.responses || {};
  const statuses = sortedStatuses(responses);
  if (!statuses.length) return ['- 响应：无'];
  const lines = ['- 响应：'];
  for (const status of statuses) {
    const response = responses[status] || {};
    const schema = contentSchema(response.content);
    const type = schema ? schemaLabel(schema) : '无响应体';
    const note =
      STATUS_NOTES[status] || (response.description ? String(response.description) : '响应');
    lines.push(`  - \`${status}\`：${type}（${note}）`);
  }
  return lines;
}

function renderOperation(entry: OperationEntry): string[] {
  const { operation, method, path, operationId } = entry;
  const lines = [`#### \`${method} ${path}\` — \`${operationId}\``, ''];
  lines.push(`- 摘要：${operation.summary || '（无摘要）'}`);
  const parameters = (operation.parameters || []).map(renderParameter);
  lines.push(`- 参数：${parameters.length ? parameters.join('；') : '无'}`);
  const bodySchema = contentSchema(operation.requestBody?.content);
  if (bodySchema) {
    const required = operation.requestBody?.required ? '必填' : '可选';
    lines.push(`- 请求体：${schemaLabel(bodySchema)}（\`application/json\`，${required}）`);
  } else {
    lines.push('- 请求体：无');
  }
  lines.push(...renderResponses(operation));
  lines.push('');
  return lines;
}

function renderAuthSection(doc: OpenApiDocument): string[] {
  const lines = ['## 1. 认证', ''];
  if (doc.info?.description) lines.push(String(doc.info.description), '');
  const schemes = doc.components?.securitySchemes || {};
  for (const name of Object.keys(schemes).sort(cmp)) {
    const scheme = schemes[name];
    const kind = Array.isArray(scheme.type) ? scheme.type.join(' | ') : String(scheme.type);
    lines.push(`### 方案：\`${name}\``, '');
    lines.push(`- 类型：\`${kind}\``);
    if (scheme.scheme) lines.push(`- Scheme：\`${String(scheme.scheme)}\``);
    if (scheme.bearerFormat) lines.push(`- 令牌格式：\`${String(scheme.bearerFormat)}\``);
    if (scheme.in) lines.push(`- 位置：\`${String(scheme.in)}\``);
    if (scheme.name) lines.push(`- 字段/头名称：\`${String(scheme.name)}\``);
    if (scheme.description) lines.push(`- 说明：${String(scheme.description)}`);
    lines.push('');
  }
  lines.push(
    '### 认证通道与边界',
    '',
    '- 管理员 Cookie 会话（`sessionCookie`，Cookie 名 `cd_session`）用于浏览器管理端；非 `GET`/`HEAD` 写请求继续校验 `Origin` 与 `Sec-Fetch-Site`，并保持 CSRF 保护。',
    '- 管理 API 也接受 PAT：请求头 `Authorization: Bearer pat_<token>`。受保护的 `/api/v1` 路由只要出现 `Authorization` 请求头即进入 PAT 通道；无效、过期、吊销或格式错误统一返回 `401`，不回落 Cookie 会话。',
    '- 只读 PAT 仅允许 `GET`/`HEAD`；所有 PAT 禁止备份导出、secrets reveal、token/访问密钥创建轮换删除、主机安装资产、改密与 2FA、令牌管理等敏感路由（高敏感路由一律返回 `403`）。PAT 不用于公开端点。',
    '- 公开聚合、AI 网关、公开上报与状态页端点不走管理员会话/PAT，按各自访问令牌或公开规则鉴权。',
    '',
  );
  return lines;
}

function renderErrorSection(doc: OpenApiDocument): string[] {
  const schemas = doc.components?.schemas || {};
  const apiError = schemas.ApiError;
  const lines = ['## 2. 错误模型', '', '错误响应统一使用 `ApiError` 结构：', ''];
  if (apiError) {
    lines.push('```json', JSON.stringify(exampleForSchema(apiError, schemas), null, 2), '```', '');
  }
  lines.push(
    '- `error.code`：稳定的机器可读错误码；`error.message`：面向用户的中文说明。',
    '- `error.fieldErrors`：参数校验失败时的字段路径与说明数组（`path`、`message`）。',
    '- `error.requestId`：请求标识，便于对照日志排查。',
    '- `error.details`：可选详情对象（如 `parameter`、`index`、`length`、`missing`、`status`、`activeRunId`、`type`、`reasons`、`reason`、`nextAllowedAt`、`tool`）。',
    '',
    '常见状态码语义：',
    '',
    '| 状态码 | 语义 |',
    '| --- | --- |',
  );
  for (const status of Object.keys(STATUS_NOTES)) {
    lines.push(`| \`${status}\` | ${STATUS_NOTES[status]} |`);
  }
  lines.push(
    '',
    '- `429` 的 `Retry-After` 只通过响应头返回，不出现在响应体中。',
    '- `ApiError` 与 `FieldError` 的字段定义来自 `contracts/openapi.json` 的 `components.schemas`。',
    '',
  );
  return lines;
}

function renderOperationsSection(doc: OpenApiDocument): string[] {
  const entries = collectOperations(doc);
  const modules = [...new Set(entries.map((entry) => entry.module))].sort(cmp);
  const lines = ['## 3. 操作摘要', ''];
  lines.push(
    `本文覆盖 \`contracts/openapi.json\` 中全部 ${Object.keys(doc.paths || {}).length} 条路径、${entries.length} 条操作，按模块分组（同组按路径与方法排序）。`,
    '',
  );
  for (const module of modules) {
    const label = MODULE_LABELS[module] ? `（${MODULE_LABELS[module]}）` : '';
    lines.push(`### ${module}${label}`, '');
    for (const entry of entries.filter((item) => item.module === module)) {
      lines.push(...renderOperation(entry));
    }
  }
  return lines;
}

function schemaFieldList(schema: SchemaNode, schemas: Record<string, SchemaNode>): string {
  const resolved = resolveSchema(schema, schemas) || schema;
  const properties = resolved.properties || {};
  const required = new Set(resolved.required || []);
  const names = Object.keys(properties).sort(cmp);
  if (!names.length) return schemaLabel(schema);
  const shown = names.slice(0, 12).map((name) => {
    const mark = required.has(name) ? '*' : '';
    return `\`${name}${mark}\`: ${schemaLabel(properties[name])}`;
  });
  if (names.length > 12) shown.push(`…共 ${names.length} 个字段`);
  return shown.join('；');
}

function renderSchemaSummaries(doc: OpenApiDocument): string[] {
  const schemas = doc.components?.schemas || {};
  const names = Object.keys(schemas).sort(cmp);
  const lines = [
    '## 4. Schema 摘要',
    '',
    `共 ${names.length} 个组件 schema（\`*\` 表示必填字段）：`,
    '',
  ];
  for (const name of names) {
    const schema = schemas[name];
    const type = schemaLabel({ ...schema, $ref: undefined });
    lines.push(`- \`${name}\`（${type}）：${schemaFieldList(schema, schemas)}`);
  }
  lines.push('');
  return lines;
}

function renderHeader(doc: OpenApiDocument): string[] {
  const info = doc.info || {};
  return [
    '---',
    'status: current',
    'owner: dev',
    `updated: ${UPDATED}`,
    'canonical_for: ["api-reference"]',
    'supersedes: []',
    '---',
    '',
    '# API 参考（v1）',
    '',
    '> 本文档由 `scripts/api-reference.ts` 从 `contracts/openapi.json` 自动生成，请勿手动修改。',
    '> 重新生成：`npm run api-reference:generate`（或 `npm run contract:generate`）。',
    '> 漂移检查：`npm run contract:check`、`npm run api-reference:check`。',
    '',
    `- OpenAPI 版本：\`${String(doc.openapi || '')}\``,
    `- 标题：\`${String(info.title || '')}\``,
    `- 契约版本：\`${String(info.version || '')}\`（跟随 \`package.json\`）`,
    '- 作用域：管理 API `/api/v1`；公开聚合、AI 网关与 MCP 端点不在此契约内。',
    '',
  ];
}

export function renderApiReference(doc: OpenApiDocument): string {
  if (doc.servers !== undefined) {
    throw new Error('OpenAPI 文档不得包含 servers；API 参考不输出绝对域名');
  }
  const lines = [
    ...renderHeader(doc),
    ...renderAuthSection(doc),
    ...renderErrorSection(doc),
    ...renderOperationsSection(doc),
    ...renderSchemaSummaries(doc),
    ...renderExamplesSections(doc),
  ];
  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}
