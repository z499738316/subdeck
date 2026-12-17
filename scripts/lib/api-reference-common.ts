// API 参考公共类型与确定性渲染辅助（无副作用、无环境/时间依赖）。
export interface SchemaNode {
  $ref?: string;
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, SchemaNode>;
  required?: string[];
  items?: SchemaNode;
  additionalProperties?: boolean | SchemaNode;
  minimum?: number;
  maximum?: number;
  format?: string;
  [key: string]: unknown;
}

export interface ParameterNode {
  name?: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: SchemaNode;
}

export interface ResponseNode {
  description?: string;
  content?: Record<string, { schema?: SchemaNode }>;
}

export interface OperationNode {
  operationId?: string;
  summary?: string;
  parameters?: ParameterNode[];
  requestBody?: { required?: boolean; content?: Record<string, { schema?: SchemaNode }> };
  responses?: Record<string, ResponseNode>;
}

export interface OpenApiDocument {
  openapi?: string;
  info?: { title?: string; version?: string; description?: string };
  paths?: Record<string, Record<string, OperationNode | undefined>>;
  components?: {
    schemas?: Record<string, SchemaNode>;
    securitySchemes?: Record<string, SchemaNode>;
  };
  servers?: unknown;
}

export interface OperationEntry {
  operationId: string;
  method: string;
  path: string;
  module: string;
  operation: OperationNode;
}

const METHOD_ORDER = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];

export function cmp(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function refName(schema: SchemaNode | undefined): string | null {
  if (!schema || typeof schema.$ref !== 'string') return null;
  const parts = schema.$ref.split('/');
  return parts[parts.length - 1] || null;
}

export function resolveSchema(schema: SchemaNode | undefined, schemas: Record<string, SchemaNode>) {
  let current = schema;
  const seen = new Set<string>();
  while (current && typeof current.$ref === 'string') {
    const name = refName(current);
    if (!name || seen.has(name) || !schemas[name]) break;
    seen.add(name);
    current = schemas[name];
  }
  return current;
}

export function primaryType(schema: SchemaNode | undefined): string {
  if (!schema) return 'unknown';
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.find((item) => item !== 'null');
    return nonNull || schema.type[0] || 'unknown';
  }
  if (schema.type) return schema.type;
  if (schema.properties) return 'object';
  if (schema.items) return 'array';
  if (schema.enum) return 'enum';
  if (schema.const !== undefined) return 'const';
  return 'unknown';
}

export function schemaLabel(schema: SchemaNode | undefined): string {
  if (!schema) return '无';
  const name = refName(schema);
  if (name) return `\`${name}\``;
  if (schema.enum?.length) return `enum(${schema.enum.map((v) => JSON.stringify(v)).join(' | ')})`;
  if (schema.const !== undefined) return `const(${JSON.stringify(schema.const)})`;
  const type = primaryType(schema);
  if (type === 'array' && schema.items) return `array<${schemaLabel(schema.items)}>`;
  if (type === 'object' && schema.properties) {
    const names = Object.keys(schema.properties).sort(cmp);
    return `object{${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''}}`;
  }
  return type;
}

export function contentSchema(
  content?: Record<string, { schema?: SchemaNode }>,
): SchemaNode | undefined {
  if (!content) return undefined;
  const keys = Object.keys(content).sort(cmp);
  for (const key of keys) {
    const schema = content[key]?.schema;
    if (schema) return schema;
  }
  return undefined;
}

export function sortedStatuses(responses: Record<string, ResponseNode> | undefined): string[] {
  return Object.keys(responses || {}).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return cmp(a, b);
  });
}

export function moduleOfPath(path: string): string {
  const match = /^\/api\/v1\/([^/{}]+)/.exec(path);
  return match ? match[1] : 'root';
}

export function collectOperations(doc: OpenApiDocument): OperationEntry[] {
  const entries: OperationEntry[] = [];
  for (const path of Object.keys(doc.paths || {}).sort(cmp)) {
    const item = doc.paths?.[path] || {};
    const methods = Object.keys(item).sort((a, b) => {
      const ia = METHOD_ORDER.indexOf(a);
      const ib = METHOD_ORDER.indexOf(b);
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
      return cmp(a, b);
    });
    for (const method of methods) {
      const operation = item[method];
      if (!operation || typeof operation !== 'object') continue;
      const operationId = String(operation.operationId || `${method}_${path}`);
      entries.push({
        operationId,
        method: method.toUpperCase(),
        path,
        module: moduleOfPath(path),
        operation,
      });
    }
  }
  return entries;
}
