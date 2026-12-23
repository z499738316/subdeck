/*
 * Webhook 请求体：标准 JSON、飞书文本预设、自定义模板（占位符转义/校验）。
 * 只使用合成 payload，不访问网络。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NOTIFICATION_EVENTS } from '../src/modules/b3b/notifications/channels.js';
import {
  WEBHOOK_BODY_FORMATS,
  buildWebhookBody,
  renderWebhookTemplate,
  validateWebhookTemplate,
} from '../src/shared/webhook-body.js';

type WebhookValidation = { error?: string; value?: string };

function validationError(template: string): string {
  const result = validateWebhookTemplate(template);
  assert.ok('error' in result);
  return result.error;
}

const PAYLOAD = { eventType: 'service_down', objectName: '主机 A' };
const TITLE = '服务离线 · 主机 A';
const MESSAGE = '对象：主机 A\n类别：连接失败';

test('标准 JSON 保持 event/object/title/message/timestamp 结构', () => {
  const body = buildWebhookBody({ bodyFormat: 'standard' }, PAYLOAD, TITLE, MESSAGE);
  assert.equal(body.event, 'service_down');
  assert.equal(body.object, '主机 A');
  assert.equal(body.title, TITLE);
  assert.equal(body.message, MESSAGE);
  assert.match(body.timestamp as string, /^\d{4}-\d{2}-\d{2}T/);
});

test('飞书预设生成 msg_type=text 与文本内容', () => {
  const body = buildWebhookBody({ bodyFormat: 'feishu' }, PAYLOAD, TITLE, MESSAGE);
  assert.deepEqual(body, {
    msg_type: 'text',
    content: { text: `${TITLE}\n${MESSAGE}` },
  });
});

test('自定义模板替换占位符并保持 JSON 合法；值中的引号/换行被转义', () => {
  const template = JSON.stringify({
    event: '{{event}}',
    text: '{{title}} | {{message}} | {{timestamp}}',
    object: '{{object}}',
  });
  const parsed: WebhookValidation = validateWebhookTemplate(template);
  assert.equal(parsed.value, template);
  const body = buildWebhookBody(
    { bodyFormat: 'custom', bodyTemplate: template },
    PAYLOAD,
    '带"引号"的标题',
    '第一行\n第二行',
  );
  assert.equal(body.event, 'service_down');
  assert.equal(body.object, '主机 A');
  assert.ok((body.text as string).includes('带"引号"的标题'));
  assert.ok((body.text as string).includes('第一行\n第二行'));
  assert.match(body.text as string, /\d{4}-\d{2}-\d{2}T/);
});

test('模板校验拒绝非 JSON、未知占位符、非字符串位置、空与超长', () => {
  assert.match(validationError(''), /不能为空/);
  assert.match(validationError('not json'), /合法 JSON/);
  assert.match(validationError('{"x":"{{unknown}}"}'), /不支持占位符/);
  assert.match(validationError('{"x":{{title}}}'), /合法 JSON/);
  assert.match(validationError(`{"x":"${'a'.repeat(8192)}"}`), /不能超过/);
  assert.equal(
    (validateWebhookTemplate('{"x":"{{title}}"}') as WebhookValidation).value,
    '{"x":"{{title}}"}',
  );
});

test('模板渲染只替换白名单占位符，未知占位符保留原文', () => {
  const rendered = renderWebhookTemplate('{"a":"{{title}}","b":"{{unknown}}"}', {
    title: '标题',
  });
  assert.equal(rendered, '{"a":"标题","b":"{{unknown}}"}');
});

/* ===== feishu-card：飞书卡片 ===== */

const CARD_FALLBACK_TITLE = '订阅控制台（Sub-Deck）通知';

function fieldLines(elements: Array<Record<string, unknown>>): string {
  const afterHr = elements.slice(elements.findIndex((item) => item.tag === 'hr') + 1);
  const div = afterHr.find((item) => item.tag === 'div') as { text?: { content?: string } };
  return String(div?.text?.content ?? '');
}

