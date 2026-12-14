// 零依赖导入环检查：扫描仓库内 ESM/TS 源码的相对导入，建图后用 Tarjan 找强连通分量。
// 支持：静态 import（含副作用 import）、export ... from、字面量动态 import()、web 的 `@/` 别名。
// 忽略：import type / export type（编译期擦除）、裸包名、非字面量动态 import、注释里以 * 开头的行。
import fs from 'node:fs';
import path from 'node:path';

export type ImportGraph = Map<string, string[]>;
export interface ImportCycle {
  files: string[];
  chain: string[];
}
export interface CycleReport {
  fileCount: number;
  cycles: ImportCycle[];
}

export const DEFAULT_ROOTS = ['server.ts', 'src', 'scripts', 'web/src'];
const SOURCE_EXT = /\.(js|mjs|cjs|ts|tsx)$/;
const RESOLVE_EXTS = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx'];
const INDEX_FILES = ['index.js', 'index.mjs', 'index.ts', 'index.tsx'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);
const ALIASES = [{ prefix: '@/', target: 'web/src/' }];

const STATIC_FROM = /^[ \t]*(import|export)\b([^;'"]*?)\bfrom\s*(['"])([^'"\n]+)\3/gm;
const SIDE_EFFECT = /(?:^|[;\n])[ \t]*import\s*(['"])([^'"\n]+)\1/g;
const DYNAMIC = /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/g;

function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && SOURCE_EXT.test(entry.name)) out.push(full);
  }
}

export function listSourceFiles(cwd: string, roots: readonly string[] = DEFAULT_ROOTS): string[] {
  const out: string[] = [];
  for (const root of roots) {
    const full = path.join(cwd, root);
    if (!fs.existsSync(full)) continue;
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE_EXT.test(full)) out.push(full);
  }
  return [...new Set(out)].sort();
}

export function extractSpecifiers(source: string): string[] {
  const specs: string[] = [];
  for (const match of source.matchAll(STATIC_FROM)) {
    if (/^\s*type\b/.test(match[2])) continue;
    specs.push(match[4]);
  }
  for (const match of source.matchAll(SIDE_EFFECT)) specs.push(match[2]);
  for (const match of source.matchAll(DYNAMIC)) specs.push(match[2]);
  return specs;
}

function resolveCandidate(base: string, files: Set<string>): string | null {
  for (const ext of RESOLVE_EXTS) {
    if (files.has(base + ext)) return base + ext;
  }
  // TS 源码里 `./x.js` 指向 `./x.ts` 的写法。
  const stripped = base.replace(/\.(js|mjs|cjs)$/, '');
  if (stripped !== base) {
    for (const ext of ['.ts', '.tsx']) if (files.has(stripped + ext)) return stripped + ext;
  }
  for (const index of INDEX_FILES) {
    const candidate = path.join(base, index);
    if (files.has(candidate)) return candidate;
  }
  return null;
}

export function resolveSpecifier(
  cwd: string,
  fromFile: string,
  spec: string,
  files: Set<string>,
): string | null {
  const alias = ALIASES.find((item) => spec.startsWith(item.prefix));
  let base;
  if (alias) base = path.join(cwd, alias.target, spec.slice(alias.prefix.length));
  else if (spec.startsWith('./') || spec.startsWith('../')) {
    base = path.resolve(path.dirname(fromFile), spec);
  } else return null;
  return resolveCandidate(base.split('?')[0], files);
}

// sources：绝对路径 -> 源码文本；分层检查用它从 base 版本（git 对象）建图。
export function buildGraphFromSources(cwd: string, sources: Map<string, string>): ImportGraph {
  const list = [...sources.keys()].sort();
  const files = new Set(list);
  const graph: ImportGraph = new Map();
  for (const file of list) {
    const deps = new Set<string>();
    for (const spec of extractSpecifiers(sources.get(file) ?? '')) {
      const target = resolveSpecifier(cwd, file, spec, files);
      if (target) deps.add(target);
    }
    graph.set(file, [...deps].sort());
  }
  return graph;
}

export function buildImportGraph(
  cwd: string,
  roots: readonly string[] = DEFAULT_ROOTS,
): ImportGraph {
  const sources = new Map();
  for (const file of listSourceFiles(cwd, roots)) sources.set(file, fs.readFileSync(file, 'utf8'));
  return buildGraphFromSources(cwd, sources);
}

// Tarjan 强连通分量（迭代实现，避免深图爆栈）。
function popStack(stack: string[]): string {
  const value = stack.pop();
  if (value === undefined) throw new Error('Tarjan 栈为空');
  return value;
}

function stronglyConnected(graph: ImportGraph): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  for (const start of graph.keys()) {
    if (index.has(start)) continue;
    const work = [{ node: start, next: 0 }];
    index.set(start, counter);
    low.set(start, counter++);
    stack.push(start);
    onStack.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const deps = graph.get(frame.node) || [];
      if (frame.next < deps.length) {
        const dep = deps[frame.next++];
        if (!index.has(dep)) {
          index.set(dep, counter);
          low.set(dep, counter++);
          stack.push(dep);
          onStack.add(dep);
          work.push({ node: dep, next: 0 });
        } else if (onStack.has(dep)) {
          low.set(frame.node, Math.min(low.get(frame.node) ?? 0, index.get(dep) ?? 0));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].node;
        low.set(parent, Math.min(low.get(parent) ?? 0, low.get(frame.node) ?? 0));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        let member: string;
        do {
          member = popStack(stack);
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.node);
        components.push(component);
      }
    }
  }
  return components;
}

// 在分量内用 BFS 找一条从首个节点回到自身的最短链，作为可读的报错样例。
function sampleCycle(graph: ImportGraph, component: string[]): string[] {
  const members = new Set(component);
  const start = [...component].sort()[0];
  const prev = new Map<string, string | null>([[start, null]]);
  const queue: string[] = [start];
  while (queue.length) {
    const node = queue.shift();
    if (node === undefined) break;
    for (const dep of graph.get(node) || []) {
      if (!members.has(dep)) continue;
      if (dep === start) {
        const chain = [start];
        let cur: string = node;
        while (cur !== start) {
          chain.splice(1, 0, cur);
          const parent = prev.get(cur);
          if (parent === null || parent === undefined) break;
          cur = parent;
        }
        return [...chain, start];
      }
      if (!prev.has(dep)) {
        prev.set(dep, node);
        queue.push(dep);
      }
    }
  }
  return [start, start];
}

export function findImportCycles(
  cwd: string,
  roots: readonly string[] = DEFAULT_ROOTS,
): CycleReport {
  const graph = buildImportGraph(cwd, roots);
  const rel = (file: string): string => toPosix(path.relative(cwd, file));
  const cycles = stronglyConnected(graph)
    .filter((c) => c.length > 1 || (graph.get(c[0]) || []).includes(c[0]))
    .map((c) => ({ files: c.map(rel).sort(), chain: sampleCycle(graph, c).map(rel) }))
    .sort((a, b) => a.files[0].localeCompare(b.files[0]));
  return { fileCount: graph.size, cycles };
}

export function formatCycleReport({ fileCount, cycles }: CycleReport): {
  ok: boolean;
  text: string;
} {
  if (!cycles.length)
    return { ok: true, text: `导入环检查通过：扫描 ${fileCount} 个文件，0 个导入环。` };
  const lines = [`导入环检查未通过：扫描 ${fileCount} 个文件，发现 ${cycles.length} 个导入环。`];
  for (const cycle of cycles) lines.push(`  ${cycle.chain.join(' -> ')}`);
  return { ok: false, text: lines.join('\n') };
}
