import { API_SCHEMAS } from '../contracts/index.js';

/*
 * 3.0-B4 管理路由注册工具：契约 registry 是唯一来源，运行期路由与 OpenAPI 由同一
 * ROUTES 列表生成；响应 schema 在注册前把 `#/components/schemas/*` 内联，避免
 * Fastify serializer 依赖未注册的组件引用。
 */

/** 契约路由条目 seam：只声明注册期读取的字段。 */
interface RouteContractLike {
  method: string;
  path: string;
  operationId: string;
  query?: string;
  params?: string;
  body?: string;
  success?: { status: number; schema?: string | null; contentType?: string };
}

/** 契约 operation seam：handler/config 由各域提供。 */
interface OperationLike {
  methods?: unknown;
  config?: unknown;
  preValidation?: unknown;
  handler?: unknown;
}

/** Fastify app seam（只声明 route 注册）。 */
interface ContractRouteApp {
  route(options: {
    method: unknown;
    url: string;
    config: unknown;
    schema: unknown;
    preValidation?: unknown;
    handler: unknown;
  }): unknown;
}

/*
 * registry 常量按字符串名查表：`API_SCHEMAS` 是已迁移 TS 的冻结字面量对象
 * （无索引签名），下面 5 处 `as` 只是类型层 seam，让动态 schema 名可以索引，
 * 运行期仍是同一对象的同一次属性读取，不改值/键序/引用。
 */
export function derefSchema(
  schema: unknown,
  store: Record<string, unknown> = API_SCHEMAS,
): unknown {
  if (Array.isArray(schema)) return schema.map((item) => derefSchema(item, store));
  if (schema && typeof schema === 'object') {
    const ref = (schema as { $ref?: unknown }).$ref;
    if (typeof ref === 'string' && ref.startsWith('#/components/schemas/')) {
      const name = ref.slice('#/components/schemas/'.length);
      if (!store[name]) throw new Error(`未知契约 schema：${name}`);
      return derefSchema(store[name], store);
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) out[key] = derefSchema(value, store);
    return out;
  }
  return schema;
}

export function schemaFor(route: RouteContractLike) {
  const schema: Record<string, unknown> = {};
  if (route.query)
    schema.querystring = derefSchema((API_SCHEMAS as Record<string, unknown>)[route.query]);
  if (route.params)
    schema.params = derefSchema((API_SCHEMAS as Record<string, unknown>)[route.params]);
  if (route.body) schema.body = derefSchema((API_SCHEMAS as Record<string, unknown>)[route.body]);
  const success = route.success;
  if (success && success.status !== 204 && !success.contentType && success.schema) {
    schema.response = {
      [success.status]: derefSchema((API_SCHEMAS as Record<string, unknown>)[success.schema]),
    };
  }
  return schema;
}

/** 逐条注册；operationId 对应的 handler/config 由各域提供。 */
export function registerContractRoutes(
  app: ContractRouteApp,
  routes: RouteContractLike[],
  operations: Record<string, OperationLike>,
) {
  for (const route of routes) {
    const operation = operations[route.operationId];
    if (!operation) continue;
    const methods = operation.methods || [route.method];
    app.route({
      method: methods,
      url: route.path,
      config: operation.config || {},
      schema: schemaFor(route),
      ...(operation.preValidation ? { preValidation: operation.preValidation } : {}),
      handler: operation.handler,
    });
  }
}
