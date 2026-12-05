import { HttpError } from '../../../infra/errors.js';
import { NONCHAT_TIMEOUTS } from '../constants.js';
import {
  nonChatCostUnknown,
  readJsonUpstream,
  reportNonChatUsage,
  sendJsonText,
  upstreamJsonContentType,
} from '../providers/nonchat-io.js';
import {
  MULTIPART_FIELD_VALUE_LIMIT,
  analyzeAsrMultipart,
  applyAsrModelField,
  parseMultipartContentType,
} from '../providers/multipart.js';
import { estimateUploadedAudio, trustedAudioSeconds } from '../providers/audio-duration.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';

function parseAsrRequest(rawBody, contentType) {
  // 严格解析 Content-Type，并只把重建后的 canonical 头转发上游：
  // 客户端原始头（xboundary/重复 boundary/引号内嵌值等）不再有任何机会影响上游解析。
  const parsedContentType = parseMultipartContentType(contentType);
  if (!parsedContentType.ok) {
    throw new HttpError(parsedContentType.status, parsedContentType.message);
  }
  const boundary = parsedContentType.boundary;
  const multipart = analyzeAsrMultipart(rawBody, boundary);
  if (multipart.modelParts.length > 1) {
    throw new HttpError(400, 'multipart 中 model 字段重复，无法确定路由模型');
  }
  const modelPart = multipart.modelParts[0] || null;
  if (modelPart?.fileLike) {
    throw new HttpError(400, 'multipart 中 model 字段不能是文件');
  }
  if (modelPart && modelPart.valueEnd - modelPart.valueStart > MULTIPART_FIELD_VALUE_LIMIT) {
    throw new HttpError(400, 'multipart 中 model 字段过长');
  }
  const clientModel = modelPart
    ? rawBody.toString('utf8', modelPart.valueStart, modelPart.valueEnd).trim()
    : '';
  return {
    boundary,
    multipart,
    clientModel,
    canonicalContentType: parsedContentType.contentType,
  };
}

function resolveTranscriptionSeconds(payload, local) {
  const upstreamSeconds = trustedAudioSeconds(payload?.usage?.seconds ?? payload?.usage?.duration);
  if (upstreamSeconds > 0 && (!local.seconds || upstreamSeconds <= local.seconds + 5)) {
    return { audioSeconds: upstreamSeconds, estimated: false };
  }
  if (local.seconds > 0) {
    // 上游缺失/不可信时用本地媒体头；WAV 头自洽即为精确值。
    return { audioSeconds: local.seconds, estimated: !local.exact };
  }
  return { audioSeconds: 0, estimated: true };
}

function transcriptionFailoverOptions({
  rawBody,
  multipart,
  clientModel,
  contentType,
  clientHeaders,
  signal,
  onUpstream,
  runtime,
}) {
  return {
    model: clientModel,
    modelTypes: NONCHAT_ENTRIES.asr.modelTypes,
    endpointType: NONCHAT_ENTRIES.asr.endpointType,
    entryLabel: NONCHAT_ENTRIES.asr.label,
    rawBody,
    contentType,
    /*
     * first/weighted 路由不校验客户端 model；必须把 multipart 里的 model
     * 原位改写为命中条目的上游模型名，否则客户端可以指定任意（更贵的）模型，
     * 而计费仍按被选中资源的单价。客户端省略 model 时注入同一个字段，
     * 不能把上游默认模型留给计费资源。文件字节、boundary 与其他字段保持不变。
     */
    prepareRawBody: (resolved, row) => {
      void resolved;
      return applyAsrModelField(rawBody, multipart, row?.model || '');
    },
    timeoutMs: NONCHAT_TIMEOUTS.asr,
    signal,
    clientHeaders,
    onUpstream,
    runtime,
  };
}

export async function handleAudioTranscriptionRequest({
  res,
  aggregate,
  rawBody,
  contentType,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}) {
  const { boundary, multipart, clientModel, canonicalContentType } = parseAsrRequest(
    rawBody,
    contentType,
  );
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    transcriptionFailoverOptions({
      rawBody,
      multipart,
      clientModel,
      contentType: canonicalContentType,
      clientHeaders,
      signal,
      onUpstream,
      runtime,
    }),
  );
  const { text, payload } = await readJsonUpstream(response);
  const local = estimateUploadedAudio(rawBody, boundary);
  const { audioSeconds, estimated } = resolveTranscriptionSeconds(payload, local);
  reportNonChatUsage({
    onUsage,
    requestType: 'audio_transcription',
    resource,
    model: model || clientModel,
    upstreamModel,
    payload,
    units: audioSeconds > 0 ? { audio_seconds: audioSeconds } : null,
    estimated,
    costUnknown: nonChatCostUnknown(resource, 'audio_seconds', audioSeconds, row),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}
