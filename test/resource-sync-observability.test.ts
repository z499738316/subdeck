/*
 * 4.26.0 来源同步可观测性补齐（AC-04-3）：
 * - `source_error` 按固定枚举区分原因（格式/超限/零规则行/全部未知类型/不支持类型/网络/超时），
 *   不再折叠为单一文案；既有兜底三类文案逐字节保持；
 * - 同步失败分类（classifySyncFailure）产出固定 code/reason/httpStatus（供日志与通知）；
 * - 通知 syncErrorKind 对 validation_failed 归类「内容校验未通过」，不再误报「网络连接失败」，
 *   且优先按结构化字段判定（不依赖新文案是否碰巧含「超时/内网/HTTP」等子串）。
 * 临时 DATA_DIR + 注入 fetch 桩，0 真实外网；不真实外发通知。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedResource } from './helpers/b3b-seed.ts';
import { textResponse } from './helpers/b3b-resources-fixtures.ts';
import { HttpError } from '../src/infra/errors.js';
import {
  classifySyncFailure,
  syncFailureReasonText,
} from '../src/modules/b3b/resources/sync-reason.js';
import { buildSourceSyncFailurePayload } from '../src/modules/b6a/monitor-notify.js';
import { notifySourceSyncFailure } from '../src/modules/b6a/tasks.js';

type BaseContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = { statusCode: number; payload: string };
type Context = Omit<BaseContext, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: { ifMatch?: string | string[] },
  ) => Promise<HttpResult>;
};
type RouterFetch = ((url: unknown) => Promise<unknown>) & { calls: unknown[] };

function routerFetch(routes: Record<string, unknown>): RouterFetch {
  const calls: unknown[] = [];
  const fetchImpl = (async (url: unknown) => {
    calls.push(url);
    const key = String(url);
    for (const [prefix, value] of Object.entries(routes)) {
      if (key.startsWith(prefix)) return typeof value === 'function' ? value(key) : value;
    }
    const err = new HttpError(502, `上游服务错误：${key}`);
    throw err;
  }) as RouterFetch;
  fetchImpl.calls = calls;
  return fetchImpl;
}

function row(ctx: Context, id: number): Record<string, unknown> {
  return ctx.db.prepare('SELECT * FROM resources WHERE id = ?').get(id) as Record<string, unknown>;
}

async function seedWithSource(
  ctx: Context,
  overrides: Parameters<typeof seedResource>[1] = {},
): Promise<number> {
  return seedResource(ctx.db, {
    kind: 'rules',
    rule_type: 'proxy',
    content: 'DOMAIN-SUFFIX,old.example.test,PROXY\n',
    source_url: 'http://1.1.1.1/l1rm-sync-reason',
    source_auto_update: 1,
    ...overrides,
  });
}

/** 带 ifMatch（rev CAS）触发同步；返回响应。 */
async function syncNow(ctx: Context, id: number): Promise<HttpResult> {
  const before = row(ctx, id);
  return ctx.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: `"rev-${before.revision}"`,
  });
}

test('可观测性②：来源返回 HTML（生产 422 最可能形态）→ content_invalid 且 fail-closed', async (t) => {
  // 生产 16:32 失败的 422 链路复现：防爬 HTML 页 → looksLikeHtml → 422 validation_failed。
  const fetch = routerFetch({
    'http://1.1.1.1/fixture-a': textResponse(
      '<!DOCTYPE html><html><head><title>Verifying</title></head><body>checking browser</body></html>',
    ),
  });
  const base = (await createB3bApp({ fetchImpl: fetch })) as Context;
  t.after(() => closeB3b(base));
  const ctx = base as Context;
  const id = await seedWithSource(ctx, { source_url: 'http://1.1.1.1/fixture-a' });
  const res = await syncNow(ctx, id);
  assert.equal(res.statusCode, 422);
  assert.equal(json(res).error.code, 'validation_failed');
  assert.ok(Array.isArray(json(res).error.fieldErrors), '422 仍带 fieldErrors（形状不变）');
  const after = row(ctx, id);
  assert.equal(after.content, 'DOMAIN-SUFFIX,old.example.test,PROXY\n', 'fail-closed 保留旧内容');
  assert.equal(after.source_error, '来源内容格式不合法或超过限制');
});

