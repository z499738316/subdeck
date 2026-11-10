import {
  TTS_OWNED_KEYS,
  TTS_PROVIDER_MAP,
  TTS_PROVIDERS,
  allowedCapabilities,
  defaultBillingUnit,
  defaultEndpointsFor,
  defaultUnitSize,
  deriveProtocol,
  parseTypeConfigText,
  stringifyTypeConfig,
} from './constants';
import type { AiModelFormValues } from './schema';

export function applyModelTypeChange(
  values: AiModelFormValues,
  nextType: AiModelFormValues['modelType'],
): Partial<AiModelFormValues> {
  const allowed = new Set(allowedCapabilities(nextType));
  const protocol = deriveProtocol(values.endpoints);
  const parsed = parseTypeConfigText(values.typeConfigText);
  let config = parsed.ok ? { ...parsed.value } : {};
  if (nextType === 'tts') {
    const provider = String(config.provider ?? '').trim();
    const providerInfo = TTS_PROVIDER_MAP[provider] ?? TTS_PROVIDER_MAP.openai;
    config = { ...providerInfo.defaults, ...config, provider: providerInfo.value };
  } else {
    for (const key of TTS_OWNED_KEYS) delete config[key];
  }
  const unit = defaultBillingUnit(nextType);
  const baseUrl =
    nextType === 'tts' && !values.baseUrl.trim()
      ? (TTS_PROVIDERS.find((item) => item.value === String(config.provider))?.baseUrl ?? '')
      : values.baseUrl;
  return {
    capabilities: values.capabilities.filter((capability) => allowed.has(capability)),
    endpoints: defaultEndpointsFor(nextType, protocol),
    typeConfigText: stringifyTypeConfig(config),
    pricingMode:
      nextType === 'chat' && values.pricingMode === 'per_unit' ? 'usage' : values.pricingMode,
    pricingUnit: unit,
    pricingUnitSize: String(defaultUnitSize(unit)),
    baseUrl,
  };
}

export function describeTypeChange(
  values: AiModelFormValues,
  nextType: AiModelFormValues['modelType'],
): { removedCapabilities: string[]; endpointsChanged: boolean } {
  const allowed = new Set(allowedCapabilities(nextType));
  const removedCapabilities = values.capabilities.filter((capability) => !allowed.has(capability));
  const defaults = defaultEndpointsFor(nextType, deriveProtocol(values.endpoints));
  const endpointsChanged =
    JSON.stringify(defaults) !==
    JSON.stringify(
      values.endpoints.map((endpoint) => ({
        type: endpoint.type.trim(),
        path: endpoint.path.trim(),
        method: endpoint.method,
      })),
    );
  return { removedCapabilities, endpointsChanged };
}
