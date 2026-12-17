const ATTRIBUTION_AT = '2026-12-08T04:00:00.000Z';

export function makeAttributionRequest(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    requestId: 'req-attr-1',
    at: ATTRIBUTION_AT,
    aggregateId: 1,
    aggregateName: 'AI 聚合',
    aggregateSlug: 'demo-ai',
    clientModel: 'gpt-4o-mini',
    protocol: 'openai',
    endpointType: 'chat',
    isStream: true,
    accessKeyId: 7,
    accessKeyName: '主密钥',
    accessKeyMask: '****abcd',
    status: 502,
    errorCategory: 'upstream_unavailable',
    durationMs: 320,
    responseType: 'sse',
    inputTokens: 120,
    outputTokens: 80,
    cacheReadTokens: 30,
    cacheWriteTokens: 10,
    cost: 0.5,
    costUnknown: 0,
    ...overrides,
  };
}

export function makeAttributionCandidate(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    index: 1,
    resourceId: 3,
    resourceName: '主渠道',
    resourceSlug: 'main-channel',
    model: 'gpt-4o-mini',
    upstreamModel: 'gpt-4o-mini-2024',
    modelType: 'chat',
    targetType: 'chat',
    mode: 'primary_backup',
    priority: null,
    weight: null,
    attempted: true,
    skipReason: '',
    attemptIndexes: [1, 2],
    ...overrides,
  };
}

export function makeAttributionAttempt(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    index: 1,
    candidateIndex: 1,
    resourceId: 3,
    resourceName: '主渠道',
    resourceSlug: 'main-channel',
    model: 'gpt-4o-mini',
    upstreamModel: 'gpt-4o-mini-2024',
    endpointType: 'chat',
    protocol: 'openai',
    upstreamKeyOrdinal: 1,
    upstreamKeyId: 12,
    upstreamKeyName: '主密钥',
    upstreamKeyPrefix: '****aaaa',
    upstreamStatus: 502,
    errorCategory: 'upstream_unavailable',
    durationMs: 200,
    retry: false,
    failover: false,
    result: 'failed',
    streamError: false,
    ...overrides,
  };
}

export function makeAttributionFinal(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    clientStatus: 502,
    errorCategory: 'upstream_unavailable',
    finalCandidateIndex: 1,
    finalAttemptIndex: 1,
    finalResourceId: 3,
    finalResourceName: '主渠道',
    finalResourceSlug: 'main-channel',
    finalModel: 'gpt-4o-mini',
    finalUpstreamModel: 'gpt-4o-mini-2024',
    finalEndpointType: 'chat',
    finalUpstreamKeyOrdinal: 1,
    finalUpstreamKeyId: 12,
    finalUpstreamKeyName: '主密钥',
    finalUpstreamKeyPrefix: '****aaaa',
    candidatesTotal: 1,
    attemptsTotal: 1,
    retryCount: 0,
    failoverCount: 0,
    truncated: false,
    streamError: false,
    abortStage: '',
    responseType: 'sse',
    ...overrides,
  };
}

export function makeAttribution(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: {
      available: true,
      reason: '',
      request: makeAttributionRequest(),
      candidates: [makeAttributionCandidate()],
      attempts: [makeAttributionAttempt()],
      final: makeAttributionFinal(),
      truncated: false,
      candidatesTotal: 1,
      attemptsTotal: 1,
      ...overrides,
    },
  };
}

export const makeAttributionResponse = makeAttribution;

export function makeAttributionSuccess(): Record<string, unknown> {
  const request = makeAttributionRequest({
    status: 200,
    errorCategory: 'none',
    responseType: 'json',
  });
  const attempt = makeAttributionAttempt({
    upstreamStatus: 200,
    errorCategory: 'none',
    result: 'success',
    upstreamKeyOrdinal: 0,
    upstreamKeyId: null,
    upstreamKeyName: '',
    upstreamKeyPrefix: '',
  });
  const final = makeAttributionFinal({
    clientStatus: 200,
    errorCategory: 'none',
    finalUpstreamKeyOrdinal: 0,
    finalUpstreamKeyId: null,
    finalUpstreamKeyName: '',
    finalUpstreamKeyPrefix: '',
    responseType: 'json',
  });
  return makeAttribution({ request, attempts: [attempt], final });
}

export function makeAttributionFailure(): Record<string, unknown> {
  return makeAttribution({
    attempts: [
      makeAttributionAttempt(),
      makeAttributionAttempt({ index: 2, retry: true, failover: true }),
    ],
    final: makeAttributionFinal({
      attemptsTotal: 2,
      retryCount: 1,
      failoverCount: 1,
      finalAttemptIndex: 2,
    }),
    attemptsTotal: 2,
  });
}

export function makeAttributionTruncated(): Record<string, unknown> {
  const candidates = [
    makeAttributionCandidate(),
    makeAttributionCandidate({
      index: 2,
      resourceName: '备用渠道',
      resourceSlug: 'backup-channel',
      attemptIndexes: [2],
    }),
  ];
  const attempts = [makeAttributionAttempt(), makeAttributionAttempt({ index: 2, failover: true })];
  const final = makeAttributionFinal({
    finalCandidateIndex: 2,
    finalAttemptIndex: 2,
    finalResourceName: '备用渠道',
    finalResourceSlug: 'backup-channel',
    candidatesTotal: 5,
    attemptsTotal: 4,
    truncated: true,
  });
  return makeAttribution({
    candidates,
    attempts,
    final,
    truncated: true,
    candidatesTotal: 5,
    attemptsTotal: 4,
  });
}

export function makeAttributionLegacy(reason = 'legacy'): Record<string, unknown> {
  return {
    data: {
      available: false,
      reason,
      request: makeAttributionRequest(),
      candidates: [],
      attempts: [],
      final: null,
      truncated: false,
      candidatesTotal: 0,
      attemptsTotal: 0,
    },
  };
}
