// 唯一测试路径（批次 1）：把测试对仓库 `src/**` 的运行期 import 映射到 `dist/src/**`。
//
// 契约：
// - 只映射仓库根 `src/` 下的相对/绝对 file 说明符；node: 内置、裸包、node_modules、
//   test/scripts/tools 内部引用与 dist 自身不改写。
// - 目标缺失必须失败关闭（抛错并提示先 build:backend），绝不回退源码说明符。
// - 同一模块只有 dist 一份实例：模块 URL 指向 `dist/src/**`。
// - 本模块无副作用；注册由 test/helpers/dist-register.ts 完成（`node --import`）。
import fs from 'node:fs';
import module from 'node:module';
import type { ResolveFnOutput, ResolveHookContext } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SRC_ROOT = path.join(REPO_ROOT, 'src');
export const DIST_ROOT = path.join(REPO_ROOT, 'dist');
export const DIST_SRC_ROOT = path.join(DIST_ROOT, 'src');
export const DIST_LOADER_MARKER = Symbol.for('subdeck.dist-loader');
export const BUILD_HINT = '先运行 npm run build:backend（测试不回落源码）';

type NextResolve = (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput;

function isSameOrInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function filePathOf(url: string | undefined): string | null {
  if (typeof url !== 'string' || !url.startsWith('file:')) return null;
  try {
    return fileURLToPath(new URL(url));
  } catch {
    return null;
  }
}

/**
 * 计算说明符对应的 dist 路径；不满足映射范围时返回 null。
 * 纯函数，供契约测试直接验证范围。
 */
export function mapSpecifierToDist(specifier: string, parentURL?: string): string | null {
  if (typeof specifier !== 'string') return null;
  const parentPath = filePathOf(parentURL);
  if (!parentPath) return null;
  if (!isSameOrInside(REPO_ROOT, parentPath)) return null;
  if (isSameOrInside(path.join(REPO_ROOT, 'node_modules'), parentPath)) return null;
  if (isSameOrInside(DIST_ROOT, parentPath)) return null;
  let candidate: string | null;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    candidate = path.resolve(path.dirname(parentPath), specifier.split('?')[0]);
  } else if (specifier.startsWith('file:')) {
    candidate = filePathOf(specifier);
  } else {
    return null;
  }
  if (!candidate) return null;
  const rel = path.relative(SRC_ROOT, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return path.join(DIST_SRC_ROOT, rel);
}

function missingTargetError(mapped: string): Error {
  const rel = path.relative(REPO_ROOT, mapped).split(path.sep).join('/');
  return new Error(`测试路径失败关闭：${rel} 不存在；${BUILD_HINT}`);
}

/**
 * 注册同步 resolve hook。幂等；重复调用不重复注册。
 */
export function registerDistLoader({
  exists = fs.existsSync,
}: { exists?: (file: string) => boolean } = {}): void {
  // globalThis 符号索引的类型收窄：DIST_LOADER_MARKER 是运行时 Symbol.for 键，
  // lib 中没有对应声明，只能在此处做一次 `as` 收窄。
  if ((globalThis as Record<symbol, unknown>)[DIST_LOADER_MARKER]) return;
  module.registerHooks({
    resolve(
      specifier: string,
      context: ResolveHookContext,
      nextResolve: NextResolve,
    ): ResolveFnOutput {
      const mapped = mapSpecifierToDist(specifier, context.parentURL);
      if (!mapped) {
        const parentPath = filePathOf(context.parentURL);
        // dist 内部依赖缺失（例如部分构建产物被删）同样失败关闭并给出可操作提示。
        if (parentPath && isSameOrInside(DIST_ROOT, parentPath)) {
          try {
            return nextResolve(specifier, context);
          } catch (err) {
            if (
              typeof err === 'object' &&
              err !== null &&
              'code' in err &&
              err.code === 'ERR_MODULE_NOT_FOUND' &&
              (specifier.startsWith('./') || specifier.startsWith('../'))
            ) {
              throw missingTargetError(
                path.resolve(path.dirname(parentPath), specifier.split('?')[0]),
              );
            }
            throw err;
          }
        }
        return nextResolve(specifier, context);
      }
      if (!exists(mapped)) throw missingTargetError(mapped);
      return nextResolve(pathToFileURL(mapped).href, context);
    },
  });
  Object.defineProperty(globalThis, DIST_LOADER_MARKER, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

/** 当前进程是否已加载 dist loader */
export function isDistLoaderActive(): boolean {
  // 与 registerDistLoader 同一处 globalThis 符号索引 seam。
  return (globalThis as Record<symbol, unknown>)[DIST_LOADER_MARKER] === true;
}
