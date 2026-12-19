/*
 * 插件宿主代理订阅直接分发夹具：真实 initDb + 真实 SubscriptionsServices.host +
 * 真实 SubstoreClient → 本机 HTTP stub；用于 T1 矩阵/并发/页面互操作断言。
 */
import { createPluginHostAuditLogger } from '../../src/modules/plugin-host/audit.js';
import { dispatchHostApi } from '../../src/modules/plugin-host/host-api.js';
import type {
  HostApiContext,
  HostApiPluginIdentity,
} from '../../src/modules/plugin-host/host-api.js';
import type { HostSubscriptionsPort } from '../../src/modules/plugin-host/host-subscriptions.js';
import { startSubstoreStub } from './substore-stub-engine.ts';
import {
  createPluginHostContext,
  makeClock,
  type PluginHostTestContext,
  type TestClock,
} from './plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
export type JsonRecord = Record<string, any>;

export interface SubscriptionHostHarness {
  ctx: PluginHostTestContext;
  stub: Awaited<ReturnType<typeof startSubstoreStub>>;
  clock: TestClock;
  api: HostApiContext;
  identity: HostApiPluginIdentity;
  audits: JsonRecord[];
  logs: unknown[][];
  setPermissions(hostApi: string[]): void;
  setWriteTimeout(ms: number): void;
  setReadTimeout(ms: number): void;
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  publicGet(
    path: string,
    headers?: Record<string, string>,
  ): Promise<{
    statusCode: number;
    payload: string;
    headers: Record<string, string>;
  }>;
}

export const ALL_SUBSCRIPTION_PERMS = [
  'subscriptions.read',
  'subscriptions.write',
  'subscriptions.content.write',
];

interface HarnessOptions {
  subscriptions?: Array<Record<string, unknown>>;
  collections?: Array<Record<string, unknown>>;
  timeoutMs?: number;
  readTimeoutMs?: number;
  clock?: TestClock;
  substoreBaseUrl?: string | null;
  noSubstore?: boolean;
  dataDir?: string;
  skipAuthSetup?: boolean;
}

async function ensureHarnessStub(
  t: { after(fn: () => unknown): unknown },
  options: HarnessOptions,
): Promise<{ stub: Awaited<ReturnType<typeof startSubstoreStub>> | null; baseUrl: string }> {
  if (options.noSubstore) return { stub: null, baseUrl: '' };
  if (options.substoreBaseUrl) return { stub: null, baseUrl: options.substoreBaseUrl };
  const stub = await startSubstoreStub({
    subscriptions: options.subscriptions ?? [],
    collections: options.collections ?? [],
  });
  t.after(() => stub.close());
  return { stub, baseUrl: stub.origin };
}

function buildHarnessApi(
  ctx: PluginHostTestContext,
  clock: TestClock,
  options: HarnessOptions,
  audits: JsonRecord[],
  logs: unknown[][],
): { api: HostApiContext; identity: HostApiPluginIdentity } {
  const services = ctx.app.services as
    { b3b?: { subscriptions?: { host?: HostSubscriptionsPort } } } | null | undefined;
  const audit = createPluginHostAuditLogger({
    auditWriter: { write: (entry) => audits.push(entry as JsonRecord) },
    clock: clock.now,
  });
  const identity: HostApiPluginIdentity = {
    id: 'zz-sub-plugin',
    version: '1.0.0',
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      publicHttp: false,
      hostApi: [...ALL_SUBSCRIPTION_PERMS] as HostApiPluginIdentity['permissions']['hostApi'],
    },
  };
  const logManager = {
    write: (...args: unknown[]) => {
      logs.push(args);
      return true;
    },
  } as HostApiContext['logManager'];
  const api: HostApiContext = {
    db: ctx.db,
    dataDir: ctx.dataDir,
    clock: clock.now,
    audit,
    logManager,
    getStoredConfig: () => ({ values: {}, secrets: {} }),
    httpClient: {
      request: async () => ({ status: 200 }),
    } as unknown as HostApiContext['httpClient'],
    notify: null,
    subscriptions: services?.b3b?.subscriptions?.host ?? null,
    subscriptionReadTimeoutMs: options.readTimeoutMs ?? 10_000,
    subscriptionWriteTimeoutMs: options.timeoutMs ?? 30_000,
    rateBuckets: new Map(),
    auditThrottle: new Map(),
    httpInflight: new Map(),
  };
  return { api, identity };
}

function publicGetOf(ctx: PluginHostTestContext): SubscriptionHostHarness['publicGet'] {
  return async (path, headers = {}) => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: path,
      headers,
      remoteAddress: '203.0.113.20',
    });
    return {
      statusCode: res.statusCode,
      payload: res.payload,
      headers: res.headers as Record<string, string>,
    };
  };
}

export async function createSubscriptionHostHarness(
  t: { after(fn: () => unknown): unknown },
  options: HarnessOptions = {},
): Promise<SubscriptionHostHarness> {
  const { stub, baseUrl } = await ensureHarnessStub(t, options);
  const clock = options.clock ?? makeClock();
  const ctx = await createPluginHostContext(t, {
    clock,
    ...(baseUrl ? { substoreBaseUrl: baseUrl } : {}),
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.skipAuthSetup ? { skipAuthSetup: true } : {}),
  });
  const audits: JsonRecord[] = [];
  const logs: unknown[][] = [];
  const { api, identity } = buildHarnessApi(ctx, clock, options, audits, logs);
  return {
    ctx,
    stub: stub as Awaited<ReturnType<typeof startSubstoreStub>>,
    clock,
    api,
    identity,
    audits,
    logs,
    setPermissions: (hostApi) => {
      identity.permissions.hostApi = hostApi as HostApiPluginIdentity['permissions']['hostApi'];
    },
    setWriteTimeout: (ms) => {
      api.subscriptionWriteTimeoutMs = ms;
    },
    setReadTimeout: (ms) => {
      api.subscriptionReadTimeoutMs = ms;
    },
    call: (method, params = {}) => dispatchHostApi(api, identity, method, params),
    publicGet: publicGetOf(ctx),
  };
}

export function createSubscriptionViaHost(
  harness: SubscriptionHostHarness,
  name: string,
  overrides: Record<string, unknown> = {},
): Promise<JsonRecord> {
  return harness.call('subscriptions.create', {
    input: {
      name,
      source: 'local',
      content: 'local node content',
      ...overrides,
    },
  }) as Promise<JsonRecord>;
}

export function auditDetails(harness: SubscriptionHostHarness, action: string): JsonRecord[] {
  return harness.audits
    .filter((row) => row.action === action)
    .map((row) => row.detail as JsonRecord);
}

export function errorCodeOf(err: unknown): string {
  return String(
    (err as { extra?: { code?: unknown }; code?: unknown } | null)?.extra?.code ||
      (err as { code?: unknown } | null)?.code ||
      '',
  );
}

export function errorStatusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

export function fieldErrorsOf(err: unknown): Array<{ path: string; message: string }> {
  const raw = (err as { extra?: { fieldErrors?: unknown } } | null)?.extra?.fieldErrors;
  return Array.isArray(raw)
    ? (raw as Array<{ path: string; message: string }>).map((item) => ({
        path: String(item.path || ''),
        message: String(item.message || ''),
      }))
    : [];
}
