import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'http-test-gateway-token';
const UPSTREAM_KEY = 'http-test-upstream-key';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-http-test-'));

let mock = null;
let mockPort = 0;
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
const requests = [];
let upstreamMode = 'ok';

function sendJson(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function gateway(pathname, { method = 'GET', headers = {}, body, slug = 'http-ai' } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  const response = await fetch(`${base}/cc/${slug}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

test.before(async () => {
  mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });

      if (req.url === '/v1/messages/count_tokens') {
        if (upstreamMode === 'reject-thinking-disabled' && body?.thinking?.type === 'disabled') {
          sendJson(res, 400, {
            error: { message: 'thinking.type.disabled is not supported for this model' },
          });
          return;
        }
        if (upstreamMode === 'count-invalid') {
          sendJson(res, 200, { input_tokens: null });
          return;
        }
        sendJson(res, 200, { input_tokens: 231 });
        return;
      }

      if (req.url === '/v1/messages') {
        if (upstreamMode === 'reject-thinking-disabled' && body?.thinking?.type === 'disabled') {
          sendJson(res, 400, {
            error: { message: 'thinking.type.disabled is not supported for this model' },
          });
          return;
        }
        if (upstreamMode === 'bad-request') {
          sendJson(res, 400, {
            error: { message: 'upstream rejected params sk-should-not-leak' },
          });
          return;
        }
        if (upstreamMode === 'ok-error') {
          sendJson(res, 200, {
            type: 'error',
            error: {
              type: 'api_error',
              message: `upstream body error sk-should-not-leak at http://127.0.0.1:${mockPort}`,
            },
          });
          return;
        }
        if (upstreamMode === 'sse-error-scalar') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('event: error\ndata: "sk-should-not-leak at 127.0.0.1"\n\n');
          return;
        }
        if (upstreamMode === 'sse-error-data-only-raw') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(`data: "sk-should-not-leak at ${origin}"\n\n`);
          return;
        }
        if (upstreamMode === 'sse-error-data-only-array') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify([{ error: { message: `sk-should-not-leak at ${origin}` } }])}\n\n`
          );
          return;
        }
        if (upstreamMode === 'sse-error-data-only-object') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({ delta: `sk-should-not-leak at ${origin}` })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'sse-error-data-only-error-field') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              error: {
                type: 'api_error',
                message: `data-only-error sk-should-not-leak at ${origin}`,
                token: 'sk-should-not-leak',
              },
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'sse-placeholder-error-message-typed') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `event: message\ndata: ${JSON.stringify({
              type: 'message',
              error: null,
              message: `placeholder-typed sk-should-not-leak at ${origin}`,
              token: 'sk-should-not-leak',
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'sse-unknown-text-secret') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            [
              `upstream proxy error sk-should-not-leak at ${origin}`,
              `: comment sk-should-not-leak at ${origin}`,
              `X-Secret: sk-should-not-leak at ${origin}`,
              ` data: {"type":"message_start","message":"sk-should-not-leak at ${origin}"}`,
              `{"error":"sk-should-not-leak at ${origin}"}`,
              '',
            ].join('\n\n')
          );
          return;
        }
        if (upstreamMode === 'sse-event-line-and-illegal-data') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            [
              `event: message_start sk-should-not-leak at ${origin}`,
              'data: {"type":"message_start","message":{"id":"msg_1"}}',
              '',
              'event: message_start',
              `data: ["sk-should-not-leak","${origin}"]`,
              '',
              'event: message_start',
              `data: upstream proxy error sk-should-not-leak at ${origin}`,
              '',
              'event: message_start',
              'data: [DONE]',
              `X-Secret: sk-should-not-leak at ${origin}`,
              '',
              'event: sk-should-not-leak',
              'data: {"type":"ping"}',
              '',
            ].join('\n')
          );
          return;
        }
        if (upstreamMode === 'sse-named-nonobject-data') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            [
              'event: message',
              `data: ["sk-should-not-leak","${origin}"]`,
              '',
              'event: message',
              `data: upstream proxy error sk-should-not-leak at ${origin}`,
              '',
            ].join('\n')
          );
          return;
        }
        if (upstreamMode === 'sse-mislabeled-json') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'api_error',
                message: `mislabeled sk-should-not-leak at ${origin}`,
              },
              token: 'sk-should-not-leak',
            })
          );
          return;
        }
        if (upstreamMode === 'sse-done-only') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('data: [DONE]\n\n');
          return;
        }
        if (upstreamMode === 'sse-keepalive-ping') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            [
              'event: message_start',
              'data: {"type":"message_start","message":{"id":"msg_ping","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}',
              '',
              'data: ping',
              '',
              'event: content_block_delta',
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}',
              '',
              'event: message_stop',
              'data: {"type":"message_stop"}',
              '',
            ].join('\n')
          );
          return;
        }
        if (upstreamMode === 'sse-success-placeholder-detail') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            [
              'event: message_start',
              'data: {"type":"message_start","message":{"id":"msg_placeholder","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}',
              '',
              'event: content_block_delta',
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"},"error":{"code":0,"detail":0}}',
              '',
              'event: message_delta',
              'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1},"error":{"code":0,"detail":false}}',
              '',
              'event: message_stop',
              'data: {"type":"message_stop"}',
              '',
            ].join('\n')
          );
          return;
        }
        if (upstreamMode === 'sse-named-done-no-blank') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_done","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}\n\n' +
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n' +
              'event: message\ndata: [DONE]'
          );
          return;
        }
        if (upstreamMode === 'null-error-nonstring-message') {
          const origin = `http://127.0.0.1:${mockPort}`;
          sendJson(res, 200, {
            error: { message: { detail: `boom sk-should-not-leak at ${origin}` } },
            token: 'sk-should-not-leak',
          });
          return;
        }
        if (upstreamMode === 'object-error-200') {
          const origin = `http://127.0.0.1:${mockPort}`;
          sendJson(res, 200, {
            object: 'error',
            type: 'BadRequestError',
            code: 400,
            message: `boom sk-should-not-leak at ${origin}`,
            token: 'sk-should-not-leak',
          });
          return;
        }
        if (upstreamMode === 'success-placeholder-detail') {
          sendJson(res, 200, {
            id: 'msg_mock',
            type: 'message',
            role: 'assistant',
            model: 'mock-model',
            content: [{ type: 'text', text: 'ok' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 5, output_tokens: 1 },
            error: { code: 0, detail: 0 },
          });
          return;
        }
        if (upstreamMode === 'success-null-error-message') {
          sendJson(res, 200, {
            type: 'message',
            role: 'assistant',
            model: 'mock-model',
            content: [{ type: 'text', text: 'hello' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
            error: null,
            message: 'status ok',
          });
          return;
        }
        if (upstreamMode === 'success-type-real-error') {
          const origin = `http://127.0.0.1:${mockPort}`;
          sendJson(res, 200, {
            id: 'msg_mock',
            type: 'message',
            role: 'assistant',
            model: 'mock-model',
            content: [{ type: 'text', text: 'should-not-show' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
            error: {
              type: 'api_error',
              message: `boom sk-should-not-leak at ${origin}`,
            },
            message: 'status ok',
          });
          return;
        }
        if (upstreamMode === 'null-error-message') {
          const origin = `http://127.0.0.1:${mockPort}`;
          sendJson(res, 200, {
            error: null,
            message: `null-error sk-should-not-leak at ${origin}`,
          });
          return;
        }
        if (upstreamMode === 'sse-error-plain-event' || upstreamMode === 'sse-error-empty-event') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            upstreamMode === 'sse-error-plain-event'
              ? 'event: error\ndata: plain boom sk-should-not-leak\n\n'
              : 'event: error\n\n'
          );
          return;
        }
        if (upstreamMode === 'sse-error-event-mixed-case') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `event: Error\ndata: ${JSON.stringify({
              type: 'Error',
              message: `mixed-case sk-should-not-leak at ${origin}`,
              token: 'sk-should-not-leak',
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'sse-ok-cr') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            'event: message_start\rdata: {"type":"message_start","message":{"id":"msg_cr","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}\r\r' +
              'event: content_block_delta\rdata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\r\r' +
              'event: message_stop\rdata: {"type":"message_stop"}\r\r'
          );
          return;
        }
        if (upstreamMode === 'sse-error-cr-only') {
          const origin = `http://127.0.0.1:${mockPort}`;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `event: error\rdata: ${JSON.stringify({
              type: 'error',
              error: {
                type: 'api_error',
                message: `cr-only sk-should-not-leak at ${origin}`,
                token: 'sk-should-not-leak',
              },
            })}\r\r`
          );
          return;
        }
        if (upstreamMode === 'sse-error-array' || upstreamMode === 'sse-error-nested' || upstreamMode === 'sse-error-data-only') {
          const origin = `http://127.0.0.1:${mockPort}`;
          let block;
          if (upstreamMode === 'sse-error-array') {
            block = `event: error\ndata: ${JSON.stringify({
              type: 'error',
              error: ['sk-should-not-leak', origin],
            })}\n\n`;
          } else if (upstreamMode === 'sse-error-nested') {
            block = `event: error\ndata: ${JSON.stringify({
              type: 'error',
              error: {
                type: 'api_error',
                message: `boom sk-should-not-leak at ${origin}`,
                upstream: origin,
                token: 'sk-should-not-leak',
              },
            })}\n\n`;
          } else {
            block = `data: ${JSON.stringify({
              type: 'error',
              error: {
                type: 'api_error',
                message: `data-only sk-should-not-leak at ${origin}`,
              },
            })}\n\n`;
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(block);
          return;
        }
        sendJson(res, 200, {
          id: 'msg_mock',
          type: 'message',
          role: 'assistant',
          model: 'mock-model',
          content: [{ type: 'text', text: 'pong' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 1 },
        });
        return;
      }

      if (req.url === '/v1/chat/completions') {
        const origin = `http://127.0.0.1:${mockPort}`;
        if (upstreamMode === 'chat-sse-error-event-only') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `event: error\ndata: ${JSON.stringify({
              message: `event-only sk-should-not-leak at ${origin}`,
              token: 'sk-should-not-leak',
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'chat-sse-error-scalar-event') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(`event: error\ndata: "sk-should-not-leak at ${origin}"\n\n`);
          return;
        }
        if (upstreamMode === 'chat-sse-error-null-message') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              error: null,
              message: `null-error sk-should-not-leak at ${origin}`,
              token: 'sk-should-not-leak',
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'chat-sse-error-done') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('event: error\ndata: [DONE]\n\n');
          return;
        }
        if (upstreamMode === 'chat-sse-error-true') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              choices: [],
              error: true,
              token: 'sk-should-not-leak',
              upstream: origin,
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'chat-sse-error-plain' || upstreamMode === 'chat-sse-error-empty') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            upstreamMode === 'chat-sse-error-plain'
              ? 'event: error\ndata: plain boom sk-should-not-leak\n\n'
              : 'event: error\n\n'
          );
          return;
        }
        if (upstreamMode === 'chat-sse-placeholder-error') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: 'A' } }],
              error: {},
            })}\n\n` +
              `data: ${JSON.stringify({
                choices: [{ index: 0, delta: { content: 'B' } }],
                error: { code: 0 },
              })}\n\n` +
              `data: ${JSON.stringify({
                choices: [{ index: 0, delta: { content: 'C' } }],
                error: { code: '0' },
              })}\n\n` +
              `data: ${JSON.stringify({
                choices: [{ index: 0, delta: { content: 'D' } }],
                error: { code: 0, detail: 0 },
              })}\n\n` +
              `data: ${JSON.stringify({
                choices: [{ index: 0, delta: { content: 'E' } }],
                error: { code: 0, detail: false },
              })}\n\n` +
              'data: [DONE]\n\n'
          );
          return;
        }
        if (upstreamMode === 'chat-success-type-real-error') {
          sendJson(res, 200, {
            id: 'chatcmpl-mock',
            object: 'chat.completion',
            type: 'chat.completion',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'should-not-show' },
                finish_reason: 'stop',
              },
            ],
            error: {
              type: 'api_error',
              message: `boom sk-should-not-leak at ${origin}`,
            },
            message: 'status ok',
          });
          return;
        }
        if (upstreamMode === 'chat-success-placeholder-detail') {
          sendJson(res, 200, {
            id: 'chatcmpl-mock',
            object: 'chat.completion',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'ok' },
                finish_reason: 'stop',
              },
            ],
            error: { code: 0, detail: false },
          });
          return;
        }
        if (upstreamMode === 'chat-success-null-error-message') {
          sendJson(res, 200, {
            id: 'chatcmpl-mock',
            object: 'chat.completion',
            type: 'chat.completion',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'hello' },
                finish_reason: 'stop',
              },
            ],
            error: null,
            message: 'status ok',
          });
          return;
        }
        if (upstreamMode === 'chat-null-error-message') {
          sendJson(res, 200, {
            error: null,
            message: `null-error sk-should-not-leak at ${origin}`,
          });
          return;
        }
        if (upstreamMode === 'chat-sse-error-type-only') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              type: 'error',
              message: `type-only sk-should-not-leak at ${origin}`,
              upstream: origin,
            })}\n\n`
          );
          return;
        }
        if (upstreamMode === 'chat-sse-named-nonobject-data') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `event: message\ndata: ["sk-should-not-leak","${origin}"]\n\n` +
              `event: message\ndata: upstream proxy error sk-should-not-leak at ${origin}\n\n`
          );
          return;
        }
        if (upstreamMode === 'chat-sse-named-nonjson') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `event: message\ndata: upstream proxy error sk-should-not-leak at ${origin}\n\n`
          );
          return;
        }
        if (upstreamMode === 'chat-sse-mislabeled-json') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            JSON.stringify({
              error: {
                message: `mislabeled sk-should-not-leak at ${origin}`,
              },
              token: 'sk-should-not-leak',
            })
          );
          return;
        }
        if (upstreamMode === 'chat-sse-done-only') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('data: [DONE]\n\n');
          return;
        }
        if (upstreamMode === 'chat-sse-keepalive-ping') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              id: 'chatcmpl-ping',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'first' }, finish_reason: null }],
            })}\n\n` +
              'data: ping\n\n' +
              `data: ${JSON.stringify({
                id: 'chatcmpl-ping',
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta: { content: 'second' }, finish_reason: null }],
              })}\n\n` +
              'data: [DONE]\n\n'
          );
          return;
        }
        if (upstreamMode === 'chat-sse-named-done-no-blank') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              id: 'chatcmpl-done',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }],
            })}\n\n` + 'event: message\ndata: [DONE]'
          );
          return;
        }
        if (upstreamMode === 'chat-object-error-200') {
          sendJson(res, 200, {
            object: 'error',
            type: 'BadRequestError',
            code: 400,
            message: `boom sk-should-not-leak at ${origin}`,
            token: 'sk-should-not-leak',
          });
          return;
        }
        if (upstreamMode === 'chat-error-message-object') {
          sendJson(res, 200, {
            error: { message: { detail: `boom sk-should-not-leak at ${origin}` } },
            token: 'sk-should-not-leak',
          });
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: null }],
          })}\n\ndata: [DONE]\n\n`
        );
        return;
      }

      sendJson(res, 404, { error: { message: 'not found' } });
    });
  });
  await listen(mock);
  mockPort = mock.address().port;

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });

  await waitForServer();

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: { username: 'httptest', password: 'http-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  assert.ok(cookie);

  const resource = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock Anthropic',
      slug: 'http-mock-anthropic',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        auth: 'x-api-key',
        allowPrivate: true,
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  // 管理端 API 返回的 ai 必须带上 thinkingPolicy（未提供时归一化为 auto），否则 UI 无法回显。
  assert.equal(resource.json.resource.ai.thinkingPolicy, 'auto');

  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI',
      slug: 'http-ai',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: { modelIds: [resource.json.resource.id], strategy: 'first', failover: false },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const openaiResource = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock OpenAI',
      slug: 'http-mock-openai',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        auth: 'bearer',
        allowPrivate: true,
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(openaiResource.response.status, 201, openaiResource.text);

  const openaiAggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI OpenAI',
      slug: 'http-ai-openai',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: {
        modelIds: [openaiResource.json.resource.id],
        strategy: 'first',
        failover: false,
      },
    },
  });
  assert.equal(openaiAggregate.response.status, 201, openaiAggregate.text);
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  if (mock) {
    mock.close();
    await new Promise((resolve) => mock.once('close', resolve));
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 下偶发文件锁，保留临时目录即可 */
  }
});

