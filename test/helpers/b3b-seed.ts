/*
 * B3b 合成夹具：资源/聚合/版本/上游密钥/通知渠道/投递行。
 * 只用 example.test / TEST-NET / 127.0.0.1 与合成哨兵，不含真实凭据。
 */
import { createHmac } from 'node:crypto';
import { encryptCiphertext } from '../../src/platform/crypto.js';
import { versionPayloadHash } from '../../src/modules/b3b/resources/versions/payload.js';
import type { VersionPayload } from '../../src/modules/b3b/resources/versions/payload.js';
import { VERSION_PAYLOAD_VERSION } from '../../src/modules/b3b/resources/versions/shared.js';

/** 夹具只用到 prepare().run()，以结构类型避开对 node:sqlite 具体类的依赖。 */
type SeedStatement = {
  run(...params: unknown[]): { lastInsertRowid: number | bigint };
};

type SeedDatabase = {
  prepare(sql: string): SeedStatement;
};

type SeedResourceOptions = {
  slug?: string;
  name?: string;
  kind?: string;
  content?: string;
  description?: string;
  enabled?: number | boolean;
  revision?: number;
  rule_type?: string;
  behavior?: string;
  format?: string;
  interval?: number;
  source_url?: string;
  source_auto_update?: number | boolean;
  source_interval?: number;
  source_synced_at?: string | null;
  source_checked_at?: string | null;
  source_error?: string;
  ai_protocol?: string;
  ai_base_url?: string;
  ai_model?: string;
  ai_auth?: string;
  ai_models?: string;
  ai_endpoints?: string;
  ai_capabilities?: string;
  ai_type_config?: string;
  ai_limits?: string;
  ai_budget?: string;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
};

type SeedAggregateOptions = {
  slug?: string;
  name?: string;
  collection?: string;
  rule_ids?: string;
  rule_policies?: string;
  options?: string;
  config?: string;
  access_token?: string | null;
  enabled?: number | boolean;
  revision?: number;
  expires_at?: string | number | null;
  kind?: string;
  hidden?: number | boolean;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
};

type SeedUpstreamKeyOptions = {
  name?: string;
  enabled?: number | boolean;
  sort?: number;
  weight?: number;
  last_used_at?: string | null;
  cooldown_until?: string | null;
  failure_count?: number;
  last_error_code?: string;
  [key: string]: unknown;
};

type SeedVersionOptions = {
  resourceId: number;
  versionNo?: number;
  payload?: VersionPayload;
  summary?: Record<string, unknown>;
};

type SeedChannelConfig = Record<string, unknown>;

type SeedChannelOptions = {
  name?: string;
  type?: string;
  enabled?: number | boolean;
  events?: string[];
  config?: SeedChannelConfig;
  config_encrypted?: string;
  last_test_at?: string | null;
  [key: string]: unknown;
};

type SeedDeliveryOptions = {
  created_at?: string;
  eventType?: string;
  objectName?: string;
  channelId?: number | null;
  channelName?: string;
  result?: string;
  reason?: string;
  attempts?: number;
  durationMs?: number;
  [key: string]: unknown;
};

const NOW = '2026-01-02T03:04:05.000Z';
const SEED_KEYS = new WeakMap<object, Buffer>();

export function registerSeedSecretKey(db: object, key: Buffer | null | undefined): void {
  if (db && key) SEED_KEYS.set(db, key);
}

