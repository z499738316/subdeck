/*
 * 插件宿主代理订阅适配模型：安全投影、确定性 revision 与本地元数据（app_meta）。
 * - 投影白名单正向构造，绝不返回 url/content/ua/subUserinfo/process 正文/凭据；
 * - revision 由有效定义 + enabled + 本地对象代次哈希派生（不透明、稳定、删除重建必变）；
 * - 本地元数据按名称 SHA-256 存 app_meta，不落名称明文/内容/URL；无 schema 变更。
 */
import { createHash } from 'node:crypto';
import type { PlatformDatabase } from '../../../types/db.js';
import { normalizeHostname } from '../../../shared/net-guard.js';
import type { UpstreamRecord } from '../substore-client.js';
import { subscriptionIdForName } from '../subscription-id.js';
import { subscriptionContentFingerprint } from './content-change.js';
import type { SubscriptionPayload } from './input.js';

const META_PREFIX = 'subscription_host_meta_v1:';
const GEN_COUNTER_KEY = 'subscription_host_meta_gen_v1';
const REVISION_PREFIX = 'rev_';
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符
const ISO_MAX = 64;

export interface HostSubscriptionProjection {
  id: string;
  name: string;
  displayName: string;
  remark: string;
  tag: string[];
  enabled: boolean;
  source: 'local' | 'remote';
  mergeSources: '' | 'localFirst' | 'remoteFirst';
  host: string;
  urlCount: number;
  processCount: number;
  noCache: boolean;
  noFlow: boolean;
  revision: string;
  updatedAt: string | null;
}

export interface SubscriptionMeta {
  gen: number;
  updatedAt: string | null;
}

export interface HostSubscriptionCallOptions {
  timeoutMs?: number;
  deadline?: number;
  signal?: AbortSignal;
}

