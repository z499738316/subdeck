import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_SSE_EVENT_BYTES,
  readSseEvents,
  readSseRawBlocks,
} from '../src/shared/ai/protocol/sse.js';

const encoder = new TextEncoder();

function encodeStream(text: string, sizes: number[] = [1]): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(text);
  const parts: Uint8Array[] = [];
  let offset = 0;
  let index = 0;
  while (offset < bytes.length) {
    const size = Math.max(1, sizes[index % sizes.length]);
    parts.push(bytes.slice(offset, offset + size));
    offset += size;
    index += 1;
  }
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

function pullStream(counter: { pulls: number }): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull(controller) {
      counter.pulls += 1;
      controller.enqueue(new Uint8Array(1024 * 1024).fill(0x61));
    },
  });
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) items.push(item);
  return items;
}

async function collectSse(text: string, options: { withEvent?: boolean; sizes?: number[] } = {}) {
  let done = 0;
  const frames: unknown[] = [];
  const stream = encodeStream(text, options.sizes);
  const events = readSseEvents(stream, {
    withEvent: options.withEvent,
    onDone: () => {
      done += 1;
    },
  });
  for await (const item of events) frames.push(item);
  return { frames, done };
}

function isTooLarge(err: unknown): boolean {
  return err instanceof Error && err.message === 'SSE 事件过大';
}

function isIdleError(err: unknown): boolean {
  return (
    err instanceof Error && err.name === 'StreamIdleError' && err.message === '上游流式响应空闲超时'
  );
}

function stalledFakeStream() {
  const counts = { cancel: 0, release: 0 };
  const stream = {
    getReader() {
      return {
        read: () => new Promise(() => {}),
        cancel: async () => {
          counts.cancel += 1;
        },
        releaseLock: () => {
          counts.release += 1;
        },
      };
    },
  } as unknown as ReadableStream<Uint8Array>;
  return { stream, counts };
}

test('readSseEvents：逐字节分片、UTF-8 跨块与 CR/LF/CRLF 混合', async () => {
  const text = 'event: message\r\ndata: {"t":"你好🙂"}\r\rdata: line1\ndata: line2\n\n';
  const plain = await collect(readSseEvents(encodeStream(text, [1])));
  assert.deepEqual(plain, ['{"t":"你好🙂"}', 'line1\nline2']);
  const frames = await collect(
    readSseEvents(encodeStream(text, [1, 2, 3, 1]), { withEvent: true }),
  );
  assert.deepEqual(frames, [
    { event: 'message', data: '{"t":"你好🙂"}' },
    { event: '', data: 'line1\nline2' },
  ]);
});

test('readSseEvents：CR-only 帧与 event-only 错误帧保留', async () => {
  const frames = await collect(
    readSseEvents(encodeStream('event: error\r\r', [1]), { withEvent: true }),
  );
  assert.deepEqual(frames, [{ event: 'error', data: '' }]);
  assert.deepEqual(await collect(readSseEvents(encodeStream('event: error\r\r', [1]))), []);
});

test('readSseEvents：多行 data/注释/未知字段/retry/event trim/单空格剥离', async () => {
  const text =
    ': comment\nevent:  spaced  \nunknown: value\nretry: 2000\nid: 7\n' +
    'data:   two-space\ndata: second\n\ndata: plain\n\n';
  const events = await collect(readSseEvents(encodeStream(text, [3])));
  assert.deepEqual(events, ['  two-space\nsecond', 'plain']);
  const frames = await collect(readSseEvents(encodeStream(text), { withEvent: true }));
  assert.deepEqual(frames, [
    { event: 'spaced', data: '  two-space\nsecond' },
    { event: '', data: 'plain' },
  ]);
});

test('readSseEvents：空 data、event-only、显式空 event 与默认模式差异', async () => {
  const text =
    'event: error\n\ndata: {"ok":1}\n\ndata:\n\nevent: done\ndata:\n\n' +
    'event:\ndata: x\n\nevent:   \ndata: y\n\n';
  const plain = await collect(readSseEvents(encodeStream(text)));
  assert.deepEqual(plain, ['{"ok":1}', 'x', 'y']);
  const frames = await collect(readSseEvents(encodeStream(text), { withEvent: true }));
  assert.deepEqual(frames, [
    { event: 'error', data: '' },
    { event: '', data: '{"ok":1}' },
    { event: 'done', data: '' },
    { event: '', data: 'x' },
    { event: '', data: 'y' },
  ]);
});

