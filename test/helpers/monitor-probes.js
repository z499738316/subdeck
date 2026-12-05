// B7：服务监控探测测试 helper（只依赖保留的 probe-* 纯实现；不 import 旧 db/store）。
import os from 'node:os';

/** 非回环私网 IPv4（探测成功用例必须用它，避免把 127/8 当允许目标）。 */
export function getPrivateIpv4() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '';
}

export async function startHttpServer(handler, host) {
  const http = await import('node:http');
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host || '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    url: `http://${host || '127.0.0.1'}:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function waitFor(check, { timeoutMs = 5000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return null;
}
