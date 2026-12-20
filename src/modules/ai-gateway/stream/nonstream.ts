import {
  anthropicResponseToOpenAi,
  openAiResponseToAnthropic,
} from '../../../shared/ai/protocol/index.js';
import { readResponseText } from '../http.js';
import type { createUsageMetrics } from '../protocol/metrics.js';
import { overrideExistingModel, parseUpstreamJsonText } from './common.js';

/** 响应写出视窗：Node http ServerResponse 与 handler 的结构性 seam 均可传入。 */
interface ResponseWriter {
  writableEnded: boolean;
  destroyed: boolean;
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(text: string): boolean;
  end(chunk?: string): unknown;
  flushHeaders?(): unknown;
  on(event: string, fn: () => void): unknown;
  off(event: string, fn: () => void): unknown;
}

/** 资源视图：只读取上游协议字段，其余保持不可信。 */
interface ResourceView {
  ai?: { protocol?: unknown } | null;
}

type UsageMetrics = ReturnType<typeof createUsageMetrics>;

interface NonStreamOptions {
  model?: unknown;
  redactValues?: ReadonlyArray<unknown>;
  secrets?: ReadonlyArray<unknown>;
  metrics?: UsageMetrics | null;
  upstreamWire?: unknown;
}

export async function sendOpenAiNonStreaming(
  response: Response,
  resource: ResourceView | null | undefined,
  res: ResponseWriter,
  {
    model,
    redactValues = [],
    secrets = [],
    metrics = null,
    upstreamWire = resource?.ai?.protocol,
  }: NonStreamOptions = {},
) {
  const text = await readResponseText(response);
  // 非流式的「首字时间」= 收到完整响应体的时点（见 db.js first_byte_ms 注释）。
  metrics?.markFirstByte();
  let data = parseUpstreamJsonText(text, { secrets, redactValues });
  if (upstreamWire === 'anthropic') {
    // 转换会覆写 model 字段，实际模型名必须在转换前采集。
    metrics?.captureAnthropicUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(data?.stop_reason);
    data = anthropicResponseToOpenAi(data, { model });
  } else {
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(
      (data?.choices as Array<{ finish_reason?: unknown }> | null | undefined)?.[0]?.finish_reason,
    );
    // 直通默认编码沿用 OpenAI 形状：仅把响应 model 回写为命中条目的对外名（采集之后）。
    overrideExistingModel(data, model);
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

export async function sendNonStreaming(
  response: Response,
  resource: ResourceView | null | undefined,
  res: ResponseWriter,
  {
    model,
    redactValues = [],
    secrets = [],
    metrics = null,
    upstreamWire = resource?.ai?.protocol,
  }: NonStreamOptions = {},
) {
  const text = await readResponseText(response);
  // 非流式的「首字时间」= 收到完整响应体的时点（见 db.js first_byte_ms 注释）。
  metrics?.markFirstByte();
  let data = parseUpstreamJsonText(text, { secrets, redactValues });
  if (upstreamWire === 'openai') {
    // 转换会覆写 model 字段，实际模型名必须在转换前采集。
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(
      (data?.choices as Array<{ finish_reason?: unknown }> | null | undefined)?.[0]?.finish_reason,
    );
    data = openAiResponseToAnthropic(data, { model });
  } else {
    metrics?.captureAnthropicUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(data?.stop_reason);
    // 直通默认编码沿用 Anthropic 形状：仅把响应 model 回写为命中条目的对外名（采集之后）。
    overrideExistingModel(data, model);
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}
