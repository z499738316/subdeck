import type {
  AggregateListResponse,
  PluginDetail,
  PluginDetailResponse,
  PluginListResponse,
  PluginOfficialExampleResponse,
  PluginSummary,
} from '@/lib/contracts/generated';

export function makePluginSummary(overrides: Partial<PluginSummary> = {}): PluginSummary {
  return {
    id: 'demo-plugin',
    name: '示例插件',
    version: '1.2.3',
    apiVersion: 1,
    description: '示例描述',
    hook: 'rules.output.transform',
    enabled: false,
    autoDisabled: false,
    boundCount: 0,
    sourceBytes: 128,
    lastError: null,
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-02T09:30:00.000Z',
    ...overrides,
  };
}

export function makePluginDetail(overrides: Partial<PluginDetail> = {}): PluginDetail {
  return {
    ...makePluginSummary(),
    source: 'export default function transform(input) { return input.content; }\n',
    bindings: [],
    ...overrides,
  };
}

export function makePluginList(items: PluginSummary[]): PluginListResponse {
  return { data: items };
}

export function makePluginDetailResponse(detail: PluginDetail): PluginDetailResponse {
  return { data: detail };
}

export function makeOfficialExample(): PluginOfficialExampleResponse {
  return {
    data: {
      manifest: {
        id: 'rules-append-example',
        name: '规则追加示例',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'index.mjs',
        description: '仅处理纯文本代理规则输出（proxy-list + text/plain），其他格式原样返回。',
        hook: 'rules.output.transform',
      },
      source: 'export default function transform(input) { return input.content; }\n',
    },
  };
}

export interface AggregateItemInput {
  id: number;
  name?: string;
  enabled?: boolean;
  ruleType?: string;
}

export function makeAggregateView({ id, name, enabled, ruleType }: AggregateItemInput) {
  return {
    id,
    slug: `agg-${id}`,
    name: name ?? `聚合 ${id}`,
    kind: 'rules',
    enabled: enabled ?? true,
    config: ruleType ? { ruleType } : {},
  } as unknown as AggregateListResponse['data'][number];
}

export function makeAggregatePage(
  items: AggregateItemInput[],
  pagination: Partial<AggregateListResponse['pagination']> = {},
): AggregateListResponse {
  const page = pagination.page ?? 1;
  const pageSize = pagination.pageSize ?? 50;
  const total = pagination.total ?? items.length;
  const totalPages = pagination.totalPages ?? Math.max(1, Math.ceil(total / pageSize));
  return {
    data: items.map(makeAggregateView),
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasMore: pagination.hasMore ?? page < totalPages,
    },
    meta: { formats: [], stats: { total, enabled: total, protected: 0, expired: 0, kinds: {} } },
  } as unknown as AggregateListResponse;
}