test.beforeEach(() => {
  upstreamMode = 'ok';
  requests.length = 0;
});

test('HTTP 网关：未认证请求也带 request-id', async () => {
  const result = await gateway('/v1/models');
  assert.equal(result.response.status, 401);
  assert.ok(result.response.headers.get('request-id'));
  assert.equal(
    result.response.headers.get('x-request-id'),
    result.response.headers.get('request-id')
  );
});

test('HTTP 网关：多认证头任一匹配，模型列表与详情可用', async () => {
  const models = await gateway('/v1/models', {
    headers: { 'x-api-key': 'wrong-key', authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(models.response.status, 200, models.text);
  assert.equal(models.json.data.length, 1);
  assert.equal(models.json.data[0].id, 'mock-model');
  assert.match(
    models.response.headers.get('access-control-expose-headers') || '',
    /request-id/
  );

  const detail = await gateway(`/v1/models/${encodeURIComponent('mock-model')}`, {
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(detail.response.status, 200, detail.text);
  assert.deepEqual(detail.json, models.json.data[0]);

  const missing = await gateway('/v1/models/missing-model', {
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(missing.response.status, 404);
  assert.ok(missing.response.headers.get('request-id'));
  assert.equal(
    missing.response.headers.get('x-request-id'),
    missing.response.headers.get('request-id')
  );

  const malformed = await gateway('/v1/models/%E0%A4%A', {
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(malformed.response.status, 400);

  const head = await gateway('/v1/models/mock-model', {
    method: 'HEAD',
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(head.response.status, 200);
  assert.equal(head.text, '');
});

test('HTTP 网关：OPTIONS 预检返回 204 和 request-id', async () => {
  const response = await fetch(`${base}/cc/http-ai/v1/models`, { method: 'OPTIONS' });
  assert.equal(response.status, 204);
  assert.ok(response.headers.get('request-id'));
});

test('HTTP 网关：405 响应也带 request-id', async () => {
  const result = await gateway('', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
  });
  assert.equal(result.response.status, 405, result.text);
  assert.equal(result.response.headers.get('allow'), 'GET, HEAD');
  assert.ok(result.response.headers.get('request-id'));
  assert.equal(
    result.response.headers.get('x-request-id'),
    result.response.headers.get('request-id')
  );
});

test('HTTP 网关：入口校验失败时不请求上游', async () => {
  const missingMax = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(missingMax.response.status, 400, missingMax.text);
  assert.match(missingMax.json.error.message, /max_tokens/);

  const conflict = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      thinking: { type: 'enabled', budget_tokens: 50 },
      tool_choice: { type: 'any' },
    },
  });
  assert.equal(conflict.response.status, 400, conflict.text);
  assert.match(conflict.json.error.message, /tool_choice/);
  assert.equal(requests.length, 0);
});

test('HTTP 网关：预算过小时补 disabled，显式设置保持原样', async () => {
  const baseMessage = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const message = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: baseMessage,
  });
  assert.equal(message.response.status, 200, message.text);
  assert.equal(message.json.type, 'message');
  assert.deepEqual(requests.at(-1).body.thinking, { type: 'disabled' });
  assert.equal(requests.at(-1).headers['x-api-key'], UPSTREAM_KEY);

  const explicit = { type: 'enabled', budget_tokens: 50 };
  const thinking = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...baseMessage, thinking: explicit },
  });
  assert.equal(thinking.response.status, 200, thinking.text);
  assert.deepEqual(requests.at(-1).body.thinking, explicit);
});

test('HTTP 网关：预算足够大时不注入 thinking，强制工具选择仍注入', async () => {
  const post = (body) =>
    gateway('/v1/messages', { method: 'POST', headers: { 'x-api-key': TOKEN }, body });

  // max_tokens 100 < 默认阈值 1024 → 补 disabled（上一条测试已覆盖，这里作为对照）。
  const small = await post({ model: 'client-model', max_tokens: 100, messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(small.response.status, 200, small.text);
  assert.deepEqual(requests.at(-1).body.thinking, { type: 'disabled' });

  // max_tokens 达到阈值 → 不注入，保留上游默认（客户端才能看到思考流）。
  const large = await post({ model: 'client-model', max_tokens: 1024, messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(large.response.status, 200, large.text);
  assert.equal(requests.at(-1).body.thinking, undefined);

  // 预算够大但强制工具选择 → 仍然注入：在默认开思考的中转类上游上于强制工具调用前
  // 抑制思考、省预算与时延。对真 Anthropic 上游结果中性（官方语义：强制工具选择下
  // 响应以工具调用开始、本就不返回思考块）。
  const forced = await post({
    model: 'client-model',
    max_tokens: 4096,
    messages: [{ role: 'user', content: 'hello' }],
    tool_choice: { type: 'any' },
  });
  assert.equal(forced.response.status, 200, forced.text);
  assert.deepEqual(requests.at(-1).body.thinking, { type: 'disabled' });
});

test('HTTP 网关：上游拒绝 thinking.disabled 时去掉字段重试，system role 正常透传', async () => {
  upstreamMode = 'reject-thinking-disabled';
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'system', content: 'mid-conversation instruction' },
    ],
  };
  const message = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(message.response.status, 200, message.text);
  assert.equal(message.json.type, 'message');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].body.thinking, { type: 'disabled' });
  assert.equal(requests[1].body.thinking, undefined);
  assert.deepEqual(requests[1].body.messages, body.messages);

  requests.length = 0;
  const count = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-access-token': TOKEN },
    body: { ...body, temperature: 0.7, top_p: 0.9, top_k: 5 },
  });
  assert.equal(count.response.status, 200, count.text);
  assert.deepEqual(count.json, { input_tokens: 231 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.thinking, undefined);
  assert.equal(requests[1].body.temperature, undefined);
  assert.equal(requests[1].body.top_p, undefined);
  assert.equal(requests[1].body.top_k, undefined);
});

