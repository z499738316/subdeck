import fs from 'node:fs';
import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { generateHostToken, hashHostToken } from '../../../shared/host-token.js';
import type { AgentAssets } from '../agent/assets.js';
import type { B4Crypto } from '../common/crypto.js';
import { validationFailed } from '../common/errors.js';
import {
  DEFAULT_PING_TARGET,
  buildInstallCommands,
  buildShortInstallCommands,
  normalizeInstallBase,
} from '../../monitor-hosts/install-command.js';
import {
  buildStandaloneAgentScript,
  normalizeAccessBase,
  safeHostFileBase,
} from '../../monitor-hosts/install-script.js';
import { prepareOfflinePackage } from '../../monitor-hosts/offline-package.js';
import { normalizeHostCreate, normalizeHostUpdate } from '../../monitor-hosts/validation.js';
import type { InstallLinkStore } from '../install-links/store.js';
import type { HostItem, HostRow, HostStore, HostTokenParts, HostUpdateChanges } from './store.js';
import { createHostStore } from './store.js';
import type { HostTokenService } from './token.js';
import { createHostTokenService } from './token.js';

/*
 * 3.0-B4 主机管理服务（纯规则 + 注入 db/crypto/clock/资产根）。
 *
 * - 视图严格白名单：不返回 token/cipher/hash/原始 last_sample_json；
 * - 创建/轮换/安装产物只在显式入口出现完整 token；
 * - 安装命令/脚本/离线包复用 monitor-hosts 的纯生成器，版本只来自服务端；
 * - 删除/轮换/重名/校验错误映射到 3.0 管理错误模型。
 */

export interface HostSummary {
  total: number;
  online: number;
  offline: number;
  pending: number;
  avgCpu: number | null;
  avgMemory: number | null;
  netUp: number | null;
  netDown: number | null;
}

interface HostServicesState {
  store: HostStore;
  tokens: HostTokenService;
  clock: () => unknown;
  agentVersion: string;
  agentAssets: AgentAssets;
  installLinkStore: InstallLinkStore;
}

interface HostListQuery {
  page?: number;
  pageSize: number;
  offset: number;
  q?: unknown;
  group?: unknown;
  status?: unknown;
  tag?: unknown;
  expiry?: unknown;
  sort?: unknown;
  /** 内部能力侧标记（批次 6 T26-02）：关键词匹配不含最近采样 IP（地址不出现在能力出参）。 */
  qExcludeAddress?: unknown;
}

const HOST_STATUS_VALUES = new Set(['online', 'offline', 'pending']);
const HOST_EXPIRY_VALUES = new Set(['all', 'expired', 'within7d', 'unset']);
const HOST_SORT_VALUES = new Set(['name', 'cpu', 'memory', 'lastReport']);
const HOST_STATUS_ORDER: Record<string, number> = { online: 0, pending: 1, offline: 2 };

interface HostServicesDeps {
  db: PlatformDatabase;
  crypto: B4Crypto;
  clock?: () => unknown;
  agentVersion: string;
  agentAssets: AgentAssets;
  installLinkStore: InstallLinkStore;
}

export type BaseNormalizer = (raw: unknown) => string;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function asValidationError(error: unknown): unknown {
  if (error instanceof HttpError && error.status === 400) {
    return validationFailed(error.message, 'body', error.message);
  }
  return error;
}

export function summarizeHosts(hosts: HostItem[]): HostSummary {
  const summary: HostSummary = {
    total: hosts.length,
    online: 0,
    offline: 0,
    pending: 0,
    avgCpu: null,
    avgMemory: null,
    netUp: null,
    netDown: null,
  };
  let cpuSum = 0;
  let cpuCount = 0;
  let memorySum = 0;
  let memoryCount = 0;
  let upSum = 0;
  let upCount = 0;
  let downSum = 0;
  let downCount = 0;
  for (const host of hosts) {
    if (host.status === 'offline') summary.offline += 1;
    else if (host.status === 'pending') summary.pending += 1;
    else summary.online += 1;
    if (host.status !== 'online') continue;
    if (host.last) {
      cpuSum += host.last.cpuPct;
      cpuCount += 1;
      if (host.last.memTotalBytes > 0) {
        memorySum += (host.last.memUsedBytes / host.last.memTotalBytes) * 100;
        memoryCount += 1;
      }
    }
    if (host.rateUp !== null) {
      upSum += host.rateUp;
      upCount += 1;
    }
    if (host.rateDown !== null) {
      downSum += host.rateDown;
      downCount += 1;
    }
  }
  summary.avgCpu = cpuCount ? Math.round(cpuSum / cpuCount) : null;
  summary.avgMemory = memoryCount ? Math.round(memorySum / memoryCount) : null;
  summary.netUp = upCount ? round1(upSum) : null;
  summary.netDown = downCount ? round1(downSum) : null;
  return summary;
}

