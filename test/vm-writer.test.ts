import assert from 'node:assert/strict';
import test from 'node:test';
import {
  configureVmWriterForTest,
  enqueueVmSamples,
  flushVmWriter,
  resetVmWriterForTest,
  vmWriterStats,
} from '../src/modules/vm-metrics/writer.js';
import { resetVmConfigForTest } from '../src/modules/vm-metrics/config.js';

/*
 * writer 单测（AC-03）：有界队列、满丢弃、单飞、失败丢弃 + 退避、超时分类、
 * 入队不抛错、关闭时一次收尾 flush。
 */
const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 50; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

function useVm({ queueMax = 2000, now }: { queueMax?: number; now?: () => number } = {}) {
  process.env.VM_ENABLED = '1';
  process.env.VM_URL = 'http://127.0.0.1:8428';
  if (queueMax === undefined) delete process.env.VM_QUEUE_MAX;
  else process.env.VM_QUEUE_MAX = String(queueMax);
  resetVmConfigForTest();
  resetVmWriterForTest();
  let clock = 1000;
  const clockFn = now || (() => clock);
  configureVmWriterForTest({ now: clockFn });
  return {
    advance(ms: number) {
      clock += ms;
    },
    setClock(value: number) {
      clock = value;
    },
  };
}

function restoreEnv() {
  delete process.env.VM_URL;
  delete process.env.VM_ENABLED;
  delete process.env.VM_QUEUE_MAX;
  resetVmConfigForTest();
  resetVmWriterForTest();
}

function deferredFetch() {
  const calls: Array<{ url: string; body: string }> = [];
  let resolve: (value: unknown) => void = () => {};
  const promise = new Promise((r) => {
    resolve = r;
  });
  function fetch(url: string, options: { body?: string } = {}) {
    calls.push({ url: String(url), body: options.body ?? '' });
    return promise;
  }
  return { fetch, calls, resolve };
}

test.afterEach(() => restoreEnv());

test('VM_ENABLED=0：入队直接返回 false，零 fetch', async () => {
  process.env.VM_ENABLED = '0';
  process.env.VM_URL = 'http://127.0.0.1:8428';
  resetVmConfigForTest();
  resetVmWriterForTest();
  let calls = 0;
  configureVmWriterForTest({
    fetch: async () => ((calls += 1), new Response(null, { status: 204 })),
  });
  assert.equal(enqueueVmSamples(['a 1 1']), false);
  await flushAsync();
  assert.equal(calls, 0);
  assert.deepEqual(vmWriterStats().queued, 0);
});

test('队列有界：满时丢弃新增批次并计数，不抛错', () => {
  useVm({ queueMax: 2 });
  configureVmWriterForTest({ fetch: () => new Promise(() => {}) });
  assert.equal(enqueueVmSamples(['a 1 1', 'b 1 1']), true);
  assert.equal(enqueueVmSamples(['c 1 1']), false);
  assert.equal(vmWriterStats().queued, 2);
  assert.equal(vmWriterStats().droppedLines, 1);
  assert.equal(vmWriterStats().droppedBatches, 1);
});

test('单飞：一次只有一个 import 在途，完成后发送下一批', async () => {
  useVm();
  const deferred = deferredFetch();
  configureVmWriterForTest({ fetch: deferred.fetch });
  enqueueVmSamples(['a 1 1']);
  await waitFor(() => deferred.calls.length === 1);
  enqueueVmSamples(['b 1 1']);
  enqueueVmSamples(['c 1 1']);
  await flushAsync();
  assert.equal(deferred.calls.length, 1, '首个 flush 未完成前不得并发');
  deferred.resolve(new Response(null, { status: 204 }));
  await waitFor(() => deferred.calls.length === 2);
  assert.match(deferred.calls[1].body, /b 1 1/);
  assert.match(deferred.calls[1].body, /c 1 1/);
  assert.equal(vmWriterStats().flushedLines, 3);
});

test('失败：批次丢弃、计数、5s 退避内不再请求，退避后新批次继续', async () => {
  const vm = useVm();
  const calls: string[] = [];
  configureVmWriterForTest({
    fetch: async (url: string) => {
      calls.push(String(url));
      return new Response('upstream secret', { status: 500 });
    },
  });
  enqueueVmSamples(['a 1 1']);
  await waitFor(() => calls.length === 1);
  assert.equal(vmWriterStats().failedLines, 1);
  enqueueVmSamples(['b 1 1']);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls.length, 1, '退避窗口内不重试');
  vm.advance(5001);
  enqueueVmSamples(['c 1 1']);
  await waitFor(() => calls.length === 2);
  assert.ok(calls.every((url) => url.startsWith('http://127.0.0.1:8428/api/v1/import/prometheus')));
});

test('超时分类与收尾 flush：flushVmWriter 立即尝试一次', async () => {
  useVm();
  let calls = 0;
  configureVmWriterForTest({
    fetch: async () => {
      calls += 1;
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    },
  });
  enqueueVmSamples(['a 1 1']);
  await flushVmWriter();
  assert.equal(calls, 1);
  assert.equal(vmWriterStats().failedLines, 1);
});

test('入队吞掉内部异常：非法行不抛出，队列仍可继续', async () => {
  useVm({ queueMax: 10 });
  configureVmWriterForTest({ fetch: async () => new Response(null, { status: 204 }) });
  assert.doesNotThrow(() => enqueueVmSamples(null));
  assert.equal(enqueueVmSamples([]), false);
  assert.equal(enqueueVmSamples(['ok 1 1', 42, '', null]), true);
  await waitFor(() => vmWriterStats().queued === 0 && vmWriterStats().flushedLines === 1);
  assert.equal(vmWriterStats().flushedLines, 1);
});
