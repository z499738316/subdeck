/*
 * MCP server 输入校验域（S4-18 自 src/mcp.js 原样移出）。
 *
 * isControlFree 只拒绝 U+0000–U+001F 与 U+007F（逐码点判断，判定集合与
 * test/mcp-control-chars.test.js 冻结的边界一致）；ENV_KEY_RE/HEADER_KEY_RE/
 * SHELL_COMMANDS 为归一化域私有常量，随域迁出，根门面不再持有副本。
 *
 * 接线（prep 方案 A）：DATA_DIR、isPrivateIp 与 MCP_URL_MAX 等共享常量由根门面
 * 以冻结 deps 注入；本文件不反向 import src/mcp.js，也不引用 export/ 域。
 * 校验顺序、错误文案与 errorDetails 内容/顺序零改动。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export const SHELL_COMMANDS = new Set([
  'sh',
  'bash',
  'dash',
  'zsh',
  'ksh',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'pwsh',
]);

export function isControlFree(value) {
  return ![...String(value ?? '')].some((ch) => ch < ' ' || ch === '\u007f');
}

export function checkStdioCommand(command, args) {
  const base = path.basename(String(command || '').trim()).toLowerCase();
  if (SHELL_COMMANDS.has(base)) {
    return { code: 'unsafe_command', message: '不允许使用 shell 作为 stdio 命令' };
  }
  if (args.some((arg) => /(^|\/)(sh|bash|dash|zsh|ksh|fish|cmd|powershell|pwsh)$/i.test(arg))) {
    return { code: 'unsafe_command', message: '参数中不允许间接启动 shell' };
  }
  if (args.includes('-c') || args.includes('/c')) {
    return { code: 'unsafe_command', message: '不允许通过 -c 参数执行命令' };
  }
  return null;
}

export function validateStdioCwd(deps, raw) {
  const { DATA_DIR } = deps;
  const value = String(raw ?? '').trim();
  if (!value) return { ok: true, value: '' };
  if (!path.isAbsolute(value)) return { ok: false, message: 'cwd 必须是绝对路径' };
  if (value.includes('\0') || value.split(path.sep).includes('..')) {
    return { ok: false, message: 'cwd 不允许包含 .. 或控制字符' };
  }
  let real;
  try {
    real = fs.realpathSync(value);
  } catch {
    return { ok: false, message: 'cwd 不存在' };
  }
  let dataReal;
  try {
    dataReal = fs.realpathSync(DATA_DIR);
  } catch {
    dataReal = path.resolve(DATA_DIR);
  }
  if (real !== dataReal && !real.startsWith(`${dataReal}${path.sep}`)) {
    return { ok: false, message: 'cwd 必须位于数据目录内' };
  }
  try {
    if (!fs.statSync(real).isDirectory()) return { ok: false, message: 'cwd 不是目录' };
  } catch {
    return { ok: false, message: 'cwd 不存在' };
  }
  return { ok: true, value: real };
}

export function validateUpstreamUrl(deps, transport, rawUrl, allowPrivate) {
  const { MCP_URL_MAX, isPrivateIp } = deps;
  const errors = [];
  const errorDetails = [];
  const url = String(rawUrl ?? '').trim();
  if (!url) {
    errors.push('http / sse / ws 服务器必须填写 URL');
    errorDetails.push({ field: 'url', message: 'URL 不能为空' });
    return { errors, errorDetails, url: '', host: '' };
  }
  if (url.length > MCP_URL_MAX) {
    errors.push(`URL 不能超过 ${MCP_URL_MAX} 个字符`);
    errorDetails.push({ field: 'url', message: 'URL 过长' });
    return { errors, errorDetails, url: '', host: '' };
  }
  if (!isControlFree(url) || /[\s]/.test(url)) {
    errors.push('URL 不能包含空白或控制字符');
    errorDetails.push({ field: 'url', message: 'URL 包含非法字符' });
    return { errors, errorDetails, url: '', host: '' };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    errors.push('URL 不是合法的地址');
    errorDetails.push({ field: 'url', message: 'URL 不是合法的地址' });
    return { errors, errorDetails, url: '', host: '' };
  }
  const allowed = transport === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'];
  if (!allowed.includes(parsed.protocol)) {
    errors.push(transport === 'ws' ? 'ws 传输只支持 ws/wss' : 'http/sse 传输只支持 http/https');
    errorDetails.push({ field: 'url', message: '不支持的 URL 协议' });
  }
  if (parsed.username || parsed.password) {
    errors.push('URL 不能包含账号密码');
    errorDetails.push({ field: 'url', message: 'URL 不能包含账号密码' });
  }
  const isIpLiteral = parsed.hostname.startsWith('[')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  // 只有字面量 IP/localhost 在这里判断；域名留给 assertSafeUrl 在连接时
  // 解析并复核，避免因 DNS 尚未解析就把正常域名误判为私网。
  if (
    !allowPrivate &&
    (isIpLiteral.toLowerCase() === 'localhost' ||
      (net.isIP(isIpLiteral) > 0 && isPrivateIp(isIpLiteral)))
  ) {
    errors.push('该地址属于私网/回环地址；如确需使用请显式允许私网');
    errorDetails.push({ field: 'url', message: '私网地址被拒绝' });
  }
  return { errors, errorDetails, url, host: parsed.host || '' };
}
