import { NONCHAT_TIMEOUTS } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import { isNonStreamErrorPayload } from './error-payload.js';
import type { AiJsonObject } from '../../../types/ai.js';

/** 内置 0.5 秒静音 WAV，供 ASR 类型化连接测试使用；不落盘、不写日志。 */
export function buildSilentWav(seconds: unknown = 0.5, sampleRate: number = 8000) {
  const safeSeconds = Math.max(0.1, Math.min(600, Number(seconds) || 0.5));
  const samples = Math.max(1, Math.round(safeSeconds * sampleRate));
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

const TEST_MULTIPART_BOUNDARY = '----subdeck-connection-test';

function buildTranscriptionProbe(model: unknown) {
  const safeModel = String(model || '').replace(/[\r\n]/g, '');
  const wav = buildSilentWav(0.5);
  return {
    contentType: `multipart/form-data; boundary=${TEST_MULTIPART_BOUNDARY}`,
    body: Buffer.concat([
      Buffer.from(
        `--${TEST_MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${safeModel}\r\n` +
          `--${TEST_MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="probe.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
      ),
      wav,
      Buffer.from(`\r\n--${TEST_MULTIPART_BOUNDARY}--\r\n`),
    ]),
  };
}

function typedProbe(semantic: unknown, model: unknown, typeConfig: unknown) {
  void typeConfig;
  switch (semantic) {
    case 'embeddings':
      return { body: JSON.stringify({ model, input: 'ping' }), contentType: 'application/json' };
    case 'jina-rerank':
      return {
        body: JSON.stringify({ model, query: 'ping', documents: ['ping', 'pong'] }),
        contentType: 'application/json',
      };
    case 'image-generation':
      return {
        body: JSON.stringify({ model, prompt: 'ping', n: 1, size: '256x256' }),
        contentType: 'application/json',
      };
    case 'moderation':
      return { body: JSON.stringify({ model, input: 'ping' }), contentType: 'application/json' };
    case 'audio-transcription':
      return buildTranscriptionProbe(model);
    default:
      return null;
  }
}

function validateTypedProbe(semantic: unknown, text: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', {
      status: 502,
      retryable: false,
    });
  }
  if (isNonStreamErrorPayload(data)) {
    throw new AiUpstreamError('AI 上游返回错误响应', {
      status: 502,
      retryable: false,
    });
  }
  if (!data || typeof data !== 'object') {
    throw new AiUpstreamError('上游响应格式不符合预期', {
      status: 502,
      retryable: false,
    });
  }
  // 边界：上游 JSON（不可信）；对象守卫之后按本地视图读取。
  const payload = data as AiJsonObject;
  if (semantic === 'embeddings') {
    if (!Array.isArray(payload.data) && !Array.isArray(payload.embeddings)) {
      throw new AiUpstreamError('上游响应缺少向量数组，可能不是 Embeddings 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'jina-rerank') {
    if (!Array.isArray(payload.results)) {
      throw new AiUpstreamError('上游响应缺少 results，可能不是 Rerank 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'moderation') {
    if (!Array.isArray(payload.results)) {
      throw new AiUpstreamError('上游响应缺少 results，可能不是 Moderation 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  // audio-transcription / image-generation 没有跨供应商的稳定响应形状：
  // HTTP 200 且不是错误体即视为连通。测试结果不展示转写文本或图片内容。
}

const NONCHAT_TEST_TIMEOUTS = {
  embeddings: NONCHAT_TIMEOUTS.embeddings,
  'jina-rerank': NONCHAT_TIMEOUTS.rerank,
  moderation: NONCHAT_TIMEOUTS.moderation,
  'audio-speech': NONCHAT_TIMEOUTS.tts,
  'audio-transcription': NONCHAT_TIMEOUTS.asr,
  'image-generation': NONCHAT_TIMEOUTS.image,
};

/** 管理员 TTS 连接测试内部失败标记 → 固定错误码；公开 /ai 不使用。 */
const TTS_TEST_AUDIO_FAILURE_CODES = {
  empty: 'tts_test_audio_empty',
  invalid: 'tts_test_audio_invalid',
};

/** 测试连接的最小请求体：不同端点语义使用各自的协议形状。 */
function testEndpointBody(semantic: unknown, model: unknown) {
  if (semantic === 'openai-response-compact') return { model, input: 'ping' };
  if (semantic === 'openai-response') {
    return { model, input: 'ping', max_output_tokens: 16 };
  }
  return {
    model,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'ping' }],
  };
}

/** 按端点语义校验测试响应，确认地址与协议类型匹配。 */
function validateTestResponse(semantic: unknown, contentType: string, text: string) {
  if (
    contentType.includes('text/event-stream') ||
    text.trimStart().startsWith('event:') ||
    text.trimStart().startsWith('data:')
  ) {
    return;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', {
      status: 502,
      retryable: false,
    });
  }
  if (isNonStreamErrorPayload(data)) {
    throw new AiUpstreamError('AI 上游返回错误响应', {
      status: 502,
      retryable: false,
    });
  }
  if (semantic === 'anthropic') {
    if (data.type !== 'message' && !Array.isArray(data.content)) {
      throw new AiUpstreamError('上游响应不是 Anthropic Messages 格式', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'openai') {
    if (!Array.isArray(data.choices)) {
      throw new AiUpstreamError('上游响应缺少 choices，可能不是 OpenAI Chat Completions 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'openai-response') {
    if (
      data.object !== 'response' &&
      !Array.isArray(data.output) &&
      data.type !== 'response.completed'
    ) {
      throw new AiUpstreamError('上游响应不是 OpenAI Responses 格式', {
        status: 502,
        retryable: false,
      });
    }
  }
  // compact 端点没有稳定的公开响应形状：HTTP 200 且不是错误体即视为通过。
}

export {
  NONCHAT_TEST_TIMEOUTS,
  TTS_TEST_AUDIO_FAILURE_CODES,
  buildTranscriptionProbe,
  testEndpointBody,
  typedProbe,
  validateTestResponse,
  validateTypedProbe,
};
