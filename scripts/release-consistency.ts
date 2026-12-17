#!/usr/bin/env node
// GitHub / Gitee / Docker Hub 版本一致性只读校验 CLI（无凭据、只读公开接口）。
// 用法：
//   node scripts/release-consistency.ts --github-repo <owner>/<repo> \
//     --gitee-repo <owner>/<repo> --docker-image <namespace>/<image> \
//     [--github-api-base <url>] [--gitee-api-base <url>] [--dockerhub-api-base <url>]
//     [--timeout-ms <ms>] [--root <dir>]
// 缺参、网络/限流/超时/非法响应均非 0；全部一致才返回 0。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkReleaseConsistency,
  formatConsistencyResult,
  normalizeRemoteVersion,
  parseImage,
  parseRepo,
  validateApiBase,
} from './lib/release-consistency.ts';
import type { ConsistencyConfig } from './lib/release-consistency.ts';
import { checkPathComponents } from './lib/git-safe.ts';

interface CliConfig extends ConsistencyConfig {
  root: string;
  help?: boolean;
}

const VALUE_FLAGS = new Map<string, keyof CliConfig>([
  ['--root', 'root'],
  ['--github-repo', 'githubRepo'],
  ['--gitee-repo', 'giteeRepo'],
  ['--docker-image', 'dockerImage'],
  ['--github-api-base', 'githubApiBase'],
  ['--gitee-api-base', 'giteeApiBase'],
  ['--dockerhub-api-base', 'dockerhubApiBase'],
]);

function usage(): string {
  return [
    '用法：node scripts/release-consistency.ts --github-repo <owner>/<repo> \\',
    '  --gitee-repo <owner>/<repo> --docker-image <namespace>/<image> \\',
    '  [--github-api-base <url>] [--gitee-api-base <url>] [--dockerhub-api-base <url>] \\',
    '  [--timeout-ms <ms>] [--root <dir>]',
  ].join('\n');
}

function parseArgs(argv: string[]): CliConfig {
  const config: CliConfig = { root: process.cwd(), localVersion: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      config.help = true;
      continue;
    }
    if (arg === '--timeout-ms') {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value < 1 || value > 120_000) {
        throw new Error('--timeout-ms 必须是 1–120000 的整数');
      }
      config.timeoutMs = value;
      i += 1;
      continue;
    }
    const key = VALUE_FLAGS.get(arg);
    if (!key) throw new Error(`未知参数：${arg}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少参数值`);
    if (key === 'root') config.root = path.resolve(value);
    else if (key === 'githubRepo') config.githubRepo = value;
    else if (key === 'giteeRepo') config.giteeRepo = value;
    else if (key === 'dockerImage') config.dockerImage = value;
    else if (key === 'githubApiBase') config.githubApiBase = value;
    else if (key === 'giteeApiBase') config.giteeApiBase = value;
    else if (key === 'dockerhubApiBase') config.dockerhubApiBase = value;
    i += 1;
  }
  if (!config.help) validateRequired(config);
  return config;
}

function validateRequired(config: CliConfig): void {
  const missing = [
    !config.githubRepo && '--github-repo',
    !config.giteeRepo && '--gitee-repo',
    !config.dockerImage && '--docker-image',
  ].filter((item): item is string => Boolean(item));
  if (missing.length) throw new Error(`缺少必填参数：${missing.join('、')}`);
  parseRepo(config.githubRepo ?? '', '--github-repo');
  parseRepo(config.giteeRepo ?? '', '--gitee-repo');
  parseImage(config.dockerImage ?? '');
  if (config.githubApiBase) validateApiBase(config.githubApiBase);
  if (config.giteeApiBase) validateApiBase(config.giteeApiBase);
  if (config.dockerhubApiBase) validateApiBase(config.dockerhubApiBase);
}

function readLocalVersion(root: string): string {
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
    throw new Error('--root 必须是普通目录');
  const check = checkPathComponents(root, 'package.json');
  if (!check.ok) {
    const reason =
      check.issue === 'parent-symlink'
        ? '父目录包含符号链接'
        : check.issue === 'symlink'
          ? 'package.json 不是普通文件'
          : check.issue === 'missing'
            ? 'package.json 不存在'
            : 'package.json 路径不安全';
    throw new Error(reason);
  }
  const file = path.join(root, 'package.json');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const data = JSON.parse(fs.readFileSync(fd, 'utf8')) as { version?: unknown };
    if (typeof data.version !== 'string' || !data.version) throw new Error('package.json 缺少版本');
    return data.version;
  } finally {
    fs.closeSync(fd);
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let config: CliConfig;
  try {
    config = parseArgs(argv);
  } catch (error) {
    console.error(
      `[release-consistency] ${error instanceof Error ? error.message : String(error)}\n${usage()}`,
    );
    return 2;
  }
  if (config.help) {
    console.log(usage());
    return 0;
  }
  try {
    config.localVersion = normalizeRemoteVersion(readLocalVersion(config.root));
  } catch (error) {
    console.error(
      `[release-consistency] 无法读取本地版本：${error instanceof Error ? error.message : String(error)}\n${usage()}`,
    );
    return 2;
  }
  return runAsync(config);
}

async function runAsync(config: CliConfig): Promise<number> {
  try {
    const result = await checkReleaseConsistency(config);
    console.log(formatConsistencyResult(result).join('\n'));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(
      `[release-consistency] ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
