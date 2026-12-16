/*
 * MCP 内置工具调用控制：timeout_ms 控制参数夹取、AbortController 贯穿超时与客户端断连。
 * 超时返回形状与既有超时结果一致；底层执行收到已中止的 signal，完成/超时后清理定时器与监听。
 */
import type { ToolArguments, ToolResultLike, ToolSchemaLike } from './rpc.js';

export const BUILTIN_TIMEOUT_DEFAULT_MS = 60_000;
export const BUILTIN_TIMEOUT_MIN_MS = 1_000;
export const BUILTIN_TIMEOUT_MAX_MS = 300_000;

export function resolveBuiltinTimeout(args: ToolArguments | null | undefined) {
  const requested = Number(args?.timeout_ms);
  if (!Number.isFinite(requested) || requested <= 0) return BUILTIN_TIMEOUT_DEFAULT_MS;
  return Math.min(BUILTIN_TIMEOUT_MAX_MS, Math.max(BUILTIN_TIMEOUT_MIN_MS, Math.round(requested)));
}

function schemaDeclaresTimeout(tool: ToolSchemaLike | null | undefined) {
  const properties = tool?.inputSchema?.properties;
  return Boolean(
    properties && typeof properties === 'object' && Object.hasOwn(properties, 'timeout_ms'),
  );
}

/** 校验参数去掉网关控制参数 timeout_ms；调用参数仅透传给声明了该属性的工具。 */
export function splitBuiltinArgs(tool: ToolSchemaLike | null | undefined, args: ToolArguments) {
  const validationArgs: ToolArguments = { ...args };
  delete validationArgs.timeout_ms;
  if (schemaDeclaresTimeout(tool)) return { validationArgs, callArgs: args };
  const callArgs: ToolArguments = { ...args };
  delete callArgs.timeout_ms;
  return { validationArgs, callArgs };
}

function abortedResult() {
  return { ok: false, error_code: 'aborted', error: '客户端已断开，已中止本次调用' };
}

function timeoutResult(timeoutMs: number): ToolResultLike {
  return {
    ok: false,
    error_code: 'timeout',
    error: `工具执行超过 ${Math.round(timeoutMs / 1000)}s，已中止本次调用`,
  };
}

function createAbortPromise(
  signal: AbortSignal | undefined,
  controller: AbortController,
  setListener: (listener: (() => void) | null) => void,
): Promise<ToolResultLike> | null {
  if (!signal) return null;
  return new Promise<ToolResultLike>((resolve) => {
    const fire = () => {
      controller.abort();
      resolve(abortedResult());
    };
    if (signal.aborted) {
      fire();
      return;
    }
    setListener(fire);
    signal.addEventListener('abort', fire, { once: true });
  });
}

export async function runBuiltinWithAbort({
  timeoutMs,
  signal,
  run,
}: {
  timeoutMs: number;
  signal?: AbortSignal;
  run: (signal: AbortSignal) => Promise<ToolResultLike>;
}): Promise<ToolResultLike> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listener: (() => void) | null = null;
  const work = Promise.resolve().then(() => run(controller.signal));
  // 超时/断连先返回时，底层 Promise 迟到的拒绝必须被收敛（不产生未处理拒绝）。
  work.catch((): null => null);
  const timeout = new Promise<ToolResultLike>((resolve) => {
    timer = setTimeout(
      () => {
        controller.abort();
        resolve(timeoutResult(timeoutMs));
      },
      Math.max(1, timeoutMs),
    );
    if (typeof timer.unref === 'function') timer.unref();
  });
  const abort = createAbortPromise(signal, controller, (next) => {
    listener = next;
  });
  try {
    return await Promise.race(abort ? [work, timeout, abort] : [work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (listener && signal) signal.removeEventListener('abort', listener);
  }
}