test('可观测性②：校验细分矩阵——不同失败原因的 source_error 文案可区分', async (t) => {
  const big = 'x'.repeat(4 * 1024 * 1024 + 16);
  const fetch = routerFetch({
    'http://1.1.1.1/html': textResponse('<!DOCTYPE html><html><body>page</body></html>'),
    'http://1.1.1.1/too-big': textResponse(big),
    'http://1.1.1.1/empty-book': textResponse('[]'),
    'http://1.1.1.1/timeout': () => {
      throw new HttpError(504, '上游服务超时', { code: 'timeout' });
    },
    'http://1.1.1.1/network': () => {
      throw new TypeError('fetch failed http://1.1.1.1/internal-path');
    },
  });
  const base = (await createB3bApp({ fetchImpl: fetch })) as Context;
  t.after(() => closeB3b(base));
  const ctx = base as Context;
  const texts: string[] = [];
  const probe = async (
    slug: string,
    sourceUrl: string,
    status: number,
    expected: string,
    extra: Parameters<typeof seedWithSource>[1] = {},
  ) => {
    const id = await seedWithSource(ctx, { slug, source_url: sourceUrl, ...extra });
    const res = await syncNow(ctx, id);
    assert.equal(res.statusCode, status, slug);
    assert.equal(row(ctx, id).source_error, expected, `${slug} 失败原因文案`);
    texts.push(expected);
  };
  await probe('obs-html', 'http://1.1.1.1/html', 422, '来源内容格式不合法或超过限制');
  await probe('obs-big', 'http://1.1.1.1/too-big', 422, '来源内容超过大小限制');
  await probe('obs-empty-book', 'http://1.1.1.1/empty-book', 422, '来源内容没有可用的规则行', {
    kind: 'legado_book_source',
    rule_type: '',
    content: JSON.stringify([{ bookSourceName: 'Old', bookSourceUrl: 'https://old.example.test' }]),
  });
  await probe('obs-timeout', 'http://1.1.1.1/timeout', 504, '源请求失败：超时');
  await probe('obs-network', 'http://1.1.1.1/network', 502, '源请求失败：网络或上游异常');
  // 脱敏：source_error 固定模板，不含 URL/正文片段且不超过 200 字符
  for (const text of texts) {
    assert.ok(!text.includes('http://'), text);
    assert.ok(text.length <= 200, text);
  }
});

test('可观测性①：classifySyncFailure 产出固定 code/reason/httpStatus（供后台日志字段）', () => {
  const e = (status: number, code?: string, reason?: string, message?: string) =>
    new HttpError(status, message ?? 'err', { code, reason });
  assert.deepEqual(classifySyncFailure(e(422, 'validation_failed', 'unknown_content')), {
    code: 'validation_failed',
    reason: 'unknown_content',
    httpStatus: 422,
  });
  assert.deepEqual(classifySyncFailure(e(422, 'validation_failed')), {
    code: 'validation_failed',
    reason: 'content_invalid',
    httpStatus: 422,
  });
  assert.deepEqual(classifySyncFailure(e(504, 'timeout')), {
    code: 'timeout',
    reason: 'timeout',
    httpStatus: 504,
  });
  assert.deepEqual(classifySyncFailure(e(500, 'upstream_error')).reason, 'http_status');
  assert.deepEqual(classifySyncFailure(new TypeError('fetch failed')), {
    code: '',
    reason: 'network',
    httpStatus: null,
  });
  // 422 细分枚举全覆盖
  for (const reason of ['content_invalid', 'content_too_large', 'no_rules', 'unknown_content']) {
    const info = classifySyncFailure(e(422, 'validation_failed', reason));
    assert.equal(info.reason, reason);
    assert.notEqual(syncFailureReasonText(e(422, 'validation_failed', reason)), '');
  }
  // 文案互异（不再折叠为同一句）
  const texts = ['content_invalid', 'content_too_large', 'no_rules', 'unknown_content'].map(
    (reason) => syncFailureReasonText(e(422, 'validation_failed', reason)),
  );
  assert.equal(new Set(texts).size, 4, texts.join(' | '));
});

