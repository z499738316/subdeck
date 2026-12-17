/*
 * TTS 上游供应商白名单（1.34.0）。provider 是 TTS 资源的唯一事实来源，
 * 定义在协议层，供网关适配、保存校验与启动整理共同使用，避免多处枚举漂移。
 * 旧 TTS 重存/迁移诊断分支已在遗留清理批移除。
 */
export const AI_TTS_PROVIDERS: string[] = [
  'openai',
  'azure',
  'volcengine-v1',
  'volcengine-v3',
  'minimax',
];
