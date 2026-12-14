import { HttpError } from '../../infra/errors.js';
import { AGENT_VERSION, isAgentVersion } from '../../shared/agent-version.js';
import { HOST_TOKEN_PATTERN } from '../../shared/host-token.js';

/*
 * 一条可粘贴的 POSIX sh 安装/卸载命令（同源 HTTPS 下载 + SHA-256 校验后才执行）。
 *
 * 安全约束（01 §7.4 / 威胁清单 E-04、E-05）：
 * - 不使用字面 `curl | sh`：先下载 install.sh 与 SHA256SUMS 到 mktemp -d，校验通过才执行；
 * - 只接受 HTTPS URL：非 https 一律拒绝；curl 固定 --proto '=https' --proto-redir '=https'
 *   --max-redirs 0（3xx 直接失败，不跟随重定向）；wget 必须支持 --https-only --max-redirect=0；
 *   两者能力不足时中止，不降级到 busybox wget/uclient-fetch；
 * - 下载文件为空/清单缺少 install.sh 条目时非零退出；
 * - 校验优先 sha256sum，无 sha256sum 时用 openssl dgst -sha256；两者都没有则中止；
 * - token 只通过标准输入交给安装脚本，不进入 argv；base/version 经单引号引用；
 * - token 只出现在管理员主动复制的一次性命令文本里，不写入服务端日志/审计。
 */