function nowMs(state: HostServicesState): number {
  return Number(state.clock());
}

function requireRow(state: HostServicesState, id: unknown): HostRow {
  const row = state.store.findHostRowById(Number(id));
  if (!row) throw new HttpError(404, '主机不存在', { code: 'not_found' });
  return row;
}

function requireStoreRow(row: HostRow | null): HostRow {
  // 写入/回读同一事务内完成；缺失属数据库异常，与迁移前读空行抛 TypeError 同样不可达。
  if (!row) throw new TypeError('主机写入后回读失败');
  return row;
}

function viewOne(state: HostServicesState, row: HostRow): HostItem {
  const entry = state.store.loadHostSeries([row.id], nowMs(state)).get(row.id);
  return state.store.toHostItem(row, nowMs(state), entry);
}

function expiryDaysOf(value: string | null, nowMs: number): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const expiry = Date.UTC(year, month - 1, day);
  const check = new Date(expiry);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const now = new Date(nowMs);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((expiry - today) / 86_400_000);
}

function hostListFilters(query: HostListQuery) {
  const status = query.status === undefined || query.status === '' ? '' : String(query.status);
  if (status && !HOST_STATUS_VALUES.has(status)) {
    throw validationFailed('状态不合法', 'query.status', '只能是 online/offline/pending');
  }
  const expiry = query.expiry === undefined || query.expiry === '' ? 'all' : String(query.expiry);
  if (!HOST_EXPIRY_VALUES.has(expiry)) {
    throw validationFailed('到期筛选不合法', 'query.expiry', '只能是 all/expired/within7d/unset');
  }
  const sort = query.sort === undefined || query.sort === '' ? '' : String(query.sort);
  if (sort && !HOST_SORT_VALUES.has(sort)) {
    throw validationFailed('排序不合法', 'query.sort', '只能是 name/cpu/memory/lastReport');
  }
  const group = query.group === undefined ? '' : String(query.group);
  if (group.length > 20) throw validationFailed('分组过长', 'query.group', '分组最多 20 个字符');
  const tag = query.tag === undefined ? '' : String(query.tag);
  if (tag.length > 16) throw validationFailed('标签过长', 'query.tag', '标签最多 16 个字符');
  const q = String(query.q ?? '')
    .trim()
    .slice(0, 100)
    .toLowerCase();
  return {
    status,
    expiry,
    sort,
    group,
    tag,
    q,
    qExcludeAddress: query.qExcludeAddress === true,
  };
}

function matchesHostFilters(
  host: HostItem,
  filters: ReturnType<typeof hostListFilters> & { qExcludeAddress?: boolean },
  nowMs: number,
): boolean {
  if (filters.q) {
    // 批次 6（T26-02 终审）：能力侧（qExcludeAddress）不把最近采样 IP 放进匹配面——
    // IP 不在能力出参里，按地址片段匹配命中数会构成推断通道；管理页搜索行为不变。
    const addressPart = filters.qExcludeAddress ? [] : [host.last?.ip ?? ''];
    const haystack = [host.name, host.group, ...addressPart, ...host.tags].join('\n').toLowerCase();
    if (!haystack.includes(filters.q)) return false;
  }
  if (filters.group === '__none__') {
    if (host.group.trim() !== '') return false;
  } else if (filters.group && host.group !== filters.group) return false;
  if (filters.status && host.status !== filters.status) return false;
  if (filters.tag && !host.tags.includes(filters.tag)) return false;
  if (filters.expiry !== 'all') {
    const days = expiryDaysOf(host.expiresAt, nowMs);
    if (filters.expiry === 'unset' && days !== null) return false;
    if (filters.expiry === 'expired' && (days === null || days >= 0)) return false;
    if (filters.expiry === 'within7d' && (days === null || days < 0 || days > 7)) return false;
  }
  return true;
}

function compareName(a: HostItem, b: HostItem): number {
  return a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' });
}

