// 首屏库归属校验与体积求和：Recharts/CodeMirror 禁止进入非目标首屏静态闭包，且不得同 chunk 混装。
import {
  EXTRA_ROUTE_RULES,
  LIBRARY_KEYS,
  PAGE_KEYS,
  PAGE_RULES,
  type AssetSize,
  type BundleAnalysis,
  type LibraryKey,
} from './bundle-types.ts';

function filesWithLibrary(
  analysis: BundleAnalysis,
  closure: readonly string[],
  library: LibraryKey,
): string[] {
  return closure.filter((file) => analysis.chunks[file]?.libraries[library]);
}

function pageViolation(
  scope: string,
  closure: readonly string[],
  rules: Record<LibraryKey, boolean>,
  analysis: BundleAnalysis,
): string[] {
  const violations: string[] = [];
  const names: Record<LibraryKey, string> = { recharts: 'Recharts', codemirror: 'CodeMirror' };
  for (const library of LIBRARY_KEYS) {
    if (rules[library]) continue;
    for (const file of filesWithLibrary(analysis, closure, library)) {
      violations.push(`${scope} 首屏静态闭包包含 ${names[library]}：public/assets/${file}`);
    }
  }
  return violations;
}

export function validateAttribution(analysis: BundleAnalysis): string[] {
  const violations: string[] = [];
  for (const [file, chunk] of Object.entries(analysis.chunks)) {
    if (chunk.libraries.recharts && chunk.libraries.codemirror) {
      violations.push(`chunk 同时包含 Recharts 与 CodeMirror：public/assets/${file}`);
    }
  }
  violations.push(
    ...pageViolation(
      '入口',
      analysis.entryClosure,
      { recharts: false, codemirror: false },
      analysis,
    ),
  );
  for (const key of PAGE_KEYS) {
    violations.push(
      ...pageViolation(`页面 ${key}`, analysis.pages[key].closure, PAGE_RULES[key], analysis),
    );
  }
  for (const [key, closure] of Object.entries(analysis.extraRoutes)) {
    const rules = EXTRA_ROUTE_RULES[key];
    if (rules) violations.push(...pageViolation(`路由 ${key}`, closure, rules, analysis));
  }
  return violations;
}

export function sumSizes(analysis: BundleAnalysis, files: readonly string[]): AssetSize {
  let raw = 0;
  let gzip = 0;
  for (const file of files) {
    const size = analysis.sizes[file];
    if (!size) throw new Error(`缺少资源体积：public/assets/${file}`);
    raw += size.raw;
    gzip += size.gzip;
  }
  return { raw, gzip };
}
