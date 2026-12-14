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

/** 响应写出视窗：Node http ServerResponse 的写出子集（透传路径也会写二进制）。 */
interface ResponseWriter {
  writableEnded: boolean;
  destroyed: boolean;
  write(chunk: string | Uint8Array): boolean;
  on(event: string, fn: () => void): unknown;
  off(event: string, fn: () => void): unknown;
}

/**
 * 写入一段文本；响应已结束/已销毁时返回 false，write 返回 false 时
 * 等待 drain（继续）或 close（中断）。返回 false 表示调用方应停止转发。
 */
async function writeWithBackpressure(res: unknown, text: string | Uint8Array) {
  // 边界：Node 响应适配；调用方 seam 只保证运行期具备 write/on/off。
  const view = res as ResponseWriter;
  if (!text || view.writableEnded || view.destroyed) return false;
  if (view.write(text)) return true;
  return new Promise<boolean>((resolve) => {
    const cleanup = () => {
      view.off('drain', onDrain);
      view.off('close', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    view.on('drain', onDrain);
    view.on('close', onClose);
  });
}

export { SSE_HEADERS, STREAM_ERROR_MESSAGE, writeWithBackpressure };
