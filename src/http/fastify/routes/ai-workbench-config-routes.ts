/*
 * AI 工作台配置与角色名单路由（Phase 1 批次 4，契约草案端点 24/25 + R1 角色名单）。
 * 防护口径（prep T23-01/02/03、T20-04）：
 * - 全部管理员 Cookie-only（policy.ts 逐条登记）、no-store、进契约、config.ai:false + 理由；
 * - 读取只回地址/模型/密钥布尔/掩码，零明文零密钥回显；掩码不回填；
 * - 保存沿用三键写入体系（aiBaseUrl/aiModel/aiApiKey 加密存储），请求体封闭；
 *   改地址且与当前值不同须同时提供新密钥（或显式清除），否则 422 固定文案；
 * - 连通测试空请求体、只测已存配置，继承旧连通接口限流（每 IP 每分钟 5 次），
 *   保存另设独立限流（每 subject 每分钟 10 次）；
 * - 审计 ai.config.updated：地址先脱敏（maskUrl），密钥只记「变更 / 清除」；
 * - 错误文案固定句式，不回显提交值与密钥（T17-07）。
 */
import { HttpError } from '../../../infra/errors.js';
import { normalizePublicBaseUrl } from '../../../infra/public-url.js';
import { resolveClientIp } from '../../../infra/client-ip.js';
import { settingsUpdateAudit } from '../../../modules/audit-detail/core/settings-only.js';
import { adminUsername, sendCreated, sendData, sendNoContent, writeAudit } from './b3b-helpers.js';
import { createApiError } from '../errors.js';
import { registerContractRoutes } from './b4-route-utils.js';
import {
  AI_WORKBENCH_CONFIG_REASONS,
  AI_WORKBENCH_CONFIG_ROUTES,
} from '../contracts/ai-workbench-config-contracts.js';

/** 设置视图 seam：本文件只读取 AI 四字段投影。 */
interface SettingsViewLike {
  aiBaseUrl?: unknown;
  aiModel?: unknown;
  aiApiKeySet?: unknown;
  aiApiKeyMask?: unknown;
}

interface SettingsServiceLike {
  /** 通用设置视图（批次 5 起不含模型三键四字段）。 */
  view(): SettingsViewLike;
  update(body: Record<string, unknown>): { before: SettingsViewLike; after: SettingsViewLike };
  /** 模型三键专用投影（批次 5，T25-05）：四字段，解密只发生在此处。 */
  aiConfigView(): Record<string, unknown>;
  /** 三键唯一写入口（批次 5，T24-03）：通用更新对三键回「不支持的字段」。 */
  updateAiWorkbenchConfig(body: Record<string, unknown>): {
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  };
}

interface AiTestServiceLike {
  testConnection(): Promise<unknown>;
}

interface RolePortLike {
  listRoles(): unknown[];
  createRole(input: unknown, actor: RoleActor): RoleResultLike;
  updateRole(id: number, input: unknown, actor: RoleActor): RoleResultLike;
  deleteRole(id: number, actor: RoleActor): RoleResultLike;
}

interface RoleActor {
  username: string;
  ip?: string;
  requestId?: string;
}

interface RoleResultLike {
  ok: boolean;
  role?: unknown;
  fieldErrors?: Array<{ path: string; message: string }>;
  status?: number;
  code?: string;
  message?: string;
}

