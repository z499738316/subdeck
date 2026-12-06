/*
 * B3b 合成夹具：资源/聚合/版本/上游密钥/通知渠道/投递行。
 * 只用 example.test / TEST-NET / 127.0.0.1 与合成哨兵，不含真实凭据。
 */
import { encryptCiphertext } from '../../src/platform/crypto.js';
import { versionPayloadHash } from '../../src/modules/b3b/resources/versions/payload.js';
import { VERSION_PAYLOAD_VERSION } from '../../src/modules/b3b/resources/versions/shared.js';

const NOW = '2026-01-02T03:04:05.000Z';

export const SENTINELS = Object.freeze({
  content: 'DOMAIN,fixture.example.test,PROXY',
  upstreamKey: 'fixture-upstream-key-sentinel',
  notificationToken: 'fixture-notification-token-sentinel',
  notificationHeader: 'fixture-webhook-header-sentinel',
  accessToken: 'fixture-access-token',
});

function insert(db, table, row) {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  return db.prepare(sql).run(...columns.map((c) => row[c]));
}

export function seedResource(db, overrides = {}) {
  const row = {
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

export function seedAiResource(db, overrides = {}) {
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

export function seedAggregate(db, overrides = {}) {
  const row = {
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
  const result = insert(db, 'aggregates', row);
  return Number(result.lastInsertRowid);
}

export function seedUpstreamKey(
  db,
  key,
  resourceId,
  plain = SENTINELS.upstreamKey,
  overrides = {},
) {
  const cipher = encryptCiphertext(key, plain);
  const prefix = plain.slice(0, 4);
  const row = {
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

export function seedVersion(db, key, { resourceId, versionNo = 1, payload, summary = {} }) {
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

export function seedChannel(db, key, overrides = {}) {
  const config = overrides.config || {
    type: 'webhook',
    url: 'https://hooks.example.test/notify',
    headerName: 'X-Fixture-Token',
    headerValue: SENTINELS.notificationHeader,
  };
  const row = {
    name: overrides.name || 'Fixture Webhook',
    type: overrides.type || 'webhook',
    enabled: overrides.enabled === undefined ? 1 : overrides.enabled ? 1 : 0,
    events: JSON.stringify(overrides.events || ['source_sync_failed']),
    allow_private: 0,
    config_encrypted: overrides.config_encrypted || encryptCiphertext(key, JSON.stringify(config)),
    last_test_at: null,
    created_at: NOW,
    updated_at: NOW,
  };
  const result = insert(db, 'notification_channels', row);
  return { id: Number(result.lastInsertRowid), config };
}

export function seedDelivery(db, overrides = {}) {
  const row = {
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

export function seedSubscriptionState(db, name, enabled = 1) {
  insert(db, 'subscription_states', { name, enabled: enabled ? 1 : 0, updated_at: NOW });
}

export function seedSubscriptionAccessToken(db, key, name, plain) {
  insert(db, 'subscription_access_tokens', {
    name,
    secret_encrypted: encryptCiphertext(key, plain),
    updated_at: NOW,
  });
}
