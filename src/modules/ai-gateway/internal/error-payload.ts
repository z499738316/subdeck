import { hasMeaningfulUpstreamError } from '../../../shared/ai/protocol/index.js';
import type { AiDynamicValue, AiJsonObject } from '../../../types/ai.js';

/** 非流式成功响应可能附带 error:null 与状态 message，成功 type 优先。 */
const NON_STREAM_SUCCESS_TYPES = new Set(['message', 'completion', 'chat.completion']);

/**
 * 上游 HTTP 200 也可能返回错误对象（Anthropic `{type:"error"}` 或
 * OpenAI `{error:{...}}`）。这类响应不能当成成功结果转发。
 */
export function hasUpstreamErrorPayload(data: unknown) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  // 边界：上游 JSON（响应体/流帧）；对象/非数组守卫之后按本地视图读取。
  const payload = data as AiJsonObject;
  if (payload.type === 'error' || payload.object === 'error') return true;
  // error:null/false/0/""/{} 与 {code:0} 常见于正常响应的占位字段，不能当成错误。
  return hasMeaningfulUpstreamError(payload.error as AiDynamicValue);
}

/**
 * 非流式同协议透传前的补充判定：部分兼容上游把真正的错误写成
 * `error:null` + 顶层 `message`。只有同时没有 `choices` 且顶层 `message`
 * 非空时才判定为错误，避免误伤正常的成功响应（成功响应总带 choices/type）。
 */
export function hasPlaceholderErrorWithMessage(data: unknown) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  // 边界：上游 JSON；对象/非数组守卫之后按本地视图读取。
  const payload = data as AiJsonObject;
  if (!Object.hasOwn(payload, 'error')) return false;
  if (hasMeaningfulUpstreamError(payload.error as AiDynamicValue)) return false;
  if (Array.isArray(payload.choices)) return false;
  return typeof payload.message === 'string' && payload.message.trim() !== '';
}

/** 非流式 JSON 响应是否应按上游错误处理。 */
export function isNonStreamErrorPayload(data: unknown) {
  // 真实错误优先于成功 type：部分上游会返回 `type:"message"` 等成功类型，
  // 同时附带真实 error 对象；必须先判错，否则同协议透传会回显错误详情，
  // 跨协议转换还会把失败静默当成成功。
  if (hasUpstreamErrorPayload(data)) return true;
  const payload =
    data && typeof data === 'object' && !Array.isArray(data)
      ? // 边界：上游 JSON；上面的对象/非数组守卫之后按本地视图读取。
        (data as AiJsonObject)
      : null;
  if (payload && typeof payload.type === 'string' && NON_STREAM_SUCCESS_TYPES.has(payload.type)) {
    return false;
  }
  return hasPlaceholderErrorWithMessage(data);
}
