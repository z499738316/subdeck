/*
 * 抽屉内的端点/价格/预算/类型交互：受控草稿更新，不落库。
 * 端点采用「数组 + 逐行单行 JSON 文本」双表示：JSON 解析成功才写数组，名称单独编辑。
 */
import { useCallback, useMemo } from 'react';
import {
  AI_ENDPOINT_INFO,
  AI_ENDPOINT_MAX,
  defaultEndpointValuesForType,
  endpointCompatibleWithType,
  endpointPresetForType,
  endpointTypeShort,
  nextEndpointName,
  parseEndpointJsonLine,
  serializeEndpointJsonLine,
} from '@/lib/ai-endpoints';
import type { AiEndpoint } from '@/lib/ai-endpoints';
import type { RowBudgetValues } from '@/lib/ai-model-budget';
import type { AiModelRowValues, AiRowPricingValues } from '../ai-model/schema';
import { typeChangeMessage } from './model-drawer-draft';
import type { EndpointPatch, EndpointTypeOption, ModelRowPatch } from './model-drawer-types';
import type { DrawerCore } from './use-model-drawer-core';

type DraftEndpoint = AiModelRowValues['endpoints'][number];

/** 内置端点类型全量顺序（与后端 AI_ENDPOINT_TYPES 一致，11 种）。 */
const ENDPOINT_TYPE_ORDER = Object.values(AI_ENDPOINT_INFO).map((info) => info.value);

function draftEndpointOf(endpoint: AiEndpoint): DraftEndpoint {
  return {
    name: String(endpoint.name ?? ''),
    type: String(endpoint.type ?? ''),
    path: String(endpoint.path ?? ''),
    method: String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
  };
}

export function useBasicActions(core: DrawerCore) {
  return useCallback(
    (patch: ModelRowPatch) => {
      if (!core.draft) return;
      core.setDraft({ ...core.draft, ...patch } as AiModelRowValues);
    },
    [core],
  );
}

function usedEndpointTypes(draft: AiModelRowValues | null): Set<string> {
  return new Set(
    (draft?.endpoints ?? []).map((endpoint) => endpoint.type.trim().toLowerCase()).filter(Boolean),
  );
}

function endpointOptionState(
  draft: AiModelRowValues | null,
  effectiveType: string,
): { countBlocked: boolean; countReason?: string } {
  const count = draft?.endpoints.length ?? 0;
  if (effectiveType !== 'chat' && count >= 1) {
    return { countBlocked: true, countReason: '非对话模型只能有 1 条端点。' };
  }
  if (effectiveType === 'chat' && count >= AI_ENDPOINT_MAX) {
    return { countBlocked: true, countReason: `对话模型最多 ${AI_ENDPOINT_MAX} 条端点。` };
  }
  return { countBlocked: false };
}

/** 内置端点类型全量选项：不兼容/已添加/超限项禁用并给出原因，不静默允许非法保存。 */
function useAddTypeOptions(draft: AiModelRowValues | null, effectiveType: string) {
  return useMemo<EndpointTypeOption[]>(() => {
    const used = usedEndpointTypes(draft);
    const { countBlocked, countReason } = endpointOptionState(draft, effectiveType);
    return ENDPOINT_TYPE_ORDER.map((type) => {
      const short = endpointTypeShort(type);
      const preset = endpointPresetForType(type);
      if (!endpointCompatibleWithType(effectiveType, preset)) {
        return {
          value: type,
          label: `${short}（不兼容）`,
          disabled: true,
          reason: '与当前模型类型不兼容',
        };
      }
      if (used.has(type.toLowerCase())) {
        return {
          value: type,
          label: `${short}（已添加）`,
          disabled: true,
          reason: '已添加该端点类型',
        };
      }
      if (countBlocked) {
        return { value: type, label: `${short}（已达上限）`, disabled: true, reason: countReason };
      }
      return { value: type, label: short, disabled: false };
    });
  }, [draft, effectiveType]);
}

function useEndpointJsonAction(core: DrawerCore) {
  return useCallback(
    (index: number, text: string) => {
      if (!core.draft) return;
      if (index < 0 || index >= core.endpointTexts.length) return;
      const nextTexts = [...core.endpointTexts];
      nextTexts[index] = text;
      core.setEndpointTexts(nextTexts);
      const nextErrors = { ...core.endpointErrors };
      const parsed = parseEndpointJsonLine(text);
      if (!parsed.ok) {
        nextErrors[index] = parsed.error;
        core.setEndpointErrors(nextErrors);
        return;
      }
      delete nextErrors[index];
      core.setEndpointErrors(nextErrors);
      const endpoints = core.draft.endpoints.map((endpoint, current) =>
        current === index
          ? {
              ...endpoint,
              type: parsed.endpoint.type,
              path: parsed.endpoint.path,
              method: parsed.endpoint.method,
            }
          : endpoint,
      );
      core.setDraft({ ...core.draft, endpoints });
    },
    [core],
  );
}

