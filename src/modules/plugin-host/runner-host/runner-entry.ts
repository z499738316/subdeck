/* 插件子进程 host.v1 对象构造（由主 runner 注入 callHost 与 host.http.stream）。 */
type Dict = Record<string, unknown>;
type HostCall = (
  method: string,
  params: unknown,
  extra?: Dict,
  timeoutMs?: number,
) => Promise<unknown>;
type StreamFn = (req: unknown) => Promise<unknown>;

export function buildHost(callHost: HostCall, stream: StreamFn): unknown {
  const kv = Object.freeze({
    get: (key: unknown) => callHost('storage.kv.get', { key }),
    set: (key: unknown, value: unknown) => callHost('storage.kv.set', { key, value }),
    delete: (key: unknown) => callHost('storage.kv.delete', { key }),
    list: (prefix?: unknown) => callHost('storage.kv.list', prefix === undefined ? {} : { prefix }),
  });
  const subscriptions = Object.freeze({
    list: () => callHost('subscriptions.list', {}),
    get: (id: unknown) => callHost('subscriptions.get', { id }),
    create: (input: unknown) => callHost('subscriptions.create', { input }),
    update: (id: unknown, input: unknown, expectedRevision: unknown) =>
      callHost('subscriptions.update', { id, input, expectedRevision }),
    delete: (id: unknown, expectedRevision: unknown) =>
      callHost('subscriptions.delete', { id, expectedRevision }),
    triggerSync: (id: unknown) => callHost('subscriptions.triggerSync', { id }),
  });
  const aggregates = Object.freeze({
    list: () => callHost('aggregates.list', {}),
    get: (id: unknown) => callHost('aggregates.get', { id }),
    update: (id: unknown, input: unknown, expectedRevision: unknown) =>
      callHost('aggregates.update', { id, input, expectedRevision }),
  });
  const resources = Object.freeze({
    list: (filter?: unknown) => callHost('resources.list', filter === undefined ? {} : { filter }),
    get: (id: unknown) => callHost('resources.get', { id }),
  });
  return Object.freeze({
    config: Object.freeze({ get: () => callHost('config.get', {}) }),
    storage: Object.freeze({ kv }),
    http: Object.freeze({ request: (req: unknown) => callHost('http.request', req), stream }),
    subscriptions,
    aggregates,
    resources,
    notifications: Object.freeze({
      emit: (input: unknown) => callHost('notifications.emit', input),
    }),
    log: Object.freeze({ write: (input: unknown) => callHost('log.write', input) }),
  });
}
