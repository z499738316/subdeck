// 远程版本一致性只读校验：GitHub / Gitee / Docker Hub 公开只读接口。
// 不读取或发送任何凭据/鉴权头；公开地址/DNS/SSRF 防护见 release-outbound-guard.ts，
// 流式读取与超时/重定向拒绝见 release-http-client.ts；fetch 与 DNS lookup 均可注入。
import { compareVersions, parseVersion } from '../release.ts';
import {
  QueryError,
  defaultLookup,
  isBlockedHostname,
  isPrivateIpAddress,
  validateApiBase,
} from './release-outbound-guard.ts';
import type { LookupLike } from './release-outbound-guard.ts';
import { defaultFetch, fetchJson, HttpStatusError } from './release-http-client.ts';
import type { FetchLike } from './release-http-client.ts';

export { QueryError, isBlockedHostname, isPrivateIpAddress, validateApiBase };
export { HttpStatusError } from './release-http-client.ts';
export type { FetchInitLike, FetchLike, HttpResponseLike } from './release-http-client.ts';
export type { LookupAddressLike, LookupLike } from './release-outbound-guard.ts';

export type SourceName = 'github' | 'gitee' | 'dockerhub';

export type SourceStatus = 'consistent' | 'behind' | 'ahead' | 'missing' | 'unavailable';

export interface SourceResult {
  source: SourceName;
  status: SourceStatus;
  expected: string;
  actual: string;
  message: string;
}

export interface ConsistencyConfig {
  localVersion: string;
  githubRepo?: string;
  giteeRepo?: string;
  dockerImage?: string;
  githubApiBase?: string;
  giteeApiBase?: string;
  dockerhubApiBase?: string;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: FetchLike;
  lookupImpl?: LookupLike;
}

export interface ConsistencyResult {
  ok: boolean;
  localVersion: string;
  results: SourceResult[];
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1024 * 1024;
export const DEFAULT_API_BASES = {
  github: 'https://api.github.com',
  gitee: 'https://gitee.com/api/v5',
  dockerhub: 'https://hub.docker.com/v2',
} as const;

function sanitizeText(value: unknown, maxLength = 300): string {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 日志卫生：剥离 C0 控制字符、DEL 与 Unicode 行分隔符
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function summarizeNames(names: string[]): string {
  const safe = names.map((name) => sanitizeText(name, 64)).filter(Boolean);
  if (!safe.length) return '-';
  const head = safe.slice(0, 10).join(', ');
  return safe.length > 10 ? `${head}, …（共 ${safe.length} 个）` : head;
}

export function parseRepo(repo: string, label: string): { owner: string; name: string } {
  if (typeof repo !== 'string' || !repo) throw new Error(`${label} 缺少配置`);
  const parts = repo.split('/');
  if (parts.length !== 2) throw new Error(`${label} 必须为 owner/repo`);
  for (const part of parts) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) || part.includes('..')) {
      throw new Error(`${label} 含非法字符`);
    }
  }
  return { owner: parts[0], name: parts[1] };
}

export function parseImage(image: string): { namespace: string; name: string } {
  if (typeof image !== 'string' || !image) throw new Error('Docker 镜像缺少配置');
  const parts = image.split('/');
  if (parts.length !== 2) throw new Error('Docker 镜像必须为 namespace/image');
  for (const part of parts) {
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(part) || part.includes('..')) {
      throw new Error('Docker 镜像含非法字符');
    }
  }
  return { namespace: parts[0], name: parts[1] };
}

export function normalizeRemoteVersion(raw: unknown): string {
  if (typeof raw !== 'string') throw new QueryError('unavailable', '版本字段缺失或格式非法');
  const text = raw.startsWith('v') ? raw.slice(1) : raw;
  try {
    parseVersion(text);
  } catch {
    throw new QueryError('unavailable', '远程版本格式非法');
  }
  return text;
}

export function pickLatestTag(names: string[]): string {
  let best = '';
  for (const raw of names) {
    if (typeof raw !== 'string' || !raw) continue;
    const text = raw.startsWith('v') ? raw.slice(1) : raw;
    try {
      parseVersion(text);
    } catch {
      continue;
    }
    if (!best || compareVersions(text, best) > 0) best = text;
  }
  return best;
}

function compareSource(
  source: SourceName,
  expected: string,
  actual: string,
  basis?: string,
): SourceResult {
  const cmp = compareVersions(actual, expected);
  const direction = cmp === 0 ? '' : cmp < 0 ? '落后' : '领先';
  if (cmp === 0) {
    return {
      source,
      status: 'consistent',
      expected,
      actual,
      message: basis ? `一致（来源：${basis}）` : '一致',
    };
  }
  const basisNote = basis ? `，来源：${basis}` : '';
  return {
    source,
    status: cmp < 0 ? 'behind' : 'ahead',
    expected,
    actual,
    message: `不一致（${direction}${basisNote}）：期望 ${expected}，实际 ${actual}`,
  };
}

