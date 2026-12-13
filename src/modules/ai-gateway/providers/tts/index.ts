/*
 * TTS provider 公共入口：配置解析、入站参数解析、上游请求构造与响应收集。
 * handler 只从这里导入；test-upstream 的 content-type 判定直接使用 request.js
 * 单副本（S6-Opt-5 D9），TTS_V1_FORMAT_MAP 只在 config.js 维护。
 */
export { resolveTtsProvider, ttsResaveError } from './config.js';
export { buildTtsUpstreamRequest, resolveTtsRequest } from './request.js';
export { collectTtsProviderResponse, collectVolcTtsAudio } from './collect.js';
