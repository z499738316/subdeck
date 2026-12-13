import { HttpError } from '../../infra/errors.js';
import { AGENT_VERSION } from '../../shared/agent-version.js';
import {
  assertSafeBase,
  assertSafePingTarget,
  assertSafeToken,
  assertSafeVersion,
  buildInstallCommands,
  normalizeInstallBase,
} from './install-command.js';

/*
 * 接入信息三种新方式的脚本文本生成（2.8.1）。
 *
 * - 短链接兑换：返回现有在线安装命令的 root 形态（先 HTTPS 下载 install.sh 与
 *   SHA256SUMS，校验后执行；token 走 stdin），额外带上探测目标；
 * - 下载的 .sh / 离线包 install.sh：版本化 install.sh 前加一段内联变量头，token、
 *   基地址、版本与探测目标成为同进程 shell 变量（不进入 argv）；单文件 .sh 支持
 *   `--uninstall` 本地卸载（离线包内的 install.sh 同源）；
 * - 只接受 https 站点根基地址（4.1 起不再接受 `/deck` 部署前缀；其余路径前缀 400）；
 */

const SAFE_FILE_CHARS = /[^A-Za-z0-9._-]/g;
const DEPLOY_PREFIXES = new Set(['']);

/** b4 传入 HostRow；这里只按 typeof 读取，未知/缺失字段回退。 */
interface HostIdentityLike {
  name?: unknown;
  id?: unknown;
}

interface InstallBootstrapInput {
  base: string;
  // token 来自注入的凭据 seam，可能是 unknown；运行期先经 assertSafeToken 收窄。
  token: unknown;
  version?: string;
  pingTarget?: string | null;
}

interface StandaloneScriptInput {
  base: string;
  token: string;
  version?: string;
  pingTarget: string;
  installScript: string;
  offlinePackage?: boolean;
}

/** 一次性链接/下载接口的基地址：https + 站点根，拒绝其他路径前缀。 */
export function normalizeAccessBase(raw: unknown): string {
  const base = normalizeInstallBase(raw);
  if (!base.startsWith('https://')) {
    throw new HttpError(400, '该接入方式只支持 HTTPS 基地址');
  }
  const prefix = base.slice('https://'.length).replace(/^[^/]*/, '');
  if (!DEPLOY_PREFIXES.has(prefix)) {
    throw new HttpError(400, '基地址只能是站点根路径（不能包含部署前缀）');
  }
  return base;
}

/** 安全文件名主体：只保留 [A-Za-z0-9._-]，无效字符替换为 -；无字母数字时回退 host-<id>。 */
export function safeHostFileBase(host: HostIdentityLike | null | undefined): string {
  const raw = typeof host?.name === 'string' ? host.name : '';
  const replaced = raw.replace(SAFE_FILE_CHARS, '-').replace(/^[.-]+|[.-]+$/g, '');
  if (!/[A-Za-z0-9]/.test(replaced)) return `host-${Number(host?.id) || 0}`;
  return replaced.slice(0, 64);
}

export function attachmentHeader(filename: string): string {
  return `attachment; filename="${filename}"`;
}

/** POSIX 单引号转义；输入已由调用方校验，这里只做纵深防御。 */
function quote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function stripShebang(script: string): string {
  const text = String(script);
  return text.startsWith('#!') ? text.slice(text.indexOf('\n') + 1) : text;
}

/** 一次性链接兑换响应体：root 形态在线安装命令，token 内嵌。 */
export function buildInstallBootstrap({
  base,
  token,
  version = AGENT_VERSION,
  pingTarget,
}: InstallBootstrapInput): string {
  return `${buildInstallCommands({ base, token, version, pingTarget }).root}\n`;
}

/**
 * 单文件 .sh / 离线包 install.sh：内联变量头 + 版本化 install.sh 正文。
 * 变量不 export，避免进入子进程环境；非 root 重执行由 install.sh 用 stdin 传 token。
 *
 * 离线模式只在 `offlinePackage: true` 时启用：头部写入注释标记与
 * `SUBDECK_AGENT_OFFLINE_PACKAGE=1`，install.sh 必须同时看到两者才读同目录产物；
 * 在线 .sh 写 `SUBDECK_AGENT_ONLINE_ONLY=1`，即使同目录被放入伪造清单/二进制
 * 也一律从 Subdeck 下载。
 */
export function buildStandaloneAgentScript({
  base,
  token,
  version = AGENT_VERSION,
  pingTarget,
  installScript,
  offlinePackage = false,
}: StandaloneScriptInput): string {
  if (typeof installScript !== 'string' || !installScript.includes('run_install')) {
    throw new HttpError(503, '采集器安装脚本不可用，请确认产物已构建');
  }
  assertSafeBase(base);
  assertSafeVersion(version);
  assertSafeToken(token);
  assertSafePingTarget(pingTarget);
  const marker = offlinePackage
    ? '# SUBDECK_AGENT_OFFLINE_PACKAGE=1\nSUBDECK_AGENT_OFFLINE_PACKAGE=1'
    : '# SUBDECK_AGENT_ONLINE_ONLY=1\nSUBDECK_AGENT_ONLINE_ONLY=1';
  const header = [
    '#!/bin/sh',
    '# Sub-Deck host agent installer (generated; contains host token, delete after use)',
    marker,
    `SUBDECK_AGENT_BASE_URL=${quote(base)}`,
    `SUBDECK_AGENT_VERSION=${quote(version)}`,
    `SUBDECK_AGENT_PING_TARGET=${quote(pingTarget)}`,
    `SUBDECK_AGENT_TOKEN=${quote(token)}`,
    'SUBDECK_AGENT_GENERATED=1',
    '',
  ].join('\n');
  return `${header}${stripShebang(installScript)}`;
}
