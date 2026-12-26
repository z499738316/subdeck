// API 参考示例：所有示例按 OpenAPI 路径与 schema 程序化构造，保持确定性。
import {
  cmp,
  collectOperations,
  contentSchema,
  primaryType,
  resolveSchema,
  schemaLabel,
  sortedStatuses,
} from './api-reference-common.ts';
import type {
  OpenApiDocument,
  OperationEntry,
  OperationNode,
  SchemaNode,
} from './api-reference-common.ts';

function stringPlaceholder(fieldName: string): string {
  const lower = fieldName.toLowerCase();
  if (/password|passwd/.test(lower)) return '<password>';
  if (/secret/.test(lower)) return '<secret>';
  if (/token/.test(lower)) return '<token>';
  if (/apikey|api_key|accesskey|privatekey/.test(lower)) return '<key>';
  if (/challenge/.test(lower)) return '<challenge>';
  if (/session|cookie/.test(lower)) return '<session>';
  return '<string>';
}

export function exampleForSchema(
  schema: SchemaNode | undefined,
  schemas: Record<string, SchemaNode>,
  depth = 0,
  fieldName = '',
): unknown {
  if (!schema) return null;
  const resolved = resolveSchema(schema, schemas) || schema;
  if (resolved.const !== undefined) return resolved.const;
  if (resolved.enum?.length) return resolved.enum[0];
  const type = primaryType(resolved);
  if (depth > 4) return type === 'object' ? {} : type === 'array' ? [] : '<value>';
  if (type === 'object') return objectExample(resolved, schemas, depth);
  if (type === 'array') {
    if (!resolved.items) return [];
    return [exampleForSchema(resolved.items, schemas, depth + 1, fieldName)];
  }
  if (type === 'string') return stringPlaceholder(fieldName);
  if (type === 'integer' || type === 'number') return numberExample(resolved);
  if (type === 'boolean') return false;
  if (type === 'null') return null;
  return {};
}

function numberExample(schema: SchemaNode): number {
  if (typeof schema.minimum === 'number') return schema.minimum;
  if (typeof schema.maximum === 'number' && schema.maximum < 1) return schema.maximum;
  return 1;
}

function objectExample(
  schema: SchemaNode,
  schemas: Record<string, SchemaNode>,
  depth: number,
): Record<string, unknown> {
  const properties = schema.properties || {};
  const required = schema.required || [];
  const keys = [...required, ...Object.keys(properties).filter((key) => !required.includes(key))];
  const limit = depth === 0 ? 12 : 6;
  const out: Record<string, unknown> = {};
  for (const key of keys.slice(0, limit)) {
    const prop = properties[key];
    if (!prop) continue;
    out[key] = exampleForSchema(prop, schemas, depth + 1, key);
  }
  return out;
}

function findOperation(doc: OpenApiDocument, path: string, method: string): OperationEntry | null {
  const entries = collectOperations(doc);
  return (
    entries.find((entry) => entry.path === path && entry.method === method.toUpperCase()) || null
  );
}

function findFirst(
  doc: OpenApiDocument,
  predicate: (entry: OperationEntry) => boolean,
): OperationEntry | null {
  return collectOperations(doc).find(predicate) || null;
}

function successStatus(operation: OperationNode): string | null {
  const statuses = Object.keys(operation.responses || {}).sort(cmp);
  return statuses.find((status) => /^2\d\d$/.test(status)) || null;
}

function responseSchema(
  operation: OperationNode,
  status: string,
): { schema?: SchemaNode; label: string } {
  const response = operation.responses?.[status];
  const schema = contentSchema(response?.content);
  return { schema, label: schema ? schemaLabel(schema) : '无响应体' };
}

function renderExampleBody(
  entry: OperationEntry,
  schemas: Record<string, SchemaNode>,
  status: string,
): string[] {
  const { schema, label } = responseSchema(entry.operation, status);
  const example = schema ? exampleForSchema(schema, schemas) : undefined;
  const lines = [`响应（\`${status}\`，${label}）：`, ''];
  if (example !== undefined) lines.push('```json', JSON.stringify(example, null, 2), '```');
  else lines.push('```text', '（无响应体）', '```');
  lines.push('');
  return lines;
}

function renderHttpRequest(method: string, path: string, headers: string[]): string[] {
  return ['```http', `${method} ${path}`, ...headers, '```', ''];
}

