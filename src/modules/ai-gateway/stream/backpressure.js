/*
 * 流式响应写出工具与常量。
 *
 * 从旧 src/ai-gateway.js 的 HTTP 响应段原样迁移：SSE 头、背压写入与
 * 流式错误文案必须与旧实现逐字一致，任何调整都会改变客户端可见行为。
 */

/** 公开网关 SSE 响应统一头（与旧实现逐字一致）。 */
const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
};

const STREAM_ERROR_MESSAGE = '上游流式响应返回错误';

/**
 * 写入一段文本；响应已结束/已销毁时返回 false，write 返回 false 时
 * 等待 drain（继续）或 close（中断）。返回 false 表示调用方应停止转发。
 */
async function writeWithBackpressure(res, text) {
  if (!text || res.writableEnded || res.destroyed) return false;
  if (res.write(text)) return true;
  return new Promise((resolve) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    res.on('drain', onDrain);
    res.on('close', onClose);
  });
}

export { SSE_HEADERS, STREAM_ERROR_MESSAGE, writeWithBackpressure };