test('可观测性①：notifySourceSyncFailure 日志带固定 code/reason 且经 errText 脱敏', () => {
  const logs: Array<{ msg: unknown; fields: unknown }> = [];
  const ctx = {
    log: { warn: (msg: unknown, fields: unknown) => logs.push({ msg, fields }) },
  } as never;
  notifySourceSyncFailure(
    ctx,
    { id: 9, name: 'r', kind: 'rules', source_url: 'http://1.1.1.1/x' } as never,
    new HttpError(422, '请求参数校验未通过 http://1.1.1.1/secret-path', {
      code: 'validation_failed',
      reason: 'no_rules',
      fieldErrors: [],
    }),
  );
  assert.equal(logs.length, 1);
  assert.equal(logs[0].msg, '资源自动同步失败');
  const fields = logs[0].fields as Record<string, unknown>;
  assert.equal(fields.id, 9);
  assert.equal(fields.code, 'validation_failed');
  assert.equal(fields.reason, 'no_rules');
  assert.equal(fields.httpStatus, 422);
  const serialized = JSON.stringify(fields);
  assert.equal(serialized.includes('http://'), false, '日志字段不得含 URL');
  assert.ok(String(fields.error).length <= 200, '错误文本经 errText 截断 200');
});

test('可观测性③：通知对 validation_failed 归类「内容校验未通过」，不再误报网络连接失败', () => {
  // 生产 422 实际形态：422 + validation_failed + unknown_content，message 不含「超时/内网/HTTP」等子串
  const payload = buildSourceSyncFailurePayload(
    { id: 4, name: '资源', kind: 'rules', source_url: 'http://1.1.1.1/x' },
    new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      reason: 'unknown_content',
      fieldErrors: [],
    }),
  );
  assert.equal(payload.eventType, 'source_sync_failed');
  assert.ok(payload.message.includes('来源内容全部是未知格式的行'), payload.message);
  assert.ok(!payload.message.includes('网络连接失败'), payload.message);

  // validation_failed 各细分
  for (const [reason, label] of [
    ['content_invalid', '内容校验未通过'],
    ['content_too_large', '来源内容超过大小限制'],
    ['no_rules', '来源内容没有可用的规则行'],
    ['unknown_content', '来源内容全部是未知格式的行'],
  ] as const) {
    const p = buildSourceSyncFailurePayload(
      { id: 1, name: 'r', kind: 'rules', source_url: '' },
      new HttpError(422, '请求参数校验未通过', { code: 'validation_failed', reason }),
    );
    assert.ok(p.message.includes(label), `${reason}: ${p.message}`);
    assert.ok(!p.message.includes('网络连接失败'));
  }

  // 结构化优先：422 文案碰巧含「HTTP」也不落 http_4xx；504 仍归超时
  const tricky = buildSourceSyncFailurePayload(
    { id: 2, name: 'r', kind: 'rules', source_url: '' },
    new HttpError(422, '请求参数校验未通过 HTTP 999', { code: 'validation_failed' }),
  );
  assert.ok(tricky.message.includes('内容校验未通过'), tricky.message);
  const timeout = buildSourceSyncFailurePayload(
    { id: 3, name: 'r', kind: 'rules', source_url: '' },
    new HttpError(504, '上游服务超时', { code: 'timeout' }),
  );
  assert.ok(timeout.message.includes('请求超时'), timeout.message);

  // 非 HttpError 兜底（既有子串匹配语义保持）
  const legacy = buildSourceSyncFailurePayload(
    { id: 5, name: 'r', kind: 'rules', source_url: '' },
    new TypeError('fetch failed'),
  );
  assert.ok(legacy.message.includes('网络连接失败'), legacy.message);
});
