/*
 * TTS provider 公共入口：配置解析、入站参数解析、上游请求构造与响应收集。
 * handler 与 test-upstream 只从这里导入，不直接依赖内部文件。
 */
export {
  countUnicodeCodePoints,
  isVolcV1Voice,
  resolveTtsProvider,
  ttsConfigError,
  ttsResaveError,
  ttsResourceEnum,
  ttsResourceId,
  ttsResourceSampleRate,
  ttsResourceText,
  ttsTrimString,
  ttsTypeConfig,
} from './config.js';
export {
  buildTtsUpstreamRequest,
  decodeTtsBase64,
  resolveTtsRequest,
  ttsContentType,
  ttsContentTypeForProvider,
} from './request.js';
export { collectTtsProviderResponse, collectVolcTtsAudio } from './collect.js';
