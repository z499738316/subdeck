/*
 * PAT 脱敏（06-decision-03）：日志/审计/错误体/投递记录/访问日志的任何输出
 * 都不出现裸 `pat_` + 48 位令牌；覆盖纯文本、URL/query、header 与非 PAT 前缀。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { safeDetail, truncate } from '../src/infra/access-log-detail.js';
import { createLogger } from '../src/infra/logger.js';
import { sanitizeUserAgent } from '../src/http/fastify/access-log.js';
import { sanitizeText } from '../src/http/fastify/text.js';
import { createAccessLogSink } from '../src/modules/b6a/access-log.js';
import { sanitizeReason } from '../src/modules/b3b/notifications/delivery.js';
import { sanitizeAccessPath, sanitizeAccessVariant } from '../src/shared/access-path.js';
import { redactPatTokens } from '../src/shared/pat-redact.js';
import { auditRows, createPatContext } from './helpers/pat-app.ts';

const TOKEN = `pat_${'A1b2C3d4E5f6G7h8'.repeat(3)}`;
const OTHER = `pat_${'Z9y8X7w6V5u4T3s2'.repeat(3)}`;

test('redactPatTokens：裸 PAT 全量替换，github_pat_ 与短串不误伤', () => {
  assert.equal(redactPatTokens(`a ${TOKEN} b ${OTHER}`), 'a pat_[REDACTED] b pat_[REDACTED]');
  const github = `github_pat_${'A'.repeat(48)}`;
  assert.equal(redactPatTokens(github), github);
  assert.equal(redactPatTokens('pat_short'), 'pat_short');
  assert.equal(redactPatTokens(''), '');
  assert.equal(redactPatTokens(undefined), undefined);
});

test('错误体文本：URL/query 与 Authorization header 中的 PAT 被脱敏', () => {
  const text = sanitizeText(
    `GET https://example.test/x?access_token=${TOKEN} Authorization: Bearer ${OTHER}`,
  );
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes(OTHER), false);
  assert.match(text, /pat_\[REDACTED\]/);
});

test('审计 detail/target_name：safeDetail 与 truncate 脱敏', () => {
  const detail = safeDetail({ url: `https://example.test/?token=${TOKEN}`, note: TOKEN });
  assert.equal(detail.includes(TOKEN), false);
  assert.match(detail, /pat_\[REDACTED\]/);
  assert.equal(truncate(TOKEN, 200), 'pat_[REDACTED]');
  assert.equal(truncate(`name-${TOKEN}`, 200), 'name-pat_[REDACTED]');
});

test('投递记录原因：URL 去除且 PAT 脱敏', () => {
  const reason = sanitizeReason(`发送失败 https://hook.example.test/?token=${TOKEN} ${OTHER}`);
  assert.equal(reason.includes(TOKEN), false);
  assert.equal(reason.includes(OTHER), false);
  assert.match(reason, /\[url\]/);
  assert.match(reason, /pat_\[REDACTED\]/);
});

test('访问日志 path/variant/user-agent：裸 PAT 不落记录', () => {
  assert.equal(sanitizeAccessPath(`/api/x/${TOKEN}?token=${OTHER}`), '/api/x/pat_[REDACTED]');
  assert.equal(sanitizeAccessVariant(TOKEN).includes(TOKEN), false);
  assert.equal(sanitizeUserAgent(`UA ${TOKEN}`), 'UA pat_[REDACTED]');
});

test('日志：URL/query/header 文本中的 PAT 也不落盘', () => {
  const lines: unknown[] = [];
  const sink = (line: string) => lines.push(JSON.parse(line));
  createLogger({ sink }).info(
    `GET https://hook.invalid/x?access_token=${TOKEN} Authorization: Bearer ${OTHER}`,
  );
  const text = JSON.stringify(lines);
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes(OTHER), false);
});

test('审计落库：资源名中的裸 PAT 被替换', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: TOKEN,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,redact.example.test,PROXY\n',
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const row = auditRows(ctx.db, 'resource.create').at(0);
  assert.ok(row, '缺少 resource.create 审计');
  assert.equal(row.target_name, 'pat_[REDACTED]');
  assert.equal(JSON.stringify(row.detail).includes(TOKEN), false);
});

test('访问日志落库：target_name/slug/variant/user-agent 中的裸 PAT 被替换', async (t) => {
  const ctx = await createPatContext(t);
  // 有界队列：入队后显式 flush 落库（W1-2）。
  const sink = createAccessLogSink(ctx.db);
  sink({
    createdAt: new Date().toISOString(),
    method: 'GET',
    path: '/public/redact',
    status: 200,
    bytes: 0,
    durationMs: 0,
    ip: '127.0.0.1',
    userAgent: TOKEN,
    requestId: 'redact',
    firstByteMs: null,
    context: { targetName: TOKEN, slug: TOKEN, variant: OTHER },
  });
  sink.flush();
  const row = ctx.db
    .prepare(
      'SELECT target_name, slug, variant, user_agent FROM access_logs ORDER BY id DESC LIMIT 1',
    )
    .get();
  const text = JSON.stringify(row);
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes(OTHER), false);
  assert.match(text, /pat_\[REDACTED\]/);
});
