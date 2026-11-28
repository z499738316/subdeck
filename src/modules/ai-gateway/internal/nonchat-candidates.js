/*
 * 非对话入口元数据（2.6.0）：入口 → 目标类型 / 端点类型 / 中文短名。
 * 候选解析已统一到 routing/target-candidates.js；本文件不再读聚合配置。
 */
import {
  aiModelTypeInfo,
  inferAiModelType,
  normalizeAiModelType,
} from '../../../shared/ai/protocol/index.js';
import { findEndpointByTypes } from './candidates-common.js';

export const NONCHAT_ENTRIES = {
  embeddings: { modelTypes: ['embedding'], endpointType: 'embeddings', label: '向量' },
  rerank: { modelTypes: ['rerank'], endpointType: 'jina-rerank', label: '重排' },
  tts: {
    modelTypes: ['tts'],
    endpointType: 'audio-speech',
    endpointTypes: ['audio-speech'],
    label: 'TTS',
  },
  asr: { modelTypes: ['asr'], endpointType: 'audio-transcription', label: 'ASR' },
  image: { modelTypes: ['image'], endpointType: 'image-generation', label: '图像' },
  video: { modelTypes: ['video'], endpointType: 'openai-video', label: '视频' },
  moderation: { modelTypes: ['moderation'], endpointType: 'moderation', label: '审核' },
};

/** 资源级有效模型类型（行 type 为空时继承资源 ai.modelType，再回退端点推断）。 */
export function resourceModelType(resource) {
  const ai = resource?.ai || {};
  return ai.modelType ? normalizeAiModelType(ai.modelType) : inferAiModelType(ai);
}

export { findEndpointByTypes };

export function nonChatTypeLabel(entry) {
  return entry.modelTypes.map((type) => aiModelTypeInfo(type)?.short || type).join('/');
}
