// 跨表一致性映射：除 MCP 工具名外，所有映射只由行号/主键/规则版本派生，不把真实值作为哈希输入。
import crypto from 'node:crypto';
import type { Database } from 'node:sqlite';
import { digest, mapHash, mapName, mapRunId, mapSlug, mapToken } from './deterministic.ts';

const TOOL_NAME_PREFIX = 'mcp-tool-name';
const TOOL_NAME_BASE_LENGTH = 10;
const TOOL_NAME_SUFFIX_LENGTH = 12;
const TOOL_NAME_COLLISION_LIMIT = 1000;

interface ToolNameMapperOptions {
  digestFn?: (seed: unknown) => string;
}

interface SubscriptionNameEntry {
  index: number;
  mapped: string;
  token: string;
}

interface ResourceMeta {
  kind: string;
  ruleType: string;
  behavior: string;
  format: string;
}

interface AggregateTokenRow {
  id?: unknown;
  hidden?: unknown;
  config?: unknown;
}

interface ConsistencyState {
  resourceNames: Map<string, string>;
  resourceSlugs: Map<string, string>;
  resourceMeta: Map<number, ResourceMeta>;
  aggregateNames: Map<string, string>;
  aggregateSlugs: Map<string, string>;
  aggregateConfig: Map<number, string>;
  aggregateKinds: Map<number, string>;
  mcpServerNames: Map<string, string>;
  mcpServerSlugs: Map<string, string>;
  mcpAggNames: Map<string, string>;
  mcpAggSlugs: Map<string, string>;
  mcpMemberNames: Map<string, string>;
  mcpMemberSlugs: Map<string, string>;
  mcpMemberSlugBySlug: Map<string, string>;
  channelNames: Map<string, string>;
  subscriptionSet: Set<string>;
  subscriptionNames: Map<string, SubscriptionNameEntry>;
  subscriptionDigests: Map<string, string>;
  pluginIds: Map<string, string>;
  requestIds: Map<string, string>;
  tokenPrefixes: Map<string, string>;
  genericNames: Map<string, string>;
  bookRunIds: Map<string, string>;
  tvRunIds: Map<string, string>;
  targetHashes: Map<string, string>;
  bookRunCounter: number;
  tvRunCounter: number;
  genericCounter: number;
  targetCounter: number;
  pluginCounter: number;
  requestCounter: number;
  familySlug: string;
  familySlugOriginal: string;
}

/**
 * MCP 工具名映射（R6）：同一原始工具名跨 profile/prefs/aggregation/tool_scope/缓存
 * 始终得到同一哨兵；不同原始名按自身 SHA-256 派生 `tool-<10hex>`，10 位碰撞时
 * 追加由原始名派生的确定性后缀，保证 (profile_key, tool_name) 等唯一约束不冲突。
 */
export function createToolNameMapper({ digestFn = digest }: ToolNameMapperOptions = {}): (
  value: unknown,
) => string {
  const byOriginal = new Map<string, string>();
  const byMasked = new Map<string, string>();
  function claim(text: string, masked: string): string {
    byOriginal.set(text, masked);
    byMasked.set(masked, text);
    return masked;
  }
  return function mcpToolName(value: unknown): string {
    const text = String(value ?? '');
    if (!text) return text;
    const cached = byOriginal.get(text);
    if (cached) return cached;
    const hex = String(digestFn(`${TOOL_NAME_PREFIX}:${text}`));
    const base = `tool-${hex.slice(0, TOOL_NAME_BASE_LENGTH)}`;
    if (!byMasked.has(base)) return claim(text, base);
    for (let round = 1; round <= TOOL_NAME_COLLISION_LIMIT; round += 1) {
      const suffix = String(digestFn(`${TOOL_NAME_PREFIX}:${text}:collision:${round}`)).slice(
        0,
        TOOL_NAME_SUFFIX_LENGTH,
      );
      const candidate = `${base}-${suffix}`;
      if (!byMasked.has(candidate)) return claim(text, candidate);
    }
    throw new Error('MCP 工具名脱敏映射失败：碰撞后缀耗尽');
  };
}