test('HTTP 网关：count_tokens 转发并去掉生成参数，非法返回值回退本地估算', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    stream: true,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const count = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-access-token': TOKEN },
    body,
  });
  assert.equal(count.response.status, 200, count.text);
  assert.deepEqual(count.json, { input_tokens: 231 });
  assert.equal(requests.at(-1).url, '/v1/messages/count_tokens');
  assert.equal(requests.at(-1).body.max_tokens, undefined);
  assert.equal(requests.at(-1).body.stream, undefined);
  assert.deepEqual(requests.at(-1).body.thinking, { type: 'disabled' });

  upstreamMode = 'count-invalid';
  const fallback = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-access-token': TOKEN },
    body,
  });
  assert.equal(fallback.response.status, 200, fallback.text);
  assert.ok(fallback.json.input_tokens > 0);
});

test('HTTP 网关：上游 400 映射为 400 且不泄漏详情', async () => {
  upstreamMode = 'bad-request';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.equal(result.json.error.type, 'invalid_request_error');
  assert.doesNotMatch(result.text, /should-not-leak/);
});

test('HTTP 网关：上游 200 错误体映射为 502，SSE 标量错误回退通用文案', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  upstreamMode = 'ok-error';
  const bodyError = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(bodyError.response.status, 502, bodyError.text);
  assert.match(bodyError.json.error.message, /AI 上游返回错误响应/);
  assert.doesNotMatch(bodyError.text, /should-not-leak|127\.0\.0\.1/);

  upstreamMode = 'sse-error-scalar';
  const sse = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...body, stream: true },
  });
  assert.equal(sse.response.status, 200, sse.text);
  assert.match(sse.text, /上游流式响应返回错误/);
  assert.doesNotMatch(sse.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：SSE 错误数组/嵌套字段/无 event 行都完成脱敏', async () => {
  const base = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'sse-error-array';
  const arrayAnthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
  });
  assert.equal(arrayAnthropic.response.status, 200, arrayAnthropic.text);
  assert.match(arrayAnthropic.text, /上游流式响应返回错误/);
  assert.doesNotMatch(arrayAnthropic.text, /should-not-leak|127\.0\.0\.1/);

  const arrayOpenAi = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
  });
  assert.equal(arrayOpenAi.response.status, 200, arrayOpenAi.text);
  assert.match(arrayOpenAi.text, /上游流式响应返回错误/);
  assert.doesNotMatch(arrayOpenAi.text, /should-not-leak|127\.0\.0\.1/);

  upstreamMode = 'sse-error-nested';
  const nested = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
  });
  assert.equal(nested.response.status, 200, nested.text);
  assert.match(nested.text, /boom/);
  assert.doesNotMatch(nested.text, /should-not-leak|127\.0\.0\.1|"upstream"|"token"/);

  upstreamMode = 'sse-error-data-only';
  const dataOnly = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
  });
  assert.equal(dataOnly.response.status, 200, dataOnly.text);
  assert.match(dataOnly.text, /data-only/);
  assert.doesNotMatch(dataOnly.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：OpenAI 上游 event: error 帧与无 error 字段错误都完成脱敏', async () => {
  const base = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-error-event-only';
  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /event-only/);
  assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1|"token"/);

  upstreamMode = 'chat-sse-error-type-only';
  const typeOnly = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(typeOnly.response.status, 200, typeOnly.text);
  assert.match(typeOnly.text, /type-only/);
  assert.doesNotMatch(typeOnly.text, /should-not-leak|127\.0\.0\.1|"upstream"/);

  upstreamMode = 'chat-sse-error-null-message';
  const nullMessage = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(nullMessage.response.status, 200, nullMessage.text);
  assert.doesNotMatch(nullMessage.text, /should-not-leak|127\.0\.0\.1|"token"/);

  upstreamMode = 'chat-sse-error-scalar-event';
  const scalar = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(scalar.response.status, 200, scalar.text);
  assert.match(scalar.text, /\[redacted\]/);
  assert.doesNotMatch(scalar.text, /should-not-leak|127\.0\.0\.1/);

  // Anthropic 入站 → OpenAI 上游：event: error 帧转成 Anthropic SSE 后仍要脱敏。
  upstreamMode = 'chat-sse-error-event-only';
  const anthropicInbound = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
    slug: 'http-ai-openai',
  });
  assert.equal(anthropicInbound.response.status, 200, anthropicInbound.text);
  assert.match(anthropicInbound.text, /event: error/);
  assert.doesNotMatch(anthropicInbound.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：OpenAI 入站转 Anthropic 上游时识别无 event/type 的 data-only 错误帧', async () => {
  upstreamMode = 'sse-error-data-only-error-field';
  const result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /data-only-error/);
  assert.match(result.text, /\[DONE\]/);
  assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：error:null + 顶层 message 的错误体按 502 处理且不泄漏', async () => {
  upstreamMode = 'null-error-message';
  const anthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(anthropic.response.status, 502, anthropic.text);
  assert.doesNotMatch(anthropic.text, /should-not-leak|127\.0\.0\.1/);

  upstreamMode = 'chat-null-error-message';
  const openai = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
    },
    slug: 'http-ai-openai',
  });
  assert.equal(openai.response.status, 502, openai.text);
  assert.doesNotMatch(openai.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：正常 chunk 的 error:{} / {code:0} / {code:"0"} / {detail:0,false} 占位不会中断流', async () => {
  upstreamMode = 'chat-sse-placeholder-error';

  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /"content":"A"/);
  assert.match(passthrough.text, /"content":"B"/);
  assert.match(passthrough.text, /"content":"C"/);
  assert.match(passthrough.text, /"content":"D"/);
  assert.match(passthrough.text, /"content":"E"/);
  assert.doesNotMatch(passthrough.text, /上游流式响应返回错误/);

  const converted = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /"text":"A"/);
  assert.match(converted.text, /"text":"B"/);
  assert.match(converted.text, /"text":"C"/);
  assert.match(converted.text, /"text":"D"/);
  assert.match(converted.text, /"text":"E"/);
  assert.doesNotMatch(converted.text, /event: error/);
});

