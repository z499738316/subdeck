/*
 * 上游模型调用（Phase 1 批次 2）：复用上游 Chat Completions 客户端（批次 5 迁入本目录
 * upstream-client.ts；K11：只复用请求构造与响应解析，不复用其宽泛错误判定），在其外完成：
 * - max_tokens 必带 = min(单次输出上限, 剩余额度)（T5-02-1）；
 * - 用量缺失 / 非数字按保守预估入账，绝不按 0（T5-02-3）；
 * - 错误类别只依据状态码与结构化错误字段（error.param / error.code / error.type），
 *   「不支持工具调用」只认参数指向 tools / tool_choice 的明确拒绝（T9-02-2）；
 * - 全局 AI 配置只在 callModel 内读取一次，返回对象只在本函数作用域存活（T9-01）。
 * - 响应体上限保持既有口径（MODEL_RESPONSE_MAX_BYTES，返工 MAJ-1）；错误体探针只限长读取；
 * 出站调用点：本文件恰一处（经既有统一出站传输，3xx 拒绝 / 绑定解析 / 响应体上限由客户端保证）。
 */
import { createUpstreamClient } from './upstream-client.js';
import { HttpError } from '../../../infra/errors.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import {
  MODEL_RESPONSE_MAX_BYTES,
  UPSTREAM_ERROR_BODY_MAX_BYTES,
  estimateTokens,
} from './constants.js';
import {
  isAbortSignalError,
  ModelTimeoutError,
  RunAbortedError,
  ToolsUnsupportedError,
  UpstreamUnavailableError,
} from './types.js';
import type { FetchPort, RuntimeContext } from './types.js';

/** 上游错误体探针：只记状态码与结构化字段，不保留 message 原文。 */
interface UpstreamProbe {
  status: number;
  param: string;
  code: string;
  type: string;
}

/** 明确指向「不支持工具调用」的结构化取值（窄清单，不做宽泛正则）。 */
const TOOLS_ERROR_PARAMS = new Set(['tools', 'tool_choice']);
/** 无需 param 佐证即可判定的 code：上游明确说「工具（调用）不被支持」。 */
const TOOLS_ERROR_CODES = new Set([
  'unsupported_tools',
  'tools_not_supported',
  'tool_choice_not_supported',
  'function_calling_not_supported',
]);
/*
 * 通用「参数不支持」（如 unsupported_parameter）不单独作为判据：只有 param / type 指向 tools / tool_choice
 * 才判「不支持工具调用」，上游对 max_tokens 等参数报同类错误一律归「模型或上游暂时不可用」（T9-02-2）。
 */
function isToolsRejection(probe: UpstreamProbe): boolean {
  if (probe.status !== 400 && probe.status !== 422) return false;
  if (TOOLS_ERROR_PARAMS.has(probe.param) || TOOLS_ERROR_PARAMS.has(probe.type)) return true;
  if (TOOLS_ERROR_CODES.has(probe.code) || TOOLS_ERROR_CODES.has(probe.type)) return true;
  return false;
}

interface ReaderView {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
  cancel: () => Promise<unknown>;
  releaseLock: () => void;
}

interface ProbeResponseView {
  status: number;
  clone?: () => { body?: { getReader?: () => ReaderView } | null };
}

