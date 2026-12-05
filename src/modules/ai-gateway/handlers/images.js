import { HttpError } from '../../../infra/errors.js';
import { aiWithRowOverrides } from '../../../shared/ai/models.js';
import { MAX_IMAGE_COUNT, NONCHAT_TIMEOUTS } from '../constants.js';
import {
  nonChatCostUnknown,
  readJsonUpstream,
  reportNonChatUsage,
  sendJsonText,
  upstreamJsonContentType,
} from '../providers/nonchat-io.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';

/** 客户端 n 只接受 1–10 的整数；缺失返回 0，非法直接 400，避免上游被放大调用。 */
function normalizeRequestedImageCount(value) {
  if (value === undefined || value === null || value === '') return 0;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > MAX_IMAGE_COUNT) {
    throw new HttpError(400, `n 必须是 1–${MAX_IMAGE_COUNT} 之间的整数`);
  }
  return count;
}

/** 资源配置的 maxImages 优先（行级 typeConfig 优先，否则资源级），未配置或越界时用硬上限 10。 */
function resourceMaxImages(resource, row = null) {
  const ai = row ? aiWithRowOverrides(resource?.ai, row) : resource?.ai;
  const configured = Number(ai?.typeConfig?.maxImages);
  return Number.isInteger(configured) && configured >= 1 && configured <= MAX_IMAGE_COUNT
    ? configured
    : MAX_IMAGE_COUNT;
}

export async function handleImageGenerationRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}) {
  const requestedCount = normalizeRequestedImageCount(body?.n);
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    {
      model: body?.model,
      modelTypes: NONCHAT_ENTRIES.image.modelTypes,
      endpointType: NONCHAT_ENTRIES.image.endpointType,
      entryLabel: NONCHAT_ENTRIES.image.label,
      body,
      contentType: 'application/json',
      timeoutMs: NONCHAT_TIMEOUTS.image,
      signal,
      clientHeaders,
      onUpstream,
      runtime,
      validateResource: (resolved, hitRow) => {
        const maxImages = resourceMaxImages(resolved, hitRow);
        if (requestedCount > maxImages) {
          throw new HttpError(400, `该图像模型单次最多生成 ${maxImages} 张`);
        }
      },
    },
  );
  const { text, payload } = await readJsonUpstream(response);
  const maxImages = resourceMaxImages(resource, row);
  const responseCount = Array.isArray(payload?.data) ? payload.data.length : null;
  // 上游返回的张数也必须有上界；异常大数组只按可信上限计费并标记估算。
  const images = responseCount != null ? Math.min(responseCount, maxImages) : requestedCount;
  reportNonChatUsage({
    onUsage,
    requestType: 'images',
    resource,
    model,
    upstreamModel,
    payload,
    units: { images },
    estimated: responseCount == null || responseCount > maxImages,
    costUnknown: nonChatCostUnknown(resource, 'images', images, row),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

export async function handleModerationRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}) {
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    {
      model: body?.model,
      modelTypes: NONCHAT_ENTRIES.moderation.modelTypes,
      endpointType: NONCHAT_ENTRIES.moderation.endpointType,
      entryLabel: NONCHAT_ENTRIES.moderation.label,
      body,
      contentType: 'application/json',
      timeoutMs: NONCHAT_TIMEOUTS.moderation,
      signal,
      clientHeaders,
      onUpstream,
      runtime,
    },
  );
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  const hasTokens = promptTokens > 0;
  reportNonChatUsage({
    onUsage,
    requestType: 'moderations',
    resource,
    model,
    upstreamModel,
    payload,
    units: hasTokens ? { tokens: promptTokens } : null,
    estimated: !hasTokens,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens, row),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}