test('HTTP 网关：Anthropic 上游流式 chunk 中的 {code:0,detail:0/false} 占位不会中断流', async () => {
  upstreamMode = 'sse-success-placeholder-detail';

  const passthrough = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /"text":"ok"/);
  assert.doesNotMatch(passthrough.text, /event: error/);

  const converted = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /"content":"ok"/);
  assert.doesNotMatch(converted.text, /"error"/);
});

test('HTTP 网关：非流式成功响应中的 {code:0,detail:0/false} 占位不会误判为错误', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  upstreamMode = 'chat-success-placeholder-detail';
  let result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"ok"/);
  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"text":"ok"/);

  upstreamMode = 'success-placeholder-detail';
  result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"ok"/);
  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"text":"ok"/);
});

test('HTTP 网关：error:true 被当作错误并脱敏', async () => {
  upstreamMode = 'chat-sse-error-true';
  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /"error":/);
  assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1|"token"|"upstream"/);

  const converted = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /event: error/);
  assert.doesNotMatch(converted.text, /should-not-leak|127\.0\.0\.1|"token"|"upstream"/);
});

test('HTTP 网关：非 JSON 或空 data 的 event: error 不会被当成正常结束', async () => {
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  for (const mode of ['chat-sse-error-plain', 'chat-sse-error-empty', 'chat-sse-error-done']) {
    upstreamMode = mode;
    const passthrough = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: openaiBody,
      slug: 'http-ai-openai',
    });
    assert.equal(passthrough.response.status, 200, passthrough.text);
    assert.match(passthrough.text, /"error":/);
    assert.match(passthrough.text, /\[DONE\]/);
    assert.doesNotMatch(passthrough.text, /plain boom|should-not-leak/);

    const converted = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: anthropicBody,
      slug: 'http-ai-openai',
    });
    assert.equal(converted.response.status, 200, converted.text);
    assert.match(converted.text, /event: error/);
    assert.doesNotMatch(converted.text, /plain boom|should-not-leak/);
  }

  for (const mode of ['sse-error-plain-event', 'sse-error-empty-event']) {
    upstreamMode = mode;
    const converted = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: openaiBody,
    });
    assert.equal(converted.response.status, 200, converted.text);
    assert.match(converted.text, /"error":/);
    assert.match(converted.text, /\[DONE\]/);
    assert.doesNotMatch(converted.text, /plain boom|should-not-leak/);
  }
});