function unavailable(source: SourceName, expected: string, message: string): SourceResult {
  return { source, status: 'unavailable', expected, actual: '', message: `无法查询：${message}` };
}

function fetchOptions(config: ConsistencyConfig, base: string) {
  return {
    url: base,
    fetchImpl: config.fetchImpl || defaultFetch,
    timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: config.maxBytes ?? DEFAULT_MAX_BYTES,
    lookupImpl: config.lookupImpl || defaultLookup,
  };
}

function githubRepoUrl(
  base: string,
  repo: { owner: string; name: string },
  suffix: string,
): string {
  return `${base}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/${suffix}`;
}

async function fetchGithubReleaseVersion(
  base: string,
  repo: { owner: string; name: string },
  config: ConsistencyConfig,
): Promise<string> {
  const url = githubRepoUrl(base, repo, 'releases/latest');
  const options = fetchOptions(config, url);
  const data = (await fetchJson(
    options.url,
    options.fetchImpl,
    options.timeoutMs,
    options.maxBytes,
    options.lookupImpl,
  )) as { tag_name?: unknown };
  return normalizeRemoteVersion(data?.tag_name);
}

function parseGithubTagNames(data: unknown): string[] {
  if (!Array.isArray(data)) throw new QueryError('unavailable', '响应结构非法');
  const names: string[] = [];
  for (const item of data) {
    if (typeof item === 'string') {
      names.push(item);
      continue;
    }
    const name =
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as { name?: unknown }).name
        : undefined;
    if (typeof name !== 'string') throw new QueryError('unavailable', '响应结构非法');
    names.push(name);
  }
  return names;
}

function fallbackError(error: unknown): QueryError {
  if (error instanceof QueryError) {
    return error.kind === 'missing'
      ? error
      : new QueryError('unavailable', `tag 回退失败：${error.message}`);
  }
  return new QueryError('unavailable', 'tag 回退失败：请求失败或响应非法');
}

async function fetchGithubLatestTag(
  base: string,
  repo: { owner: string; name: string },
  config: ConsistencyConfig,
): Promise<string> {
  const url = githubRepoUrl(base, repo, 'tags?per_page=100');
  const options = fetchOptions(config, url);
  let data: unknown;
  try {
    data = await fetchJson(
      options.url,
      options.fetchImpl,
      options.timeoutMs,
      options.maxBytes,
      options.lookupImpl,
    );
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) {
      throw new QueryError('missing', '无可用 Release（404），tag 回退请求返回 404');
    }
    throw error instanceof HttpStatusError || error instanceof QueryError
      ? new QueryError('unavailable', `tag 回退失败：${error.message}`)
      : new QueryError('unavailable', 'tag 回退失败：请求失败或响应非法');
  }
  try {
    const names = parseGithubTagNames(data);
    if (!names.length) throw new QueryError('missing', 'tag 回退无可用版本 tag');
    const latest = pickLatestTag(names);
    if (!latest) throw new QueryError('missing', 'tag 回退无合法版本 tag');
    return latest;
  } catch (error) {
    throw fallbackError(error);
  }
}

async function checkGitHub(config: ConsistencyConfig, expected: string): Promise<SourceResult> {
  let repo: { owner: string; name: string };
  let base: string;
  try {
    repo = parseRepo(config.githubRepo ?? '', 'GitHub 仓库');
    base = validateApiBase(config.githubApiBase || DEFAULT_API_BASES.github);
  } catch (error) {
    return sourceFailure('github', expected, error);
  }
  try {
    const actual = await fetchGithubReleaseVersion(base, repo, config);
    return compareSource('github', expected, actual, 'Release');
  } catch (error) {
    if (!(error instanceof HttpStatusError && error.status === 404)) {
      return unavailable(
        'github',
        expected,
        `Release 查询失败：${error instanceof Error ? error.message : '请求失败或响应非法'}`,
      );
    }
  }
  try {
    const actual = await fetchGithubLatestTag(base, repo, config);
    return compareSource('github', expected, actual, 'tag 回退');
  } catch (error) {
    if (error instanceof QueryError && error.kind === 'missing') {
      return {
        source: 'github',
        status: 'missing',
        expected,
        actual: '',
        message: `缺失：${error.message}`,
      };
    }
    return unavailable(
      'github',
      expected,
      error instanceof Error ? error.message : 'tag 回退失败：请求失败或响应非法',
    );
  }
}

