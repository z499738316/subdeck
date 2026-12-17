import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../errors';
import { AI_CHAT_TIMEOUT_MS, aiChatTimeoutForTask, settingsApi } from './settings';

const TASKS = ['chat', 'diagnose', 'generate_source'] as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function readBackendBudgets(): string {
  const candidates = [
    path.resolve(import.meta.dirname, '../../../../src/modules/ai-assistant/budgets.ts'),
    path.resolve(process.cwd(), 'src/modules/ai-assistant/budgets.ts'),
    path.resolve(process.cwd(), '../src/modules/ai-assistant/budgets.ts'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
  }
  throw new Error('找不到后端 budgets.ts');
}

function backendBudgetMs(task: (typeof TASKS)[number]): number {
  const source = readBackendBudgets();
  const match = new RegExp(
    `${task}:\\s*Object\\.freeze\\(\\{[\\s\\S]*?budgetMs:\\s*([\\d_]+)`,
  ).exec(source);
  if (!match) throw new Error(`无法解析 ${task} 预算`);
  return Number(match[1].replace(/_/g, ''));
}

function stubPendingChatFetch() {
  let businessSignal: AbortSignal | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let businessBody: string | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/v1/auth/me')) {
        return Promise.resolve(jsonResponse({ data: { csrfToken: 'csrf-test' } }));
      }
      businessSignal = init?.signal ?? undefined;
      businessBody = typeof init?.body === 'string' ? init.body : undefined;
      markStarted?.();
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
          return;
        }
        signal?.addEventListener('abort', () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }),
  );
  return {
    started,
    getSignal: () => businessSignal,
    getBody: () => businessBody,
  };
}

async function outcomeOf<T>(promise: Promise<T>) {
  try {
    const value = await promise;
    return { ok: true as const, value };
  } catch (error) {
    return { ok: false as const, error };
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AI 助手任务超时配置', () => {
  it('每个任务的前端超时不低于后端 budgets.ts 预算，且不再固定 120s', () => {
    for (const task of TASKS) {
      const backend = backendBudgetMs(task);
      expect(AI_CHAT_TIMEOUT_MS[task]).toBeGreaterThanOrEqual(backend);
      expect(aiChatTimeoutForTask(task)).toBeGreaterThanOrEqual(backend);
      expect(aiChatTimeoutForTask(task)).toBeGreaterThan(120_000);
    }
    expect(AI_CHAT_TIMEOUT_MS.chat).toBeGreaterThanOrEqual(170_000);
    expect(AI_CHAT_TIMEOUT_MS.diagnose).toBeGreaterThanOrEqual(240_000);
    expect(AI_CHAT_TIMEOUT_MS.generate_source).toBeGreaterThanOrEqual(300_000);
  });

  it('未提供/空/未知任务回退到 chat 超时，任务值去除首尾空白', () => {
    expect(aiChatTimeoutForTask(undefined)).toBe(AI_CHAT_TIMEOUT_MS.chat);
    expect(aiChatTimeoutForTask('')).toBe(AI_CHAT_TIMEOUT_MS.chat);
    expect(aiChatTimeoutForTask('   ')).toBe(AI_CHAT_TIMEOUT_MS.chat);
    expect(aiChatTimeoutForTask('unknown')).toBe(AI_CHAT_TIMEOUT_MS.chat);
    expect(aiChatTimeoutForTask('__proto__')).toBe(AI_CHAT_TIMEOUT_MS.chat);
    expect(aiChatTimeoutForTask('constructor')).toBe(AI_CHAT_TIMEOUT_MS.chat);
    expect(aiChatTimeoutForTask(' diagnose ')).toBe(AI_CHAT_TIMEOUT_MS.diagnose);
  });

  it('api.aiChat 把任务超时、请求体与 signal 传给请求层，并在 120s 时不提前中止', async () => {
    vi.useFakeTimers();
    const stub = stubPendingChatFetch();
    const abort = new AbortController();
    const pending = outcomeOf(
      settingsApi.aiChat(
        { messages: [{ role: 'user', content: '你好' }], task: 'chat' },
        abort.signal,
      ),
    );
    await stub.started;
    expect(stub.getBody()).toContain('"task":"chat"');
    expect(stub.getSignal()).toBeDefined();
    expect(stub.getSignal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(stub.getSignal()?.aborted).toBe(false);
    abort.abort();
    await vi.advanceTimersByTimeAsync(0);
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(ApiError);
      expect((result.error as ApiError).code).toBe('aborted');
      expect((result.error as ApiError).status).toBe(0);
    }
  });
});

it.each(TASKS)('%s 任务在前端超时前不中止，到达超时后报可读超时错误', async (task) => {
  vi.useFakeTimers();
  const timeoutMs = AI_CHAT_TIMEOUT_MS[task];
  const stub = stubPendingChatFetch();
  const pending = outcomeOf(
    settingsApi.aiChat({ messages: [{ role: 'user', content: '长任务' }], task }),
  );
  await stub.started;
  const signal = stub.getSignal();
  expect(signal?.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(120_000);
  expect(signal?.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(timeoutMs - 120_000 - 1);
  expect(signal?.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  const result = await pending;
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error).toBeInstanceOf(ApiError);
    const error = result.error as ApiError;
    expect(error.code).toBe('timeout');
    expect(error.status).toBe(408);
    expect(error.message).toContain('请求超时');
  }
  expect(signal?.aborted).toBe(true);
});

it('用户取消通过 signal 中止请求并清理超时定时器', async () => {
  vi.useFakeTimers();
  const stub = stubPendingChatFetch();
  const abort = new AbortController();
  const pending = outcomeOf(
    settingsApi.aiChat(
      { messages: [{ role: 'user', content: '诊断' }], task: 'diagnose' },
      abort.signal,
    ),
  );
  await stub.started;
  await vi.advanceTimersByTimeAsync(10_000);
  abort.abort();
  await vi.advanceTimersByTimeAsync(0);
  const result = await pending;
  expect(result.ok).toBe(false);
  if (!result.ok) {
    const error = result.error as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('aborted');
    expect(error.message).toBe('请求已取消');
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('超过前端超时后只报一次超时，不自动重试', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  let businessSignal: AbortSignal | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/v1/auth/me')) {
        return Promise.resolve(jsonResponse({ data: { csrfToken: 'csrf-test' } }));
      }
      businessSignal = init?.signal ?? undefined;
      markStarted?.();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    }),
  );
  const pending = outcomeOf(
    settingsApi.aiChat({
      messages: [{ role: 'user', content: '生成源' }],
      task: 'generate_source',
    }),
  );
  await started;
  await vi.advanceTimersByTimeAsync(AI_CHAT_TIMEOUT_MS.generate_source);
  const result = await pending;
  expect(result.ok).toBe(false);
  expect(businessSignal?.aborted).toBe(true);
  expect(calls.filter((url) => url.includes('/api/v1/ai/chat'))).toHaveLength(1);
});
