/* B5a AI 助手路由：POST /api/v1/ai/chat（根与 /deck 双挂载，一次性 JSON）。 */
import { HttpError } from '../../../infra/errors.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { mapAiChatError } from '../../../modules/b5a/ai-chat/service.js';
import { adminUsername, writeAudit } from './b3b-helpers.js';

const CHAT_RATE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };

function filteredMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.filter(
    (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
  );
}

function validationError(message, path = 'body.messages') {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

async function writeChatAudit(context, request, body, resource, result) {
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

async function handleChat(context, request, reply) {
  const body = request.body || {};
  const cleanMessages = filteredMessages(body.messages);
  if (!cleanMessages.length) {
    throw validationError('消息不能为空', 'body.messages');
  }
  let resource = null;
  if (body.resourceId !== undefined && body.resourceId !== null && body.resourceId !== '') {
    resource = context.b5a.runtime.lookupResource(body.resourceId);
    if (!resource) throw new HttpError(404, '资源不存在', { code: 'not_found' });
  }
  const controller = new AbortController();
  const onClose = () => {
    if (!reply.raw.writableEnded) controller.abort();
  };
  reply.raw.once('close', onClose);
  let result;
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
    if (controller.signal.aborted || err?.code === 'CLIENT_ABORTED') {
      reply.hijack();
      return;
    }
    throw mapAiChatError(err);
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

const ROUTES = [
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

export function registerB5aAiChatRoutes(app, context) {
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
