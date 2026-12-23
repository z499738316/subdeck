/* Git 公开仓库来源（GitHub/Gitee）：URL/path/ref 校验、ref 解析、归档下载与 raw manifest。 */
import { pluginError } from './errors.js';
import { validateArchiveEntryPath } from './archive-zip.js';
import { DOWNLOAD_TIMEOUT_MS, GIT_ALLOWED_HOSTS, PACKAGE_ARCHIVE_MAX_BYTES } from './types.js';
import {
  createFetchSession,
  raceAbort,
  readLimitedBody,
  timeoutFailure,
} from './outbound-client-request.js';

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitSourceInput {
  repoUrl: string;
  path?: string;
  ref?: string;
}

export interface ParsedGitSource {
  platform: 'github' | 'gitee';
  owner: string;
  repo: string;
  repoUrl: string;
  path: string;
  ref: string;
}

export interface ResolvedRef {
  commit: string;
  refKind: 'branch' | 'tag' | 'commit' | 'default';
}

const OWNER_REPO = /^[A-Za-z0-9_.-]{1,100}$/;
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

/* 归档下载专用 UA：Gitee /repository/archive 端点按 UA 白名单放行——主流工具 UA
 * （curl/Wget/空）稳定返回 302 → 同域 blazearchive 签名地址；自命名 UA
 * （如 Subdeck-Plugin-Host/undici）返回 200 HTML 下载着陆页（含 captcha/login 提示），
 * 宿主按 tar.gz 解析即报 invalid_package「归档 gzip 解压失败」。
 * blazearchive 端点与 GitHub tarball/API 端点对 UA 均不敏感，其余请求维持原 UA。 */
const GIT_ARCHIVE_USER_AGENT = 'curl/8.11.1';

export function validateRepoUrl(raw: unknown): {
  platform: 'github' | 'gitee';
  owner: string;
  repo: string;
  repoUrl: string;
} {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 300) {
    throw pluginError('invalid_package', { message: '仓库地址格式无效' });
  }
  // eslint-disable-next-line no-control-regex -- 拒绝控制字符
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) {
    throw pluginError('invalid_package', { message: '仓库地址包含非法字符' });
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw pluginError('invalid_package', { message: '仓库地址格式无效' });
  }
  if (url.protocol !== 'https:') {
    throw pluginError('invalid_package', { message: '仓库地址只支持公开 HTTPS 地址' });
  }
  if (url.username || url.password) {
    throw pluginError('invalid_package', { message: '仓库地址不能包含凭据' });
  }
  if (url.search || url.hash) {
    throw pluginError('invalid_package', { message: '仓库地址不能包含查询串或片段' });
  }
  if (url.port && url.port !== '443') {
    throw pluginError('invalid_package', { message: '仓库地址不支持自定义端口' });
  }
  const host = url.hostname.toLowerCase();
  let platform: 'github' | 'gitee';
  if (host === 'github.com') platform = 'github';
  else if (host === 'gitee.com') platform = 'gitee';
  else throw pluginError('invalid_package', { message: '仅支持 GitHub 或 Gitee 公开仓库' });
  const segments = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (segments.length !== 2) {
    throw pluginError('invalid_package', { message: '仓库地址需为 https://<平台>/<owner>/<repo>' });
  }
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (!OWNER_REPO.test(owner) || !OWNER_REPO.test(repo) || owner === '.' || owner === '..') {
    throw pluginError('invalid_package', { message: '仓库名称格式无效' });
  }
  return { platform, owner, repo, repoUrl: `https://${host}/${owner}/${repo}` };
}

export function validateRepoPath(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string' || raw.length > 200) {
    throw pluginError('invalid_package', { message: '仓库内路径格式无效' });
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') || trimmed.includes('\\')) {
    throw pluginError('invalid_package', { message: '仓库内路径必须是相对路径' });
  }
  validateArchiveEntryPath(trimmed);
  return trimmed;
}

export function validateRef(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string' || raw.length > 100 || !REF_PATTERN.test(raw.trim())) {
    throw pluginError('invalid_package', { message: '分支/Tag/Commit 格式无效' });
  }
  const ref = raw.trim();
  if (ref.includes('..') || ref.includes('//') || ref.startsWith('-') || ref.endsWith('/')) {
    throw pluginError('invalid_package', { message: '分支/Tag/Commit 格式无效' });
  }
  return ref;
}

export function parseGitSource(input: GitSourceInput): ParsedGitSource {
  const repo = validateRepoUrl(input.repoUrl);
  return {
    ...repo,
    path: validateRepoPath(input.path),
    ref: validateRef(input.ref),
  };
}

