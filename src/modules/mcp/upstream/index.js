import { createApi } from './api.js';
import { SseSession as SseSessionImpl } from './session-sse.js';
import { createTools, normalizeUpstreamTools } from './tools.js';

export function createMcpUpstream(deps) {
  const tools = createTools(deps);
  const SseSession = class extends SseSessionImpl {
    constructor(target, config, timeoutMs) {
      super(deps, target, config, timeoutMs);
    }
  };
  return { SseSession, normalizeUpstreamTools, ...createApi(deps, tools) };
}