interface RouteContext {
  services?: {
    aiWorkbench?: RolePortLike;
    settingsService?: SettingsServiceLike;
    aiTestService?: AiTestServiceLike;
  };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  params?: Record<string, string>;
  id?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify reply seam。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

type RouteHandler = (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;

interface OperationLike {
  handler: RouteHandler;
  config: {
    ai: false;
    aiReason: string;
    rateLimit?: { max: number; windowMs: number; key: 'subject' | 'ip' };
  };
}

interface RouteApp {
  route(options: {
    method: unknown;
    url: string;
    config: unknown;
    schema: unknown;
    handler: unknown;
  }): unknown;
}

/** 保存限流（独立于连通测试：每 subject 每分钟 10 次）与测试限流（继承旧口径 5 次/IP/分钟）。 */
const RATE_SAVE = { max: 10, windowMs: 60_000, key: 'subject' as const };
const RATE_TEST = { max: 5, windowMs: 60_000, key: 'ip' as const };
/** 角色管理写操作限流（Phase 4 批 5，01 §4.2-a）：每 subject 每分钟 30 次。 */
const RATE_ROLE_WRITE = { max: 30, windowMs: 60_000, key: 'subject' as const };

/** 读取投影：只回四字段，零明文零密钥（T23-02）。 */
function configViewOf(service: SettingsServiceLike) {
  // 批次 5（T25-05）：改用专用 AI 配置投影（通用视图不再含三键、不再解密）。
  const view = service.aiConfigView() as SettingsViewLike;
  return {
    aiBaseUrl: String(view.aiBaseUrl ?? ''),
    aiModel: String(view.aiModel ?? ''),
    aiApiKeySet: view.aiApiKeySet === true,
    aiApiKeyMask: String(view.aiApiKeyMask ?? ''),
  };
}

function validationError(path: string, message: string) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

/** 保存体校验 seam：通过后 updateInput 只含白名单三键。 */
interface CheckedConfigInput {
  updateInput: Record<string, unknown>;
}

/** 三键写入校验（T23-01/02）：封闭请求体上的语义校验；错误不回显提交值。 */
function checkConfigInput(
  body: Record<string, unknown>,
  current: SettingsViewLike,
): CheckedConfigInput {
  const hasBaseUrl = typeof body.aiBaseUrl === 'string';
  const hasModel = typeof body.aiModel === 'string';
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey : undefined;
  const clearKey = body.clearKey === true;
  const confirmClear = body.confirmClear === true;
  if (!hasBaseUrl && !hasModel && apiKey === undefined && !clearKey) {
    throw validationError('body', '至少提供一个配置字段');
  }
  if (apiKey !== undefined && apiKey.trim() === '') {
    throw validationError('body.apiKey', 'API Key 不能为空，清除请使用 clearKey');
  }
  if (clearKey && apiKey !== undefined) {
    throw validationError('body.clearKey', 'clearKey 与 apiKey 不能同时提供');
  }
  if (clearKey && !confirmClear) {
    throw validationError('body.confirmClear', '清除 API Key 必须同时提供 confirmClear: true');
  }
  if (hasModel && String(body.aiModel).trim() === '') {
    throw validationError('body.aiModel', '模型名不能为空');
  }
  let normalizedBaseUrl: string | undefined;
  if (hasBaseUrl) {
    const normalized = normalizePublicBaseUrl(body.aiBaseUrl);
    if (!normalized) {
      throw validationError(
        'body.aiBaseUrl',
        '接口地址必须是完整的 http(s) 地址，且不能包含账号密码、查询参数或锚点',
      );
    }
    // 改地址须重填密钥（T23-01）：地址变更而未提供新密钥且未显式清除 → 422 固定文案，
    // fieldErrors 指向 apiKey 字段，不回显提交值。
    if (normalized !== String(current.aiBaseUrl ?? '') && apiKey === undefined && !clearKey) {
      throw validationError('body.apiKey', '更换接口地址后需要重新填写 API Key');
    }
    normalizedBaseUrl = normalized;
  }
  const updateInput: Record<string, unknown> = {};
  if (normalizedBaseUrl !== undefined) updateInput.aiBaseUrl = normalizedBaseUrl;
  if (hasModel) updateInput.aiModel = String(body.aiModel);
  if (clearKey) updateInput.aiApiKey = '';
  else if (apiKey !== undefined) updateInput.aiApiKey = apiKey;
  return { updateInput };
}

/** 密钥审计标签（与 settings-routes 同口径）：只记 set/old/updated/cleared，不记值。 */
function apiKeyAuditValues(
  before: SettingsViewLike,
  after: SettingsViewLike,
  input: {
    aiApiKey?: unknown;
  },
) {
  const beforeValue = before.aiApiKeySet === true ? 'set' : '';
  const afterValue = after.aiApiKeySet === true ? 'set' : '';
  if (typeof input.aiApiKey === 'string' && input.aiApiKey.trim()) {
    return { beforeApiKey: beforeValue || 'old', afterApiKey: 'updated' };
  }
  return { beforeApiKey: beforeValue, afterApiKey: afterValue };
}

async function handleConfigGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  void request;
  const service = context.services?.settingsService;
  if (!service) throw new HttpError(503, '设置服务暂不可用', { code: 'unavailable' });
  return sendData(reply, configViewOf(service));
}

async function handleConfigUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.services?.settingsService;
  if (!service) throw new HttpError(503, '设置服务暂不可用', { code: 'unavailable' });
  const { updateInput } = checkConfigInput(request.body ?? {}, configViewOf(service));
  // 批次 5（T24-03）：三键走专用内部写方法；「改地址须重填密钥」无法经通用更新绕过。
  const { before, after } = service.updateAiWorkbenchConfig(updateInput);
  const detail = settingsUpdateAudit(before, after, {
    input: updateInput,
    acceptShortFieldNames: true,
    ...apiKeyAuditValues(before, after, updateInput),
  });
  writeAudit(
    context,
    request,
    'ai.config.updated',
    { targetType: 'settings', targetName: 'AI 工作台配置', detail },
    await adminUsername(context),
  );
  return sendData(reply, configViewOf(service));
}