export function seedMigratedAccessKey(
  db: SeedDatabase,
  key: Buffer,
  aggregateId: number,
  token: string,
): void {
  if (!token) return;
  const digest = createHmac('sha256', key).update(token).digest('hex');
  const hint = token.length <= 8 ? '****' : `****${token.slice(-4)}`;
  db.prepare(
    `INSERT INTO aggregate_access_keys
      (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
       last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
       created_at, updated_at)
     VALUES (?, '默认密钥', '', ?, ?, ?, 1, 1, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(aggregateId, encryptCiphertext(key, token), hint, digest, NOW, NOW);
}

export const SENTINELS = Object.freeze({
  content: 'DOMAIN,fixture.example.test,PROXY',
  upstreamKey: 'fixture-upstream-key-sentinel',
  notificationToken: 'fixture-notification-token-sentinel',
  notificationHeader: 'fixture-webhook-header-sentinel',
  accessToken: 'fixture-access-token',
});

function insert(db: SeedDatabase, table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  return db.prepare(sql).run(...columns.map((c) => row[c]));
}

export function seedResource(db: SeedDatabase, overrides: SeedResourceOptions = {}): number {
  const row: Record<string, unknown> = {
    slug: overrides.slug || `fixture-resource-${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Fixture Resource',
    kind: overrides.kind || 'rules',
    content: overrides.content ?? SENTINELS.content,
    description: '',
    enabled: 1,
    revision: 1,
    rule_type: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    source_url: '',
    source_auto_update: 1,
    source_interval: 21600,
    ai_models: '[]',
    ai_endpoints: '[]',
    ai_capabilities: '[]',
    ai_type_config: '{}',
    ai_limits: '{}',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
  const result = insert(db, 'resources', row);
  return Number(result.lastInsertRowid);
}

export function seedAiResource(db: SeedDatabase, overrides: SeedResourceOptions = {}): number {
  return seedResource(db, {
    name: 'Fixture AI Model',
    kind: 'ai_model',
    content: '',
    ai_protocol: 'openai',
    ai_base_url: 'https://api.example.test/v1',
    ai_model: 'fixture-model',
    ai_auth: 'bearer',
    ai_models: JSON.stringify([{ model: 'fixture-model', enabled: true, type: 'chat' }]),
    ai_endpoints: JSON.stringify([{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }]),
    ...overrides,
  });
}

export function seedAggregate(db: SeedDatabase, overrides: SeedAggregateOptions = {}): number {
  const row: Record<string, unknown> = {
    slug: overrides.slug || `fixture-aggregate-${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Fixture Aggregate',
    collection: '',
    rule_ids: '[]',
    rule_policies: '{}',
    options: '{}',
    config: '{}',
    access_token: null,
    enabled: 1,
    revision: 1,
    expires_at: null,
    kind: 'substore',
    hidden: 0,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
  const explicitMigrated = Object.hasOwn(overrides, 'access_keys_migrated');
  const key = SEED_KEYS.get(db as object);
  const token = String(row.access_token || '');
  if (!explicitMigrated) {
    if (!token) row.access_keys_migrated = 1;
    else if (key) {
      row.access_keys_migrated = 1;
      // 迁移后的夹具不再把明文写进旧列；旧列只保留兼容空值。
      row.access_token = null;
    }
  }
  const result = insert(db, 'aggregates', row);
  const aggregateId = Number(result.lastInsertRowid);
  if (!explicitMigrated && token && key) {
    seedMigratedAccessKey(db, key, aggregateId, token);
  }
  return aggregateId;
}

export function seedUpstreamKey(
  db: SeedDatabase,
  key: Buffer,
  resourceId: number,
  plain: string = SENTINELS.upstreamKey,
  overrides: SeedUpstreamKeyOptions = {},
): { id: number; cipher: string; prefix: string } {
  const cipher = encryptCiphertext(key, plain);
  const prefix = plain.slice(0, 4);
  const row: Record<string, unknown> = {
    resource_id: resourceId,
    name: overrides.name || 'Fixture Key',
    key_cipher: cipher,
    key_prefix: prefix,
    enabled: overrides.enabled === undefined ? 1 : overrides.enabled ? 1 : 0,
    weight: 10,
    sort: overrides.sort ?? 0,
    created_at: NOW,
    last_used_at: null,
    cooldown_until: null,
    failure_count: 0,
    last_error_code: '',
    ...overrides,
  };
  const result = insert(db, 'ai_upstream_keys', row);
  return { id: Number(result.lastInsertRowid), cipher, prefix };
}

export function seedVersion(
  db: SeedDatabase,
  key: Buffer,
  { resourceId, versionNo = 1, payload, summary = {} }: SeedVersionOptions,
): { id: number; payload: VersionPayload } {
  const fullPayload = payload
    ? { v: VERSION_PAYLOAD_VERSION, ...payload }
    : {
        v: VERSION_PAYLOAD_VERSION,
        kind: 'rules',
        ruleType: 'proxy',
        behavior: 'classical',
        format: 'text',
        content: SENTINELS.content,
      };
  const payloadJson = JSON.stringify(fullPayload);
  const result = insert(db, 'resource_versions', {
    resource_id: resourceId,
    version_no: versionNo,
    created_at: NOW,
    actor: 'admin',
    source: 'manual',
    content_bytes: Buffer.byteLength(
      fullPayload.kind === 'ai_model'
        ? JSON.stringify(fullPayload.ai || {})
        : String(fullPayload.content ?? ''),
      'utf8',
    ),
    content_hash: versionPayloadHash(fullPayload),
    summary: JSON.stringify(summary),
    restored_from_version_no: null,
    payload_version: VERSION_PAYLOAD_VERSION,
    ai_flags: null,
    payload_encrypted: encryptCiphertext(key, payloadJson),
  });
  return { id: Number(result.lastInsertRowid), payload: fullPayload };
}

export function seedChannel(
  db: SeedDatabase,
  key: Buffer,
  overrides: SeedChannelOptions = {},
): { id: number; config: SeedChannelConfig } {
  const config = overrides.config || {
    type: 'webhook',
    url: 'https://hooks.example.test/notify',
    headerName: 'X-Fixture-Token',
    headerValue: SENTINELS.notificationHeader,
  };
  const row: Record<string, unknown> = {
    name: overrides.name || 'Fixture Webhook',
    type: overrides.type || 'webhook',
    enabled: overrides.enabled === undefined ? 1 : overrides.enabled ? 1 : 0,
    events: JSON.stringify(overrides.events || ['source_sync_failed']),
    config_encrypted: overrides.config_encrypted || encryptCiphertext(key, JSON.stringify(config)),
    last_test_at: null,
    created_at: NOW,
    updated_at: NOW,
  };
  const result = insert(db, 'notification_channels', row);
  return { id: Number(result.lastInsertRowid), config };
}

export function seedDelivery(db: SeedDatabase, overrides: SeedDeliveryOptions = {}): number {
  const row: Record<string, unknown> = {
    created_at: overrides.created_at || NOW,
    event_type: overrides.eventType || 'source_sync_failed',
    object_name: overrides.objectName || 'Fixture Resource',
    channel_id: overrides.channelId ?? null,
    channel_name: overrides.channelName || 'Fixture Webhook',
    result: overrides.result || 'failed',
    reason: overrides.reason || 'fixture failure',
    attempts: overrides.attempts ?? 1,
    duration_ms: overrides.durationMs ?? 12,
  };
  const result = insert(db, 'notification_deliveries', row);
  return Number(result.lastInsertRowid);
}

export function seedSubscriptionState(
  db: SeedDatabase,
  name: string,
  enabled: number | boolean = 1,
): void {
  insert(db, 'subscription_states', { name, enabled: enabled ? 1 : 0, updated_at: NOW });
}

export function seedSubscriptionAccessToken(
  db: SeedDatabase,
  key: Buffer,
  name: string,
  plain: string,
): void {
  insert(db, 'subscription_access_tokens', {
    name,
    secret_encrypted: encryptCiphertext(key, plain),
    updated_at: NOW,
  });
}
