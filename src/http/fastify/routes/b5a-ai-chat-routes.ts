/* B5a AI 助手路由：POST /api/v1/ai/chat（只挂根 /api/v1，一次性 JSON）。 */
import { HttpError } from '../../../infra/errors.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { mapAiChatError } from '../../../modules/b5a/ai-chat/service.js';
import { adminUsername, writeAudit } from './b3b-helpers.js';

const CHAT_RATE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };

/** 聊天结果 seam：审计只读 budget.task。 */
interface ChatResultLike {
  budget?: { task?: unknown };
  [key: string]: unknown;
}

interface ResourceLike {
  id: unknown;
  name: unknown;
}

/** 原始响应 seam：客户端断开的 close 事件与 hijack 后写入。 */
interface RawResponseLike extends NodeJS.WritableStream {
  writableEnded?: boolean;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify reply seam（含客户端断开 hijack 路径）。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
  hijack(): void;
  raw: RawResponseLike;
}

interface RouteContext {
  b5a: {
    runtime: { lookupResource(id: unknown): ResourceLike | null };
    aiChat: {
      run(input: {
        messages?: unknown;
        resource?: unknown;
        content?: unknown;
        desiredKind?: unknown;
        task?: unknown;
        signal?: unknown;
      }): Promise<ChatResultLike>;
    };
  };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface ChatRoute {
  method: 'post';
  path: string;
  config: { rateLimit: { max: number; windowMs: number; key: string }; accessLog: boolean };
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

/** Fastify app seam（只声明本文件通过动态 method 使用的方法）。 */
interface RouteApp {
  post(
    path: string,
    options: unknown,
    handler: (request: RouteRequest, reply: RouteReply) => unknown,
  ): unknown;
}

function filteredMessages(messages: unknown) {
  if (!Array.isArray(messages)) return [];
  return messages.filter(
    (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
  );
}

function validationError(message: string, path = 'body.messages') {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

async function writeChatAudit(
  context: RouteContext,
  request: RouteRequest,
  body: Record<string, unknown>,
  resource: ResourceLike | null,
  result: ChatResultLike,
) {
  // 统一走 B3b 审计入口：targetName 经 auditName 清洗，username 取管理员用户名。
  writeAudit(
    context,
    request,
    'ai.chat',
    {
      targetType: resource ? 'resource' : 'settings',
      targetId: resource?.id ?? null,
      targetName: resource?.name || 'AI 助手',
      detail: {
        desiredKind: body.desiredKind || '',
        task: result.budget?.task || body.task || 'chat',
      },
    },
    await adminUsername(context),
  );
}

async function handleChat(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const body = request.body || {};
  const cleanMessages = filteredMessages(body.messages);
  if (!cleanMessages.length) {
    throw validationError('消息不能为空', 'body.messages');
  }
  let resource: ResourceLike | null = null;
  if (body.resourceId !== undefined && body.resourceId !== null && body.resourceId !== '') {
    resource = context.b5a.runtime.lookupResource(body.resourceId);
    if (!resource) throw new HttpError(404, '资源不存在', { code: 'not_found' });
  }
  const controller = new AbortController();
  const onClose = () => {
    if (!reply.raw.writableEnded) controller.abort();
  };
  reply.raw.once('close', onClose);
  let result: ChatResultLike;
  try {
    result = await context.b5a.aiChat.run({
      messages: cleanMessages,
      resource,
      content: typeof body.currentContent === 'string' ? body.currentContent : undefined,
      desiredKind: typeof body.desiredKind === 'string' ? body.desiredKind : undefined,
      task: body.task,
      signal: controller.signal,
    });
  } catch (err) {
    // 边界：catch 变量按既有 code/name/message/status 视图交给错误映射（断言不改变运行期取值）。
    const error = err as
      { code?: unknown; name?: unknown; message?: string; status?: number } | null | undefined;
    if (controller.signal.aborted || error?.code === 'CLIENT_ABORTED') {
      reply.hijack();
      return;
    }
    // 抛 undefined/null 时映射器只读可选字段，结果与 base 相同（500 internal_error）。
    throw mapAiChatError(error ?? {});
  } finally {
    reply.raw.off('close', onClose);
  }
  if (controller.signal.aborted) {
    reply.hijack();
    return;
  }
  // 仅成功写 ai.chat 审计；detail 只 desiredKind/task，不含消息/工具参数/Key/URL。
  await writeChatAudit(context, request, body, resource, result);
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send(result);
}

const ROUTES: ChatRoute[] = [
  {
    method: 'post',
    path: '/api/v1/ai/chat',
    config: { rateLimit: CHAT_RATE_LIMIT, accessLog: true },
    // 响应含开放式 actions/steps（由工具运行时生成）；不注册 response schema，
    // 避免 Fastify 序列化丢字段；OpenAPI 仍以 registry 的 AiChatResponse 描述。
    schema: {
      body: API_SCHEMAS.AiChatRequest,
    },
    handler: handleChat,
  },
];

export function registerB5aAiChatRoutes(app: RouteApp, context: RouteContext) {
  for (const route of ROUTES) {
    app[route.method](
      route.path,
      {
        ...(route.config ? { config: route.config } : {}),
        schema: route.schema,
      },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
