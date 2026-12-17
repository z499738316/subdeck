/*
 * 插件管理 API 契约（L1 受限转换插件）：/api/v1/plugins* 10 个操作。
 * 纯常量：不 import Fastify/db/service/环境。
 */
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

type Schema = Record<string, unknown>;

const ERROR_CATEGORIES = [
  'timeout',
  'crash',
  'invalid_output',
  'output_too_large',
  'input_too_large',
  'busy',
  'runner_error',
];
const FORMATS = [
  'proxy-list',
  'proxy-sing-box',
  'proxy-adguard',
  'replacerule-legado',
  'tocrule-legado',
];
const CONTENT_TYPES = ['text/plain', 'text/yaml', 'application/json'];

const MANIFEST = obj(
  {
    id: str({ pattern: '^[a-z][a-z0-9-]{0,38}[a-z0-9]$', minLength: 2, maxLength: 40 }),
    name: str(),
    version: str({ pattern: '^\\d+\\.\\d+\\.\\d+$', minLength: 1, maxLength: 20 }),
    apiVersion: { type: 'integer', const: 1 },
    entry: str({ const: 'index.mjs' }),
    description: str(),
    hook: str({ const: 'rules.output.transform' }),
  },
  ['id', 'name', 'version', 'apiVersion', 'entry', 'description', 'hook'],
);

const LAST_ERROR_OBJECT = obj({ category: str({ enum: ERROR_CATEGORIES }), at: str() }, [
  'category',
  'at',
]);

export const PLUGIN_LAST_ERROR = LAST_ERROR_OBJECT;

export const PLUGIN_BINDING_VIEW = obj(
  {
    aggregateId: int({ minimum: 1 }),
    name: str(),
    ruleType: str({ enum: ['proxy', 'replace', 'toc'] }),
    enabled: bool(),
  },
  ['aggregateId', 'name', 'ruleType', 'enabled'],
);

const SUMMARY_PROPERTIES = {
  id: str(),
  name: str(),
  version: str(),
  apiVersion: int(),
  description: str(),
  hook: str(),
  enabled: bool(),
  autoDisabled: bool(),
  boundCount: int({ minimum: 0 }),
  sourceBytes: int({ minimum: 0 }),
  lastError: { ...LAST_ERROR_OBJECT, type: ['object', 'null'] },
  createdAt: str(),
  updatedAt: str(),
};
const SUMMARY_REQUIRED = [
  'id',
  'name',
  'version',
  'apiVersion',
  'description',
  'hook',
  'enabled',
  'autoDisabled',
  'boundCount',
  'sourceBytes',
  'lastError',
  'createdAt',
  'updatedAt',
];

export const PLUGIN_SUMMARY = obj(SUMMARY_PROPERTIES, SUMMARY_REQUIRED);

export const PLUGIN_DETAIL = obj(
  {
    ...SUMMARY_PROPERTIES,
    source: str(),
    bindings: { type: 'array', items: PLUGIN_BINDING_VIEW },
  },
  [...SUMMARY_REQUIRED, 'source', 'bindings'],
);

export const PLUGIN_LIST_RESPONSE = obj({ data: { type: 'array', items: PLUGIN_SUMMARY } }, [
  'data',
]);

export const PLUGIN_DETAIL_RESPONSE = obj({ data: PLUGIN_DETAIL }, ['data']);

export const PLUGIN_OFFICIAL_EXAMPLE = obj({ manifest: MANIFEST, source: str() }, [
  'manifest',
  'source',
]);

export const PLUGIN_OFFICIAL_RESPONSE = obj({ data: PLUGIN_OFFICIAL_EXAMPLE }, ['data']);

export const PLUGIN_PACKAGE_REQUEST = obj(
  {
    manifest: MANIFEST,
    source: str(),
    acknowledgeRisk: bool(),
  },
  ['manifest', 'source', 'acknowledgeRisk'],
);

export const PLUGIN_BINDINGS_REQUEST = obj(
  {
    aggregateIds: {
      type: 'array',
      maxItems: 100,
      uniqueItems: true,
      items: int({ minimum: 1 }),
    },
  },
  ['aggregateIds'],
);

export const PLUGIN_ENABLE_REQUEST = obj({ acknowledgeRisk: bool() }, ['acknowledgeRisk']);

export const PLUGIN_TEST_REQUEST = obj(
  {
    content: str(),
    contentType: str({ enum: CONTENT_TYPES }),
    format: str({ enum: FORMATS }),
  },
  ['content'],
);

export const PLUGIN_TEST_RESULT = obj(
  {
    ok: bool(),
    output: str(),
    errorCategory: str({ enum: ERROR_CATEGORIES }),
    inputBytes: int({ minimum: 0 }),
    outputBytes: int({ minimum: 0 }),
    durationMs: int({ minimum: 0 }),
  },
  ['ok', 'inputBytes', 'durationMs'],
);

