/*
 * AI 协议类型骨架：归属 src/shared/ai/**、AI 网关与 docs/ai-model-types.md；
 * 批次 3/6 填充模型、上游协议与计费口径，统一 unknown + 守卫，禁止 any。
 * 本文件只允许类型声明，不得有运行期 import 或副作用。
 */
export type AiModelType =
  'chat' | 'embedding' | 'rerank' | 'tts' | 'asr' | 'image' | 'video' | 'moderation';

export type AiProviderProtocol = 'anthropic' | 'openai';
