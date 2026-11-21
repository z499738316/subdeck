const streamsByToken = new Map();
const allStreams = new Set();

function endpointKey(type, id) {
  return `${type}:${id}`;
}

export function registerMcpStream(tokenId, res, { endpointType, endpointId }) {
  if (!streamsByToken.has(tokenId)) streamsByToken.set(tokenId, new Set());
  const entry = { res, endpointKey: endpointKey(endpointType, endpointId) };
  streamsByToken.get(tokenId).add(entry);
  allStreams.add(entry);
  res.on('close', () => {
    streamsByToken.get(tokenId)?.delete(entry);
    allStreams.delete(entry);
  });
  return entry;
}

export function unregisterMcpStream(tokenId, res) {
  for (const entry of [...(streamsByToken.get(tokenId) || [])]) {
    if (entry.res === res) {
      streamsByToken.get(tokenId).delete(entry);
      allStreams.delete(entry);
    }
  }
}

function writeSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* 连接已断开 */
  }
}

function notifyStreams(predicate, payload) {
  let sent = 0;
  for (const entry of [...allStreams]) {
    if (!predicate(entry)) continue;
    writeSse(entry.res, 'message', payload);
    sent += 1;
  }
  return sent;
}

export function broadcastToolsChanged(endpointType, endpointId) {
  const key = endpointKey(endpointType, endpointId);
  return notifyStreams((entry) => entry.endpointKey === key, {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
  });
}

export function broadcastAllToolsChanged() {
  return notifyStreams(() => true, { jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
}

export function closeMcpStreamsForToken(tokenId, reason = 'token_revoked') {
  const set = streamsByToken.get(tokenId);
  if (!set) return 0;
  const count = set.size;
  for (const entry of [...set]) {
    writeSse(entry.res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    allStreams.delete(entry);
  }
  set.clear();
  return count;
}

export function closeMcpStreamsForEndpoint(endpointType, endpointId, reason = 'endpoint_disabled') {
  const key = endpointKey(endpointType, endpointId);
  let closed = 0;
  for (const entry of [...allStreams]) {
    if (entry.endpointKey !== key) continue;
    writeSse(entry.res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
    allStreams.delete(entry);
    for (const set of streamsByToken.values()) set.delete(entry);
    closed += 1;
  }
  return closed;
}

export function closeAllMcpStreams() {
  for (const entry of [...allStreams]) {
    writeSse(entry.res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason: 'server_disabled' },
    });
    try {
      entry.res.end();
    } catch {
      /* ignore */
    }
  }
  allStreams.clear();
  streamsByToken.clear();
}
