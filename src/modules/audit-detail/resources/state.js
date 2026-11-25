function pricingModeValue(pricing) {
  const mode = pricing?.mode;
  if (mode === 'per_request' || mode === 'per_unit' || mode === 'expression') return mode;
  return 'usage';
}

function pricingState(pricing) {
  return {
    mode: pricingModeValue(pricing),
    expression: typeof pricing?.expression === 'string' ? pricing.expression : '',
    input: Number(pricing?.input) || 0,
    output: Number(pricing?.output) || 0,
    cacheWrite: Number(pricing?.cacheWrite) || 0,
    cacheRead: Number(pricing?.cacheRead) || 0,
    request: Number(pricing?.request) || 0,
    multiplier: pricing?.multiplier === undefined ? 1 : Number(pricing?.multiplier) || 0,
    unit: typeof pricing?.unit === 'string' ? pricing.unit : '',
    unitSize: Number(pricing?.unitSize) || 0,
    unitPrice: Number(pricing?.unitPrice) || 0,
    configured: Boolean(pricing?.configured),
  };
}

function stringList(value) {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function resourceAiState(ai, { auditPlainObject, normalizeAiModelType }) {
  return {
    protocol: String(ai.protocol || ''),
    baseUrl: String(ai.baseUrl || ''),
    model: String(ai.model || ''),
    modelType: normalizeAiModelType(ai.modelType),
    capabilities: stringList(ai.capabilities),
    typeConfig: auditPlainObject(ai.typeConfig),
    limits: auditPlainObject(ai.limits),
    auth: String(ai.auth || ''),
    thinkingPolicy: String(ai.thinkingPolicy || ''),
    allowPrivate: Boolean(ai.allowPrivate),
    endpoints: stringList(ai.endpoints),
    pricing: pricingState(ai.pricing),
    hasKey: Boolean(ai.hasKey),
  };
}

export function resourceState(resource, deps) {
  const source = resource || {};
  const ai = source.ai && typeof source.ai === 'object' ? source.ai : null;
  return {
    id: Number(source.id) || null,
    name: String(source.name || ''),
    slug: String(source.slug || ''),
    kind: String(source.kind || ''),
    ruleType: String(source.ruleType || ''),
    behavior: String(source.behavior || ''),
    format: String(source.format || ''),
    enabled: Boolean(source.enabled),
    descriptionLength: String(source.description || '').length,
    interval: Number(source.interval) || 0,
    sourceUrl: String(source.sourceUrl || ''),
    sourceAutoUpdate: source.sourceAutoUpdate !== false,
    sourceInterval: Number(source.sourceInterval) || 0,
    accessToken: String(source.accessToken || ''),
    content: String(source.content || ''),
    contentBytes: Buffer.byteLength(String(source.content || ''), 'utf8'),
    ai: ai ? resourceAiState(ai, deps) : null,
  };
}

export function versionContent(version, { bytes, sourceHost, previousVersionNo } = {}) {
  if (!version || typeof version !== 'object') {
    const content = { bytes: Number(bytes) || 0, bytesDelta: 0 };
    if (sourceHost) content.sourceHost = sourceHost;
    return content;
  }
  const summary = version.summary && typeof version.summary === 'object' ? version.summary : {};
  const content = {
    bytes: Number(version.contentBytes) || Number(bytes) || 0,
  };
  if (summary.bytesDelta !== undefined && Number.isFinite(Number(summary.bytesDelta))) {
    content.bytesDelta = Number(summary.bytesDelta);
  }
  if (version.contentHash) content.hash = String(version.contentHash);
  if (version.versionNo) content.versionNo = Number(version.versionNo);
  const previous =
    previousVersionNo !== undefined
      ? Number(previousVersionNo)
      : version.versionNo > 1
        ? Number(version.versionNo) - 1
        : undefined;
  if (previous > 0) content.previousVersionNo = previous;
  if (Array.isArray(summary.changedFields)) content.changedFields = summary.changedFields;
  for (const key of ['added', 'removed', 'modified']) {
    if (summary[key] !== undefined) content[key] = Number(summary[key]);
  }
  if (summary.truncated === true) content.truncated = true;
  if (sourceHost) content.sourceHost = sourceHost;
  return content;
}

export function pushResourceCommonSnapshot(
  changes,
  state,
  side,
  { includeDescription = false } = {},
) {
  changes.push({ field: 'name', label: '名称', type: 'text', [side]: state.name });
  changes.push({ field: 'slug', label: '公开路径', type: 'text', [side]: state.slug });
  changes.push({ field: 'kind', label: '类型', type: 'enum', [side]: state.kind });
  if (state.kind === 'rules') {
    changes.push({ field: 'ruleType', label: '规则子类型', type: 'enum', [side]: state.ruleType });
    changes.push({ field: 'behavior', label: '规则行为', type: 'enum', [side]: state.behavior });
    changes.push({ field: 'format', label: '输出格式', type: 'enum', [side]: state.format });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', [side]: state.enabled });
  if (includeDescription) {
    changes.push({
      field: 'description',
      label: '描述',
      type: 'length',
      [side]: state.descriptionLength,
    });
    changes.push({ field: 'interval', label: '更新间隔', type: 'number', [side]: state.interval });
  }
}