const BASE_PATTERN = /^https?:\/\/[^\s"'`<>\\?#]+$/;
// eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，按规则拒绝
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const INSTALL_BASE_FORBIDDEN = /["'`<>\\\s]/;
const INSTALL_BASE_PATH = /^[A-Za-z0-9._~%/@+-]*$/;
export const DEFAULT_PING_TARGET = '223.5.5.5';
const PING_TARGET_PATTERN = /^[A-Za-z0-9.:-]{1,255}$/;

interface InstallCommandSet {
  root: string;
  sudo: string;
  uninstall: string;
  version: string;
}

interface InstallCommandInput {
  base: string;
  // token 来自注入的凭据 seam（可能是 unknown），运行期先经 assertSafeToken 收窄。
  token: unknown;
  version?: string;
  pingTarget?: string | null;
}

interface ShortCommandSet {
  compat: string;
  root: string;
  sudo: string;
}

/**
 * 安装命令基地址：由管理员显式提交，服务端只做语法与 shell 安全校验，
 * 不从请求 Host/X-Forwarded-* 推导。返回去掉末尾斜杠的规范值。
 */
export function normalizeInstallBase(raw: unknown): string {
  if (typeof raw !== 'string') throw new HttpError(400, '基地址不合法');
  const text = raw.trim();
  if (!text) throw new HttpError(400, '基地址不合法');
  if (
    CONTROL_CHAR_PATTERN.test(text) ||
    INSTALL_BASE_FORBIDDEN.test(text) ||
    text.includes('..') ||
    /%2e/i.test(text) ||
    text.includes('?') ||
    text.includes('#')
  ) {
    throw new HttpError(400, '基地址包含非法字符');
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, '基地址不是合法 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, '基地址只支持 http/https');
  }
  if (url.username || url.password) throw new HttpError(400, '基地址不能包含用户信息');
  if (url.search || url.hash) throw new HttpError(400, '基地址不能包含查询参数或片段');
  if (!url.hostname) throw new HttpError(400, '基地址缺少主机名');
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, '基地址路径不合法');
  }
  if (decodedPath.includes('..')) throw new HttpError(400, '基地址路径不合法');
  // 路径前缀只允许 URL/部署前缀常见字符（单引号引用之外再加一层 shell 安全白名单）。
  if (!INSTALL_BASE_PATH.test(url.pathname)) {
    throw new HttpError(400, '基地址路径包含非法字符');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}

const DOWNLOAD_HELPER = [
  'dl(){',
  'case "$1" in https://*) ;; *) echo "拒绝非 HTTPS 下载：安装文件必须通过 HTTPS 获取" >&2; return 1;; esac;',
  "if command -v curl >/dev/null 2>&1 && curl --proto '=https' --proto-redir '=https' --max-redirs 0 --version >/dev/null 2>&1; then",
  'curl -fsSL --proto \'=https\' --proto-redir \'=https\' --max-redirs 0 -o "$2" "$1";',
  'elif command -v wget >/dev/null 2>&1; then',
  '{ wget --https-only --max-redirect=0 --version >/dev/null 2>&1 && wget --help 2>&1 | grep -q -- --https-only; } || { echo "当前 wget 不支持强制 HTTPS 与禁重定向（如 busybox wget），请安装 curl 或 GNU wget 后重试" >&2; return 1; };',
  'wget -q -T 120 --https-only --max-redirect=0 -O "$2" "$1";',
  'else echo "未找到支持强制 HTTPS 校验的 curl/wget，无法下载安装文件" >&2; return 1; fi; }',
].join(' ');

const VERIFY_SCRIPT = [
  '{ [ -s install.sh ] && [ -s SHA256SUMS ] || { echo "下载文件为空或缺失，拒绝执行" >&2; false; }; } &&',
  "{ grep -q ' install.sh$' SHA256SUMS || { echo 'SHA256SUMS 缺少 install.sh 条目' >&2; false; }; } &&",
  '{ if command -v sha256sum >/dev/null 2>&1; then',
  "grep ' install.sh$' SHA256SUMS | sha256sum -c -;",
  'elif command -v openssl >/dev/null 2>&1; then',
  "h=$(grep ' install.sh$' SHA256SUMS | awk '{print $1}');",
  '[ -n "$h" ] && [ "$(openssl dgst -sha256 -r install.sh | awk \'{print $1}\')" = "$h" ];',
  "else echo '缺少 sha256sum 或 openssl，无法校验安装脚本，中止' >&2; false; fi; }",
].join(' ');

export function assertSafeBase(base: unknown): void {
  if (typeof base !== 'string' || !BASE_PATTERN.test(base) || base.includes('..')) {
    throw new HttpError(400, '基地址不合法');
  }
}

export function assertSafeVersion(version: unknown): void {
  if (!isAgentVersion(version)) {
    throw new HttpError(500, '采集器版本号不合法');
  }
}

export function assertSafeToken(token: unknown): void {
  if (typeof token !== 'string' || !HOST_TOKEN_PATTERN.test(token)) {
    throw new HttpError(500, '主机凭据不可用，请轮换后重试');
  }
}

export function assertSafePingTarget(pingTarget: unknown): void {
  if (
    typeof pingTarget !== 'string' ||
    !PING_TARGET_PATTERN.test(pingTarget) ||
    pingTarget.startsWith('-') ||
    pingTarget.includes('://')
  ) {
    throw new HttpError(400, '探测目标不合法');
  }
}

function commandPrefix(base: string, version: string): string {
  const installUrl = `${base}/api/v1/host/agent/${version}/install.sh`;
  const sumsUrl = `${base}/api/v1/host/agent/${version}/SHA256SUMS`;
  return (
    `( d=$(mktemp -d) || exit 1; umask 077; trap 'rm -rf "$d"' EXIT INT TERM HUP; ` +
    `${DOWNLOAD_HELPER}; ` +
    `dl '${installUrl}' "$d/install.sh" && ` +
    `dl '${sumsUrl}' "$d/SHA256SUMS" && ` +
    `cd "$d" && ${VERIFY_SCRIPT} && `
  );
}

function finish(prefix: string, execution: string): string {
  return `${prefix}${execution})`;
}

export function buildInstallCommands({
  base,
  token,
  version = AGENT_VERSION,
  pingTarget = null,
}: InstallCommandInput): InstallCommandSet {
  assertSafeBase(base);
  assertSafeVersion(version);
  assertSafeToken(token);
  if (pingTarget !== null) assertSafePingTarget(pingTarget);
  const pingEnv = pingTarget === null ? '' : ` SUBDECK_AGENT_PING_TARGET='${pingTarget}'`;
  const envPrefix = `SUBDECK_AGENT_BASE_URL='${base}'${pingEnv} SUBDECK_AGENT_VERSION='${version}'`;
  const prefix = commandPrefix(base, version);
  const root = finish(prefix, `printf '%s' '${token}' | ${envPrefix} sh "$d/install.sh" `);
  // sudo 形态同样经 stdin 传 token；sh -c 通过位置参数执行临时脚本（不要求 +x）。
  const sudo = finish(
    prefix,
    `printf '%s' '${token}' | sudo env ${envPrefix} sh -c 'sh "$1"' sh "$d/install.sh" `,
  );
  const uninstall = finish(prefix, `${envPrefix} sh "$d/install.sh" --uninstall `);
  return { root, sudo, uninstall, version };
}

/*
 * 一次性短链接的三种执行形态（POSIX sh，不依赖 bash）：
 * - 兼容版：root 直接执行；非 root 有 sudo 经 sudo；都没有则明确失败并非零退出；
 * - root 版：无 sudo 的 OpenWrt/iStoreOS root 可直接执行；
 * - sudo 版：有 sudo 的普通用户执行。
 * 兼容版只包含一次性 URL 与固定判断片段，不含 token；不因 sudo 失败降级重跑。
 */
export const SHORT_COMPAT_JUDGE =
  'if [ "$(id -u)" = "0" ]; then sh; ' +
  'elif command -v sudo >/dev/null 2>&1; then sudo sh; ' +
  'else echo "需要 root 或 sudo 权限；如短链接已使用，请重新复制" >&2; exit 1; fi';

const SHORT_URL_PATTERN = /^https:\/\/[^\s'"`<>\\]+$/;

export function buildShortInstallCommands(url: unknown): ShortCommandSet {
  if (typeof url !== 'string' || !SHORT_URL_PATTERN.test(url)) {
    throw new HttpError(500, '短命令地址不可用');
  }
  const quoted = `'${url.replace(/'/g, `'\\''`)}'`;
  return {
    compat: `curl -fsSL ${quoted} | sh -c '${SHORT_COMPAT_JUDGE}'`,
    root: `curl -fsSL ${quoted} | sh`,
    sudo: `curl -fsSL ${quoted} | sudo sh`,
  };
}