test('HTTP 网关：Anthropic 透传拦截无 event 行标量/数组与大小写错误事件', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  for (const mode of ['sse-error-data-only-raw', 'sse-error-data-only-array', 'sse-error-data-only-object']) {
    upstreamMode = mode;
    const result = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.match(result.text, /上游流式响应返回错误/);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/);
  }

  upstreamMode = 'sse-error-event-mixed-case';
  const mixed = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(mixed.response.status, 200, mixed.text);
  assert.match(mixed.text, /mixed-case/);
  assert.doesNotMatch(mixed.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：带 type/event 行的 error:null + message 按错误脱敏', async () => {
  upstreamMode = 'sse-placeholder-error-message-typed';

  const anthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(anthropic.response.status, 200, anthropic.text);
  assert.match(anthropic.text, /event: error/);
  assert.match(anthropic.text, /placeholder-typed/);
  assert.doesNotMatch(anthropic.text, /should-not-leak|127\.0\.0\.1|"token"/);

  const openai = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.match(openai.text, /"error":/);
  assert.match(openai.text, /placeholder-typed/);
  assert.doesNotMatch(openai.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：无 data 行的未知文本不会原样回显', async () => {
  upstreamMode = 'sse-unknown-text-secret';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /event: error/);
  assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：非流式成功响应附带 error:null + message 不会被误判为 502', async () => {
  upstreamMode = 'success-null-error-message';
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  const anthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(anthropic.response.status, 200, anthropic.text);
  assert.match(anthropic.text, /hello/);
  assert.doesNotMatch(anthropic.text, /AI 上游返回错误响应/);

  const openai = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.match(openai.text, /hello/);
});

