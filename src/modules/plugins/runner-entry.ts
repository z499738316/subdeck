/*
 * 插件隔离执行 runner（Node 26 权限模型子进程入口）。
 * 自包含：只 import node:fs / node:url，不 import 宿主模块、不读环境/配置/DB。
 * 协议：
 *   stdin : JSON 头行 {"nonce","pluginPath","contentType","ruleType","format","contentBytes"}\n
 *           + contentBytes 原始 UTF-8 字节（input.content）
 *   fd 3  : "SDP1 <nonce> ok <bytes>\n" + 原始 UTF-8 输出字节
 *           或 "SDP1 <nonce> fail <category>\n"（category 固定安全枚举）
 * stdout/stderr 不承载协议；插件写入被父进程有界丢弃。
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_HEADER_BYTES = 8192;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const PROTOCOL_FD = 3;

const writeSync = fs.writeSync.bind(fs);
const bufferFrom = Buffer.from.bind(Buffer);
const bufferConcat = Buffer.concat.bind(Buffer);
const jsonParse = JSON.parse;
const pathToFileURLRef = pathToFileURL;
const charCodeAt = String.prototype.charCodeAt;

/*
 * 在加载任何插件源码前禁用进程信号与调试控制入口（process.kill / process._kill /
 * process._debugProcess / process._debugEnd）：
 * `--permission` 不限制同 OS 用户进程间信号投递；process._debugProcess 可向任意同用户
 * 进程（含父进程）发送 SIGUSR1，使 Node 进程开启 inspector（默认 127.0.0.1:9229），
 * process._debugEnd 为对应的调试器控制入口。
 * 覆盖为不可写/不可配置，插件无法恢复或绕过；错误信息固定且不含内部细节。
 * 仅处理跨进程信号与调试控制：process.abort / process.reallyExit 只作用于本子进程自身
 *（崩溃/退出分别映射为 crash 与正常收尾），且 process.exit 内部依赖 reallyExit，故保留。
 */
function disableProcessSignalApis(): void {
  const hardened: ReadonlyArray<readonly [string, string]> = [
    ['kill', 'process.kill is disabled'],
    ['_kill', 'process.kill is disabled'],
    ['_debugProcess', 'process._debugProcess is disabled'],
    ['_debugEnd', 'process._debugEnd is disabled'],
  ];
  for (const [name, message] of hardened) {
    Object.defineProperty(process, name, {
      value: (): never => {
        throw new Error(message);
      },
      writable: false,
      configurable: false,
    });
  }
}
disableProcessSignalApis();

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = charCodeAt.call(value, index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = charCodeAt.call(value, index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function parseHeader(line: string): Record<string, unknown> {
  const value = jsonParse(line) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('bad header');
  const header = value as Record<string, unknown>;
  const keys = Object.keys(header).sort().join(',');
  if (keys !== 'contentBytes,contentType,format,nonce,pluginPath,ruleType') {
    throw new Error('bad header keys');
  }
  if (typeof header.nonce !== 'string' || header.nonce.length < 16) throw new Error('bad nonce');
  if (typeof header.pluginPath !== 'string' || !header.pluginPath.startsWith('/')) {
    throw new Error('bad plugin path');
  }
  if (
    typeof header.contentBytes !== 'number' ||
    !Number.isInteger(header.contentBytes) ||
    header.contentBytes < 0 ||
    header.contentBytes > MAX_INPUT_BYTES
  ) {
    throw new Error('bad content size');
  }
  return header;
}

function send(nonce: string, status: string, detail: string | number, payload?: Buffer): void {
  const line = `SDP1 ${nonce || '-'} ${status} ${String(detail)}\n`;
  writeSync(PROTOCOL_FD, line);
  if (payload && payload.length > 0) writeSync(PROTOCOL_FD, payload);
}

function fail(nonce: string, category: string): never {
  try {
    const line = `SDP1 ${nonce || '-'} fail ${category}\n`;
    writeSync(PROTOCOL_FD, line);
  } catch {
    /* 协议通道已关闭时直接退出 */
  }
  process.exit(0);
}

interface Header {
  nonce: string;
  pluginPath: string;
  contentType: string;
  ruleType: string;
  format: string;
  contentBytes: number;
}

function decodeInput(header: Header, body: Buffer) {
  if (body.length !== header.contentBytes) fail(header.nonce, 'runner_error');
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return fail(header.nonce, 'invalid_output');
  }
  return Object.freeze({
    content,
    contentType: header.contentType,
    ruleType: header.ruleType,
    format: header.format,
  });
}

async function runPlugin(header: Header, input: Record<string, unknown>): Promise<never> {
  // 保持子进程存活到插件 Promise 完成或父进程超时强杀（否则永不 resolve 会提前自然退出）。
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const mod = (await import(pathToFileURLRef(header.pluginPath).href)) as { default?: unknown };
    if (typeof mod.default !== 'function') fail(header.nonce, 'crash');
    const result = await (mod.default as (value: unknown) => unknown)(input);
    if (typeof result !== 'string' || hasLoneSurrogate(result)) {
      fail(header.nonce, 'invalid_output');
    }
    const bytes = bufferFrom(result as string, 'utf8');
    if (bytes.length > MAX_OUTPUT_BYTES) fail(header.nonce, 'output_too_large');
    send(header.nonce, 'ok', bytes.length, bytes);
    clearInterval(keepAlive);
    return process.exit(0);
  } catch {
    clearInterval(keepAlive);
    return fail(header.nonce, 'crash');
  }
}

function handleRequest(raw: Buffer): void {
  const newline = raw.indexOf(0x0a);
  if (newline < 0 || newline > MAX_HEADER_BYTES) {
    fail('-', 'runner_error');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = parseHeader(raw.subarray(0, newline).toString('utf8'));
  } catch {
    fail('-', 'runner_error');
  }
  const header = parsed as unknown as Header;
  const body = raw.subarray(newline + 1);
  if (
    !['text/plain', 'text/yaml', 'application/json'].includes(header.contentType) ||
    !['proxy', 'replacerule', 'tocrule'].includes(header.ruleType) ||
    ![
      'proxy-list',
      'proxy-sing-box',
      'proxy-adguard',
      'replacerule-legado',
      'tocrule-legado',
    ].includes(header.format)
  ) {
    fail(header.nonce, 'runner_error');
  }
  const input = decodeInput(header, body);
  void runPlugin(header, input as Record<string, unknown>);
}

function main(): void {
  const chunks: Buffer[] = [];
  let total = 0;
  process.stdin.on('data', (chunk: Buffer) => {
    total += chunk.length;
    if (total > MAX_INPUT_BYTES + MAX_HEADER_BYTES + 16) {
      fail('-', 'runner_error');
    }
    chunks.push(chunk);
  });
  process.stdin.on('error', () => fail('-', 'runner_error'));
  process.stdin.on('end', () => {
    const raw = bufferConcat(chunks);
    try {
      handleRequest(raw);
    } catch {
      fail('-', 'runner_error');
    }
  });
}

main();
