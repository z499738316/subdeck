/*
 * Webhook 请求体：标准 JSON、飞书文本预设、自定义模板（占位符转义/校验）。
 * 只使用合成 payload，不访问网络。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWebhookBody,
  renderWebhookTemplate,
  validateWebhookTemplate,
} from '../src/shared/webhook-body.js';

type WebhookValidation = { error?: string; value?: string };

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
  assert.match((validateWebhookTemplate('') as WebhookValidation).error, /不能为空/);
  assert.match((validateWebhookTemplate('not json') as WebhookValidation).error, /合法 JSON/);
  assert.match(
    (validateWebhookTemplate('{"x":"{{unknown}}"}') as WebhookValidation).error,
    /不支持占位符/,
  );
  assert.match(
    (validateWebhookTemplate('{"x":{{title}}}') as WebhookValidation).error,
    /合法 JSON/,
  );
  assert.match(
    (validateWebhookTemplate(`{"x":"${'a'.repeat(8192)}"}`) as WebhookValidation).error,
    /不能超过/,
  );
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
