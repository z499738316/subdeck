import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseSseBlock, sseEvents } from '../src/modules/b5b/mcp/upstream/messages.js';

function readSource(rel: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', rel), 'utf8');
}

test('sseEvents：默认 event、CRLF/CR、data trimStart、空 data 与 event-only 跳过', () => {
  const text =
    ': comment\r\nevent: custom\r\ndata:   one\r\ndata: two\r\n\r\n' +
    'event: error\n\n' +
    'data:\n\n' +
    'event:\r\ndata: x\r\n\r\n' +
    'data:  z\n\n';
  assert.deepEqual(sseEvents(text), [
    { event: 'custom', data: 'one\ntwo' },
    { event: 'message', data: '' },
    { event: '', data: 'x' },
    { event: 'message', data: 'z' },
  ]);
});

test('sseEvents：event 截断 64、显式空 event 与未知字段/retry/id 忽略', () => {
  const longEvent = 'e'.repeat(80);
  const events = sseEvents(
    `event: ${longEvent}\ndata: v\n\n` +
      'event:   \ndata: w\n\n' +
      'unknown: field\ndata: u\n\n' +
      'id: 9\nretry: 10\ndata: r',
  );
  assert.deepEqual(events, [
    { event: 'e'.repeat(64), data: 'v' },
    { event: '', data: 'w' },
    { event: 'message', data: 'u' },
    { event: 'message', data: 'r' },
  ]);
});

test('sseEvents：多事件顺序、空白块、CR 行尾与无结尾空行', () => {
  assert.deepEqual(sseEvents('event: a\rdata: 1\r\rdata: 2\r\r'), [
    { event: 'a', data: '1' },
    { event: 'message', data: '2' },
  ]);
  assert.deepEqual(sseEvents('\n\n\r\n\r\n'), []);
  assert.deepEqual(sseEvents(''), []);
  assert.deepEqual(sseEvents('data: a\ndata: b'), [{ event: 'message', data: 'a\nb' }]);
});

test('parseSseBlock：默认值、trimStart、event/id 截断与多行 data', () => {
  const parsed = parseSseBlock(
    'event: custom\r\nid: evt-1\n data: ignored\ndata: line1\rdata:   line2',
  );
  assert.deepEqual(parsed, { event: 'custom', id: 'evt-1', data: 'line1\nline2' });
  assert.deepEqual(parseSseBlock(''), { event: 'message', id: '', data: '' });
  assert.deepEqual(parseSseBlock('id: only-id'), {
    event: 'message',
    id: 'only-id',
    data: '',
  });
  assert.deepEqual(parseSseBlock('event:\ndata: x'), { event: '', id: '', data: 'x' });
  assert.deepEqual(parseSseBlock('event:   \ndata: x'), { event: '', id: '', data: 'x' });
  const truncated = parseSseBlock(`event: ${'v'.repeat(80)}\nid: ${'i'.repeat(1500)}\ndata: z`);
  assert.equal(truncated.event.length, 64);
  assert.equal(truncated.id.length, 1024);
  assert.equal(truncated.data, 'z');
});

test('parseSseBlock：id 控制字符拒绝、首尾空白与显式空值', () => {
  assert.equal(parseSseBlock('id: a\u0000b\ndata: x').id, '');
  assert.equal(parseSseBlock('id: a\u0001b\ndata: x').id, '');
  assert.equal(parseSseBlock('id: bad\rdata: x').id, 'bad');
  assert.equal(parseSseBlock('id:  spaced  \ndata: x').id, 'spaced');
  assert.equal(parseSseBlock('id:\ndata: x').id, '');
  assert.equal(parseSseBlock('id: a\u007fb\ndata: x').id, '');
});

test('sseEvents/parseSseBlock：注释、未知字段与 retry 不影响事件内容', () => {
  assert.deepEqual(sseEvents(': c\nfoo: bar\nretry: 500\ndata: ok\n\n'), [
    { event: 'message', data: 'ok' },
  ]);
  assert.deepEqual(parseSseBlock(': c\nfoo: bar\nretry: 500\nevent: endpoint\ndata: /m\n\n'), {
    event: 'endpoint',
    id: '',
    data: '/m',
  });
});

test('静态边界：MCP 消息模块复用 shared SSE 解析薄层且无日志/动态执行', () => {
  const source = readSource('src/modules/b5b/mcp/upstream/messages.ts');
  const sseSource = readSource('src/shared/ai/protocol/sse.ts');
  assert.match(sseSource, /from 'eventsource-parser'/);
  assert.match(source, /shared\/ai\/protocol\/sse\.js/);
  assert.match(source, /createSseBlockParser/);
  assert.doesNotMatch(source, /\bconsole\.|process\.env|\beval\s*\(|new\s+Function\b|Math\.random/);
  assert.doesNotMatch(source, /startsWith\('data:'\)|startsWith\('id:'\)|startsWith\('retry:'\)/);
});