test('readSseEvents：[DONE]/error 组合、onDone、EOF 无空行与多事件', async () => {
  assert.deepEqual(await collectSse('event: error\ndata: [DONE]\n\n', { withEvent: true }), {
    frames: [{ event: 'error', data: '[DONE]' }],
    done: 0,
  });
  assert.deepEqual(await collectSse('event: error\ndata: [DONE]\n\n'), {
    frames: [],
    done: 1,
  });
  assert.deepEqual(await collectSse('event: ERROR\ndata: [DONE]\n\n', { withEvent: true }), {
    frames: [{ event: 'ERROR', data: '[DONE]' }],
    done: 0,
  });
  assert.deepEqual(await collectSse('event: message\ndata: [DONE]', { withEvent: true }), {
    frames: [],
    done: 1,
  });
  assert.deepEqual(await collectSse('event: error\ndata: [DONE]', { withEvent: true }), {
    frames: [{ event: 'error', data: '[DONE]' }],
    done: 0,
  });
  assert.deepEqual(await collectSse('data: [DONE]'), { frames: [], done: 1 });
  assert.deepEqual(await collectSse('event: message\ndata: last', { withEvent: true }), {
    frames: [{ event: 'message', data: 'last' }],
    done: 0,
  });
  assert.deepEqual(await collectSse('data: a\n\ndata: b\n\ndata: c\n\n'), {
    frames: ['a', 'b', 'c'],
    done: 0,
  });
});

test('readSseEvents：maxEventBytes 自定义与默认 8MiB 单行超限先失败', async () => {
  assert.equal(MAX_SSE_EVENT_BYTES, 8 * 1024 * 1024);
  await assert.rejects(
    () =>
      collect(
        readSseEvents(encodeStream(`data: ${'a'.repeat(40)}\n\n`, [8]), { maxEventBytes: 16 }),
      ),
    isTooLarge,
  );
  const counter = { pulls: 0 };
  await assert.rejects(() => collect(readSseEvents(pullStream(counter))), isTooLarge);
  assert.ok(counter.pulls <= 12, `应在 8MiB 上限附近停止读取，实际 ${counter.pulls}`);
});

test('readSseEvents：idle 超时抛 StreamIdleError 并取消/释放底层 reader', async () => {
  const { stream, counts } = stalledFakeStream();
  const started = Date.now();
  await assert.rejects(() => collect(readSseEvents(stream, { idleMs: 25 })), isIdleError);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(Date.now() - started < 1000, 'idle 超时必须及时触发');
  assert.equal(counts.cancel, 1);
  assert.equal(counts.release, 1);
});

test('readSseEvents：数据后空闲取消底层流，正常 EOF 与 null 流边界', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: one\n\n'));
    },
    cancel() {
      cancelled = true;
    },
  });
  const iterator = readSseEvents(stream, { idleMs: 30 });
  assert.deepEqual(await iterator.next(), { value: 'one', done: false });
  await assert.rejects(() => iterator.next(), isIdleError);
  assert.equal(cancelled, true);
  assert.deepEqual(await collect(readSseEvents(null)), []);
  assert.deepEqual(await collect(readSseEvents(undefined)), []);
});

test('readSseEvents：提前中断传播取消，正常结束释放 reader 锁', async () => {
  let cancelled = false;
  const infinite = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: a\n\n'));
      controller.enqueue(encoder.encode('data: b\n\n'));
    },
    cancel() {
      cancelled = true;
    },
  });
  for await (const value of readSseEvents(infinite)) {
    assert.equal(value, 'a');
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(cancelled, true);
  let releases = 0;
  const fakeDone = {
    getReader() {
      return {
        read: async () => ({ done: true, value: undefined }),
        cancel: async () => {},
        releaseLock: () => {
          releases += 1;
        },
      };
    },
  } as unknown as ReadableStream<Uint8Array>;
  assert.deepEqual(await collect(readSseEvents(fakeDone)), []);
  assert.equal(releases, 1);
});