/** 限长读取：累计超过 maxBytes 即取消并返回 null（不把超大错误体读进内存）。 */
async function readBounded(reader: ReaderView, maxBytes: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength ?? 0;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      if (value) chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已取消 / 已释放 */
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

function recordProbe(probe: UpstreamProbe, text: string): void {
  try {
    const parsed = JSON.parse(text) as {
      error?: { param?: unknown; code?: unknown; type?: unknown };
    } | null;
    probe.param = String(parsed?.error?.param ?? '');
    probe.code = String(parsed?.error?.code ?? '');
    probe.type = String(parsed?.error?.type ?? '');
  } catch {
    /* 错误体不可解析：按普通上游错误处理 */
  }
}

/** 包装传输：记录状态码与结构化错误字段（仅 400/422，克隆体限长读取；原响应体保持未消费）。 */
function probingFetch(inner: FetchPort, probe: UpstreamProbe): FetchPort {
  return async (input: unknown, init?: unknown) => {
    const response = (await inner(input, init)) as ProbeResponseView;
    probe.status = Number(response?.status) || 0;
    const copy =
      (probe.status === 400 || probe.status === 422) && response?.clone ? response.clone() : null;
    const reader = copy?.body?.getReader ? copy.body.getReader() : null;
    if (reader) {
      const text = await readBounded(reader, UPSTREAM_ERROR_BODY_MAX_BYTES);
      if (text !== null) recordProbe(probe, text);
    }
    return response;
  };
}

export interface ModelUsage {
  tokensIn: number;
  tokensOut: number;
  estimated: boolean;
}

export interface ModelOutcome {
  content: string;
  toolCalls: Array<{ name: string; argsRaw: string }>;
  usage: ModelUsage;
}

export interface ModelCallInput {
  model: string;
  /** 上游消息（system / user / assistant(+tool_calls) / tool），由运行时组装，角色白名单映射（T6-04-2）。 */
  messages: Array<Record<string, unknown>>;
  tools: Array<Record<string, unknown>>;
  maxTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
}

function reportedUsage(usage: unknown): { tokensIn: number; tokensOut: number } | null {
  const view = usage as { prompt_tokens?: unknown; completion_tokens?: unknown } | null;
  const tokensIn = Number(view?.prompt_tokens);
  const tokensOut = Number(view?.completion_tokens);
  if (!Number.isFinite(tokensIn) || !Number.isFinite(tokensOut) || tokensIn < 0 || tokensOut < 0) {
    return null;
  }
  return { tokensIn, tokensOut };
}

/** 调用上游：请求体顶层键由客户端组装；model 取角色覆盖或全局配置（来自运行行）。 */
export async function callModel(ctx: RuntimeContext, input: ModelCallInput): Promise<ModelOutcome> {
  const probe: UpstreamProbe = { status: 0, param: '', code: '', type: '' };
  const config = ctx.readAiConfig();
  // 边界：key 只在此处流向 Authorization 头（客户端内部拼接）；baseUrl 只用于端点拼接。
  const client = createUpstreamClient({
    readAiConfig: () => ({ apiKey: config.apiKey, baseUrl: config.baseUrl, model: input.model }),
    // 响应体上限保持既有口径：超出即拒绝读取，归「模型或上游暂时不可用」（T9-02-4）。
    maxResponseBytes: MODEL_RESPONSE_MAX_BYTES,
    fetchImpl: probingFetch(
      ctx.fetchImpl ??
        ((url, init) =>
          outboundFetch(
            url as Parameters<typeof outboundFetch>[0],
            init as Parameters<typeof outboundFetch>[1],
          )),
      probe,
    ),
  });
  let result;
  try {
    result = await client({
      messages: input.messages,
      maxTokens: input.maxTokens,
      tools: input.tools,
      toolChoice: 'auto',
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
  } catch (err) {
    if (input.signal.aborted || isAbortSignalError(err)) throw new RunAbortedError();
    if (err instanceof HttpError && err.status === 504) throw new ModelTimeoutError();
    if (isToolsRejection(probe)) throw new ToolsUnsupportedError();
    throw new UpstreamUnavailableError();
  }
  const reported = reportedUsage(result.usage);
  const usage: ModelUsage = reported
    ? { tokensIn: reported.tokensIn, tokensOut: reported.tokensOut, estimated: false }
    : {
        tokensIn: estimateTokens(JSON.stringify(input.messages)),
        tokensOut:
          estimateTokens(result.content) + estimateTokens(JSON.stringify(result.toolCalls)),
        estimated: true,
      };
  return {
    content: result.content,
    toolCalls: result.toolCalls.map((call) => ({ name: call.name, argsRaw: call.arguments })),
    usage,
  };
}