async function handleConfigTest(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  void request;
  const test = context.services?.aiTestService;
  if (!test) throw new HttpError(503, '连通测试服务暂不可用', { code: 'unavailable' });
  // 只测已存配置；失败原因固定句式（服务层保证不含地址与 key）。
  return sendData(reply, await test.testConnection());
}

async function roleActorOf(context: RouteContext, request: RouteRequest): Promise<RoleActor> {
  return {
    username: String((await adminUsername(context)) ?? ''),
    ip: resolveClientIp(request.raw),
    requestId: String(request.id ?? ''),
  };
}

function roleErrorOf(result: RoleResultLike) {
  return createApiError(
    Number(result.status) || 500,
    String(result.code || 'internal_error'),
    result.message,
    result.fieldErrors ? { fieldErrors: result.fieldErrors } : undefined,
  );
}

function roleIdOf(request: RouteRequest): number {
  const id = Number(request.params?.id);
  if (!Number.isInteger(id) || id < 1 || String(id) !== request.params?.id) {
    throw createApiError(422, 'validation_failed', '格式不正确', {
      fieldErrors: [{ path: 'params.id', message: '格式不正确' }],
    });
  }
  return id;
}

async function handleRoleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  void request;
  const workbench = context.services?.aiWorkbench;
  if (!workbench) throw new HttpError(503, 'AI 工作台服务暂不可用', { code: 'unavailable' });
  return sendData(reply, { roles: workbench.listRoles() });
}

async function handleRoleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const workbench = context.services?.aiWorkbench;
  if (!workbench) throw new HttpError(503, 'AI 工作台服务暂不可用', { code: 'unavailable' });
  const actor = await roleActorOf(context, request);
  const result = workbench.createRole(request.body ?? {}, actor);
  if (!result.ok) throw roleErrorOf(result);
  const role = result.role as { id: number };
  return sendCreated(reply, request, `/api/v1/ai-workbench/roles/${role.id}`, result.role);
}

async function handleRoleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const workbench = context.services?.aiWorkbench;
  if (!workbench) throw new HttpError(503, 'AI 工作台服务暂不可用', { code: 'unavailable' });
  const id = roleIdOf(request);
  const actor = await roleActorOf(context, request);
  const result = workbench.updateRole(id, request.body ?? {}, actor);
  if (!result.ok) throw roleErrorOf(result);
  return sendData(reply, result.role);
}

async function handleRoleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const workbench = context.services?.aiWorkbench;
  if (!workbench) throw new HttpError(503, 'AI 工作台服务暂不可用', { code: 'unavailable' });
  const id = roleIdOf(request);
  const actor = await roleActorOf(context, request);
  const result = workbench.deleteRole(id, actor);
  if (!result.ok) throw roleErrorOf(result);
  return sendNoContent(reply);
}

const OPERATIONS: Record<string, OperationLike> = {
  aiWorkbenchConfigGet: {
    handler: handleConfigGet,
    config: { ai: false, aiReason: AI_WORKBENCH_CONFIG_REASONS.config },
  },
  aiWorkbenchConfigUpdate: {
    handler: handleConfigUpdate,
    config: { ai: false, aiReason: AI_WORKBENCH_CONFIG_REASONS.config, rateLimit: RATE_SAVE },
  },
  aiWorkbenchConfigTest: {
    handler: handleConfigTest,
    config: { ai: false, aiReason: AI_WORKBENCH_CONFIG_REASONS.test, rateLimit: RATE_TEST },
  },
  aiWorkbenchRoleList: {
    handler: handleRoleList,
    config: { ai: false, aiReason: AI_WORKBENCH_CONFIG_REASONS.roles },
  },
  aiWorkbenchRoleCreate: {
    handler: handleRoleCreate,
    config: {
      ai: false,
      aiReason: AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
      rateLimit: RATE_ROLE_WRITE,
    },
  },
  aiWorkbenchRoleUpdate: {
    handler: handleRoleUpdate,
    config: {
      ai: false,
      aiReason: AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
      rateLimit: RATE_ROLE_WRITE,
    },
  },
  aiWorkbenchRoleDelete: {
    handler: handleRoleDelete,
    config: {
      ai: false,
      aiReason: AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
      rateLimit: RATE_ROLE_WRITE,
    },
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

/** 配置读写 + 连通测试 + 角色名单（并入工作台 surface 注册）。 */
export function registerAiWorkbenchConfigRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, [...AI_WORKBENCH_CONFIG_ROUTES], operationsFor(context));
}