function platformHosts(platform: 'github' | 'gitee'): readonly string[] {
  return platform === 'github' ? GIT_ALLOWED_HOSTS.github : GIT_ALLOWED_HOSTS.gitee;
}

function assertAllowedUrl(raw: string, source: ParsedGitSource): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw pluginError('download_failed', { message: '仓库返回了无效地址' });
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw pluginError('download_failed', { message: '仓库重定向地址不被允许' });
  }
  if (url.port && url.port !== '443') {
    throw pluginError('download_failed', { message: '仓库重定向地址不支持自定义端口' });
  }
  const host = url.hostname.toLowerCase();
  if (!platformHosts(source.platform).includes(host)) {
    throw pluginError('download_failed', { message: '仓库重定向到非允许平台地址' });
  }
  return url;
}

async function fetchWithRedirects(
  initial: string,
  source: ParsedGitSource,
  fetchImpl: FetchImpl,
  init: RequestInit = {},
  signal: AbortSignal,
): Promise<Response> {
  try {
    let url = assertAllowedUrl(initial, source);
    for (let hop = 0; hop <= 3; hop += 1) {
      const response = await raceAbort(
        fetchImpl(url.href, {
          method: init.method || 'GET',
          headers: init.headers,
          body: init.body,
          redirect: 'manual',
          signal,
        }),
        signal,
      );
      if (response.status >= 300 && response.status < 400) {
        try {
          await response.body?.cancel();
        } catch {
          /* ignore */
        }
        if (hop === 3) throw pluginError('download_failed', { message: '仓库重定向次数超限' });
        const location = response.headers.get('location');
        if (!location) throw pluginError('download_failed', { message: '仓库重定向地址缺失' });
        url = assertAllowedUrl(new URL(location, url).href, source);
        continue;
      }
      return response;
    }
    throw pluginError('download_failed', { message: '仓库重定向次数超限' });
  } catch (err) {
    if (signal.aborted) throw timeoutFailure();
    if (err instanceof Error && err.name === 'AbortError') throw timeoutFailure();
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    throw pluginError('download_failed', { message: '仓库请求失败' });
  }
}

async function fetchJson(
  url: string,
  source: ParsedGitSource,
  fetchImpl: FetchImpl,
  timeoutMs: number = DOWNLOAD_TIMEOUT_MS,
): Promise<{ status: number; json: unknown } | { status: number; text: string }> {
  const session = createFetchSession(timeoutMs);
  try {
    const response = await fetchWithRedirects(
      url,
      source,
      fetchImpl,
      { headers: { accept: 'application/json', 'user-agent': 'Subdeck-Plugin-Host' } },
      session.signal,
    );
    if (response.status === 404) return { status: 404, text: '' };
    if (response.status === 403 || response.status === 429) {
      throw pluginError('download_failed', { message: '仓库接口限流或拒绝访问' });
    }
    if (!response.ok) return { status: response.status, text: '' };
    const body = await readLimitedBody(response, 1024 * 1024, session.signal);
    try {
      return { status: response.status, json: JSON.parse(body.toString('utf8')) };
    } catch {
      throw pluginError('download_failed', { message: '仓库接口返回了无效数据' });
    }
  } finally {
    session.dispose();
  }
}

function apiBase(source: ParsedGitSource): string {
  return source.platform === 'github'
    ? `https://api.github.com/repos/${source.owner}/${source.repo}`
    : `https://gitee.com/api/v5/repos/${source.owner}/${source.repo}`;
}

function shaOf(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null;
  const record = json as Record<string, unknown>;
  if (typeof record.sha === 'string' && /^[0-9a-f]{40}$/i.test(record.sha)) return record.sha;
  const commit = record.commit as { sha?: unknown } | undefined;
  if (typeof commit?.sha === 'string' && /^[0-9a-f]{40}$/i.test(commit.sha)) return commit.sha;
  const object = record.object as { sha?: unknown } | undefined;
  if (typeof object?.sha === 'string' && /^[0-9a-f]{40}$/i.test(object.sha)) return object.sha;
  return null;
}

async function defaultBranchOf(source: ParsedGitSource, fetchImpl: FetchImpl): Promise<string> {
  const result = await fetchJson(apiBase(source), source, fetchImpl);
  if ('json' in result && result.json && typeof result.json === 'object') {
    const branch = (result.json as { default_branch?: unknown }).default_branch;
    if (typeof branch === 'string' && branch.length > 0 && REF_PATTERN.test(branch)) return branch;
  }
  return source.platform === 'github' ? 'main' : 'master';
}