function renderAuthExamples(doc: OpenApiDocument): string[] {
  const schemas = doc.components?.schemas || {};
  const lines = [
    '## 5. 示例',
    '',
    '所有示例均由生成器根据契约中的路径与 schema 构造，字段名与状态码来自 OpenAPI。',
    '',
  ];
  const cookieEntry =
    findOperation(doc, '/api/v1/auth/me', 'get') ||
    findFirst(doc, (entry) => entry.method === 'GET' && successStatus(entry.operation) === '200');
  if (cookieEntry) {
    lines.push('### Cookie 会话认证（`sessionCookie`）', '');
    lines.push(
      ...renderHttpRequest(cookieEntry.method, cookieEntry.path, [
        'Cookie: cd_session=<admin-session>',
      ]),
    );
    lines.push(
      ...renderExampleBody(cookieEntry, schemas, successStatus(cookieEntry.operation) || '200'),
    );
  }
  const patEntry =
    findOperation(doc, '/api/v1/resources', 'get') ||
    findFirst(doc, (entry) => entry.method === 'GET' && successStatus(entry.operation) === '200');
  if (patEntry) {
    lines.push('### PAT 认证（`patBearer`）', '');
    lines.push(
      ...renderHttpRequest(patEntry.method, patEntry.path, ['Authorization: Bearer pat_<token>']),
    );
    lines.push(...renderExampleBody(patEntry, schemas, successStatus(patEntry.operation) || '200'));
  }
  return lines;
}

function renderErrorExample(doc: OpenApiDocument): string[] {
  const schemas = doc.components?.schemas || {};
  const preferred = ['422', '400', '404', '401', '403'];
  const entry =
    findOperation(doc, '/api/v1/resources', 'post') ||
    findFirst(doc, (item) =>
      Object.keys(item.operation.responses || {}).some((status) => preferred.includes(status)),
    );
  if (!entry) return [];
  const status =
    preferred.find((code) =>
      Object.prototype.hasOwnProperty.call(entry.operation.responses || {}, code),
    ) ||
    sortedStatuses(entry.operation.responses).find((code) => /^4\d\d$/.test(code)) ||
    '400';
  const lines = ['### 错误响应（`ApiError`）', ''];
  const bodySchema = contentSchema(entry.operation.requestBody?.content);
  if (bodySchema) {
    lines.push(
      '请求体：',
      '',
      '```json',
      JSON.stringify(exampleForSchema(bodySchema, schemas), null, 2),
      '```',
      '',
    );
  }
  lines.push(...renderHttpRequest(entry.method, entry.path, []));
  lines.push(...renderExampleBody(entry, schemas, status));
  return lines;
}

function renderCategoryExamples(doc: OpenApiDocument): string[] {
  const schemas = doc.components?.schemas || {};
  const targets: Array<[string, string, string]> = [
    ['资源', '/api/v1/resources', 'get'],
    ['聚合', '/api/v1/aggregates', 'post'],
    // 批次 5：旧 ai/chat 随旧助手下线；类别示例改用工作台运行（仍覆盖会话认证 + JSON 请求体）。
    ['AI 工作台', '/api/v1/ai-workbench/conversations', 'post'],
    ['MCP', '/api/v1/mcp/servers', 'get'],
    ['监控', '/api/v1/hosts', 'get'],
    ['设置', '/api/v1/settings', 'get'],
  ];
  const lines: string[] = [];
  for (const [label, path, method] of targets) {
    const entry =
      findOperation(doc, path, method) ||
      findFirst(doc, (item) => item.path.startsWith(path) && item.method === method.toUpperCase());
    if (!entry) continue;
    lines.push(`### 类别示例：${label}（\`${entry.operationId}\`）`, '');
    const bodySchema = contentSchema(entry.operation.requestBody?.content);
    if (bodySchema) {
      lines.push(
        '请求体：',
        '',
        '```json',
        JSON.stringify(exampleForSchema(bodySchema, schemas), null, 2),
        '```',
        '',
      );
    }
    lines.push(...renderHttpRequest(entry.method, entry.path, []));
    const status =
      successStatus(entry.operation) || sortedStatuses(entry.operation.responses)[0] || '200';
    lines.push(...renderExampleBody(entry, schemas, status));
  }
  return lines;
}

export function renderExamplesSections(doc: OpenApiDocument): string[] {
  return [...renderAuthExamples(doc), ...renderErrorExample(doc), ...renderCategoryExamples(doc)];
}
