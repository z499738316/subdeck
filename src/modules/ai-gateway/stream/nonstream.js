import {
  anthropicResponseToOpenAi,
  openAiResponseToAnthropic,
} from '../../../shared/ai/protocol/index.js';
import { readResponseText } from '../http.js';
import { parseUpstreamJsonText } from './common.js';

export async function sendOpenAiNonStreaming(
  response,
  resource,
  res,
  {
    model,
    redactValues = [],
    secrets = [],
    metrics = null,
    upstreamWire = resource?.ai?.protocol,
  } = {},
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
    metrics?.captureStopReason(data?.choices?.[0]?.finish_reason);
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

export async function sendNonStreaming(
  response,
  resource,
  res,
  {
    model,
    redactValues = [],
    secrets = [],
    metrics = null,
    upstreamWire = resource?.ai?.protocol,
  } = {},
) {
  const text = await readResponseText(response);
  // 非流式的「首字时间」= 收到完整响应体的时点（见 db.js first_byte_ms 注释）。
  metrics?.markFirstByte();
  let data = parseUpstreamJsonText(text, { secrets, redactValues });
  if (upstreamWire === 'openai') {
    // 转换会覆写 model 字段，实际模型名必须在转换前采集。
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(data?.choices?.[0]?.finish_reason);
    data = openAiResponseToAnthropic(data, { model });
  } else {
    metrics?.captureAnthropicUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(data?.stop_reason);
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}
