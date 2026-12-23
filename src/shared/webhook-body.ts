/**
 * 通用 Webhook 请求体：标准 JSON / 飞书文本 / 飞书卡片 / 自定义 JSON 模板。
 * 模板占位符只允许白名单字段；值按 JSON 字符串转义后替换，避免破坏模板结构。
 */
export const WEBHOOK_BODY_FORMATS = Object.freeze(['standard', 'feishu', 'feishu-card', 'custom']);
export const WEBHOOK_TEMPLATE_MAX = 8192;
const PLACEHOLDER_NAMES = Object.freeze(['event', 'object', 'title', 'message', 'timestamp']);
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const PLACEHOLDER_FULL_RE = /\{\{([\s\S]*?)\}\}/g;

/** 飞书卡片空标题兜底：飞书对空标题报错。 */
const CARD_FALLBACK_TITLE = '订阅控制台（Sub-Deck）通知';

/**
 * 事件 → 飞书 header.template 颜色映射（与 NOTIFICATION_EVENTS 同仓维护，test 为内部测试事件）。
 * 语义：成功/恢复 → 绿；告警/阈值/即将到期/变更 → 橙；失败/离线/错误 → 红；信息与未知 → 蓝。
 * 新增事件未登记时自动落入默认蓝，不报错。
 */
export const WEBHOOK_CARD_EVENT_COLORS: Readonly<Record<string, string>> = Object.freeze({
  source_sync_failed: 'red',
  subscription_threshold: 'orange',
  book_source_check_failed: 'red',
  ai_gateway_error_burst: 'red',
  tvbox_check_failed: 'red',
  mcp_check_failed: 'red',
  mcp_tools_changed: 'orange',
  ai_budget_alert: 'orange',
  service_down: 'red',
  service_recovered: 'green',
  host_offline: 'red',
  host_recovered: 'green',
  host_threshold_alert: 'orange',
  service_cert_expiring: 'orange',
  aggregate_expiring: 'orange',
  aggregate_expired: 'red',
  backup_succeeded: 'green',
  backup_failed: 'red',
  subscription_nodes_dropped: 'orange',
  resource_changed: 'orange',
  test: 'blue',
});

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
  if (format === 'feishu-card') {
    return buildFeishuCardBody(payload, title, message, timestamp);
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

/**
 * 构建飞书群机器人 interactive 卡片；忽略 bodyTemplate，任何输入不抛出。
 */
function buildFeishuCardBody(
  payload?: WebhookPayload | null,
  title?: unknown,
  message?: unknown,
  timestamp?: string,
): Record<string, unknown> {
  const eventTypeRaw = payload?.eventType;
  const objectRaw = payload?.objectName;
  const eventType = typeof eventTypeRaw === 'string' && eventTypeRaw ? eventTypeRaw : '-';
  const objectName = typeof objectRaw === 'string' && objectRaw ? objectRaw : '-';
  const headerTitle = typeof title === 'string' && title ? title : CARD_FALLBACK_TITLE;
  const bodyMessage = typeof message === 'string' ? message : '';
  const template = WEBHOOK_CARD_EVENT_COLORS[eventTypeRaw ?? ''] ?? 'blue';
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template,
        title: { tag: 'plain_text', content: headerTitle },
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: bodyMessage } },
        { tag: 'hr' },
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `**事件**：${eventType}\n**对象**：${objectName}\n**时间**：${timestamp}`,
          },
        },
      ],
    },
  };
}