function compareDesc(a: number | null | undefined, b: number | null | undefined): number {
  const aMissing = typeof a !== 'number' || !Number.isFinite(a);
  const bMissing = typeof b !== 'number' || !Number.isFinite(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return b - a;
}

function hostMemoryPercent(host: HostItem): number | null {
  if (!host.last || host.last.memTotalBytes <= 0) return null;
  return (host.last.memUsedBytes / host.last.memTotalBytes) * 100;
}

function sortHostItems(items: HostItem[], sort: string): HostItem[] {
  return [...items].sort((a, b) => {
    let result = 0;
    if (!sort) result = (HOST_STATUS_ORDER[a.status] ?? 9) - (HOST_STATUS_ORDER[b.status] ?? 9);
    else if (sort === 'cpu') result = compareDesc(a.last?.cpuPct, b.last?.cpuPct);
    else if (sort === 'memory') result = compareDesc(hostMemoryPercent(a), hostMemoryPercent(b));
    else if (sort === 'lastReport') {
      const aTime = a.lastSeenAt ? Date.parse(a.lastSeenAt) : null;
      const bTime = b.lastSeenAt ? Date.parse(b.lastSeenAt) : null;
      result = compareDesc(aTime, bTime);
    }
    return result || compareName(a, b);
  });
}

function collectHostTags(views: HostItem[]): string[] {
  const tags = new Set<string>();
  for (const host of views) for (const tag of host.tags) tags.add(tag);
  return [...tags].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function collectHostGroups(views: HostItem[]): string[] {
  const groups = new Set<string>();
  for (const host of views) {
    const group = host.group.trim();
    if (group) groups.add(group);
  }
  return [...groups].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function listHosts(state: HostServicesState, query: HostListQuery) {
  const rows = state.store.listHostRows();
  const now = nowMs(state);
  const series = state.store.loadHostSeries(
    rows.map((row) => row.id),
    now,
  );
  const allViews = rows.map((row) => state.store.toHostItem(row, now, series.get(row.id)));
  const filters = hostListFilters(query);
  const filtered = sortHostItems(
    allViews.filter((host) => matchesHostFilters(host, filters, now)),
    filters.sort,
  );
  return {
    items: filtered.slice(query.offset, query.offset + query.pageSize),
    total: filtered.length,
    summary: summarizeHosts(allViews),
    agentLatestVersion: state.agentVersion,
    tags: collectHostTags(allViews),
    groups: collectHostGroups(allViews),
  };
}

function createHost(state: HostServicesState, input: unknown): HostItem {
  let normalized: ReturnType<typeof normalizeHostCreate>;
  try {
    normalized = normalizeHostCreate(input);
  } catch (error) {
    throw asValidationError(error);
  }
  const parts: HostTokenParts = state.tokens.protect(generateHostToken());
  return viewOne(
    state,
    requireStoreRow(state.store.insertHostRow({ ...normalized, tokenParts: parts })),
  );
}

function updateHost(state: HostServicesState, id: unknown, input: unknown) {
  const row = requireRow(state, id);
  let changes: HostUpdateChanges;
  try {
    changes = normalizeHostUpdate(input);
  } catch (error) {
    throw asValidationError(error);
  }
  const hasAutoUpdate = Object.hasOwn(changes, 'autoUpdate');
  const autoUpdate = hasAutoUpdate ? changes.autoUpdate : undefined;
  if (hasAutoUpdate) delete changes.autoUpdate;
  const fields = Object.keys(changes);
  const autoUpdateChanged = hasAutoUpdate && autoUpdate !== (row.auto_update === 1);
  // 普通字段与 autoUpdate 合并为单条 UPDATE，避免两步写留下部分状态。
  const writeChanges = autoUpdateChanged ? { ...changes, autoUpdate } : changes;
  if (Object.keys(writeChanges).length) state.store.updateHostRow(row.id, writeChanges);
  const updated = requireStoreRow(state.store.findHostRowById(row.id));
  return {
    view: viewOne(state, updated),
    fields,
    autoUpdateChanged,
    autoUpdate,
    row: updated,
  };
}

function removeHost(state: HostServicesState, id: unknown, confirmName: unknown): HostRow {
  const row = requireRow(state, id);
  if (confirmName !== row.name) {
    throw validationFailed('主机名称不匹配，未删除', 'query.confirmName', '主机名称不匹配');
  }
  state.store.deleteHostRow(row.id);
  return row;
}

function rotateHost(state: HostServicesState, id: unknown) {
  const row = requireRow(state, id);
  const parts = state.tokens.protect(generateHostToken());
  const lastRotatedAt = new Date(nowMs(state)).toISOString();
  state.store.rotateHostRow(row.id, parts, lastRotatedAt);
  return { lastRotatedAt, row };
}

function revealHost(state: HostServicesState, id: unknown) {
  const row = requireRow(state, id);
  return { token: state.tokens.reveal(row), row };
}

function normalizedBase(builder: BaseNormalizer, raw: unknown): string {
  try {
    return builder(raw);
  } catch (error) {
    throw asValidationError(error);
  }
}

function installCommandsFor(state: HostServicesState, id: unknown, rawBase: unknown) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeInstallBase, rawBase);
  const commands = buildInstallCommands({
    base,
    token: state.tokens.reveal(row),
    version: state.agentVersion,
  });
  return { commands, row };
}

function installLinkFor(state: HostServicesState, id: unknown, rawBase: unknown) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeAccessBase, rawBase);
  const token = state.tokens.reveal(row);
  const created = state.installLinkStore.createInstallLinkRow({
    hostId: row.id,
    tokenHash: hashHostToken(token),
    baseUrl: base,
  });
  const url = `${base}/install/${created.id}`;
  return {
    payload: {
      url,
      expiresAt: new Date(created.expiresAtMs).toISOString(),
      ...buildShortInstallCommands(url),
      version: state.agentVersion,
    },
    row,
    ttlSeconds: Math.round((created.expiresAtMs - nowMs(state)) / 1000),
  };
}