export interface HostSubscriptionsPort {
  list(options?: HostSubscriptionCallOptions): Promise<HostSubscriptionProjection[]>;
  get(id: unknown, options?: HostSubscriptionCallOptions): Promise<HostSubscriptionProjection>;
  create(
    input: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<HostSubscriptionProjection>;
  update(
    id: unknown,
    input: unknown,
    expectedRevision: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<HostSubscriptionProjection>;
  remove(
    id: unknown,
    expectedRevision: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<{ deleted: true; id: string; warnings?: string[] }>;
  triggerSync(
    id: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<{ ok: true; id: string; synced: true }>;
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function rawText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizedUrlText(value: unknown): string {
  return rawText(value).trim().replace(/\r\n?/g, '\n');
}

function tagList(raw: UpstreamRecord): string[] {
  return Array.isArray(raw?.tag) ? raw.tag.map((item) => String(item ?? '')) : [];
}

function mergeSourcesOf(raw: UpstreamRecord): '' | 'localFirst' | 'remoteFirst' {
  return raw?.mergeSources === 'localFirst' || raw?.mergeSources === 'remoteFirst'
    ? raw.mergeSources
    : '';
}

function urlLines(raw: UpstreamRecord): string[] {
  return normalizedUrlText(raw?.url)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 仅首个非空远程 URL 行的小写主机名（不含协议/端口/路径/查询/账号密码）。 */
export function firstUrlHost(raw: UpstreamRecord): string {
  const line = urlLines(raw)[0];
  if (!line) return '';
  try {
    const parsed = new URL(line);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    const host = normalizeHostname(parsed.hostname);
    return host;
  } catch {
    return '';
  }
}

function metaKey(name: string): string {
  const digest = createHash('sha256')
    .update(String(name ?? ''), 'utf8')
    .digest('base64url');
  return `${META_PREFIX}${digest}`;
}

function parseMeta(value: unknown): SubscriptionMeta | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value) as { gen?: unknown; updatedAt?: unknown };
    const gen =
      typeof parsed?.gen === 'number' &&
      Number.isInteger(parsed.gen) &&
      parsed.gen >= 0 &&
      parsed.gen <= Number.MAX_SAFE_INTEGER
        ? parsed.gen
        : 0;
    const updatedAt =
      typeof parsed?.updatedAt === 'string' &&
      parsed.updatedAt.length > 0 &&
      parsed.updatedAt.length <= ISO_MAX &&
      !CONTROL_PATTERN.test(parsed.updatedAt) &&
      !Number.isNaN(Date.parse(parsed.updatedAt))
        ? parsed.updatedAt
        : null;
    return { gen, updatedAt };
  } catch {
    return null;
  }
}

export function readSubscriptionMeta(db: PlatformDatabase, name: string): SubscriptionMeta | null {
  try {
    const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(metaKey(name)) as
      { value?: unknown } | undefined;
    return parseMeta(row?.value);
  } catch {
    return null;
  }
}

export function writeSubscriptionMeta(
  db: PlatformDatabase,
  name: string,
  meta: SubscriptionMeta,
  now: string,
): void {
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(metaKey(name), JSON.stringify({ gen: meta.gen, updatedAt: meta.updatedAt }), now);
}

export function deleteSubscriptionMetaRow(db: PlatformDatabase, name: string): void {
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(metaKey(name));
}

/** 读取并递增全局对象代次（删除重建必得新代次；调用方负责事务/锁）。 */
export function nextSubscriptionGen(db: PlatformDatabase, now: string): number {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(GEN_COUNTER_KEY) as
    { value?: unknown } | undefined;
  const current = Number(String(row?.value ?? '0'));
  const next = Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1;
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(GEN_COUNTER_KEY, String(next), now);
  return next;
}

export function pruneSubscriptionMetaRows(
  db: PlatformDatabase,
  keepNames: Iterable<string>,
): number {
  const keep = new Set<string>();
  for (const name of keepNames) keep.add(metaKey(name));
  const rows = db
    .prepare('SELECT key FROM app_meta WHERE key LIKE ?')
    .all(`${META_PREFIX}%`) as Array<{ key: string }>;
  let removed = 0;
  for (const row of rows) {
    if (keep.has(row.key)) continue;
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(row.key);
    removed += 1;
  }
  return removed;
}

/** 订阅有效定义（内容指纹 + 元数据）的确定性比较键；不含访问密钥/链接/缓存/体检。 */
export function subscriptionDefinitionKey(raw: UpstreamRecord): string {
  const metadata = JSON.stringify([
    text(raw?.displayName || raw?.['display-name']),
    text(raw?.remark),
    tagList(raw),
  ]);
  return `${subscriptionContentFingerprint(raw)}\n${metadata}`;
}

export function subscriptionRevision(raw: UpstreamRecord, enabled: boolean, gen: number): string {
  const hash = createHash('sha256');
  hash.update('subdeck-host-subscription-rev-v1\n');
  hash.update(String(Number.isInteger(gen) && gen >= 0 ? gen : 0));
  hash.update('\n');
  hash.update(enabled ? '1' : '0');
  hash.update('\n');
  hash.update(subscriptionDefinitionKey(raw));
  return `${REVISION_PREFIX}${hash.digest('base64url')}`;
}

/** 独立的正向白名单投影构造器（不基于页面 SubscriptionFields/Detail 删字段）。 */
export function projectSubscription(
  raw: UpstreamRecord,
  enabled: boolean,
  meta: SubscriptionMeta | null,
): HostSubscriptionProjection {
  const name = text(raw?.name);
  const source: 'local' | 'remote' = raw?.source === 'local' ? 'local' : 'remote';
  const gen = meta?.gen ?? 0;
  return {
    id: subscriptionIdForName(name),
    name,
    displayName: text(raw?.displayName || raw?.['display-name']),
    remark: text(raw?.remark),
    tag: tagList(raw),
    enabled: Boolean(enabled),
    source,
    mergeSources: mergeSourcesOf(raw),
    host: source === 'remote' ? firstUrlHost(raw) : '',
    urlCount: urlLines(raw).length,
    processCount: Array.isArray(raw?.process) ? raw.process.length : 0,
    noCache: Boolean(raw?.noCache),
    noFlow: Boolean(raw?.noFlow),
    revision: subscriptionRevision(raw, Boolean(enabled), gen),
    updatedAt: meta?.updatedAt ?? null,
  };
}

export interface SubscriptionMetaOperations {
  getMeta(name: string): SubscriptionMeta | null;
  recordCreation(name: string): SubscriptionMeta;
  recordUpdate(name: string): SubscriptionMeta;
  deleteMeta(name: string): void;
  pruneMeta(keepNames: Iterable<string>): number;
}

function nowIso(clock: () => number): string {
  return new Date(Number(clock())).toISOString();
}

export function createSubscriptionMetaOperations(
  db: PlatformDatabase,
  clock: () => number,
  transaction: <T>(fn: () => T) => T,
): SubscriptionMetaOperations {
  return {
    getMeta: (name) => readSubscriptionMeta(db, name),
    recordCreation: (name) => {
      const now = nowIso(clock);
      return transaction(() => {
        const gen = nextSubscriptionGen(db, now);
        const meta: SubscriptionMeta = { gen, updatedAt: now };
        writeSubscriptionMeta(db, name, meta, now);
        return meta;
      });
    },
    recordUpdate: (name) => {
      const now = nowIso(clock);
      const meta: SubscriptionMeta = {
        gen: readSubscriptionMeta(db, name)?.gen ?? 0,
        updatedAt: now,
      };
      writeSubscriptionMeta(db, name, meta, now);
      return meta;
    },
    deleteMeta: (name) => deleteSubscriptionMetaRow(db, name),
    pruneMeta: (keepNames) => pruneSubscriptionMetaRows(db, keepNames),
  };
}

export function mergeSubscriptionResponse(
  raw: UpstreamRecord,
  patch: SubscriptionPayload,
  data: unknown,
): UpstreamRecord {
  const response = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  return { ...raw, ...patch, ...(response as UpstreamRecord), name: text(raw?.name) };
}

export { META_PREFIX, GEN_COUNTER_KEY };