test('feishu-card：顶层仅 msg_type/card，标题与正文逐字相等', () => {
  assert.deepEqual([...WEBHOOK_BODY_FORMATS], ['standard', 'feishu', 'feishu-card', 'custom']);
  const nowMs = 1767000000000;
  const body = buildWebhookBody({ bodyFormat: 'feishu-card' }, PAYLOAD, TITLE, MESSAGE, nowMs);
  assert.deepEqual(Object.keys(body).sort(), ['card', 'msg_type']);
  assert.equal(body.msg_type, 'interactive');
  const card = body.card as Record<string, unknown>;
  assert.deepEqual(card.config, { wide_screen_mode: true });
  const header = card.header as Record<string, unknown>;
  assert.deepEqual(header.title, { tag: 'plain_text', content: TITLE });
  assert.equal(header.template, 'red');
  const elements = card.elements as Array<Record<string, unknown>>;
  assert.deepEqual(elements[0], {
    tag: 'div',
    text: { tag: 'lark_md', content: MESSAGE },
  });
  assert.equal(elements[1]?.tag, 'hr');
});

test('feishu-card：字段行三行固定顺序，ISO 时间与 standard timestamp 同源', () => {
  const nowMs = 1767000000123;
  const iso = new Date(nowMs).toISOString();
  const cardBody = buildWebhookBody({ bodyFormat: 'feishu-card' }, PAYLOAD, TITLE, MESSAGE, nowMs);
  const standardBody = buildWebhookBody({ bodyFormat: 'standard' }, PAYLOAD, TITLE, MESSAGE, nowMs);
  const lines = fieldLines((cardBody.card as Record<string, unknown>).elements as never);
  assert.deepEqual(lines.split('\n'), [
    '**事件**：service_down',
    '**对象**：主机 A',
    `**时间**：${iso}`,
  ]);
  assert.equal(standardBody.timestamp, iso);
});

test('feishu-card：对象/事件缺失显示 -；标题空兜底；消息空结构完整', () => {
  const body = buildWebhookBody({ bodyFormat: 'feishu-card' }, {}, '', '', 0);
  const card = body.card as Record<string, unknown>;
  const header = card.header as Record<string, unknown>;
  assert.equal((header.title as { content: string }).content, CARD_FALLBACK_TITLE);
  const lines = fieldLines(card.elements as never);
  assert.deepEqual(lines.split('\n'), [
    '**事件**：-',
    '**对象**：-',
    `**时间**：${new Date(0).toISOString()}`,
  ]);
  const elements = card.elements as Array<Record<string, unknown>>;
  assert.equal((elements[0] as { text: { content: string } }).text.content, '');
});

test('feishu-card：payload 字段 null/undefined 不抛出，对象行显示 -', () => {
  const body = buildWebhookBody(
    { bodyFormat: 'feishu-card' },
    { eventType: undefined, objectName: null as unknown as undefined },
    '标题',
    '正文',
  );
  const lines = fieldLines((body.card as Record<string, unknown>).elements as never);
  assert.equal(lines.split('\n')[0], '**事件**：-');
  assert.equal(lines.split('\n')[1], '**对象**：-');
});

test('feishu-card：特殊字符序列化后仍是合法 JSON 且无未转义控制字符', () => {
  const trickyTitle = '带"引号"与\\反斜杠\n换行';
  const trickyMessage = '正文<at id=ou_x>\t制表符';
  const body = buildWebhookBody({ bodyFormat: 'feishu-card' }, PAYLOAD, trickyTitle, trickyMessage);
  const raw = JSON.stringify(body);
  const parsed = JSON.parse(raw);
  assert.equal((parsed.card.header.title as { content: string }).content, trickyTitle);
  assert.equal(
    (parsed.card.elements[0] as { text: { content: string } }).text.content,
    trickyMessage,
  );
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(raw, /[\u0000-\u001f]/);
});