function parseSubscriptions(configText: unknown): string[] {
  try {
    const parsed = JSON.parse(String(configText || '{}'));
    return Array.isArray(parsed?.subscriptions)
      ? parsed.subscriptions.map((item: unknown) => String(item || '')).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function loadResources(db: Database, state: ConsistencyState): void {
  const rows = db
    .prepare('SELECT id, slug, name, kind, rule_type, behavior, format FROM resources ORDER BY id')
    .all();
  for (const row of rows) {
    const id = Number(row.id);
    state.resourceSlugs.set(String(row.slug || ''), mapSlug(`resource-slug:${id}`, 'res'));
    state.resourceNames.set(
      String(row.name || ''),
      mapName(`resource-name:${id}`, String(row.name || '').length),
    );
    const kind = String(row.kind || '') === 'mihomo_rules' ? 'rules' : String(row.kind || '');
    state.resourceMeta.set(id, {
      kind,
      ruleType: String(row.rule_type || 'proxy'),
      behavior: String(row.behavior || 'classical'),
      format: String(row.format || 'text'),
    });
  }
}

function loadAggregates(db: Database, state: ConsistencyState): void {
  const rows = db
    .prepare('SELECT id, slug, name, kind, hidden, config FROM aggregates ORDER BY id')
    .all();
  for (const row of rows) {
    const id = Number(row.id);
    state.aggregateSlugs.set(String(row.slug || ''), mapSlug(`aggregate-slug:${id}`, 'agg'));
    state.aggregateNames.set(
      String(row.name || ''),
      mapName(`aggregate-name:${id}`, String(row.name || '').length),
    );
    state.aggregateConfig.set(id, String(row.config || '{}'));
    state.aggregateKinds.set(id, String(row.kind || 'substore'));
    if (Number(row.hidden) === 1) {
      for (const name of parseSubscriptions(row.config)) state.subscriptionSet.add(name);
    }
  }
}

function loadMcp(db: Database, state: ConsistencyState): void {
  for (const row of db.prepare('SELECT id, token_prefix FROM mcp_tokens ORDER BY id').all()) {
    const id = Number(row.id);
    const prefix = String(row.token_prefix || '');
    if (prefix) state.tokenPrefixes.set(prefix, `sdk_${mapHash(`mcp-token:${id}:prefix`, 8)}`);
  }
  for (const row of db.prepare('SELECT id, slug, name FROM mcp_servers ORDER BY id').all()) {
    const id = Number(row.id);
    state.mcpServerSlugs.set(String(row.slug || ''), mapSlug(`mcp-server-slug:${id}`, 'mcp'));
    state.mcpServerNames.set(
      String(row.name || ''),
      mapName(`mcp-server-name:${id}`, String(row.name || '').length),
    );
  }
  for (const row of db.prepare('SELECT id, slug, name FROM mcp_aggregations ORDER BY id').all()) {
    const id = Number(row.id);
    state.mcpAggSlugs.set(String(row.slug || ''), mapSlug(`mcp-agg-slug:${id}`, 'mcpagg'));
    state.mcpAggNames.set(
      String(row.name || ''),
      mapName(`mcp-agg-name:${id}`, String(row.name || '').length),
    );
  }
  const members = db
    .prepare('SELECT id, aggregation_id, slug, name FROM mcp_aggregation_servers ORDER BY id')
    .all();
  for (const row of members) {
    const mapped = mapSlug(`mcp-member-slug:${row.id}`, 'mcp');
    const key = `${Number(row.aggregation_id)}:${String(row.slug || '')}`;
    state.mcpMemberSlugs.set(key, mapped);
    if (!state.mcpMemberSlugBySlug.has(String(row.slug || ''))) {
      state.mcpMemberSlugBySlug.set(String(row.slug || ''), mapped);
    }
    state.mcpMemberNames.set(
      String(row.name || ''),
      mapName(`mcp-member-name:${row.id}`, String(row.name || '').length),
    );
  }
}

function loadNames(db: Database, state: ConsistencyState): void {
  for (const row of db.prepare('SELECT id, name FROM notification_channels ORDER BY id').all()) {
    state.channelNames.set(
      String(row.name || ''),
      mapName(`channel-name:${row.id}`, String(row.name || '').length),
    );
  }
  for (const row of db.prepare('SELECT name FROM subscription_states ORDER BY rowid').all()) {
    state.subscriptionSet.add(String(row.name || ''));
  }
  for (const row of db
    .prepare('SELECT name FROM subscription_access_tokens ORDER BY rowid')
    .all()) {
    state.subscriptionSet.add(String(row.name || ''));
  }
  for (const row of db
    .prepare('SELECT subscription_name FROM subscription_checks ORDER BY id')
    .all()) {
    state.subscriptionSet.add(String(row.subscription_name || ''));
  }
}

function loadPlugins(db: Database, state: ConsistencyState): void {
  // 插件 id 来自 manifest（私有命名）：按 rowid 序映射，禁止 sha256(原值)。
  for (const row of db.prepare('SELECT rowid AS rid, id FROM host_plugins ORDER BY rowid').all()) {
    const original = String(row.id || '');
    if (!original || state.pluginIds.has(original)) continue;
    state.pluginIds.set(original, mapName(`plugin-id:${row.rid}`, original.length));
  }
}

function loadAppMetaSubscriptionDigests(db: Database, state: ConsistencyState): void {
  // app_meta 派生键 = 'subscription_host_meta_v1:' + base64url(sha256(订阅名))。
  // 反向无法求原值，只能对已知订阅名重算 digest 建立对应，再映射到映射后的名称。
  for (const name of state.subscriptionSet) {
    const digest = crypto
      .createHash('sha256')
      .update(String(name ?? ''), 'utf8')
      .digest('base64url');
    if (!state.subscriptionDigests.has(digest)) {
      const entry = state.subscriptionNames.get(name);
      state.subscriptionDigests.set(digest, entry?.mapped ?? '');
    }
  }
}

function loadRuns(db: Database, state: ConsistencyState): void {
  for (const row of db.prepare('SELECT run_id FROM book_source_check_runs ORDER BY rowid').all()) {
    const key = String(row.run_id || '');
    if (key) state.bookRunIds.set(key, mapRunId(`book-run:${state.bookRunCounter++}`, 'brun'));
  }
  for (const row of db.prepare('SELECT run_id FROM tvbox_check_runs ORDER BY rowid').all()) {
    const key = String(row.run_id || '');
    if (key) state.tvRunIds.set(key, mapRunId(`tv-run:${state.tvRunCounter++}`, 'trun'));
  }
}

function loadFamilySlug(db: Database, state: ConsistencyState): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'family_status_page_slug'").get();
  const slug = String(row?.value || '');
  if (slug) {
    state.familySlugOriginal = slug;
    state.familySlug = `status-${mapHash(`family-slug:${slug.length}`, 8)}`;
  }
}

function loadRequestIds(db: Database, state: ConsistencyState): void {
  // request_id 跨 access_logs / audit_logs / ai_request_samples 同一映射（同一原始值
  // 必须得到同一哨兵，否则按 request_id 关联的排障断言会在夹具内断开）。
  // 哨兵形状 req-<10hex> 与 sentinel.ts 的严格形状保持一致。
  const rows = [
    ...db.prepare('SELECT request_id FROM access_logs ORDER BY rowid').all(),
    ...db.prepare('SELECT request_id FROM audit_logs ORDER BY rowid').all(),
    ...db.prepare('SELECT request_id FROM ai_request_samples ORDER BY rowid').all(),
  ];
  for (const row of rows) {
    const original = String(row.request_id || '');
    if (!original || state.requestIds.has(original)) continue;
    state.requestIds.set(original, `req-${mapHash(`request-id:${state.requestCounter++}`, 10)}`);
  }
}

export function buildConsistency(db: Database): ReturnType<typeof makeApi> {
  const state: ConsistencyState = {
    resourceNames: new Map(),
    resourceSlugs: new Map(),
    resourceMeta: new Map(),
    aggregateNames: new Map(),
    aggregateSlugs: new Map(),
    aggregateConfig: new Map(),
    aggregateKinds: new Map(),
    mcpServerNames: new Map(),
    mcpServerSlugs: new Map(),
    mcpAggNames: new Map(),
    mcpAggSlugs: new Map(),
    mcpMemberNames: new Map(),
    mcpMemberSlugs: new Map(),
    mcpMemberSlugBySlug: new Map(),
    channelNames: new Map(),
    subscriptionSet: new Set(),
    subscriptionNames: new Map(),
    subscriptionDigests: new Map(),
    pluginIds: new Map(),
    requestIds: new Map(),
    tokenPrefixes: new Map(),
    genericNames: new Map(),
    bookRunIds: new Map(),
    tvRunIds: new Map(),
    targetHashes: new Map(),
    bookRunCounter: 0,
    tvRunCounter: 0,
    genericCounter: 0,
    targetCounter: 0,
    pluginCounter: 0,
    requestCounter: 0,
    familySlug: '',
    familySlugOriginal: '',
  };
  loadResources(db, state);
  loadAggregates(db, state);
  loadMcp(db, state);
  loadNames(db, state);
  loadRuns(db, state);
  loadPlugins(db, state);
  loadRequestIds(db, state);
  loadFamilySlug(db, state);
  let index = 0;
  for (const name of state.subscriptionSet) {
    if (!state.subscriptionNames.has(name)) {
      state.subscriptionNames.set(name, {
        index,
        mapped: mapName(`subscription-name:${index}`, name.length),
        token: mapToken(`subscription-token:${index}`),
      });
      index += 1;
    }
  }
  loadAppMetaSubscriptionDigests(db, state);
  return makeApi(state);
}

function makeGenericName(state: ConsistencyState): (value: string) => string {
  return (value: string) => {
    if (!value) return value;
    if (!state.genericNames.has(value)) {
      const index = state.genericCounter++;
      state.genericNames.set(value, mapName(`generic-name:${index}`, value.length));
    }
    return state.genericNames.get(value) ?? '';
  };
}

function makeKnownName(
  state: ConsistencyState,
  genericName: (value: string) => string,
): (value: unknown) => string {
  return (value: unknown) => {
    const text = String(value ?? '');
    if (!text) return text;
    const found =
      state.resourceNames.get(text) ||
      state.aggregateNames.get(text) ||
      state.mcpServerNames.get(text) ||
      state.mcpAggNames.get(text) ||
      state.mcpMemberNames.get(text) ||
      state.subscriptionNames.get(text)?.mapped ||
      state.channelNames.get(text);
    return found || genericName(text);
  };
}

function makeKnownSlug(state: ConsistencyState): (value: unknown, seed: string) => string {
  return (value: unknown, seed: string) => {
    const text = String(value ?? '');
    if (!text) return text;
    const found =
      state.resourceSlugs.get(text) ||
      state.aggregateSlugs.get(text) ||
      state.mcpServerSlugs.get(text) ||
      state.mcpAggSlugs.get(text) ||
      state.mcpMemberSlugBySlug.get(text) ||
      (state.familySlugOriginal && text === state.familySlugOriginal ? state.familySlug : '');
    return found || mapSlug(seed, 'fx');
  };
}

function makeNameApi(
  state: ConsistencyState,
  genericName: (value: string) => string,
): { channelName(value: unknown): string } {
  function channelName(value: unknown): string {
    const text = String(value ?? '');
    if (!text) return text;
    return state.channelNames.get(text) || genericName(text);
  }
  return { channelName };
}

function makeSubscriptionApi(state: ConsistencyState): {
  subscriptionName(name: unknown): string;
  subscriptionToken(name: unknown): string;
  aggregateToken(row: AggregateTokenRow): string;
} {
  function subscriptionToken(name: unknown): string {
    const text = String(name ?? '');
    if (!text) return '';
    if (!state.subscriptionNames.has(text)) {
      const index = state.subscriptionNames.size;
      state.subscriptionNames.set(text, {
        index,
        mapped: mapName(`subscription-name:${index}`, text.length),
        token: mapToken(`subscription-token:${index}`),
      });
    }
    return state.subscriptionNames.get(text)?.token ?? '';
  }

  function subscriptionName(name: unknown): string {
    subscriptionToken(name);
    return state.subscriptionNames.get(String(name ?? ''))?.mapped || '';
  }

  function aggregateToken(row: AggregateTokenRow): string {
    const names = parseSubscriptions(row.config);
    if (Number(row.hidden) === 1 && names.length === 1) return subscriptionToken(names[0]);
    return mapToken(`aggregate-token:${row.id}`);
  }

  return { subscriptionName, subscriptionToken, aggregateToken };
}

function makeRunApi(state: ConsistencyState): {
  targetHash(resourceId: unknown, originalHash: unknown): string;
  bookRunId(value: unknown): string;
  tvRunId(value: unknown): string;
} {
  function targetHash(resourceId: unknown, originalHash: unknown): string {
    const original = String(originalHash ?? '');
    if (!original) return original;
    const key = `${Number(resourceId)}:${original}`;
    if (!state.targetHashes.has(key)) {
      state.targetHashes.set(key, mapHash(`target-hash:${state.targetCounter++}`));
    }
    return state.targetHashes.get(key) ?? '';
  }

  function bookRunId(value: unknown): string {
    const text = String(value ?? '');
    if (!text) return text;
    if (!state.bookRunIds.has(text)) {
      state.bookRunIds.set(text, mapRunId(`book-run:${state.bookRunCounter++}`, 'brun'));
    }
    return state.bookRunIds.get(text) ?? '';
  }

  function tvRunId(value: unknown): string {
    const text = String(value ?? '');
    if (!text) return text;
    if (!state.tvRunIds.has(text)) {
      state.tvRunIds.set(text, mapRunId(`tv-run:${state.tvRunCounter++}`, 'trun'));
    }
    return state.tvRunIds.get(text) ?? '';
  }

  return { targetHash, bookRunId, tvRunId };
}

function makeMcpApi(state: ConsistencyState): {
  mcpServerSlug(value: unknown, seed: string): string;
  mcpTokenPrefix(original: unknown): string;
  mcpMemberSlug(aggregationId: unknown, slug: unknown): string;
  mcpMemberName(name: unknown): string;
  mcpToolName(value: unknown): string;
} {
  function mcpServerSlug(value: unknown, seed: string): string {
    const text = String(value ?? '');
    if (!text) return text;
    return state.mcpServerSlugs.get(text) || mapSlug(seed, 'mcp');
  }

  // 工具名跨 profile/prefs/aggregation/tool_scope 使用同一映射（R6）。
  const mcpToolName = createToolNameMapper();

  return {
    mcpServerSlug,
    mcpTokenPrefix: (original: unknown) => state.tokenPrefixes.get(String(original ?? '')) || '',
    mcpMemberSlug: (aggregationId: unknown, slug: unknown) =>
      state.mcpMemberSlugs.get(`${Number(aggregationId)}:${String(slug ?? '')}`) || '',
    mcpMemberName: (name: unknown) => state.mcpMemberNames.get(String(name ?? '')) || '',
    mcpToolName,
  };
}

function makeApi(state: ConsistencyState): {
  mapKnownName(value: unknown, seed?: string): string;
  mapKnownSlug(value: unknown, seed: string): string;
  subscriptionName(name: unknown): string;
  subscriptionToken(name: unknown): string;
  aggregateToken(row: AggregateTokenRow): string;
  hasSubscription(name: unknown): boolean;
  aggregateKind(id: unknown): string;
  resourceMeta(id: unknown): ResourceMeta | null;
  targetHash(resourceId: unknown, originalHash: unknown): string;
  bookRunId(value: unknown): string;
  tvRunId(value: unknown): string;
  mcpServerSlug(value: unknown, seed: string): string;
  mcpTokenPrefix(original: unknown): string;
  mcpMemberSlug(aggregationId: unknown, slug: unknown): string;
  mcpMemberName(name: unknown): string;
  mcpToolName(value: unknown): string;
  channelName(value: unknown): string;
  familySlug(): string;
  pluginId(value: unknown): string;
  requestId(value: unknown): string;
  subscriptionNameByMetaDigest(digest: unknown): string;
} {
  const genericName = makeGenericName(state);
  return {
    mapKnownName: makeKnownName(state, genericName),
    mapKnownSlug: makeKnownSlug(state),
    ...makeSubscriptionApi(state),
    hasSubscription: (name: unknown) => state.subscriptionSet.has(String(name ?? '')),
    aggregateKind: (id: unknown) => state.aggregateKinds.get(Number(id)) || '',
    resourceMeta: (id: unknown) => state.resourceMeta.get(Number(id)) || null,
    ...makeRunApi(state),
    ...makeMcpApi(state),
    ...makeNameApi(state, genericName),
    familySlug: () => state.familySlug,
    // 插件 id 三表同一映射；未知（孤儿引用）按序映射，仍保证同值同映射。
    pluginId: (value: unknown) => {
      const text = String(value ?? '');
      if (!text) return text;
      const found = state.pluginIds.get(text);
      if (found) return found;
      const mapped = mapName(`plugin-id-orphan:${state.pluginCounter++}`, text.length);
      state.pluginIds.set(text, mapped);
      return mapped;
    },
    // request_id 三表同一映射。
    requestId: (value: unknown) => {
      const text = String(value ?? '');
      if (!text) return text;
      const found = state.requestIds.get(text);
      if (found) return found;
      const mapped = `req-${mapHash(`request-id:${state.requestCounter++}`, 10)}`;
      state.requestIds.set(text, mapped);
      return mapped;
    },
    // app_meta 派生键重派生：digest ↔ 订阅名对应；未知 digest 返回空串（fail-closed）。
    subscriptionNameByMetaDigest: (value: unknown) =>
      state.subscriptionDigests.get(String(value ?? '')) || '',
  };
}
