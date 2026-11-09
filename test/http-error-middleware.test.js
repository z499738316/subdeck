import assert from 'node:assert/strict';
import test from 'node:test';

import { HttpError } from '../src/errors.js';
import { createLogger } from '../src/infra/logger.js';
import { withErrorHandler } from '../src/http/middleware/error.js';

function createRequest(overrides = {}) {
  return { method: 'GET', url: '/api/resources', headers: {}, ...overrides };
}

function createResponse(headersSent = false) {
  const state = {
    status: null,
    headers: null,
    body: null,
    writeHeadCalls: 0,
    endCalls: 0,
  };
  const res = {
    headersSent,
    writeHead(status, headers) {
      state.status = status;
      state.headers = headers;
      state.writeHeadCalls += 1;
      this.headersSent = true;
    },
    end(body) {
      state.body = body;
      state.endCalls += 1;
      this.headersSent = true;
    },
  };
  return { res, state };
}

function createSink() {
  const lines = [];
  return { lines, sink: (line) => lines.push(line) };
}

test('withErrorHandler：同步 HttpError 保留状态码与 extra', async () => {
  const { res, state } = createResponse();
  const handler = () => {
    throw new HttpError(404, '资源不存在', { code: 'not_found' });
  };

  await withErrorHandler(handler)(createRequest(), res);

  assert.equal(state.status, 404);
  assert.deepEqual(JSON.parse(state.body), {
    error: { message: '资源不存在', code: 'not_found' },
  });
});

test('withErrorHandler：async reject 的 HttpError 同样被捕获', async () => {
  const { res, state } = createResponse();
  const handler = async () => {
    throw new HttpError(409, '冲突', { code: 'conflict' });
  };

  await withErrorHandler(handler)(createRequest(), res);

  assert.equal(state.status, 409);
  assert.deepEqual(JSON.parse(state.body), {
    error: { message: '冲突', code: 'conflict' },
  });
});

test('withErrorHandler：未知错误只返回通用 500 消息，不泄漏原文', async () => {
  for (const thrown of [new Error('boom at /data/secret.db'), 'string failure']) {
    const { res, state } = createResponse();
    const handler = () => {
      throw thrown;
    };

    await withErrorHandler(handler)(createRequest(), res);

    assert.equal(state.status, 500);
    assert.deepEqual(JSON.parse(state.body), { error: { message: '服务器内部错误' } });
    assert.equal(state.body.includes('boom'), false);
    assert.equal(state.body.includes('/data'), false);
  }
});

test('withErrorHandler：NODE_ENV=production 下行为一致', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const { res, state } = createResponse();
    const handler = () => {
      throw new Error('production boom');
    };

    await withErrorHandler(handler)(createRequest(), res);

    assert.equal(state.status, 500);
    assert.deepEqual(JSON.parse(state.body), { error: { message: '服务器内部错误' } });
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('withErrorHandler：未知错误恰好记录 1 条诊断日志', async () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  const { res, state } = createResponse();
  const handler = () => {
    throw new Error('boom at /data/secret.db');
  };

  await withErrorHandler(handler, { logger, module: 'resources' })(
    createRequest({ requestId: 'req-42', url: '/api/resources' }),
    res,
  );

  assert.equal(state.status, 500);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'error');
  assert.equal(record.requestId, 'req-42');
  assert.equal(record.module, 'resources');
  assert.equal(record.context.method, 'GET');
  assert.equal(record.context.path, '/api/resources');
  assert.equal(record.context.message, 'boom at /data/secret.db');
  assert.equal(record.context.stack.includes('boom at /data/secret.db'), true);
});

test('withErrorHandler：requestId 可从 x-request-id 请求头读取', async () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  const { res } = createResponse();
  const handler = () => {
    throw new Error('header request id');
  };

  await withErrorHandler(handler, { logger })(
    createRequest({ headers: { 'x-request-id': 'req-header-1' } }),
    res,
  );

  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).requestId, 'req-header-1');
});

test('withErrorHandler：HttpError 不写 error 级日志', async () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  const { res } = createResponse();
  const handler = () => {
    throw new HttpError(400, '参数错误');
  };

  await withErrorHandler(handler, { logger })(createRequest(), res);

  assert.equal(lines.length, 0);
});

test('withErrorHandler：headersSent 时不写响应也不抛异常', async () => {
  const { res, state } = createResponse(true);
  const handler = () => {
    throw new Error('late failure');
  };

  await withErrorHandler(handler)(createRequest(), res);

  assert.equal(state.writeHeadCalls, 0);
  assert.equal(state.endCalls, 0);
  assert.equal(state.status, null);
});
