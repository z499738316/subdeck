/*
 * TTS「需重新配置 provider」派生：列表/表格/编辑器共用。
 * 兼容资源 ai 视图（{modelType,models,typeConfig}）与表单值（{modelType,models,tts}）。
 */
import {
  hasTtsRows,
  readTtsConfigFromTypeConfig,
  ttsConfigValuesFromInput,
  ttsProviderState,
} from './tts-config';
import type { TtsConfigInput, TtsHostLike, TtsProviderState } from './types';

export interface TtsProviderReconfigView {
  needsReconfig: boolean;
  state: TtsProviderState;
  rawProvider: string;
  hasTts: boolean;
}

function aiHasTtsRows(
  ai:
    | {
        modelType?: unknown;
        models?: unknown;
      }
    | null
    | undefined,
): boolean {
  if (!ai || typeof ai !== 'object') return false;
  const modelType = String(ai.modelType ?? '')
    .trim()
    .toLowerCase();
  const models = Array.isArray(ai.models) ? ai.models : [];
  if (modelType === 'tts') return true;
  return models.some((row) => {
    const record = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
    const type = String(record.type ?? '')
      .trim()
      .toLowerCase();
    return (type || modelType) === 'tts';
  });
}

/**
 * 统一「需重新配置 provider」派生（列表/表格/编辑器共用）：
 * 兼容资源 ai 视图（{modelType,models,typeConfig}）与表单值（{modelType,models,tts}）。
 * provider 缺失/非法才判定；残留合法 provider + protocol=sse 继续走协议告警。
 */
export function ttsNeedsProviderReconfig(
  input:
    | {
        modelType?: unknown;
        models?: unknown;
        typeConfig?: unknown;
        tts?: unknown;
        enabled?: unknown;
      }
    | null
    | undefined,
): TtsProviderReconfigView {
  if (!input || typeof input !== 'object') {
    return { needsReconfig: false, state: 'ok', rawProvider: '', hasTts: false };
  }
  const hasFormTts = Object.hasOwn(input, 'tts');
  const hasTts = hasFormTts ? hasTtsRows(input as TtsHostLike) : aiHasTtsRows(input);
  if (!hasTts) return { needsReconfig: false, state: 'ok', rawProvider: '', hasTts: false };
  let rawProvider: string;
  if (hasFormTts) {
    rawProvider = ttsConfigValuesFromInput(input.tts as TtsConfigInput).provider;
  } else {
    const rawConfig =
      input.typeConfig && typeof input.typeConfig === 'object' && !Array.isArray(input.typeConfig)
        ? (input.typeConfig as Record<string, unknown>)
        : {};
    rawProvider = readTtsConfigFromTypeConfig(rawConfig).provider;
  }
  const state = ttsProviderState(rawProvider);
  return {
    needsReconfig: state !== 'ok',
    state,
    rawProvider,
    hasTts: true,
  };
}
