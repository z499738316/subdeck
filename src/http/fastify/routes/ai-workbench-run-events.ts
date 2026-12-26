/*
 * AI 工作台运行事件流路由（批次 2 SSE，从 ai-workbench-routes.ts 拆出满足文件行数上限）：
 * - GET /runs/:id/events：hijack 后写 SSE（帧序列化 / 断点续传 / 心跳 unref）；
 * - 心跳首行复核绑定建流会话哈希（批次 4 T19-01）：无效即第六路注销并关流；
 * - 建流错误在 hijack 之前抛出（404 / 429 限流）；客户端断开 → 注销连接归还额度。
 * 请求/回复 seam 类型从主路由文件以 import type 复用（编译期擦除，不产生运行时依赖/环）。
 */
import { createApiError } from '../errors.js';
import type { AiWorkbenchPort, EventStreamOpen } from '../../../modules/ai-workbench/service.js';
import type { EventFrame } from '../../../modules/ai-workbench/runtime/event-bus.js';
import { SSE_HEARTBEAT_MS } from '../../../modules/ai-workbench/runtime/constants.js';
import type {
  RawResponseLike,
  RouteContext,
  RouteRequest,
  RouteReply,
} from './ai-workbench-routes.js';

function serviceOf(context: RouteContext): AiWorkbenchPort {
  const service = context.services?.aiWorkbench;
  if (!service) throw createApiError(503, 'unavailable', 'AI 工作台服务暂不可用');
  return service;
}

function idOf(request: RouteRequest): number {
  return Number(request.params?.id);
}

/** SSE 帧格式：id/event/data 三行 + 空行；帧对象整体 JSON.stringify 一次（不重拼，T6-06）。 */
function serializeEventFrame(frame: EventFrame): string {
  return `id: ${frame.seq}\nevent: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`;
}

/** 断点游标：query after 优先，其次 Last-Event-ID 头（同样校验），否则 0。 */
function resolveAfterSeq(request: RouteRequest): number {
  const after = request.query?.after;
  if (typeof after === 'number') return after;
  const header = request.headers?.['last-event-id'];
  const text = String((Array.isArray(header) ? header[0] : header) ?? '').trim();
  if (text === '') return 0;
  if (/^\d{1,15}$/.test(text)) return Number(text);
  throw createApiError(422, 'validation_failed', 'Last-Event-ID 必须是非负整数', {
    fieldErrors: [{ path: 'query.after', message: '必须是非负整数' }],
  });
}

/** SSE 连接状态：缓冲未写出的帧、实时开关、首帧标记与心跳句柄（关流时清除）。 */
interface EventStreamState {
  frames: EventFrame[];
  live: boolean;
  started: boolean;
  heartbeat: ReturnType<typeof setInterval> | null;
}

/** 服务端关流/客户端断开/写异常共用：清心跳并尝试结束响应（幂等）。 */
function closeRaw(state: EventStreamState, raw: RawResponseLike): void {
  if (state.heartbeat) {
    clearInterval(state.heartbeat);
    state.heartbeat = null;
  }
  if (state.started && !raw.writableEnded) {
    try {
      raw.end();
    } catch {
      /* 连接已断开 */
    }
  }
}

/** 回放缓冲帧并转入实时；写异常时注销连接；已结束运行写完即关流。 */
function startEventStream(reply: RouteReply, opened: EventStreamOpen, state: EventStreamState) {
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  reply.raw.write('retry: 60000\n\n');
  state.started = true;
  try {
    for (const frame of state.frames) reply.raw.write(serializeEventFrame(frame));
  } catch {
    opened.close();
    return;
  }
  state.frames = [];
  state.live = true;
  if (opened.finished) {
    closeRaw(state, reply.raw);
    return;
  }
  state.heartbeat = setInterval(() => {
    // 心跳首行复核绑定会话（批次 4 T19-01）：无效即第六路注销（复用同一幂等关闭），
    // 不写 ping、不重建定时器；close→onClose→closeRaw 已同路清心跳并结束响应。
    if (!opened.recheckSession()) {
      if (state.heartbeat !== null) {
        clearInterval(state.heartbeat);
        state.heartbeat = null;
      }
      opened.close();
      return;
    }
    try {
      reply.raw.write(': ping\n\n');
    } catch {
      opened.close();
    }
  }, SSE_HEARTBEAT_MS);
  if (typeof state.heartbeat.unref === 'function') state.heartbeat.unref();
}

export function handleRunEvents(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const after = resolveAfterSeq(request);
  const state: EventStreamState = { frames: [], live: false, started: false, heartbeat: null };
  // 建流绑定会话身份（T19-01）：只持哈希（不持原始令牌），参与每次心跳复核。
  const cookieName = context.sessionCookieName;
  const rawToken = cookieName === undefined ? undefined : request.cookies?.[cookieName];
  const sessionTokenHash =
    typeof rawToken === 'string' &&
    rawToken !== '' &&
    typeof context.sessionHashToken === 'function'
      ? context.sessionHashToken(rawToken)
      : undefined;
  if (sessionTokenHash === undefined) {
    // 批次 4 返工 B-1 fail-closed：正常装配必绑定（组合根解析有效 Cookie 名并注入哈希函数）；
    // 未绑定即装配缺陷——建流即失败，不给「吊销后仍存活」的流任何入口（总线侧对未绑定
    // 订阅者也失败关闭，双保险）。
    // 503 固定文案：建流即失败，不给「吊销后仍存活」的流任何入口。
    throw createApiError(503, 'session_binding_missing', '事件流暂不可用，请刷新后重试');
  }
  const opened = serviceOf(context).openEventStream(
    idOf(request),
    after,
    (frame) => {
      if (!state.live) {
        state.frames.push(frame);
        return;
      }
      reply.raw.write(serializeEventFrame(frame));
    },
    () => closeRaw(state, reply.raw),
    sessionTokenHash,
  );
  if ('error' in opened) {
    // 建流错误在 hijack 之前抛出：404 / 429（run_stream_limit、instance_stream_limit）。
    if (opened.error === 'run_missing') throw createApiError(404, 'not_found', '运行不存在');
    throw createApiError(429, opened.error, '事件流连接数已达上限，请稍后重试');
  }
  if (after > opened.run.maxSeq) {
    opened.close();
    throw createApiError(409, 'event_cursor_expired', '事件游标已失效，请刷新后重开事件流');
  }
  reply.hijack();
  // 客户端断开 → 注销连接（端口侧归还额度并触发 onClose 清心跳/关流）。
  request.raw.on('close', () => opened.close());
  startEventStream(reply, opened, state);
}