test('HTTP 网关：event 名与非法 data 不会原样回显', async () => {
  upstreamMode = 'sse-event-line-and-illegal-data';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(result.response.status, 200, result.text);
  // 数组与纯文本 data 两块降级为错误；具名事件 + [DONE] 与其他流式路径
  // 一致，按结束标记重建（丢弃夹带的未知行），不再计为错误。
  assert.ok(
    (result.text.match(/event: error/g) || []).length >= 2,
    result.text
  );
  assert.match(result.text, /event: message_start\ndata: \[DONE\]/);
  assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：成功 type 附带真实 error 仍按 502 处理且不泄漏', async () => {
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const assertSafe502 = (result, label) => {
    assert.equal(result.response.status, 502, `${label}: ${result.text}`);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1|boom/, label);
    assert.doesNotMatch(result.text, /should-not-show/, label);
  };

  // 非流式：Anthropic 上游的同协议透传与 OpenAI 入站转换。
  upstreamMode = 'success-type-real-error';
  for (const [pathname, body] of [
    ['/v1/messages', anthropicBody],
    ['/v1/chat/completions', openaiBody],
  ]) {
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body,
      }),
      `anthropic upstream ${pathname}`
    );
  }

  // 非流式：OpenAI 上游的同协议透传与 Anthropic 入站转换。
  upstreamMode = 'chat-success-type-real-error';
  for (const [pathname, body] of [
    ['/v1/chat/completions', openaiBody],
    ['/v1/messages', anthropicBody],
  ]) {
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body,
        slug: 'http-ai-openai',
      }),
      `openai upstream ${pathname}`
    );
  }

  // 客户端请求流式、上游忽略 stream 返回普通 JSON：四条路径都要返回 502。
  const streamCases = [
    ['success-type-real-error', '/v1/messages', anthropicBody, 'http-ai'],
    ['success-type-real-error', '/v1/chat/completions', openaiBody, 'http-ai'],
    [
      'chat-success-type-real-error',
      '/v1/chat/completions',
      openaiBody,
      'http-ai-openai',
    ],
    [
      'chat-success-type-real-error',
      '/v1/messages',
      anthropicBody,
      'http-ai-openai',
    ],
  ];
  for (const [mode, pathname, body, slug] of streamCases) {
    upstreamMode = mode;
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body: { ...body, stream: true },
        slug,
      }),
      `stream ${mode} ${pathname}`
    );
  }
});