async function checkGitee(config: ConsistencyConfig, expected: string): Promise<SourceResult> {
  try {
    const repo = parseRepo(config.giteeRepo ?? '', 'Gitee 仓库');
    const base = validateApiBase(config.giteeApiBase || DEFAULT_API_BASES.gitee);
    const url = `${base}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/tags?per_page=100`;
    const options = fetchOptions(config, url);
    const data = await fetchJson(
      options.url,
      options.fetchImpl,
      options.timeoutMs,
      options.maxBytes,
      options.lookupImpl,
    );
    const list = Array.isArray(data)
      ? data
      : Array.isArray((data as { tags?: unknown })?.tags)
        ? (data as { tags: unknown[] }).tags
        : null;
    if (!list) throw new QueryError('unavailable', '响应结构非法');
    const names = list
      .map((item) => (typeof item === 'string' ? item : (item as { name?: unknown })?.name))
      .filter((name): name is string => typeof name === 'string');
    if (!names.length) throw new QueryError('missing', '没有可用 tag');
    const actual = pickLatestTag(names);
    if (!actual) throw new QueryError('unavailable', '没有合法版本 tag');
    return compareSource('gitee', expected, actual);
  } catch (error) {
    return sourceFailure('gitee', expected, error);
  }
}

async function checkDockerHub(config: ConsistencyConfig, expected: string): Promise<SourceResult> {
  try {
    const image = parseImage(config.dockerImage ?? '');
    const base = validateApiBase(config.dockerhubApiBase || DEFAULT_API_BASES.dockerhub);
    const url = `${base}/repositories/${encodeURIComponent(image.namespace)}/${encodeURIComponent(image.name)}/tags?page_size=100`;
    const options = fetchOptions(config, url);
    const data = (await fetchJson(
      options.url,
      options.fetchImpl,
      options.timeoutMs,
      options.maxBytes,
      options.lookupImpl,
    )) as { results?: unknown };
    if (!Array.isArray(data?.results)) throw new QueryError('unavailable', '响应结构非法');
    const names = data.results
      .map((item) => (item as { name?: unknown })?.name)
      .filter((name): name is string => typeof name === 'string');
    if (!names.length) throw new QueryError('missing', '没有可用 tag');
    if (!names.includes(expected)) {
      const onlyLatest = names.length === 1 && names[0] === 'latest';
      const detail = onlyLatest
        ? `仅发现 latest，缺少版本 tag ${expected}`
        : `缺少版本 tag ${expected}`;
      return {
        source: 'dockerhub',
        status: 'missing',
        expected,
        actual: summarizeNames(names),
        message: `缺失：${detail}`,
      };
    }
    const latest = names.includes('latest') ? '；latest 存在' : '；latest 未发现';
    return {
      source: 'dockerhub',
      status: 'consistent',
      expected,
      actual: expected,
      message: `一致（版本 tag 存在${latest}）`,
    };
  } catch (error) {
    return sourceFailure('dockerhub', expected, error);
  }
}

function sourceFailure(source: SourceName, expected: string, error: unknown): SourceResult {
  if (error instanceof QueryError) {
    return error.kind === 'missing'
      ? { source, status: 'missing', expected, actual: '', message: `缺失：${error.message}` }
      : unavailable(source, expected, error.message);
  }
  if (error instanceof Error && /缺少配置|必须为|含非法|必须是公开|地址格式/.test(error.message)) {
    return unavailable(source, expected, error.message);
  }
  return unavailable(source, expected, '请求失败或响应非法');
}

export async function checkReleaseConsistency(
  config: ConsistencyConfig,
): Promise<ConsistencyResult> {
  let expected: string;
  try {
    expected = normalizeRemoteVersion(config.localVersion);
  } catch {
    throw new Error('本地 package.json 版本非法');
  }
  const results = await Promise.all([
    checkGitHub(config, expected),
    checkGitee(config, expected),
    checkDockerHub(config, expected),
  ]);
  return {
    ok: results.every((item) => item.status === 'consistent'),
    localVersion: expected,
    results,
  };
}

export function formatConsistencyResult(result: ConsistencyResult): string[] {
  const lines = [
    `本地版本：${sanitizeText(result.localVersion, 64)}`,
    ...result.results.map(
      (item) =>
        `[${item.source}] ${sanitizeText(item.message)}（期望=${sanitizeText(item.expected, 64)}，实际=${sanitizeText(item.actual, 160) || '-'}）`,
    ),
    `release-consistency: ${result.ok ? 'PASSED' : 'FAILED'}`,
  ];
  return lines;
}
