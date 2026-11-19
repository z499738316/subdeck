import {
  aiEndpointSemantic,
  normalizeAiAuthMode,
  normalizeAiEndpointType,
  AI_TTS_PROVIDERS,
} from '../../shared/ai/protocol/index.js';

const TTS_MIGRATION_PROVIDERS = new Set(AI_TTS_PROVIDERS);
const TTS_MIGRATION_LEGACY_KEYS = ['voices', 'formats', 'sampleRates', 'strictVoices', 'speaker'];

/** 解析 TTS typeConfig 原文；返回是否可迁移的 JSON 对象。 */
function parseTtsTypeConfigRaw(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return { ok: true, value: {} };
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, value: {} };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, value: {} };
  }
}

/** 原始 ai_endpoints：判断 audio-speech 端点与未发布的 volc-tts 结构。 */
function ttsRawEndpointState(value) {
  if (!value) return { hasAudioSpeech: false, legacy: false };
  const text = String(value);
  const legacyByText = /volc-tts/i.test(text);
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return { hasAudioSpeech: false, legacy: legacyByText };
  }
  if (!Array.isArray(list)) return { hasAudioSpeech: false, legacy: legacyByText };
  let hasAudioSpeech = false;
  let legacy = false;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '').trim();
    const endpointPath = String(item.path || '').trim();
    if (!type || !endpointPath) continue;
    // 未发布的单厂商结构只认 volc-tts 端点类型；audio-speech +
    // /api/v3/tts/unidirectional 是 1.34.0 的正式 v3 端点。
    if (type.toLowerCase() === 'volc-tts') {
      legacy = true;
      continue;
    }
    const normalized = normalizeAiEndpointType(type);
    if (normalized.error) continue;
    if (aiEndpointSemantic({ type: normalized.value, path: endpointPath }) === 'audio-speech') {
      hasAudioSpeech = true;
    }
  }
  return { hasAudioSpeech, legacy };
}

export function nextTtsUpdate(counts, row) {
  const parsed = parseTtsTypeConfigRaw(row.ai_type_config);
  if (!parsed.ok) {
    counts.failed += 1;
    return null;
  }
  const config = parsed.value;
  const rawProvider = config.provider;
  // C-3：只有缺失/null/空字符串才回填 openai；数字、对象、数组等非字符串
  // 和未知字符串保留原值并标记失败，等待用户在编辑器里重新选择。
  if (rawProvider !== undefined && rawProvider !== null && typeof rawProvider !== 'string') {
    counts.failed += 1;
    return null;
  }
  const provider = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : '';
  if (provider && !TTS_MIGRATION_PROVIDERS.has(provider)) {
    counts.failed += 1;
    return null;
  }
  if (!String(row.ai_base_url || '').trim()) {
    counts.failed += 1;
    return null;
  }
  if (normalizeAiAuthMode(row.ai_auth) !== 'none' && !row.ai_key) {
    counts.failed += 1;
    return null;
  }
  const endpoints = ttsRawEndpointState(row.ai_endpoints);
  if (!endpoints.hasAudioSpeech || endpoints.legacy) {
    counts.failed += 1;
    return null;
  }
  const legacySpeaker = typeof config.speaker === 'string' ? config.speaker.trim() : '';
  if (legacySpeaker) {
    counts.failed += 1;
    return null;
  }

  const next = { ...config };
  if (!provider) next.provider = 'openai';
  if (!String(next.defaultVoice ?? '').trim() && Array.isArray(config.voices)) {
    const first = config.voices.find((item) => typeof item === 'string' && item.trim());
    if (first) next.defaultVoice = first.trim();
  }
  for (const key of TTS_MIGRATION_LEGACY_KEYS) delete next[key];

  // 幂等：结构未变化时计入 skipped，不产生任何写入/备份。
  if (JSON.stringify(config) === JSON.stringify(next)) {
    counts.skipped += 1;
    return null;
  }
  return { id: row.id, raw: row.ai_type_config, value: next };
}
