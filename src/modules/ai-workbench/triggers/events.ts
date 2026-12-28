/*
 * 事件目录（Phase 2 批 2，裁决二）：7 键单一常量——创建、修改、启用、评估、渲染、审计共用。
 * - 字段按类型由代码构造，不含目标地址、IP、端口、令牌、原始错误文本（01 §4.2）；
 * - 外部可控字段（如网关模型名）不可渲染（T-E-01）；对象键不嵌原始客户端字符串；
 * - 节拍窗口沿用既有通知判定；恢复信号取自各模块既有成功 / 恢复路径（T-E-02）。
 */

export interface TriggerEventField {
  name: string;
  type: 'string' | 'integer';
  /** 可作 filter 比较字段（T-E-03）。 */
  filterable: boolean;
  /** 可作渲染占位符（外部可控字段为 false，T-E-01）。 */
  renderable: boolean;
}

export interface TriggerEventDef {
  key: string;
  displayName: string;
  /** 翻转型（有恢复信号去重）| 窗口型（节拍窗口，毫秒）。 */
  kind: 'edge' | 'window';
  windowMs: number;
  fields: readonly TriggerEventField[];
  /** 可渲染占位符名（含通用占位符之外的事件字段）。 */
  renderKeys: readonly string[];
}

const f = (
  name: string,
  type: 'string' | 'integer',
  filterable = true,
  renderable = true,
): TriggerEventField => ({
  name,
  type,
  filterable,
  renderable,
});

export const EVENT_CATALOG: readonly TriggerEventDef[] = Object.freeze([
  {
    key: 'service_down',
    displayName: '服务离线',
    kind: 'edge',
    windowMs: 0,
    fields: [
      f('monitorId', 'integer'),
      f('group', 'string'),
      f('monitorType', 'string'),
      f('errorKind', 'string'),
    ],
    renderKeys: ['monitorId', 'group', 'monitorType', 'errorKind'],
  },
  {
    key: 'source_sync_failed',
    displayName: '资源来源同步失败',
    kind: 'window',
    windowMs: 24 * 3600_000,
    fields: [f('resourceId', 'integer'), f('resourceType', 'string'), f('errorKind', 'string')],
    renderKeys: ['resourceId', 'resourceType', 'errorKind'],
  },
  {
    key: 'book_source_check_failed',
    displayName: '书源大面积失效',
    kind: 'window',
    windowMs: 24 * 3600_000,
    fields: [f('checkedCount', 'integer'), f('suspectCount', 'integer')],
    renderKeys: ['checkedCount', 'suspectCount'],
  },
  {
    key: 'ai_gateway_error_burst',
    displayName: 'AI 网关连续报错',
    kind: 'window',
    windowMs: 30 * 60_000,
    fields: [
      f('aggregateId', 'integer'),
      f('modelName', 'string', true, false),
      f('failCount', 'integer'),
    ],
    renderKeys: ['aggregateId', 'failCount'],
  },
  {
    key: 'mcp_check_failed',
    displayName: 'MCP 巡检失败',
    kind: 'window',
    windowMs: 10 * 60_000,
    fields: [f('serverId', 'integer')],
    renderKeys: ['serverId'],
  },
  {
    key: 'host_offline',
    displayName: '主机离线',
    kind: 'edge',
    windowMs: 0,
    fields: [f('hostId', 'integer'), f('group', 'string')],
    renderKeys: ['hostId', 'group'],
  },
  {
    key: 'status_event_resolved',
    displayName: '状态页事件恢复',
    kind: 'edge',
    windowMs: 0,
    fields: [f('statusEventId', 'integer')],
    renderKeys: ['statusEventId'],
  },
]);

const CATALOG_BY_KEY = new Map(EVENT_CATALOG.map((def) => [def.key, def]));

export function eventDefOf(key: string): TriggerEventDef | undefined {
  return CATALOG_BY_KEY.get(key);
}

export function isKnownEventKey(key: string): boolean {
  return CATALOG_BY_KEY.has(key);
}

export function filterableFieldNames(key: string): ReadonlySet<string> {
  return new Set(
    (CATALOG_BY_KEY.get(key)?.fields ?? [])
      .filter((field) => field.filterable)
      .map((field) => field.name),
  );
}

export function renderableKeysOf(key: string): ReadonlySet<string> {
  const def = CATALOG_BY_KEY.get(key);
  return new Set([
    ...(def?.renderKeys ?? []),
    'triggerName',
    'triggerTime',
    'eventKey',
    'objectName',
  ]);
}

export interface TriggerFilterSpec {
  field?: unknown;
  op?: unknown;
  value?: unknown;
}

/**
 * filter 求值（纯函数，T-E-03）：字段必须在事件键声明的可过滤字段内；
 * eq/ne 严格相等；gt/lt 只用于整数字段且双方严格整数；不做正则、不拼接语句。
 * 返回 null = 配置无效（不触发、告警）；false = 不匹配（不触发、不计审计）。
 */
export function evaluateFilter(
  eventKey: string,
  filter: unknown,
  fields: Readonly<Record<string, unknown>>,
): true | false | null {
  if (filter === undefined || filter === null) return true;
  if (typeof filter !== 'object' || Array.isArray(filter)) return null;
  const spec = filter as TriggerFilterSpec;
  if (spec.field === undefined && spec.op === undefined && spec.value === undefined) return true;
  if (typeof spec.field !== 'string' || typeof spec.op !== 'string') return null;
  if (!filterableFieldNames(eventKey).has(spec.field)) return null;
  const actual = fields[spec.field];
  if (spec.op === 'exists') return actual !== undefined && actual !== null;
  // m6 终审返工：整数字段的值做严格整数解析（字符串数值可解析则按整数比较；其余恒 null）。
  const asStrictInt = (value: unknown): number | null => {
    if (typeof value === 'number') return Number.isInteger(value) ? value : null;
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
    return null;
  };
  const def = eventDefOf(eventKey)?.fields.find((item) => item.name === spec.field);
  const isIntegerField = def?.type === 'integer';
  if (spec.op === 'eq' || spec.op === 'ne') {
    let equal: boolean;
    if (isIntegerField) {
      const actualInt = asStrictInt(actual);
      const filterInt = asStrictInt(spec.value);
      // 过滤值不是严格整数 → 配置无效；实际值不是整数 → 不匹配（不是无效）。
      if (filterInt === null) return null;
      equal = actualInt !== null && actualInt === filterInt;
    } else {
      equal = actual === spec.value;
    }
    return spec.op === 'eq' ? equal : !equal;
  }
  if (spec.op === 'gt' || spec.op === 'lt') {
    if (!isIntegerField) return null;
    const actualInt = asStrictInt(actual);
    const filterInt = asStrictInt(spec.value);
    if (actualInt === null || filterInt === null) return null;
    return spec.op === 'gt' ? actualInt > filterInt : actualInt < filterInt;
  }
  return null;
}