test('readSseEvents/readSseRawBlocks：底层 AbortError 传播并清理 reader', async () => {
  for (const withIdle of [false, true]) {
    let cancels = 0;
    let releases = 0;
    const error = new Error('aborted');
    error.name = 'AbortError';
    const stream = {
      getReader() {
        return {
          read: () => Promise.reject(error),
          cancel: async () => {
            cancels += 1;
          },
          releaseLock: () => {
            releases += 1;
          },
        };
      },
    } as unknown as ReadableStream<Uint8Array>;
    const options = withIdle ? { idleMs: 25 } : {};
    await assert.rejects(
      () => collect(readSseEvents(stream, options)),
      (err: unknown) =>
        err instanceof Error && err.name === 'AbortError' && err.message === 'aborted',
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(cancels >= 1);
    assert.equal(releases, 1);
  }
  let rawCancels = 0;
  const rawStream = {
    getReader() {
      return {
        read: () => Promise.reject(Object.assign(new Error('raw-aborted'), { name: 'AbortError' })),
        cancel: async () => {
          rawCancels += 1;
        },
        releaseLock: () => {},
      };
    },
  } as unknown as ReadableStream<Uint8Array>;
  await assert.rejects(
    () => collect(readSseRawBlocks(rawStream)),
    (err: unknown) => err instanceof Error && err.name === 'AbortError',
  );
  assert.equal(rawCancels, 1);
});

test('readSseRawBlocks：原始块、CR/LF/CRLF、EOF 与逐字节分片', async () => {
  const text =
    'event: message_start\rdata: {"a":1}\r\revent: error\r\ndata: {"b":2}\r\n\r\n' +
    'event: tail\ndata: x';
  const blocks = await collect(readSseRawBlocks(encodeStream(text, [1])));
  assert.deepEqual(blocks, [
    'event: message_start\ndata: {"a":1}',
    'event: error\ndata: {"b":2}',
    'event: tail\ndata: x',
  ]);
  const empty = await collect(readSseRawBlocks(encodeStream('\n\n\r\n\r\n')));
  assert.deepEqual(empty, []);
});

test('readSseRawBlocks：超限与 idle 超时语义一致', async () => {
  await assert.rejects(
    () =>
      collect(
        readSseRawBlocks(encodeStream(`data: ${'x'.repeat(60)}`, [10]), { maxEventBytes: 20 }),
      ),
    isTooLarge,
  );
  const counter = { pulls: 0 };
  await assert.rejects(() => collect(readSseRawBlocks(pullStream(counter))), isTooLarge);
  assert.ok(counter.pulls <= 12);
  const { stream, counts } = stalledFakeStream();
  await assert.rejects(() => collect(readSseRawBlocks(stream, { idleMs: 25 })), isIdleError);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(counts.cancel, 1);
  assert.equal(counts.release, 1);
});

test('静态边界：SSE 薄层使用 eventsource-parser 且协议目录仍为 18 个文件', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const sseSource = fs.readFileSync(path.join(root, 'src/shared/ai/protocol/sse.ts'), 'utf8');
  assert.match(sseSource, /from 'eventsource-parser'/);
  assert.match(sseSource, /createParser\(/);
  assert.doesNotMatch(
    sseSource,
    /\bconsole\.|process\.env|\beval\s*\(|new\s+Function\b|Math\.random/,
  );
  assert.doesNotMatch(sseSource, /parseSseFrame/);
  assert.match(sseSource, /\.unref\(\)/);
  const files = fs
    .readdirSync(path.join(root, 'src/shared/ai/protocol'))
    .filter((name) => name.endsWith('.ts'));
  assert.equal(files.length, 18);
});

test('SSE maxEventBytes 按 UTF-8 字节计上限（多字节用例）', async () => {
  const frame = 'data: 你好\n\n';
  const frameBytes = Buffer.byteLength(frame, 'utf8');
  assert.ok(frameBytes > frame.length);
  await assert.rejects(
    () => collect(readSseEvents(encodeStream(frame, [2]), { maxEventBytes: frameBytes - 1 })),
    isTooLarge,
  );
  assert.deepEqual(
    await collect(readSseEvents(encodeStream(frame, [2]), { maxEventBytes: frameBytes })),
    ['你好'],
  );
  const raw = 'data: 你好';
  const rawBytes = Buffer.byteLength(raw, 'utf8');
  await assert.rejects(
    () => collect(readSseRawBlocks(encodeStream(raw, [2]), { maxEventBytes: rawBytes - 1 })),
    isTooLarge,
  );
  assert.deepEqual(
    await collect(readSseRawBlocks(encodeStream(raw, [2]), { maxEventBytes: rawBytes })),
    [raw],
  );
});