export const PLUGIN_TEST_RESPONSE = obj({ data: PLUGIN_TEST_RESULT }, ['data']);

export const PLUGIN_ID_PARAMS = obj({ id: str() }, ['id']);

const BASE = '/api/v1/plugins';
const WRITE_ERRORS = [400, 401, 403, 405, 409, 413, 415, 422, 429, 500];
const READ_ERRORS = [401, 403, 405, 422, 500];

export const ROUTES = Object.freeze([
  {
    method: 'GET',
    path: BASE,
    operationId: 'pluginsList',
    summary: '插件列表（按 id 升序，不含源码/绑定明细）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'PluginListResponse' },
    errors: READ_ERRORS,
  },
  {
    method: 'GET',
    path: `${BASE}/examples/official`,
    operationId: 'pluginsOfficialExample',
    summary: '官方示例插件包（内置固定 manifest + source）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'PluginOfficialExampleResponse' },
    errors: READ_ERRORS,
  },
  {
    method: 'POST',
    path: BASE,
    operationId: 'pluginsInstall',
    summary: '安装插件包（需风险确认；初始停用）',
    query: 'EmptyQuery',
    body: 'PluginPackageRequest',
    success: { status: 201, schema: 'PluginDetailResponse' },
    errors: WRITE_ERRORS,
  },
  {
    method: 'GET',
    path: `${BASE}/:id`,
    operationId: 'pluginsGet',
    summary: '插件详情（含只读源码与绑定规则聚合）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    success: { status: 200, schema: 'PluginDetailResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'PUT',
    path: `${BASE}/:id`,
    operationId: 'pluginsUpdate',
    summary: '更新插件包（自动停用、保留绑定）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    body: 'PluginPackageRequest',
    success: { status: 200, schema: 'PluginDetailResponse' },
    errors: [400, 401, 403, 404, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'PUT',
    path: `${BASE}/:id/bindings`,
    operationId: 'pluginsBindingsUpdate',
    summary: '整体替换插件绑定的规则聚合（≤100，单聚合唯一）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    body: 'PluginBindingsRequest',
    success: { status: 200, schema: 'PluginDetailResponse' },
    errors: WRITE_ERRORS,
  },
  {
    method: 'POST',
    path: `${BASE}/:id/actions/enable`,
    operationId: 'pluginsEnable',
    summary: '启用插件（风险确认 + 至少一个绑定）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    body: 'PluginEnableRequest',
    success: { status: 200, schema: 'PluginDetailResponse' },
    errors: WRITE_ERRORS,
  },
  {
    method: 'POST',
    path: `${BASE}/:id/actions/disable`,
    operationId: 'pluginsDisable',
    summary: '停用插件（保留绑定与最近错误）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    body: 'EmptyBody',
    success: { status: 200, schema: 'PluginDetailResponse' },
    errors: WRITE_ERRORS,
  },
  {
    method: 'DELETE',
    path: `${BASE}/:id`,
    operationId: 'pluginsUninstall',
    summary: '卸载插件及其全部绑定（204）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    success: { status: 204, schema: null },
    errors: WRITE_ERRORS,
  },
  {
    method: 'POST',
    path: `${BASE}/:id/actions/test`,
    operationId: 'pluginsTest',
    summary: '试运行插件（不改变状态/绑定/失败计数）',
    query: 'EmptyQuery',
    params: 'PluginIdParams',
    body: 'PluginTestRequest',
    success: { status: 200, schema: 'PluginTestResponse' },
    errors: [400, 401, 403, 404, 405, 413, 415, 422, 429, 500],
  },
]);

export const SCHEMAS = Object.freeze({
  PluginLastError: PLUGIN_LAST_ERROR,
  PluginBindingView: PLUGIN_BINDING_VIEW,
  PluginSummary: PLUGIN_SUMMARY,
  PluginDetail: PLUGIN_DETAIL,
  PluginListResponse: PLUGIN_LIST_RESPONSE,
  PluginDetailResponse: PLUGIN_DETAIL_RESPONSE,
  PluginOfficialExample: PLUGIN_OFFICIAL_EXAMPLE,
  PluginOfficialExampleResponse: PLUGIN_OFFICIAL_RESPONSE,
  PluginPackageRequest: PLUGIN_PACKAGE_REQUEST,
  PluginBindingsRequest: PLUGIN_BINDINGS_REQUEST,
  PluginEnableRequest: PLUGIN_ENABLE_REQUEST,
  PluginTestRequest: PLUGIN_TEST_REQUEST,
  PluginTestResult: PLUGIN_TEST_RESULT,
  PluginTestResponse: PLUGIN_TEST_RESPONSE,
  PluginIdParams: PLUGIN_ID_PARAMS,
});
