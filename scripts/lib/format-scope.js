// Prettier 检查/格式化的范围与配置解析。只处理变更集，不写全仓。
import path from 'node:path';
import * as prettier from 'prettier';
import { isExcludedPath } from './gate-common.js';

const FORMATTABLE = new Set(['.js', '.mjs', '.cjs', '.json', '.ts', '.tsx']);

export function isFormatCandidate(rel) {
  if (isExcludedPath(rel)) return false;
  if (rel === 'package-lock.json') return false;
  const extension = path.extname(rel);
  if (FORMATTABLE.has(extension)) return true;
  if (extension === '.md') return rel.startsWith('web/');
  return extension === '.css';
}

export async function resolveOptions(absolutePath) {
  const config = (await prettier.resolveConfig(absolutePath, { useCache: false })) || {};
  return { ...config, filepath: absolutePath };
}

export async function isFormatted(text, absolutePath) {
  return prettier.check(text, await resolveOptions(absolutePath));
}

export async function formatText(text, absolutePath) {
  return prettier.format(text, await resolveOptions(absolutePath));
}
