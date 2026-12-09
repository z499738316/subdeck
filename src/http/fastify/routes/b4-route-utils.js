import { API_SCHEMAS } from '../contracts/index.js';

/*
 * 3.0-B4 管理路由注册工具：契约 registry 是唯一来源，运行期路由与 OpenAPI 由同一
 * ROUTES 列表生成；响应 schema 在注册前把 `#/components/schemas/*` 内联，避免
 * Fastify serializer 依赖未注册的组件引用。
 */

export function derefSchema(schema, store = API_SCHEMAS) {
  if (Array.isArray(schema)) return schema.map((item) => derefSchema(item, store));
  if (schema && typeof schema === 'object') {
    const ref = schema.$ref;
    if (typeof ref === 'string' && ref.startsWith('#/components/schemas/')) {
      const name = ref.slice('#/components/schemas/'.length);
      if (!store[name]) throw new Error(`未知契约 schema：${name}`);
      return derefSchema(store[name], store);
    }
    const out = {};
    for (const [key, value] of Object.entries(schema)) out[key] = derefSchema(value, store);
    return out;
  }
  return schema;
}

export function schemaFor(route) {
  const schema = {};
  if (route.query) schema.querystring = derefSchema(API_SCHEMAS[route.query]);
  if (route.params) schema.params = derefSchema(API_SCHEMAS[route.params]);
  if (route.body) schema.body = derefSchema(API_SCHEMAS[route.body]);
  const success = route.success;
  if (success && success.status !== 204 && !success.contentType && success.schema) {
    schema.response = { [success.status]: derefSchema(API_SCHEMAS[success.schema]) };
  }
  return schema;
}

/** 逐条注册；operationId 对应的 handler/config 由各域提供。 */
export function registerContractRoutes(app, routes, operations) {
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