test('HTTP 网关：OpenAI 上游成功响应附带 error:null + message 不会被误判为 502', async () => {
  upstreamMode = 'chat-success-null-error-message';
  for (const [pathname, body] of [
    [
      '/v1/chat/completions',
      { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
    ],
    [
      '/v1/messages',
      {
        model: 'client-model',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'hello' }],
      },
    ],
  ]) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
      slug: 'http-ai-openai',
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /hello/, pathname);
  }
});

test('HTTP 网关：OpenAI 入站 + Anthropic 上游的 data-only 未知帧降级为错误', async () => {
  for (const mode of [
    'sse-error-data-only-raw',
    'sse-error-data-only-array',
    'sse-error-data-only-object',
  ]) {
    upstreamMode = mode;
    const result = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: {
        model: 'client-model',
        messages: [{ role: 'user', content: 'hello' }],
        stream: true,
      },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.match(result.text, /"error"/, mode);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/, mode);
  }
});

test('HTTP 网关：OpenAI 具名事件的非对象/非 JSON data 不会静默成功', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  for (const mode of ['chat-sse-named-nonobject-data', 'chat-sse-named-nonjson']) {
    upstreamMode = mode;
    const passthrough = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: openaiBody,
      slug: 'http-ai-openai',
    });
    assert.equal(passthrough.response.status, 200, `${mode}: ${passthrough.text}`);
    assert.match(passthrough.text, /"error"/, mode);
    assert.match(passthrough.text, /data: \[DONE\]/, mode);
    assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1/, mode);

    const converted = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: anthropicBody,
      slug: 'http-ai-openai',
    });
    assert.equal(converted.response.status, 200, `${mode}: ${converted.text}`);
    assert.match(converted.text, /event: error/, mode);
    assert.doesNotMatch(converted.text, /should-not-leak|127\.0\.0\.1/, mode);
  }
});

test('HTTP 网关：Anthropic 上游具名事件的非对象/非 JSON data 会降级', async () => {
  upstreamMode = 'sse-named-nonobject-data';
  const converted = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /"error"/);
  assert.doesNotMatch(converted.text, /should-not-leak|127\.0\.0\.1/);

  const passthrough = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /event: error/);
  assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：只有 [DONE] 的空流不会被误判为错误', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-done-only';
  let result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);

  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /event: error/);
  assert.match(result.text, /message_stop/);

  upstreamMode = 'sse-done-only';
  result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);
});

test('HTTP 网关：data: ping 心跳不会截断正常流', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  // OpenAI 上游：Anthropic→OpenAI 转换与 OpenAI 透传两条路径。
  upstreamMode = 'chat-sse-keepalive-ping';
  for (const [pathname, body] of [
    ['/v1/messages', anthropicBody],
    ['/v1/chat/completions', openaiBody],
  ]) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
      slug: 'http-ai-openai',
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /first/, pathname);
    assert.match(result.text, /second/, pathname);
    assert.doesNotMatch(result.text, /"error"|event: error/, pathname);
  }

  // Anthropic 上游：原始透传与 Anthropic→OpenAI 转换两条路径。
  upstreamMode = 'sse-keepalive-ping';
  for (const [pathname, body] of [
    ['/v1/messages', anthropicBody],
    ['/v1/chat/completions', openaiBody],
  ]) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /hello/, pathname);
    assert.doesNotMatch(result.text, /"error"|event: error/, pathname);
  }
});

test('HTTP 网关：尾部具名事件 + [DONE] 缺少结尾空行时正常结束', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-named-done-no-blank';
  let result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"ok"/);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);

  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /event: error/);
  assert.match(result.text, /message_stop/);

  upstreamMode = 'sse-named-done-no-blank';
  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"text":"hi"/);
  assert.doesNotMatch(result.text, /event: error/);
  assert.match(result.text, /data: \[DONE\]/);

  result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"hi"/);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);
});

test('HTTP 网关：误标为 SSE 的 JSON 错误体不会静默成空成功', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-mislabeled-json';
  for (const [pathname, body, slug] of [
    ['/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['/v1/messages', anthropicBody, 'http-ai-openai'],
  ]) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
      slug,
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /"error"|event: error/, pathname);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/, pathname);
  }

  upstreamMode = 'sse-mislabeled-json';
  const anthropicPassthrough = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
  });
  assert.equal(anthropicPassthrough.response.status, 200, anthropicPassthrough.text);
  assert.match(anthropicPassthrough.text, /event: error/);
  assert.doesNotMatch(anthropicPassthrough.text, /should-not-leak|127\.0\.0\.1/);

  const anthropicConverted = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(anthropicConverted.response.status, 200, anthropicConverted.text);
  assert.match(anthropicConverted.text, /"error"/);
  assert.doesNotMatch(anthropicConverted.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：HTTP 200 的 object:"error" 与对象 message 错误体返回 502', async () => {
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const assertSafe502 = (result, label) => {
    assert.equal(result.response.status, 502, `${label}: ${result.text}`);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1|boom/, label);
  };

  for (const [mode, pathname, body, slug] of [
    ['object-error-200', '/v1/messages', anthropicBody, 'http-ai'],
    ['object-error-200', '/v1/chat/completions', openaiBody, 'http-ai'],
    ['chat-object-error-200', '/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['chat-object-error-200', '/v1/messages', anthropicBody, 'http-ai-openai'],
    ['null-error-nonstring-message', '/v1/messages', anthropicBody, 'http-ai'],
    ['null-error-nonstring-message', '/v1/chat/completions', openaiBody, 'http-ai'],
    ['chat-error-message-object', '/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['chat-error-message-object', '/v1/messages', anthropicBody, 'http-ai-openai'],
  ]) {
    upstreamMode = mode;
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body,
        slug,
      }),
      `${mode} ${pathname}`
    );
  }
});

