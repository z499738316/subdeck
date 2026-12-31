/*
 * B3b notifications 3.0 管理服务：渠道 CRUD/启停/测试与投递记录。
 * 只使用注入的 3.0 db/crypto 与投递 seam；视图白名单在 channels.js。
 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../service.js';
import type { PlatformDatabase } from '../../../types/db.js';
import {
  DELIVERY_RETENTION_DAYS,
  EVENT_LABELS,
  channelAuditState,
  isSupportedType,
  listChannelSummaries as narrowChannelSummaries,
  normalizeChannelInput,
  parseConfig,
  parseEvents,
  publicChannel,
  safeText,
} from './channels.js';
import type {
  ChannelAuditState,
  ChannelCrypto,
  ChannelRow,
  ChannelView,
  Clock,
} from './channels.js';
import type { ChannelInput, ExistingChannel } from './normalize/index.js';
import { TEST_NOTIFICATION_PAYLOAD, sanitizeReason, sendTestNotification } from './delivery.js';
import type { TestDelivery, TestNotificationResult } from './delivery.js';
import type { NotificationChannel } from './delivery/request.js';
import { createNotificationRepository } from './repository.js';
import type { DeliveryRow, NotificationRepository } from './repository.js';
export { cleanupLegacyNotificationData } from './repository.js';

interface ServiceContext {
  db: PlatformDatabase;
  crypto: ChannelCrypto;
  delivery: TestDelivery | null;
  clock: Clock;
  repo: NotificationRepository;
}

interface NotificationsServiceDeps {
  db?: PlatformDatabase;
  crypto?: ChannelCrypto;
  delivery?: TestDelivery | null;
  clock?: Clock;
}

interface DeliveryView {
  id: number;
  createdAt: string;
  eventType: string;
  eventLabel: string;
  objectName: string;
  channelId: number | null;
  channelName: string;
  result: string;
  reason: string;
  attempts: number;
  durationMs: number;
}

interface ChannelMutation {
  channel: ChannelView | null;
  audit: ChannelAuditState | null;
}

interface TestDeliveryFields {
  channelId: number | null | undefined;
  channelName: string | undefined;
  ok: boolean;
  reason?: string;
  message?: string;
  durationMs: number;
}

interface TestRunResult extends TestNotificationResult {
  deliveryId: number;
  channelName: string | undefined;
}

function validationError(errors: string[]): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'body', message: String(errors[0] || '字段校验未通过').slice(0, 200) }],
  });
}

function conflict(message: string): HttpError {
  return new HttpError(409, message, { code: 'conflict' });
}

function notFound(): HttpError {
  return new HttpError(404, '通知渠道不存在', { code: 'not_found' });
}

function auditState(
  repo: NotificationRepository,
  crypto: ChannelCrypto,
  id: unknown,
): ChannelAuditState | null {
  return channelAuditState(crypto, repo.getRow(id));
}

function existingInput(crypto: ChannelCrypto, row: ChannelRow): ExistingChannel {
  return {
    type: row.type,
    name: row.name,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    config: parseConfig(crypto, row),
  };
}

function supportedRows(repo: NotificationRepository): ChannelRow[] {
  return repo.listRows().filter((row) => isSupportedType(row.type));
}

function assertUnique(repo: NotificationRepository, name: string, excludeId?: unknown): void {
  if (
    supportedRows(repo).some(
      (row) => row.name === name && Number(row.id) !== Number(excludeId ?? -1),
    )
  ) {
    throw conflict('渠道名称已存在');
  }
}

function assertLimit(repo: NotificationRepository): void {
  if (supportedRows(repo).length >= 10) throw conflict('最多只能配置 10 个通知渠道');
}

function deliveryView(row: DeliveryRow): DeliveryView {
  return {
    id: Number(row.id),
    createdAt: row.created_at,
    eventType: row.event_type,
    eventLabel: EVENT_LABELS[row.event_type] || row.event_type,
    objectName: safeText(row.object_name, 200),
    channelId:
      row.channel_id === null || row.channel_id === undefined ? null : Number(row.channel_id),
    channelName: safeText(row.channel_name, 100),
    result: safeText(row.result, 20),
    reason: sanitizeReason(row.reason, 200),
    attempts: Number(row.attempts) || 0,
    durationMs: Number(row.duration_ms) || 0,
  };
}

function createChannelFunctions(ctx: ServiceContext) {
  const { repo, crypto } = ctx;
  function view(id: unknown): ChannelView | null {
    const row = repo.getRow(id);
    if (!row || !isSupportedType(row.type)) return null;
    return publicChannel(crypto, row);
  }
  function create(input: ChannelInput | null): ChannelMutation {
    assertLimit(repo);
    const { errors, value } = normalizeChannelInput(input || {}, null);
    if (errors.length) throw validationError(errors);
    if (!value) throw validationError(errors);
    assertUnique(repo, value.name);
    const id = repo.insertChannel({
      name: value.name,
      type: value.type,
      enabled: value.enabled,
      events: value.events,
      configCipher: crypto.encryptSecret(JSON.stringify(value.config)),
    });
    return { channel: view(id), audit: auditState(repo, crypto, id) };
  }
  function update(id: unknown, input: ChannelInput | null): ChannelMutation {
    const row = repo.getRow(id);
    if (!row || !isSupportedType(row.type)) throw notFound();
    const existing = existingInput(crypto, row);
    const { errors, value } = normalizeChannelInput(input || {}, existing);
    if (errors.length) throw validationError(errors);
    if (!value) throw validationError(errors);
    assertUnique(repo, value.name, row.id);
    const requestedType = input?.type === undefined ? existing.type : String(input.type || '');
    const enabled = requestedType !== existing.type ? false : value.enabled;
    repo.updateChannelRow(row.id, {
      name: value.name,
      type: value.type,
      enabled,
      events: value.events,
      configCipher: crypto.encryptSecret(JSON.stringify(value.config)),
    });
    return { channel: view(row.id), audit: auditState(repo, crypto, row.id) };
  }
  function remove(id: unknown): ChannelMutation {
    const row = repo.getRow(id);
    if (!row || !isSupportedType(row.type)) throw notFound();
    const audit = auditState(repo, crypto, id);
    repo.deleteRow(row.id);
    return { channel: publicChannel(crypto, row), audit };
  }
  function setEnabled(id: unknown, enabled: unknown): ChannelMutation {
    const row = repo.getRow(id);
    if (!row || !isSupportedType(row.type)) throw notFound();
    const updated = repo.setEnabled(row.id, enabled);
    return { channel: publicChannel(crypto, updated), audit: auditState(repo, crypto, id) };
  }
  return { view, create, update, remove, setEnabled };
}

function recordTestDelivery(ctx: ServiceContext, fields: TestDeliveryFields): number {
  const { repo } = ctx;
  const deliveryId = repo.insertDelivery({
    eventType: 'test',
    objectName: '',
    channelId: fields.channelId,
    channelName: fields.channelName,
    result: fields.ok ? 'sent' : 'failed',
    reason: fields.ok ? '' : sanitizeReason(fields.reason || fields.message, 200),
    attempts: 1,
    durationMs: Math.max(0, Math.round(Number(fields.durationMs) || 0)),
  });
  repo.pruneDeliveries({
    cutoff: new Date(ctx.clock() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString(),
  });
  return deliveryId;
}

function secretUnavailableResult(
  channelName: string,
  channelId: number | null,
  ctx: ServiceContext,
): TestRunResult {
  const message = '测试失败：配置不可用，请重新填写';
  const deliveryId = recordTestDelivery(ctx, {
    channelId,
    channelName,
    ok: false,
    reason: '配置不可用，请重新填写',
    message,
    durationMs: 0,
  });
  if (channelId) ctx.repo.touchLastTestAt(channelId);
  return {
    ok: false,
    kind: 'secret_unavailable',
    status: 0,
    message,
    errorKind: 'secret_unavailable',
    durationMs: 0,
    deliveryId,
    channelName,
  };
}

async function runTest(
  ctx: ServiceContext,
  channel: NotificationChannel,
  { unsaved }: { unsaved: boolean },
): Promise<TestRunResult> {
  const result = await sendTestNotification({
    delivery: ctx.delivery,
    channel,
    payload: TEST_NOTIFICATION_PAYLOAD,
  });
  const deliveryId = recordTestDelivery(ctx, {
    channelId: channel.id,
    channelName: unsaved ? `${channel.name}（未保存）` : channel.name,
    ok: result.ok,
    reason: result.message,
    message: result.message,
    durationMs: result.durationMs,
  });
  if (channel.id) ctx.repo.touchLastTestAt(channel.id);
  return { ...result, deliveryId, channelName: channel.name };
}

function createTestFunctions(ctx: ServiceContext) {
  const { repo, crypto } = ctx;
  async function testSaved(id: unknown): Promise<TestRunResult> {
    const row = repo.getRow(id);
    if (!row || !isSupportedType(row.type)) throw notFound();
    const config = parseConfig(crypto, row);
    if (!config) return secretUnavailableResult(row.name, Number(row.id), ctx);
    return runTest(
      ctx,
      { id: Number(row.id), name: row.name, type: row.type, config },
      {
        unsaved: false,
      },
    );
  }
  async function testDraft(input: ChannelInput = {}): Promise<TestRunResult> {
    const id =
      input.id === undefined || input.id === null || input.id === '' ? null : Number(input.id);
    const existingRow = id ? repo.getRow(id) : null;
    if (id && !existingRow) throw notFound();
    if (existingRow && !isSupportedType(existingRow.type)) throw notFound();
    const existing = existingRow ? existingInput(crypto, existingRow) : null;
    const { errors, value } = normalizeChannelInput(input, existing);
    if (errors.length) throw validationError(errors);
    if (!value) throw validationError(errors);
    return runTest(
      ctx,
      {
        id: existingRow ? Number(existingRow.id) : null,
        name: value.name,
        type: value.type,
        config: value.config,
      },
      { unsaved: !existingRow },
    );
  }
  return { testSaved, testDraft };
}

function listDeliveries(ctx: ServiceContext, query: Record<string, unknown> = {}) {
  const { page, pageSize } = readPagination(query);
  const cutoff = new Date(ctx.clock() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString();
  const total = ctx.repo.countDeliveries(cutoff);
  const rows = ctx.repo.listDeliveryRows(cutoff, pageSize, (page - 1) * pageSize);
  return {
    items: rows.map(deliveryView),
    pagination: paginationOf({ page, pageSize, total }),
    retentionDays: DELIVERY_RETENTION_DAYS,
  };
}

export function createNotificationsServices({
  db,
  crypto,
  delivery = null,
  clock = Date.now,
}: NotificationsServiceDeps = {}) {
  if (!db) throw new Error('createNotificationsServices 需要 db');
  if (!crypto) throw new Error('createNotificationsServices 需要 crypto');
  const repo = createNotificationRepository(db, clock);
  const ctx: ServiceContext = { db, crypto, delivery, clock, repo };
  const channels = createChannelFunctions(ctx);
  const tests = createTestFunctions(ctx);
  return {
    listChannels() {
      // 只展示受支持类型；旧类型残余行不进入列表、不触发解密。
      return supportedRows(repo).map((row) => publicChannel(crypto, row));
    },
    /** 只读窄投影（Phase 4 批 6）：六键条目，按编号升序；工作台经端口消费。 */
    listChannelSummaries() {
      return narrowChannelSummaries(crypto, supportedRows(repo));
    },
    createChannel: channels.create,
    updateChannel: channels.update,
    deleteChannel: channels.remove,
    setChannelEnabled: channels.setEnabled,
    testSaved: tests.testSaved,
    testDraft: tests.testDraft,
    listDeliveries: (query: Record<string, unknown>) => listDeliveries(ctx, query),
    /** 审计用安全状态（布尔/掩码/数量），不含 secret。 */
    auditState: (id: unknown) => auditState(repo, crypto, id),
    dispose() {},
  };
}
