import type { AiModelResource, AiModelRow } from '../../../types/ai.js';
import { NONCHAT_TIMEOUTS } from '../constants.js';
import {
  nonChatCostUnknown,
  readJsonUpstream,
  reportNonChatUsage,
  sendJsonText,
  upstreamJsonContentType,
} from '../providers/nonchat-io.js';
import {
  estimateMp3Seconds,
  estimateWavSeconds,
  trustedAudioSeconds,
} from '../providers/audio-duration.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';

/** 响应写出 seam：Node http.ServerResponse 与测试注入对象都满足的网关子集。 */
interface HandlerResponse {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: unknown): unknown;
}

/** multipart 解析后的音频文件视图（b5a 分发器保证 file 非空后才调用）。 */
interface TranscriptionFile {
  fieldname: string;
  filename?: string;
  mimetype?: string;
  buffer: Buffer;
}

/** 资源视图：非对话路由注入的资源对象里本文件读取的 ai 字段。 */
interface ResourceView {
  ai?: AiModelResource | null;
}

/** 入站 multipart 字段：非文件 part 的 value 均为字符串。 */
type TranscriptionFields = Map<string, string>;

interface TranscriptionHandlerOptions {
  res: HandlerResponse;
  aggregate: unknown;
  fields: TranscriptionFields;
  file: TranscriptionFile;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime?: unknown;
}

/** 上游 JSON 载荷视图：字段来自不可信上游响应，读取方自行 typeof 守卫。 */
interface TranscriptionPayload {
  usage?: { seconds?: unknown; duration?: unknown } | null;
}

interface LocalAudioSeconds {
  seconds: number;
  exact: boolean;
}

/** 非对话失败转移成功结果视图：字段来自 routing/nonchat.js 的成功返回。 */
interface NonChatOutcome {
  response: Response;
  resource: ResourceView;
  model: string;
  upstreamModel: unknown;
  row: AiModelRow | null;
}

export function resolveTranscriptionSeconds(
  payload: TranscriptionPayload | null,
  local: LocalAudioSeconds,
) {
  const upstreamSeconds = trustedAudioSeconds(payload?.usage?.seconds ?? payload?.usage?.duration);
  if (upstreamSeconds > 0 && (!local.seconds || upstreamSeconds <= local.seconds + 5)) {
    return { audioSeconds: upstreamSeconds, estimated: false };
  }
  if (local.seconds > 0) {
    return { audioSeconds: local.seconds, estimated: !local.exact };
  }
  return { audioSeconds: 0, estimated: true };
}

async function localAudioSeconds(file: TranscriptionFile): Promise<LocalAudioSeconds> {
  const wavSeconds = await estimateWavSeconds(file.buffer);
  if (wavSeconds > 0) return { seconds: wavSeconds, exact: true };
  const mp3Seconds = await estimateMp3Seconds(file.buffer);
  if (mp3Seconds > 0) return { seconds: mp3Seconds, exact: false };
  return { seconds: 0, exact: false };
}

/** 用插件解析出的字段/文件重建上游 multipart；model 按命中条目改写。 */
function buildFormData(fields: TranscriptionFields, file: TranscriptionFile, model: string) {
  const form = new FormData();
  let hasModel = false;
  for (const [name, value] of fields) {
    if (name === 'model') {
      form.append('model', model);
      hasModel = true;
    } else {
      form.append(name, value);
    }
  }
  if (!hasModel) form.append('model', model);
  form.append(
    file.fieldname,
    // 边界：file.buffer 由 b5a 分发器用 part.toBuffer() 产出（Node Buffer 是合法 BlobPart）。
    new Blob([file.buffer as BlobPart], { type: file.mimetype || 'application/octet-stream' }),
    file.filename || 'audio',
  );
  return form;
}

export async function handleAudioTranscriptionRequest({
  res,
  aggregate,
  fields,
  file,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}: TranscriptionHandlerOptions) {
  const clientModel = String(fields.get('model') || '').trim();
  const outcome: NonChatOutcome | void = await requestNonChatWithFailover(aggregate, {
    model: clientModel,
    modelTypes: NONCHAT_ENTRIES.asr.modelTypes,
    endpointType: NONCHAT_ENTRIES.asr.endpointType,
    entryLabel: NONCHAT_ENTRIES.asr.label,
    contentType: '',
    prepareRawBody: (resolved: ResourceView, selectedRow: AiModelRow | null) =>
      buildFormData(fields, file, selectedRow?.model || ''),
    timeoutMs: NONCHAT_TIMEOUTS.asr,
    signal,
    clientHeaders,
    onUpstream,
    runtime,
  });
  // routing/nonchat.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('非对话上游未返回结果');
  const { response, resource, model, upstreamModel, row } = outcome;
  const { text, payload } = await readJsonUpstream(response);
  const local = await localAudioSeconds(file);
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