async function resolveCommitOf(
  source: ParsedGitSource,
  ref: string,
  fetchImpl: FetchImpl,
): Promise<string> {
  const result = await fetchJson(
    `${apiBase(source)}/commits/${encodeURIComponent(ref)}`,
    source,
    fetchImpl,
  );
  const sha = 'json' in result ? shaOf(result.json) : null;
  if (!sha) throw pluginError('download_failed', { message: '无法解析仓库引用' });
  return sha;
}

async function refEndpointExists(
  source: ParsedGitSource,
  kind: 'branches' | 'tags',
  ref: string,
  fetchImpl: FetchImpl,
): Promise<boolean> {
  const url =
    source.platform === 'gitee'
      ? `${apiBase(source)}/${kind}/${encodeURIComponent(ref)}`
      : kind === 'branches'
        ? `${apiBase(source)}/branches/${encodeURIComponent(ref)}`
        : `${apiBase(source)}/git/ref/tags/${encodeURIComponent(ref)}`;
  const result = await fetchJson(url, source, fetchImpl);
  return result.status === 200;
}

export async function resolveGitRef(
  source: ParsedGitSource,
  fetchImpl: FetchImpl,
): Promise<ResolvedRef> {
  if (!source.ref) {
    const branch = await defaultBranchOf(source, fetchImpl);
    const commit = await resolveCommitOf(source, branch, fetchImpl);
    return { commit, refKind: 'default' };
  }
  if (/^[0-9a-f]{40}$/i.test(source.ref)) {
    const commit = await resolveCommitOf(source, source.ref.toLowerCase(), fetchImpl);
    return { commit, refKind: 'commit' };
  }
  const commit = await resolveCommitOf(source, source.ref, fetchImpl);
  if (await refEndpointExists(source, 'branches', source.ref, fetchImpl)) {
    return { commit, refKind: 'branch' };
  }
  if (await refEndpointExists(source, 'tags', source.ref, fetchImpl)) {
    return { commit, refKind: 'tag' };
  }
  return { commit, refKind: 'branch' };
}

function archiveUrl(source: ParsedGitSource, commit: string): string {
  if (source.platform === 'github') {
    return `https://api.github.com/repos/${source.owner}/${source.repo}/tarball/${commit}`;
  }
  return `https://gitee.com/${source.owner}/${source.repo}/repository/archive/${commit}.tar.gz`;
}

export async function downloadGitArchive(
  source: ParsedGitSource,
  commit: string,
  fetchImpl: FetchImpl,
  options: { timeoutMs?: number } = {},
): Promise<Buffer> {
  const session = createFetchSession(options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetchWithRedirects(
      archiveUrl(source, commit),
      source,
      fetchImpl,
      {
        headers: {
          accept: '*/*',
          'user-agent': GIT_ARCHIVE_USER_AGENT,
        },
      },
      session.signal,
    );
    if (!response.ok) {
      throw pluginError('download_failed', { message: '下载仓库归档失败' });
    }
    return await readLimitedBody(response, PACKAGE_ARCHIVE_MAX_BYTES, session.signal);
  } finally {
    session.dispose();
  }
}

function rawFileUrl(source: ParsedGitSource, commit: string, filePath: string): string {
  const encoded = filePath
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
  if (source.platform === 'github') {
    return `https://raw.githubusercontent.com/${source.owner}/${source.repo}/${commit}/${encoded}`;
  }
  return `https://gitee.com/${source.owner}/${source.repo}/raw/${commit}/${encoded}`;
}

export async function fetchGitRawFile(
  source: ParsedGitSource,
  commit: string,
  filePath: string,
  fetchImpl: FetchImpl,
  options: { timeoutMs?: number } = {},
): Promise<Buffer> {
  const session = createFetchSession(options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetchWithRedirects(
      rawFileUrl(source, commit, filePath),
      source,
      fetchImpl,
      {
        headers: { accept: '*/*', 'user-agent': 'Subdeck-Plugin-Host' },
      },
      session.signal,
    );
    if (!response.ok) {
      throw pluginError('download_failed', { message: '读取仓库文件失败' });
    }
    return await readLimitedBody(response, 64 * 1024, session.signal);
  } finally {
    session.dispose();
  }
}

export function gitManifestPath(source: ParsedGitSource): string {
  return source.path ? `${source.path}/plugin.json` : 'plugin.json';
}
