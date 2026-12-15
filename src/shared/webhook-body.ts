/**
 * 通用 Webhook 请求体：标准 JSON / 飞书文本 / 自定义 JSON 模板。
 * 模板占位符只允许白名单字段；值按 JSON 字符串转义后替换，避免破坏模板结构。
 */
export const WEBHOOK_BODY_FORMATS = Object.freeze(['standard', 'feishu', 'custom']);
export const WEBHOOK_TEMPLATE_MAX = 8192;
const PLACEHOLDER_NAMES = Object.freeze(['event', 'object', 'title', 'message', 'timestamp']);
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const PLACEHOLDER_FULL_RE = /\{\{([\s\S]*?)\}\}/g;

interface WebhookBodyConfig {
  bodyFormat?: string;
  bodyTemplate?: string;
}

interface WebhookPayload {
  eventType?: string;
  objectName?: string;
}

/**
 * 按 JSON 字符串规则转义（去掉首尾引号）。
 */
function escapeForJson(value: unknown): string {
  return JSON.stringify(String(value ?? '')).slice(1, -1);
}

/**
 * 替换模板中的白名单占位符；未知占位符原样保留。
 */
export function renderWebhookTemplate(template: unknown, values: Record<string, unknown>): string {
  return String(template ?? '').replace(PLACEHOLDER_RE, (_, key) =>
    PLACEHOLDER_NAMES.includes(key) ? escapeForJson(values[key]) : `{{${key}}}`,
  );
}

/**
 * 校验自定义模板：合法 JSON、占位符在白名单、渲染后仍是合法 JSON。
 */
export function validateWebhookTemplate(template: unknown): { error: string } | { value: string } {
  const text = String(template ?? '').trim();
  if (!text) return { error: '自定义模板不能为空' };
  if (text.length > WEBHOOK_TEMPLATE_MAX) {
    return { error: `自定义模板不能超过 ${WEBHOOK_TEMPLATE_MAX} 个字符` };
  }
  try {
    JSON.parse(text);
  } catch {
    return { error: '自定义模板必须是合法 JSON' };
  }
  for (const match of text.matchAll(PLACEHOLDER_FULL_RE)) {
    const name = String(match[1] || '').trim();
    if (!PLACEHOLDER_NAMES.includes(name)) {
      return { error: `不支持占位符 {{${name}}}` };
    }
  }
  try {
    const sample = Object.fromEntries(PLACEHOLDER_NAMES.map((key) => [key, key]));
    JSON.parse(renderWebhookTemplate(text, sample));
  } catch {
    return { error: '自定义模板渲染后不是合法 JSON（占位符需放在字符串内）' };
  }
  return { value: text };
}

/**
 * 按配置生成 Webhook 请求体；未知/损坏配置回退标准 JSON，避免通知丢失。
 */
export function buildWebhookBody(
  config?: WebhookBodyConfig | null,
  payload?: WebhookPayload | null,
  title?: unknown,
  message?: unknown,
  nowMs?: number,
): Record<string, unknown> {
  const bodyFormat = config?.bodyFormat;
  const format =
    bodyFormat !== undefined && WEBHOOK_BODY_FORMATS.includes(bodyFormat) ? bodyFormat : 'standard';
  const timestamp = new Date(Number.isFinite(nowMs) ? Number(nowMs) : Date.now()).toISOString();
  if (format === 'feishu') {
    return {
      msg_type: 'text',
      content: { text: [title, message].filter(Boolean).join('\n') },
    };
  }
  if (format === 'custom' && config?.bodyTemplate) {
    try {
      return JSON.parse(
        renderWebhookTemplate(config.bodyTemplate, {
          event: payload?.eventType,
          object: payload?.objectName,
          title,
          message,
          timestamp,
        }),
      );
    } catch {
      /* 归一化已校验；运行时异常回退标准 body。 */
    }
  }
  return {
    event: payload?.eventType,
    object: payload?.objectName,
    title,
    message,
    timestamp,
  };
}