function readInstallScriptText(state: HostServicesState): string {
  const asset = state.agentAssets.open(state.agentVersion, 'install.sh');
  if (!asset) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  try {
    return fs.readFileSync(asset.filePath, 'utf8');
  } catch {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
}

function generatedScript(
  state: HostServicesState,
  row: HostRow,
  base: string,
  { offlinePackage = false }: { offlinePackage?: boolean } = {},
): string {
  return buildStandaloneAgentScript({
    base,
    token: state.tokens.reveal(row),
    version: state.agentVersion,
    pingTarget: DEFAULT_PING_TARGET,
    installScript: readInstallScriptText(state),
    offlinePackage,
  });
}

function installScriptFor(state: HostServicesState, id: unknown, rawBase: unknown) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeAccessBase, rawBase);
  const content = generatedScript(state, row, base);
  return { content, filename: `subdeck-agent-${safeHostFileBase(row)}.sh`, row };
}

function binaryPathOr503(state: HostServicesState, name: string): string {
  const asset = state.agentAssets.open(state.agentVersion, name);
  if (!asset) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  return asset.filePath;
}

async function offlinePackageFor(state: HostServicesState, id: unknown, rawBase: unknown) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeAccessBase, rawBase);
  const installScript = generatedScript(state, row, base, { offlinePackage: true });
  const entries = await prepareOfflinePackage({
    installScript,
    binaryPaths: {
      'linux-amd64': binaryPathOr503(state, 'linux-amd64'),
      'linux-arm64': binaryPathOr503(state, 'linux-arm64'),
    },
  });
  return {
    entries,
    filename: `subdeck-agent-${safeHostFileBase(row)}-${state.agentVersion}.tar.gz`,
    row,
  };
}

/**
 * HEAD 只校验实体/基地址/三个产物文件可 stat，不生成脚本、不读取/哈希二进制；
 * 响应头与 GET 一致（Content-Type/Disposition/Cache-Control，无 Content-Length）。
 */
function offlinePackageHeadFor(state: HostServicesState, id: unknown, rawBase: unknown) {
  const row = requireRow(state, id);
  normalizedBase(normalizeAccessBase, rawBase);
  for (const name of ['install.sh', 'linux-amd64', 'linux-arm64']) {
    if (!state.agentAssets.open(state.agentVersion, name)) {
      throw new HttpError(503, '服务不可用', { code: 'unavailable' });
    }
  }
  return {
    filename: `subdeck-agent-${safeHostFileBase(row)}-${state.agentVersion}.tar.gz`,
    row,
  };
}

export function createHostServices({
  db,
  crypto,
  clock = Date.now,
  agentVersion,
  agentAssets,
  installLinkStore,
}: HostServicesDeps) {
  if (!db) throw new Error('createHostServices 需要 db');
  if (!crypto) throw new Error('createHostServices 需要 crypto');
  if (!agentVersion) throw new Error('createHostServices 需要 agentVersion');
  if (!agentAssets) throw new Error('createHostServices 需要 agentAssets');
  const store = createHostStore({ db });
  const tokens = createHostTokenService({ db, crypto });
  const state: HostServicesState = {
    store,
    tokens,
    clock,
    agentVersion,
    agentAssets,
    installLinkStore,
  };
  return {
    store,
    tokens,
    list: (query: HostListQuery) => listHosts(state, query),
    get: (id: unknown) => viewOne(state, requireRow(state, id)),
    findRow: (id: unknown) => requireRow(state, id),
    create: (input: unknown) => createHost(state, input),
    update: (id: unknown, input: unknown) => updateHost(state, id, input),
    remove: (id: unknown, confirmName: unknown) => removeHost(state, id, confirmName),
    rotate: (id: unknown) => rotateHost(state, id),
    reveal: (id: unknown) => revealHost(state, id),
    installCommands: (id: unknown, base: unknown) => installCommandsFor(state, id, base),
    installLink: (id: unknown, base: unknown) => installLinkFor(state, id, base),
    installScript: (id: unknown, base: unknown) => installScriptFor(state, id, base),
    offlinePackage: (id: unknown, base: unknown) => offlinePackageFor(state, id, base),
    offlinePackageHead: (id: unknown, base: unknown) => offlinePackageHeadFor(state, id, base),
    summarizeHosts,
  };
}
