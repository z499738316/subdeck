import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { TRUSTED_PROXY_SOCKET } from './client-ip.js';
import { internalErrorLogFields, moduleLogger } from './logger.js';

const LOG_MODULE = 'proxy-socket';

/** 错误对象脱敏投影：只保留 name/message/code，路径/凭证已由 logger 统一脱敏。 */
function sanitizedError(err: unknown): Error {
  const fields = internalErrorLogFields(err);
  const error = new Error(fields.message);
  error.name = fields.name;
  if (fields.code) (error as Error & { code?: string }).code = fields.code;
  return error;
}

/** 代理 socket 连接 seam：既有运行期只在连接对象上打一个可信标记。 */
type TrustedSocket = { [TRUSTED_PROXY_SOCKET]?: boolean };

/*
 * 独立的 Unix socket 入口，只给反向代理使用。连接上带可信标记后，
 * resolveClientIp() 才会解析 X-Forwarded-For；TCP 端口上的请求一律记录
 * socket 对端地址。启动失败必须抛错给入口统一清理，避免半可用状态；
 * 本模块不在内部 process.exit（B7-L1），避免绕过子进程/socket/DB 清理。
 */
function prepareProxySocketPath(proxySocket: string, socketIsPipe: boolean): void {
  if (socketIsPipe) return;
  fs.mkdirSync(path.dirname(proxySocket), { recursive: true });
  // 异常退出可能留下 socket 文件，listen 前先清掉，避免 EADDRINUSE。
  try {
    fs.unlinkSync(proxySocket);
  } catch (err) {
    if ((err as { code?: unknown }).code !== 'ENOENT') throw err;
  }
}

function listenProxyServer(
  server: http.Server,
  proxySocket: string,
  log: ReturnType<typeof moduleLogger>,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      log.error('代理 socket 监听失败', { ...internalErrorLogFields(err) });
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(proxySocket);
    } catch (err) {
      // 边界：server.listen 同步抛出的 Error（断言不改变运行期取值）。
      onError(err as Error);
    }
  });
}

function setProxySocketPermissions(
  proxySocket: string,
  socketIsPipe: boolean,
  log: ReturnType<typeof moduleLogger>,
): void {
  if (socketIsPipe) return;
  try {
    // nginx worker 与 Sub-Deck 可能不是同一用户，用 0666 让双方都能连接。
    fs.chmodSync(proxySocket, 0o666);
  } catch (err) {
    log.warn('无法设置代理 socket 权限', { ...internalErrorLogFields(err) });
  }
}

export async function startProxySocket(
  proxySocket: string,
  handleRequest: (request: unknown, response: unknown) => void,
  logger?: unknown,
): Promise<http.Server | null> {
  if (!proxySocket) return null;
  const log = moduleLogger(LOG_MODULE, logger);
  // Windows 上的本地域套接字是命名管道（\\.\pipe\...），没有文件系统路径。
  const socketIsPipe = process.platform === 'win32';
  let server: http.Server;
  try {
    prepareProxySocketPath(proxySocket, socketIsPipe);
    server = http.createServer(handleRequest);
    server.on('connection', (socket: TrustedSocket) => {
      socket[TRUSTED_PROXY_SOCKET] = true;
    });
    await listenProxyServer(server, proxySocket, log);
  } catch (err) {
    log.error('代理 socket 初始化失败', { ...internalErrorLogFields(err) });
    throw sanitizedError(err);
  }
  // 启动后的事件错误只记录，不再在 infra 内部 process.exit，交给入口统一清理。
  server.on('error', (err) =>
    log.error('代理 socket 运行错误', { ...internalErrorLogFields(err) }),
  );
  setProxySocketPermissions(proxySocket, socketIsPipe, log);
  log.info('代理 socket 已就绪', { transport: socketIsPipe ? 'pipe' : 'unix' });
  return server;
}