test('feishu-card：签名对卡片原始 body 计算 HMAC，与重算一致', async () => {
  const { createHmac } = await import('node:crypto');
  const { SIGNATURE_HEADER, buildChannelRequestWithDeps } =
    await import('../src/modules/notifications/delivery/request.js');
  const fixedNow = () => 1767000000000;
  const request = buildChannelRequestWithDeps(
    { clampText: (value: unknown, max = 200) => String(value ?? '').slice(0, max), now: fixedNow },
    {
      type: 'webhook',
      config: {
        url: 'https://hooks.example.test/a',
        bodyFormat: 'feishu-card',
        signingSecret: SECRET_HMAC,
      },
    },
    { eventType: 'service_down', objectName: '主机 A', title: TITLE, message: MESSAGE },
  );
  const timestamp = Math.floor(fixedNow() / 1000);
  const expected = createHmac('sha256', SECRET_HMAC)
    .update(`${timestamp}.${request.body}`, 'utf8')
    .digest('hex');
  assert.equal(request.headers[SIGNATURE_HEADER], `sha256=${expected}`);
  assert.equal((JSON.parse(request.body) as { msg_type: string }).msg_type, 'interactive');
});

const SECRET_HMAC = 'webhook-signing-secret-0123456789';

test('feishu-card：20 项事件颜色映射逐一断言', () => {
  const EXPECTED: Record<string, string> = {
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
  };
  assert.equal(Object.keys(EXPECTED).length, NOTIFICATION_EVENTS.length);
  for (const [eventType, template] of Object.entries(EXPECTED)) {
    const body = buildWebhookBody({ bodyFormat: 'feishu-card' }, { eventType }, TITLE, MESSAGE);
    const header = (body.card as Record<string, unknown>).header as Record<string, unknown>;
    assert.equal(header.template, template, `事件 ${eventType}`);
  }
});

test('feishu-card：test 与未知/空/非字符串事件回退 blue，不抛出', () => {
  for (const eventType of ['test', 'future_event', '', undefined, null, 123, {}]) {
    const body = buildWebhookBody(
      { bodyFormat: 'feishu-card' },
      { eventType: eventType as string },
      TITLE,
      MESSAGE,
    );
    const header = (body.card as Record<string, unknown>).header as Record<string, unknown>;
    assert.equal(header.template, 'blue', `事件 ${String(eventType)}`);
  }
});

test('feishu-card：映射表只含 20 项 + test，双向覆盖', async () => {
  const { WEBHOOK_CARD_EVENT_COLORS } = await import('../src/shared/webhook-body.js');
  const keys = Object.keys(WEBHOOK_CARD_EVENT_COLORS).sort();
  assert.deepEqual(keys, [...NOTIFICATION_EVENTS, 'test'].sort());
  for (const event of NOTIFICATION_EVENTS) {
    assert.ok(event in WEBHOOK_CARD_EVENT_COLORS, `事件 ${event} 未登记颜色`);
  }
});

test('feishu-card：非法配置不抛出且仍输出 interactive 卡片；既有三格式深比较不变', () => {
  const payload = { eventType: 'service_down', objectName: '主机 A' };
  for (const config of [null, {}, { bodyFormat: 'feishu-card', bodyTemplate: '损坏' }]) {
    const body = buildWebhookBody(config as Record<string, string>, payload, TITLE, MESSAGE, 0);
    if (config && 'bodyFormat' in (config as object)) {
      assert.equal(body.msg_type, 'interactive');
    } else {
      assert.equal(body.event, 'service_down');
      assert.equal(body.timestamp, new Date(0).toISOString());
    }
  }
  assert.deepEqual(buildWebhookBody({ bodyFormat: 'standard' }, payload, TITLE, MESSAGE, 0), {
    event: 'service_down',
    object: '主机 A',
    title: TITLE,
    message: MESSAGE,
    timestamp: new Date(0).toISOString(),
  });
  assert.deepEqual(buildWebhookBody({ bodyFormat: 'feishu' }, payload, TITLE, MESSAGE, 0), {
    msg_type: 'text',
    content: { text: `${TITLE}\n${MESSAGE}` },
  });
  const template = '{"text":"{{title}}","event":"{{event}}"}';
  assert.deepEqual(
    buildWebhookBody({ bodyFormat: 'custom', bodyTemplate: template }, payload, TITLE, MESSAGE, 0),
    { text: TITLE, event: 'service_down' },
  );
  assert.deepEqual(buildWebhookBody({ bodyFormat: 'xml' }, payload, TITLE, MESSAGE, 0), {
    event: 'service_down',
    object: '主机 A',
    title: TITLE,
    message: MESSAGE,
    timestamp: new Date(0).toISOString(),
  });
});
