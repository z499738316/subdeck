/*
 * Webhook 请求体格式：归一化（自定义模板保留/清除/校验）、公开投影与真实投递。
 * 只使用 127.0.0.1 随机端口，不访问外网、不写仓库数据。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  RESERVED_WEBHOOK_HEADERS,
  isSupportedType,
  publicChannel,
} from '../src/modules/b3b/notifications/channels.js';
import { normalizeChannelFields } from '../src/modules/b3b/notifications/normalize/index.js';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from '../src/modules/notifications/delivery/request.js';
import { clampText } from '../src/modules/b3b/text.js';
import type { ChannelRow, ChannelView } from '../src/modules/b3b/notifications/channels.js';
import type {
  ChannelInput,
  ExistingChannel,
} from '../src/modules/b3b/notifications/normalize/index.js';

type PublicChannelSeam = (
  crypto: { decryptSecret: (payload: string) => string | null },
  row: ChannelRow,
) => ChannelView | null;
type ReceivedRequest = {
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

const DELIVERY_IMPLS = await Promise.all([
  import('../src/modules/notifications/delivery/deliver.js'),
  import('../src/modules/b3b/notifications/delivery/deliver.js'),
]);
const NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  clampText,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});
const DELIVERY_DEPS = Object.freeze({ clampText });
const TEMPLATE = '{"text":"{{title}}\\n{{message}}","event":"{{event}}"}';
const SECRET = 'webhook-signing-secret-0123456789';

function webhookInput(extra: Record<string, unknown> = {}) {
  return {
    type: 'webhook',
    name: '请求体测试',
    events: ['source_sync_failed'],
    enabled: true,
    url: 'https://hooks.example.test/a',
    ...extra,
  };
}

function normalize(input: ChannelInput, existing: ExistingChannel | null = null) {
  return normalizeChannelFields(input, existing, NORMALIZE_DEPS);
}

function normalizedValue(result: ReturnType<typeof normalize>) {
  const value = result.value;
  assert.ok(value, `归一化必须成功：${result.errors.join('；')}`);
  return value;
}

async function startReceiver() {
  const requests: ReceivedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('归一化：自定义模板保存、留空保留、清除与错误矩阵', () => {
  const created = normalize(webhookInput({ bodyFormat: 'custom', bodyTemplate: TEMPLATE }));
  assert.deepEqual(created.errors, []);
  assert.equal(normalizedValue(created).config.bodyFormat, 'custom');
  assert.equal(normalizedValue(created).config.bodyTemplate, TEMPLATE);

  const kept = normalize(webhookInput({ bodyFormat: 'custom' }), normalizedValue(created));
  assert.deepEqual(kept.errors, []);
  assert.equal(normalizedValue(kept).config.bodyTemplate, TEMPLATE);

  const cleared = normalize(
    webhookInput({ bodyFormat: 'custom', clearBodyTemplate: true }),
    normalizedValue(created),
  );
  assert.deepEqual(cleared.errors, []);
  assert.equal(normalizedValue(cleared).config.bodyTemplate, undefined);

  const missing = normalize(webhookInput({ bodyFormat: 'custom' }));
  assert.ok(missing.errors.includes('自定义模板不能为空'));
  const badJson = normalize(webhookInput({ bodyFormat: 'custom', bodyTemplate: 'nope' }));
  assert.ok(badJson.errors.includes('自定义模板必须是合法 JSON'));
  const badPlaceholder = normalize(
    webhookInput({ bodyFormat: 'custom', bodyTemplate: '{"x":"{{nope}}"}' }),
  );
  assert.ok(badPlaceholder.errors.includes('不支持占位符 {{nope}}'));
  const badFormat = normalize(webhookInput({ bodyFormat: 'xml' }));
  assert.ok(badFormat.errors.includes('请求体格式不支持'));
});

test('归一化：feishu-card 保存成功且不写模板；非法变体拒绝', () => {
  const created = normalize(webhookInput({ bodyFormat: 'feishu-card' }));
  assert.deepEqual(created.errors, []);
  assert.equal(normalizedValue(created).config.bodyFormat, 'feishu-card');
  assert.equal(normalizedValue(created).config.bodyTemplate, undefined);

  const kept = normalize(webhookInput({ name: '改名' }), normalizedValue(created));
  assert.deepEqual(kept.errors, []);
  assert.equal(normalizedValue(kept).config.bodyFormat, 'feishu-card');

  for (const bad of ['feishu-card ', 'FEISHU-CARD', 'feishu_card', 'xml']) {
    const result = normalize(webhookInput({ bodyFormat: bad }));
    assert.ok(result.errors.includes('请求体格式不支持'), bad);
    assert.equal(normalizedValue(result).config.bodyFormat, 'standard', bad);
  }
});

test('公开投影：feishu-card 渠道回显 bodyFormat 且无模板', () => {
  const config = {
    type: 'webhook',
    url: 'https://hooks.example.test/a',
    bodyFormat: 'feishu-card',
  };
  const crypto = { decryptSecret: () => JSON.stringify(config) };
  const view = (publicChannel as PublicChannelSeam)(crypto, {
    id: 2,
    name: '卡片测试',
    type: 'webhook',
    enabled: 1,
    events: '["source_sync_failed"]',
    config_encrypted: 'cipher',
    last_test_at: '',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  });
  assert.ok(view);
  assert.equal(view.meta.bodyFormat, 'feishu-card');
  assert.equal(view.meta.hasBodyTemplate, false);
});

test('投递：feishu-card 卡片 body 按配置发送且签名覆盖卡片', async () => {
  const receiver = await startReceiver();
  try {
    for (const [index, impl] of DELIVERY_IMPLS.entries()) {
      const card = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
        channel: {
          type: 'webhook',
          config: { url: receiver.url, bodyFormat: 'feishu-card', signingSecret: SECRET },
        },
        payload: {
          eventType: 'service_recovered',
          objectName: '主机 A',
          title: '恢复',
          message: '服务恢复',
        },
      });
      assert.equal(card.ok, true, `impl ${index}`);
      const request = receiver.requests.at(-1);
      assert.ok(request, '必须收到卡片请求');
      const body = JSON.parse(request.body);
      assert.equal(body.msg_type, 'interactive');
      assert.equal(body.card.header.template, 'green');
      const timestamp = request.headers[TIMESTAMP_HEADER.toLowerCase()];
      const expected = createHmac('sha256', SECRET)
        .update(`${timestamp}.${request.body}`, 'utf8')
        .digest('hex');
      assert.equal(request.headers[SIGNATURE_HEADER.toLowerCase()], `sha256=${expected}`);
    }
  } finally {
    await receiver.close();
  }
});

test('公开投影：返回 bodyFormat 与是否已有模板，不返回模板原文', () => {
  const config = {
    type: 'webhook',
    url: 'https://hooks.example.test/a',
    bodyFormat: 'custom',
    bodyTemplate: TEMPLATE,
  };
  const crypto = { decryptSecret: () => JSON.stringify(config) };
  const view = (publicChannel as PublicChannelSeam)(crypto, {
    id: 1,
    name: '请求体测试',
    type: 'webhook',
    enabled: 1,
    events: '["source_sync_failed"]',
    config_encrypted: 'cipher',
    last_test_at: '',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  });
  assert.ok(view, '公开投影必须返回渠道视图');
  assert.equal(view.meta.bodyFormat, 'custom');
  assert.equal(view.meta.hasBodyTemplate, true);
  assert.ok(!JSON.stringify(view).includes('{{title}}'));
});

test('投递：飞书预设与自定义模板的 body 均按配置发送，签名基于原始 body', async () => {
  const receiver = await startReceiver();
  try {
    for (const [index, impl] of DELIVERY_IMPLS.entries()) {
      const feishu = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
        channel: {
          type: 'webhook',
          config: { url: receiver.url, bodyFormat: 'feishu' },
        },
        payload: {
          eventType: 'service_down',
          objectName: '主机 A',
          title: '标题',
          message: '正文',
        },
      });
      assert.equal(feishu.ok, true, `impl ${index}`);
      const feishuRequest = receiver.requests.at(-1);
      assert.ok(feishuRequest, '必须收到飞书预置请求');
      const feishuBody = JSON.parse(feishuRequest.body);
      assert.deepEqual(feishuBody, { msg_type: 'text', content: { text: '标题\n正文' } });
    }

    const custom = await DELIVERY_IMPLS[0].deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: {
        type: 'webhook',
        config: {
          url: receiver.url,
          bodyFormat: 'custom',
          bodyTemplate: TEMPLATE,
          signingSecret: SECRET,
        },
      },
      payload: { eventType: 'service_down', objectName: '主机 A', title: '标题', message: '正文' },
    });
    assert.equal(custom.ok, true);
    const request = receiver.requests.at(-1);
    assert.ok(request, '必须收到自定义模板请求');
    const body = JSON.parse(request.body);
    assert.deepEqual(body, { text: '标题\n正文', event: 'service_down' });
    const timestamp = request.headers[TIMESTAMP_HEADER.toLowerCase()];
    const expected = createHmac('sha256', SECRET)
      .update(`${timestamp}.${request.body}`, 'utf8')
      .digest('hex');
    assert.equal(request.headers[SIGNATURE_HEADER.toLowerCase()], `sha256=${expected}`);
  } finally {
    await receiver.close();
  }
});
