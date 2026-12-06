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

function resolveTranscriptionSeconds(payload, local) {
  const upstreamSeconds = trustedAudioSeconds(payload?.usage?.seconds ?? payload?.usage?.duration);
  if (upstreamSeconds > 0 && (!local.seconds || upstreamSeconds <= local.seconds + 5)) {
    return { audioSeconds: upstreamSeconds, estimated: false };
  }
  if (local.seconds > 0) {
    return { audioSeconds: local.seconds, estimated: !local.exact };
  }
  return { audioSeconds: 0, estimated: true };
}

function localAudioSeconds(file) {
  const wavSeconds = estimateWavSeconds(file.buffer);
  if (wavSeconds > 0) return { seconds: wavSeconds, exact: true };
  const mp3Seconds = estimateMp3Seconds(file.buffer);
  if (mp3Seconds > 0) return { seconds: mp3Seconds, exact: false };
  return { seconds: 0, exact: false };
}

/** 用插件解析出的字段/文件重建上游 multipart；model 按命中条目改写。 */
function buildFormData(fields, file, model) {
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
    new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' }),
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
}) {
  const clientModel = String(fields.get('model') || '').trim();
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    {
      model: clientModel,
      modelTypes: NONCHAT_ENTRIES.asr.modelTypes,
      endpointType: NONCHAT_ENTRIES.asr.endpointType,
      entryLabel: NONCHAT_ENTRIES.asr.label,
      contentType: '',
      prepareRawBody: (resolved, selectedRow) =>
        buildFormData(fields, file, selectedRow?.model || ''),
      timeoutMs: NONCHAT_TIMEOUTS.asr,
      signal,
      clientHeaders,
      onUpstream,
      runtime,
    },
  );
  const { text, payload } = await readJsonUpstream(response);
  const local = localAudioSeconds(file);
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
