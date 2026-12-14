// Prettier 检查/格式化的范围与配置解析。只处理变更集，不写全仓。
import path from 'node:path';
import * as prettier from 'prettier';
import { isExcludedPath } from './gate-common.ts';

const FORMATTABLE = new Set(['.js', '.mjs', '.cjs', '.json', '.ts', '.tsx']);

export function isFormatCandidate(rel: string): boolean {
  if (isExcludedPath(rel)) return false;
  if (rel === 'package-lock.json') return false;
  const extension = path.extname(rel);
  if (FORMATTABLE.has(extension)) return true;
  if (extension === '.md') return rel.startsWith('web/');
  return extension === '.css';
}

export async function resolveOptions(
  absolutePath: string,
): Promise<prettier.Options & { filepath: string }> {
  const config = (await prettier.resolveConfig(absolutePath, { useCache: false })) || {};
  return { ...config, filepath: absolutePath };
}

export async function isFormatted(text: string, absolutePath: string): Promise<boolean> {
  return prettier.check(text, await resolveOptions(absolutePath));
}

export async function formatText(text: string, absolutePath: string): Promise<string> {
  return prettier.format(text, await resolveOptions(absolutePath));
}