test('HTTP 网关：CR 行终止符的正常 SSE 透传，错误帧仍被脱敏', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'sse-ok-cr';
  const normal = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(normal.response.status, 200, normal.text);
  assert.match(normal.text, /"text":"hi"/);
  assert.match(normal.text, /message_stop/);
  assert.doesNotMatch(normal.text, /event: error/);

  upstreamMode = 'sse-error-cr-only';
  const error = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(error.response.status, 200, error.text);
  assert.match(error.text, /cr-only/);
  assert.doesNotMatch(error.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：并发错误登录最多 6 个进入校验，其余直接 429', async () => {
  const ip = '198.51.100.201';
  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ username: 'httptest', password: 'wrong-password-123' }),
      })
    )
  );
  const statuses = responses.map((response) => response.status).sort();
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 429, 429, 429, 429]);

  // 锁定期间即使密码正确也只能得到 429。
  const locked = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ username: 'httptest', password: 'http-test-password-123' }),
  });
  assert.equal(locked.status, 429);
});

test('HTTP 网关：访问日志按可信代理链记录右起第一个未受信任地址', async () => {
  // 使用本文件其他用例不会访问的路径，避免命中更早写入的同路径日志。
  const result = await gateway('/v1/models/ip-probe', {
    headers: {
      'x-access-token': TOKEN,
      'x-forwarded-for': '203.0.113.9, 10.0.0.1',
    },
  });
  assert.equal(result.response.status, 404, result.text);

  let item = null;
  for (let attempt = 0; attempt < 20 && !item; attempt += 1) {
    const listed = await api('/api/logs/access?kind=ai&range=24h&pageSize=50');
    assert.equal(listed.response.status, 200, listed.text);
    item = (listed.json?.items || []).find(
      (entry) => entry.path === '/cc/http-ai/v1/models/ip-probe'
    );
    if (!item) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(item, '访问日志应记录网关请求');
  assert.equal(item.ip, '10.0.0.1');
  assert.ok(!JSON.stringify(item).includes(TOKEN));
});

/*
 * 保底开关的端到端证明。单元层测试都是直接 setSetting() 写库，绕过了生产上真正
 * 会走的那条路：设置页下拉框 → PUT /api/settings → updateSettings → 网关下一个请求。
 * 这条链路没被覆盖时，「改完之后 AI 调用不了了」的逃生开关本身可能是坏的，而没人会发现。
 * 放在文件末尾，因为它会改全局 DB 状态；结束时恢复 none 并验证默认行为回来了。
 */
test('HTTP 管理端：thinking 紧急覆盖可单独翻动，网关立即生效且无需重启', async () => {
  upstreamMode = 'ok';
  const post = (body) =>
    gateway('/v1/messages', { method: 'POST', headers: { 'x-api-key': TOKEN }, body });
  const putOverride = async (value) => {
    // 只带 aiThinkingOverride，不带 aiBaseUrl / aiModel / aiApiKey：紧急情况下要能
    // 只翻这一个字段，不该被同一 payload 里其他设置的校验或半编辑状态拖累。
    const saved = await api('/api/settings', {
      method: 'PUT',
      body: { aiThinkingOverride: value },
    });
    assert.equal(saved.response.status, 200, saved.text);
    return saved.json.settings;
  };

  const initial = await api('/api/settings');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.json.settings.aiThinkingOverride, 'none');

  const largeBody = {
    model: 'client-model',
    max_tokens: 4096,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const smallBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  // 基线：不覆盖 → 预算足够大时不注入，保留上游默认推理。
  const before = await post(largeBody);
  assert.equal(before.response.status, 200, before.text);
  assert.equal(requests.at(-1).body.thinking, undefined, '默认下大预算不该注入');

  // always：大预算、客户端未显式提供 thinking 也注入 disabled。子进程是
  // AI_THINKING_MODE=off + 默认阈值 1024 起来的，4096 远高于阈值，所以这一步
  // 只可能来自 DB 覆盖生效——即翻动后不需要重启容器。
  assert.equal((await putOverride('always')).aiThinkingOverride, 'always');
  const forced = await post(largeBody);
  assert.equal(forced.response.status, 200, forced.text);
  assert.deepEqual(requests.at(-1).body.thinking, { type: 'disabled' });

  // never：小预算（100 < 1024）也不注入，覆盖优先级高于阈值。
  assert.equal((await putOverride('never')).aiThinkingOverride, 'never');
  const small = await post(smallBody);
  assert.equal(small.response.status, 200, small.text);
  assert.equal(requests.at(-1).body.thinking, undefined, 'never 时小预算也不该注入');

  // 白名单外的值被忽略，并且不能把已有设置写坏（仍是 never）。
  assert.equal((await putOverride('sometimes')).aiThinkingOverride, 'never');
  const afterBogus = await post(smallBody);
  assert.equal(afterBogus.response.status, 200, afterBogus.text);
  assert.equal(requests.at(-1).body.thinking, undefined, '非法值不该改变生效中的策略');

  // 客户端显式意图优先于紧急覆盖：always 也不能覆盖 adaptive。
  assert.equal((await putOverride('always')).aiThinkingOverride, 'always');
  const explicit = { type: 'adaptive' };
  const passthrough = await post({ ...largeBody, thinking: explicit });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.deepEqual(requests.at(-1).body.thinking, explicit, '客户端显式 thinking 不该被覆盖');

  // 恢复现场：回到 none 后，默认阈值行为完全回来（小预算注入、大预算不注入）。
  assert.equal((await putOverride('none')).aiThinkingOverride, 'none');
  const restoredSmall = await post(smallBody);
  assert.equal(restoredSmall.response.status, 200, restoredSmall.text);
  assert.deepEqual(requests.at(-1).body.thinking, { type: 'disabled' });
  const restoredLarge = await post(largeBody);
  assert.equal(restoredLarge.response.status, 200, restoredLarge.text);
  assert.equal(requests.at(-1).body.thinking, undefined);
});
