/*
 * B5b MCP 网关 SSE 流注册表（每实例）：按 Token 分组、全局集合与心跳清理。
 * 函数在模块顶层接收 registry（两个 Map/Set），createStreamRegistry 只组装绑定。
 */

/** 心跳句柄（setInterval 返回值，unref 后不入事件循环）。 */
export type StreamHeartbeat = ReturnType<typeof setInterval>;

/** SSE 响应 seam（Fastify 原始 res；只声明流注册表用到的成员）。 */
export interface StreamResponse {
  on(event: string, listener: () => void): unknown;
  write(chunk: unknown): unknown;
  end(): unknown;
}

/** 单条事件流条目（endpointKey 为 `<type>:<id>`，heartbeat 由 handler 挂载）。 */
export interface StreamEntry {
  res: StreamResponse;
  tokenId: number;
  tokenHash: string;
  endpointKey: string;
  heartbeat: StreamHeartbeat | null;
}

/** 按 Token 分组的事件流。 */
export type StreamsByToken = Map<number, Set<StreamEntry>>;

/** 全部事件流集合。 */
export type StreamSet = Set<StreamEntry>;

/** 注册时的端点引用。 */
export interface StreamEndpointRef {
  endpointType: string;
  endpointId: number;
  tokenHash?: string;
}

interface StreamRegistry {
  streamsByToken: StreamsByToken;
  allStreams: StreamSet;
}

function endpointKey(type: unknown, id: unknown) {
  return `${type}:${id}`;
}

function removeEntry(registry: StreamRegistry, entry: StreamEntry) {
  registry.allStreams.delete(entry);
  const set = registry.streamsByToken.get(entry.tokenId);
  if (set) {
    set.delete(entry);
    if (!set.size) registry.streamsByToken.delete(entry.tokenId);
  }
}

function registerStream(
  registry: StreamRegistry,
  tokenId: number,
  res: StreamResponse,
  { endpointType, endpointId, tokenHash = '' }: StreamEndpointRef,
) {
  const entry: StreamEntry = {
    res,
    tokenId,
    tokenHash,
    endpointKey: endpointKey(endpointType, endpointId),
    heartbeat: null,
  };
  let tokenStreams = registry.streamsByToken.get(tokenId);
  if (!tokenStreams) {
    tokenStreams = new Set();
    registry.streamsByToken.set(tokenId, tokenStreams);
  }
  tokenStreams.add(entry);
  registry.allStreams.add(entry);
  res.on('close', () => {
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    removeEntry(registry, entry);
  });
  return entry;
}

function writeEvent(registry: StreamRegistry, entry: StreamEntry, event: string, data: unknown) {
  try {
    entry.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    removeEntry(registry, entry);
    return false;
  }
}

function notify(
  registry: StreamRegistry,
  predicate: (entry: StreamEntry) => boolean,
  payload: unknown,
) {
  let sent = 0;
  for (const entry of [...registry.allStreams]) {
    if (predicate(entry) && writeEvent(registry, entry, 'message', payload)) sent += 1;
  }
  return sent;
}

function broadcastToolsChanged(registry: StreamRegistry, endpointType: string, endpointId: number) {
  const key = endpointKey(endpointType, endpointId);
  return notify(registry, (entry) => entry.endpointKey === key, {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
  });
}

function broadcastAllToolsChanged(registry: StreamRegistry) {
  return notify(registry, () => true, {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
  });
}

function closeForToken(registry: StreamRegistry, tokenId: number, reason = 'token_revoked') {
  const set = registry.streamsByToken.get(tokenId);
  if (!set) return 0;
  const entries = [...set];
  for (const entry of entries) {
    writeEvent(registry, entry, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    removeEntry(registry, entry);
  }
  return entries.length;
}

function closeForEndpoint(
  registry: StreamRegistry,
  endpointType: string,
  endpointId: number,
  reason = 'endpoint_disabled',
) {
  const key = endpointKey(endpointType, endpointId);
  let closed = 0;
  for (const entry of [...registry.allStreams]) {
    if (entry.endpointKey !== key) continue;
    writeEvent(registry, entry, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    removeEntry(registry, entry);
    closed += 1;
  }
  return closed;
}

function countForToken(registry: StreamRegistry, tokenId: number) {
  return registry.streamsByToken.get(tokenId)?.size || 0;
}

function countForEndpoint(registry: StreamRegistry, endpointType: string, endpointId: number) {
  const key = endpointKey(endpointType, endpointId);
  let count = 0;
  for (const entry of registry.allStreams) {
    if (entry.endpointKey === key) count += 1;
  }
  return count;
}

function closeAll(registry: StreamRegistry, reason = 'server_disabled') {
  for (const entry of [...registry.allStreams]) {
    writeEvent(registry, entry, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    if (entry.heartbeat) clearInterval(entry.heartbeat);
  }
  registry.allStreams.clear();
  registry.streamsByToken.clear();
}

export function createStreamRegistry(streamsByToken: StreamsByToken, allStreams: StreamSet) {
  const registry: StreamRegistry = { streamsByToken, allStreams };
  return {
    register: (tokenId: number, res: StreamResponse, endpoint: StreamEndpointRef) =>
      registerStream(registry, tokenId, res, endpoint),
    unregister: (entry: StreamEntry) => removeEntry(registry, entry),
    writeEvent: (entry: StreamEntry, event: string, data: unknown) =>
      writeEvent(registry, entry, event, data),
    notify: (predicate: (entry: StreamEntry) => boolean, payload: unknown) =>
      notify(registry, predicate, payload),
    broadcastToolsChanged: (endpointType: string, endpointId: number) =>
      broadcastToolsChanged(registry, endpointType, endpointId),
    broadcastAllToolsChanged: () => broadcastAllToolsChanged(registry),
    closeForToken: (tokenId: number, reason?: string) => closeForToken(registry, tokenId, reason),
    closeForEndpoint: (endpointType: string, endpointId: number, reason?: string) =>
      closeForEndpoint(registry, endpointType, endpointId, reason),
    closeAll: (reason?: string) => closeAll(registry, reason),
    streamCount: () => registry.allStreams.size,
    countForToken: (tokenId: number) => countForToken(registry, tokenId),
    countForEndpoint: (endpointType: string, endpointId: number) =>
      countForEndpoint(registry, endpointType, endpointId),
  };
}
