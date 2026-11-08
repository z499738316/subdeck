import http from 'node:http';

/*
 * 1.30.0 · 测试假服务器工具（W0 底座）
 *
 * 只监听 127.0.0.1 随机端口，供节假日抓取、通知渠道等测试使用；
 * 单元测试不得依赖真实外网。请求体会完整缓存在 requests 数组里，方便断言
 * 方法、路径、头和 JSON 内容，测试结束时由调用方 close()。
 */
export async function startFakeServer(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const rawBody = Buffer.concat(chunks);
    const body = rawBody.toString('utf8');
    const entry = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      rawHeaders: req.rawHeaders,
      body,
      // 二进制 / multipart 断言必须用原始字节，UTF-8 字符串会破坏音频与文件内容。
      rawBody,
    };
    requests.push(entry);
    try {
      await handler(req, res, body, entry);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      }
      if (!res.writableEnded) res.end(`fake server error: ${err.message}`);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

export function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}
