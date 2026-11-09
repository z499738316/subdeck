import assert from 'node:assert/strict';
import test from 'node:test';

import { sendError, sendJson, sendText } from '../src/http/response.js';

function createResponse() {
  const state = { status: null, headers: null, body: null };
  const res = {
    writeHead(status, headers) {
      state.status = status;
      state.headers = headers;
    },
    end(body) {
      state.body = body;
    },
  };
  return { res, state };
}

test('sendJson：200 响应写入 JSON、字节长度与 no-store', () => {
  const { res, state } = createResponse();
  sendJson(res, 200, { ok: true, name: '中文' });

  assert.equal(state.status, 200);
  assert.equal(state.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(state.headers['Content-Length'], Buffer.byteLength(state.body));
  assert.equal(state.headers['Content-Length'], Buffer.byteLength('{"ok":true,"name":"中文"}'));
  assert.equal(state.headers['Cache-Control'], 'no-store');
  assert.deepEqual(JSON.parse(state.body), { ok: true, name: '中文' });
});

test('sendJson：201 与自定义头保留（覆盖默认、追加新头）', () => {
  const { res, state } = createResponse();
  sendJson(res, 201, { id: 7 }, { 'X-Custom': 'yes', 'Cache-Control': 'max-age=60' });

  assert.equal(state.status, 201);
  assert.equal(state.headers['X-Custom'], 'yes');
  assert.equal(state.headers['Cache-Control'], 'max-age=60');
  assert.equal(state.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(state.headers['Content-Length'], Buffer.byteLength(state.body));
});

test('sendText：404 返回纯文本且按字节计算长度', () => {
  const { res, state } = createResponse();
  sendText(res, 404, '未找到');

  assert.equal(state.status, 404);
  assert.equal(state.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(state.headers['Content-Length'], Buffer.byteLength('未找到'));
  assert.equal(state.headers['Cache-Control'], 'no-store');
  assert.equal(state.body, '未找到');
});

test('sendError：错误 body 形状正确且不含堆栈', () => {
  const { res, state } = createResponse();
  sendError(res, 400, '参数错误', {
    code: 'invalid_parameter',
    errors: ['x'],
    field: 'name',
  });

  assert.equal(state.status, 400);
  assert.equal(state.headers['Content-Type'], 'application/json; charset=utf-8');
  const body = JSON.parse(state.body);
  assert.deepEqual(body, {
    error: {
      message: '参数错误',
      code: 'invalid_parameter',
      errors: ['x'],
      field: 'name',
    },
  });
  assert.equal('stack' in body.error, false);
});

test('sendJson：默认响应头包含 X-Content-Type-Options: nosniff', () => {
  const { res, state } = createResponse();
  sendJson(res, 200, { ok: true });

  assert.equal(state.headers['X-Content-Type-Options'], 'nosniff');
});

test('sendText：默认响应头包含 X-Content-Type-Options: nosniff', () => {
  const { res, state } = createResponse();
  sendText(res, 200, 'ok');

  assert.equal(state.headers['X-Content-Type-Options'], 'nosniff');
});

test('sendError：通过 sendJson 继承 X-Content-Type-Options: nosniff', () => {
  const { res, state } = createResponse();
  sendError(res, 500, '服务器错误');

  assert.equal(state.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(state.headers['Cache-Control'], 'no-store');
});

test('sendJson：自定义头可覆盖默认 nosniff 并追加新头，Content-Length 仍准确', () => {
  const { res, state } = createResponse();
  sendJson(
    res,
    200,
    { ok: true, name: '中文' },
    { 'X-Content-Type-Options': 'custom-value', 'X-Custom': 'yes' },
  );

  assert.equal(state.headers['X-Content-Type-Options'], 'custom-value');
  assert.equal(state.headers['X-Custom'], 'yes');
  assert.equal(state.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(state.headers['Content-Length'], Buffer.byteLength(state.body));
  assert.equal(state.headers['Content-Length'], Buffer.byteLength('{"ok":true,"name":"中文"}'));
});

test('sendText：自定义头可追加 X-Custom，Content-Length 仍准确', () => {
  const { res, state } = createResponse();
  sendText(res, 200, '纯文本', { 'X-Custom': 'yes' });

  assert.equal(state.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(state.headers['X-Custom'], 'yes');
  assert.equal(state.headers['Content-Length'], Buffer.byteLength(state.body));
  assert.equal(state.headers['Content-Length'], Buffer.byteLength('纯文本'));
});
