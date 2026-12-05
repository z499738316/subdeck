/*
 * B5b MCP 网关 SSE 流注册表（每实例）：按 Token 分组、全局集合与心跳清理。
 * 函数在模块顶层接收 registry（两个 Map/Set），createStreamRegistry 只组装绑定。
 */

function endpointKey(type, id) {
  return `${type}:${id}`;
}

function removeEntry(registry, entry) {
  registry.allStreams.delete(entry);
  const set = registry.streamsByToken.get(entry.tokenId);
  if (set) {
    set.delete(entry);
    if (!set.size) registry.streamsByToken.delete(entry.tokenId);
  }
}

function registerStream(registry, tokenId, res, { endpointType, endpointId }) {
  const entry = {
    res,
    tokenId,
    endpointKey: endpointKey(endpointType, endpointId),
    heartbeat: null,
  };
  if (!registry.streamsByToken.has(tokenId)) registry.streamsByToken.set(tokenId, new Set());
  registry.streamsByToken.get(tokenId).add(entry);
  registry.allStreams.add(entry);
  res.on('close', () => {
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    removeEntry(registry, entry);
  });
  return entry;
}

function writeEvent(registry, entry, event, data) {
  try {
    entry.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    removeEntry(registry, entry);
    return false;
  }
}

function notify(registry, predicate, payload) {
  let sent = 0;
  for (const entry of [...registry.allStreams]) {
    if (predicate(entry) && writeEvent(registry, entry, 'message', payload)) sent += 1;
  }
  return sent;
}

function broadcastToolsChanged(registry, endpointType, endpointId) {
  const key = endpointKey(endpointType, endpointId);
  return notify(registry, (entry) => entry.endpointKey === key, {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
  });
}

function broadcastAllToolsChanged(registry) {
  return notify(registry, () => true, {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
  });
}

function closeForToken(registry, tokenId, reason = 'token_revoked') {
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

function closeForEndpoint(registry, endpointType, endpointId, reason = 'endpoint_disabled') {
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

function closeAll(registry, reason = 'server_disabled') {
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

export function createStreamRegistry(streamsByToken, allStreams) {
  const registry = { streamsByToken, allStreams };
  return {
    register: (tokenId, res, endpoint) => registerStream(registry, tokenId, res, endpoint),
    unregister: (entry) => removeEntry(registry, entry),
    writeEvent: (entry, event, data) => writeEvent(registry, entry, event, data),
    notify: (predicate, payload) => notify(registry, predicate, payload),
    broadcastToolsChanged: (endpointType, endpointId) =>
      broadcastToolsChanged(registry, endpointType, endpointId),
    broadcastAllToolsChanged: () => broadcastAllToolsChanged(registry),
    closeForToken: (tokenId, reason) => closeForToken(registry, tokenId, reason),
    closeForEndpoint: (endpointType, endpointId, reason) =>
      closeForEndpoint(registry, endpointType, endpointId, reason),
    closeAll: (reason) => closeAll(registry, reason),
    streamCount: () => registry.allStreams.size,
  };
}
