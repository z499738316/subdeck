import { HttpError } from '../../../infra/errors.js';
import type { AiEndpointConfig, AiModelResource, AiModelRow } from '../../../types/ai.js';
import {
  MAX_VIDEO_CONTENT_BYTES,
  NONCHAT_TIMEOUTS,
  STREAM_IDLE_TIMEOUT_MS,
  VIDEO_QUERY_TIMEOUT_MS,
} from '../constants.js';
import { runtimeTimeout } from '../http.js';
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

/** 响应写出 seam：Node http.ServerResponse 与测试注入对象都满足的网关子集。 */
interface HandlerResponse {
  headersSent: boolean;
  writableEnded: boolean;
  destroyed: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  once(event: string, listener: () => void): unknown;
  end(chunk?: unknown): unknown;
  destroy(): unknown;
}

/** 资源视图：视频签名载荷与路由注入的资源对象里本文件读取的字段。 */
interface VideoResourceView {
  id: number;
  ai?: AiModelResource | null;
}

/** 入站视频创建体：只声明本文件读取的字段。 */
interface VideoCreateBody {
  model?: unknown;
}

interface VideoCreateHandlerOptions {
  res: HandlerResponse;
  aggregate: { id?: number; slug?: string };
  body?: VideoCreateBody | null;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime: VideoRuntime;
}

interface VideoQueryHandlerOptions {
  res: HandlerResponse;
  aggregate: { id?: number; slug?: string };
  token: string;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  runtime: VideoRuntime;
}

interface VideoContentHandlerOptions {
  res: HandlerResponse;
  aggregate: { id?: number; slug?: string };
  token: string;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  runtime: VideoRuntime;
  onStreamError?: () => void;
}

/** 视频签名验签结果视图：字段来自 providers/video-signing.js 的 verifyVideoId。 */
interface VideoVerification {
  resource: VideoResourceView;
  upstreamId: string;
  row: AiModelRow;
  endpoint: AiEndpointConfig;
  mapping: string;
}

/** 网关 runtime 注入的视频工具子集（DEP-P2 #6：jose 签发/验签为异步）。 */
interface VideoRuntime {
  signVideoId(
    resourceId: number,
    upstreamId: string,
    issuedAt: number,
    rowIndex: number | null,
    mapping: string,
    aggregate: { id?: unknown; slug?: unknown },
    rowModel: string,
  ): Promise<string>;
  verifyVideoId(token: unknown, aggregate: unknown): Promise<VideoVerification | null>;
}

/** 非对话失败转移成功结果视图：字段来自 routing/nonchat.js 的成功返回。 */
interface NonChatOutcome {
  response: Response;
  resource: VideoResourceView;
  model: string;
  upstreamModel: unknown;
  row: AiModelRow | null;
}

/** 上游 JSON 载荷视图：字段来自不可信上游响应，读取方自行 typeof 守卫。 */
type UpstreamPayload = Awaited<ReturnType<typeof readJsonUpstream>>['payload'];

/** 二进制内容转发所需的响应视图（非对话入口返回的上游流式响应）。 */
type BinaryResponseView = Parameters<typeof streamUpstreamBinary>[0];

interface SignedVideoOutputOptions {
  runtime: VideoRuntime;
  payload: UpstreamPayload;
  text: string;
  aggregate: { id?: number; slug?: string };
  resource: VideoResourceView;
  row: AiModelRow | null;
  model: string;
}

/** providers/video-signing.js 的 10c JS seam：row 默认值形参在 checkJs:false 下被推断为 null。 */
type VideoMaxSecondsSeam = (resource: unknown, row?: AiModelRow | null) => number;

const videoMaxSecondsSeam = videoMaxSeconds as VideoMaxSecondsSeam;

async function signedVideoOutput({
  runtime,
  payload,
  text,
  aggregate,
  resource,
  row,
  model,
}: SignedVideoOutputOptions): Promise<string> {
  if (!payload || payload.id == null) return text;
  const upstreamId = String(payload.id);
  // 签名携带创建命中的模型行与对外名，查询/下载据此固定行端点并保留日志映射名。
  const signedId = await runtime.signVideoId(
    resource.id,
    upstreamId,
    Date.now(),
    row?.index ?? null,
    model,
    aggregate,
    row?.model ?? '',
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
}: VideoCreateHandlerOptions) {
  const requestedSeconds = validateRequestedVideoSeconds(body);
  const outcome: NonChatOutcome | void = await requestNonChatWithFailover(aggregate, {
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
    validateResource: (resolved: VideoResourceView, hitRow: AiModelRow | null) => {
      const maxSeconds = videoMaxSecondsSeam(resolved, hitRow);
      if (requestedSeconds > maxSeconds) {
        throw new HttpError(400, `该视频模型单次时长最多 ${maxSeconds} 秒`);
      }
    },
  });
  // routing/nonchat.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('非对话上游未返回结果');
  const { response, resource, model, upstreamModel, row } = outcome;
  const { text, payload } = await readJsonUpstream(response);
  const output = await signedVideoOutput({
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
}: VideoQueryHandlerOptions) {
  const verified = await runtime.verifyVideoId(token, aggregate);
  if (!verified) throw new HttpError(404, '视频任务不存在');
  const { resource, upstreamId, row, endpoint, mapping } = verified;
  const outcome: NonChatOutcome | void = await requestNonChatWithFailover(aggregate, {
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
  // routing/nonchat.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('非对话上游未返回结果');
  const { response } = outcome;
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
  onStreamError,
}: VideoContentHandlerOptions) {
  const verified = await runtime.verifyVideoId(token, aggregate);
  if (!verified) throw new HttpError(404, '视频任务不存在');
  const { resource, upstreamId, row, endpoint, mapping } = verified;
  const outcome: { response: Response } | void = await requestNonChatWithFailover(aggregate, {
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
  // routing/nonchat.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('非对话上游未返回结果');
  const { response } = outcome;
  // 边界：成功的内容下载响应必然带 body；缺失时 streamUpstreamBinary 内部按读取失败收尾（与 base 相同）。
  await streamUpstreamBinary(response as BinaryResponseView, res, {
    maxBytes: MAX_VIDEO_CONTENT_BYTES,
    fallbackContentType: 'application/octet-stream',
    idleMs: runtimeTimeout(runtime, 'streamIdle', STREAM_IDLE_TIMEOUT_MS),
    onError: () => onStreamError?.(),
  });
}
