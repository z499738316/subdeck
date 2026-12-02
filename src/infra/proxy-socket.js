import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { TRUSTED_PROXY_SOCKET } from './client-ip.js';
import { moduleLogger, errText } from './logger.js';
import { logProxySocket } from './banners.js';

const LOG_MODULE = 'proxy-socket';

/*
 * 独立的 Unix socket 入口，只给反向代理使用。连接上带可信标记后，
 * resolveClientIp() 才会解析 X-Forwarded-For；TCP 端口上的请求一律记录
 * socket 对端地址。启动失败必须让进程退出，避免半可用状态。
 */
export function startProxySocket(proxySocket, handleRequest, logger) {
  if (!proxySocket) return null;
  const log = moduleLogger(LOG_MODULE, logger);
  // Windows 上的本地域套接字是命名管道（\\.\pipe\...），没有文件系统路径。
  const socketIsPipe = process.platform === 'win32';
  try {
    if (!socketIsPipe) {
      fs.mkdirSync(path.dirname(proxySocket), { recursive: true });
      // 异常退出可能留下 socket 文件，listen 前先清掉，避免 EADDRINUSE。
      try {
        fs.unlinkSync(proxySocket);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    const server = http.createServer(handleRequest);
    server.on('connection', (socket) => {
      socket[TRUSTED_PROXY_SOCKET] = true;
    });
    server.on('error', (err) => {
      log.error('代理 socket 监听失败', { error: errText(err) });
      process.exit(1);
    });
    server.listen(proxySocket, () => {
      if (!socketIsPipe) {
        try {
          // nginx worker 与 Sub-Deck 可能不是同一用户，用 0666 让双方都能连接。
          fs.chmodSync(proxySocket, 0o666);
        } catch (err) {
          log.warn('无法设置代理 socket 权限', { error: errText(err) });
        }
      }
      logProxySocket(proxySocket);
    });
    return server;
  } catch (err) {
    log.error('代理 socket 初始化失败', { error: errText(err) });
    process.exit(1);
    return null;
  }
}