function useEndpointEditActions(core: DrawerCore) {
  const updateEndpoint = useCallback(
    (index: number, patch: EndpointPatch) => {
      if (!core.draft) return;
      if (index < 0 || index >= core.draft.endpoints.length) return;
      const endpoints = core.draft.endpoints.map((endpoint, current) =>
        current === index ? { ...endpoint, name: String(patch.name ?? '') } : endpoint,
      );
      core.setDraft({ ...core.draft, endpoints });
    },
    [core],
  );
  const removeEndpoint = useCallback(
    (index: number) => {
      if (!core.draft) return;
      if (index < 0 || index >= core.draft.endpoints.length) return;
      const endpoints = core.draft.endpoints.filter((_, current) => current !== index);
      const texts = core.endpointTexts.filter((_, current) => current !== index);
      const errors: Record<number, string> = {};
      for (const [key, message] of Object.entries(core.endpointErrors)) {
        const current = Number(key);
        if (current === index) continue;
        errors[current > index ? current - 1 : current] = message;
      }
      core.setDraft({ ...core.draft, endpoints });
      core.setEndpointTexts(texts);
      core.setEndpointErrors(errors);
    },
    [core],
  );
  return { updateEndpoint, removeEndpoint };
}

function canAppendEndpoint(draft: AiModelRowValues, effectiveType: string, type: string): boolean {
  if (!type || !ENDPOINT_TYPE_ORDER.includes(type)) return false;
  if (!endpointCompatibleWithType(effectiveType, endpointPresetForType(type))) return false;
  if (effectiveType !== 'chat' && draft.endpoints.length >= 1) return false;
  if (effectiveType === 'chat' && draft.endpoints.length >= AI_ENDPOINT_MAX) return false;
  return !draft.endpoints.some(
    (endpoint) => endpoint.type.trim().toLowerCase() === type.toLowerCase(),
  );
}

function useEndpointAddActions(
  core: DrawerCore,
  effectiveType: string,
  protocol: 'openai' | 'anthropic' = 'anthropic',
) {
  const addEndpoint = useCallback(
    (type: string) => {
      if (!core.draft) return;
      const normalized = String(type ?? '').trim();
      if (!canAppendEndpoint(core.draft, effectiveType, normalized)) return;
      const preset = endpointPresetForType(normalized);
      const name = nextEndpointName(normalized, core.draft.endpoints);
      const endpoint = { ...draftEndpointOf(preset), name };
      const text = serializeEndpointJsonLine(preset, { includeType: true });
      core.setDraft({ ...core.draft, endpoints: [...core.draft.endpoints, endpoint] });
      core.setEndpointTexts([...core.endpointTexts, text]);
    },
    [core, effectiveType],
  );
  const resetEndpointsToDefault = useCallback(() => {
    if (!core.draft) return;
    const presets = defaultEndpointValuesForType(effectiveType, protocol);
    core.setDraft({ ...core.draft, endpoints: presets.map(draftEndpointOf) });
    core.setEndpointTexts(
      presets.map((endpoint) => serializeEndpointJsonLine(endpoint, { includeType: true })),
    );
    core.setEndpointErrors({});
  }, [core, effectiveType, protocol]);
  return { addEndpoint, resetEndpointsToDefault };
}

export function useEndpointActions(
  core: DrawerCore,
  effectiveType: string,
  protocol: 'openai' | 'anthropic' = 'anthropic',
) {
  const addTypeOptions = useAddTypeOptions(core.draft, effectiveType);
  const setEndpointJson = useEndpointJsonAction(core);
  const edit = useEndpointEditActions(core);
  const add = useEndpointAddActions(core, effectiveType, protocol);
  return {
    addTypeOptions,
    canAddEndpoint: addTypeOptions.some((option) => !option.disabled),
    setEndpointJson,
    updateEndpoint: edit.updateEndpoint,
    removeEndpoint: edit.removeEndpoint,
    addEndpoint: add.addEndpoint,
    resetEndpointsToDefault: add.resetEndpointsToDefault,
  };
}

export function usePricingActions(core: DrawerCore) {
  const updatePricing = useCallback(
    (patch: Partial<AiRowPricingValues>) => {
      if (!core.draft) return;
      core.setDraft({
        ...core.draft,
        pricing: { ...core.draft.pricing, ...patch, stored: true },
      });
    },
    [core],
  );
  const setPricingEnabled = useCallback(
    (enabled: boolean) => {
      if (!core.draft) return;
      core.setDraft({
        ...core.draft,
        pricing: { ...core.draft.pricing, configured: enabled, stored: true },
      });
    },
    [core],
  );
  return { updatePricing, setPricingEnabled };
}

export function useBudgetActions(core: DrawerCore) {
  const setBudgetField = useCallback(
    <K extends keyof RowBudgetValues>(field: K, value: RowBudgetValues[K]) => {
      if (!core.draft) return;
      core.setDraft({
        ...core.draft,
        budget: { ...core.draft.budget, [field]: value },
      });
    },
    [core],
  );
  return { setBudgetField };
}

export function useTypeActions(core: DrawerCore, effectiveType: string, resourceType: string) {
  const requestTypeChange = useCallback(
    (nextType: string) => {
      if (!core.draft) return;
      const nextEffective = nextType || resourceType;
      if (effectiveType === nextEffective) {
        if (core.draft.type !== nextType)
          core.setDraft({ ...core.draft, type: nextType as AiModelRowValues['type'] });
        return;
      }
      core.setPendingType(nextType);
    },
    [core, effectiveType, resourceType],
  );
  const confirmTypeChange = useCallback(() => {
    if (!core.draft || core.pendingType === null) return;
    core.setDraft({ ...core.draft, type: core.pendingType as AiModelRowValues['type'] });
    core.setPendingType(null);
  }, [core]);
  const cancelTypeChange = useCallback(() => core.setPendingType(null), [core]);
  const message = useMemo(() => (core.pendingType ? typeChangeMessage() : ''), [core.pendingType]);
  return { requestTypeChange, confirmTypeChange, cancelTypeChange, typeChangeMessage: message };
}
