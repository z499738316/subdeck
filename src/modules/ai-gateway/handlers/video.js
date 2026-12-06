import { HttpError } from '../../../infra/errors.js';
import { MAX_VIDEO_CONTENT_BYTES, NONCHAT_TIMEOUTS, VIDEO_QUERY_TIMEOUT_MS } from '../constants.js';
import {
  nonChatCostUnknown,
  readJsonUpstream,
  reportNonChatUsage,
  sendJsonText,
  streamUpstreamBinary,
} from '../providers/nonchat-io.js';
import {
  resolveVideoSeconds,
  rewriteVideoPayload,
  validateRequestedVideoSeconds,
  videoEndpointPath,
  videoMaxSeconds,
} from '../providers/video-signing.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';

function signedVideoOutput({ runtime, payload, text, aggregate, resource, row, model }) {
  if (!payload || payload.id == null) return text;
  const upstreamId = String(payload.id);
  // 签名携带创建命中的模型行与对外名，查询/下载据此固定行端点并保留日志映射名。
  const signedId = runtime.signVideoId(
    resource.id,
    upstreamId,
    Date.now(),
    row?.index ?? null,
    model,
  );
  return JSON.stringify(rewriteVideoPayload(payload, aggregate.slug, signedId));
}

export async function handleVideoCreateRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}) {
  const requestedSeconds = validateRequestedVideoSeconds(body);
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    {
      model: body?.model,
      modelTypes: NONCHAT_ENTRIES.video.modelTypes,
      endpointType: NONCHAT_ENTRIES.video.endpointType,
      entryLabel: NONCHAT_ENTRIES.video.label,
      body,
      contentType: 'application/json',
      timeoutMs: NONCHAT_TIMEOUTS.video,
      signal,
      clientHeaders,
      onUpstream,
      runtime,
      validateResource: (resolved, hitRow) => {
        const maxSeconds = videoMaxSeconds(resolved, hitRow);
        if (requestedSeconds > maxSeconds) {
          throw new HttpError(400, `该视频模型单次时长最多 ${maxSeconds} 秒`);
        }
      },
    },
  );
  const { text, payload } = await readJsonUpstream(response);
  const output = signedVideoOutput({
    runtime,
    payload,
    text,
    aggregate,
    resource,
    row,
    model,
  });
  const { seconds, estimated } = resolveVideoSeconds(payload, body);
  reportNonChatUsage({
    onUsage,
    requestType: 'videos_create',
    resource,
    model,
    upstreamModel,
    payload,
    units: seconds > 0 ? { video_seconds: seconds } : null,
    estimated,
    costUnknown: nonChatCostUnknown(resource, 'video_seconds', seconds, row),
  });
  sendJsonText(res, response.status, output, 'application/json; charset=utf-8');
}

export async function handleVideoQueryRequest({
  res,
  aggregate,
  token,
  clientHeaders,
  signal,
  onUpstream,
  runtime,
}) {
  const verified = runtime.verifyVideoId(token, aggregate);
  if (!verified) throw new HttpError(404, '视频任务不存在');
  const { resource, upstreamId, row, endpoint, mapping } = verified;
  const { response } = await requestNonChatWithFailover(aggregate, {
    model: mapping || row.mappings[0] || row.model,
    modelTypes: NONCHAT_ENTRIES.video.modelTypes,
    endpointType: NONCHAT_ENTRIES.video.endpointType,
    entryLabel: NONCHAT_ENTRIES.video.label,
    method: 'GET',
    endpointPath: videoEndpointPath(endpoint, upstreamId, false),
    fixedResource: resource,
    fixedRow: row,
    checkBudget: false,
    timeoutMs: VIDEO_QUERY_TIMEOUT_MS,
    signal,
    clientHeaders,
    onUpstream,
    runtime,
  });
  const { text, payload } = await readJsonUpstream(response);
  const signedId = String(token);
  const output = payload
    ? JSON.stringify(rewriteVideoPayload(payload, aggregate.slug, signedId))
    : text;
  sendJsonText(res, response.status, output, 'application/json; charset=utf-8');
}

export async function handleVideoContentRequest({
  res,
  aggregate,
  token,
  clientHeaders,
  signal,
  runtime,
}) {
  const verified = runtime.verifyVideoId(token, aggregate);
  if (!verified) throw new HttpError(404, '视频任务不存在');
  const { resource, upstreamId, row, endpoint, mapping } = verified;
  const { response } = await requestNonChatWithFailover(aggregate, {
    model: mapping || row.mappings[0] || row.model,
    modelTypes: NONCHAT_ENTRIES.video.modelTypes,
    endpointType: NONCHAT_ENTRIES.video.endpointType,
    entryLabel: NONCHAT_ENTRIES.video.label,
    method: 'GET',
    endpointPath: videoEndpointPath(endpoint, upstreamId, true),
    fixedResource: resource,
    fixedRow: row,
    checkBudget: false,
    // 视频内容单独放开到 512MB；JSON 入口仍保持 32MB 默认上限。
    maxResponseBytes: MAX_VIDEO_CONTENT_BYTES,
    timeoutMs: VIDEO_QUERY_TIMEOUT_MS,
    signal,
    clientHeaders,
    onUpstream: null,
    runtime,
  });
  await streamUpstreamBinary(response, res, {
    maxBytes: MAX_VIDEO_CONTENT_BYTES,
    fallbackContentType: 'application/octet-stream',
  });
}
