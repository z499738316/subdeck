// 首屏 bundle 产物分析纯逻辑：解析 public/index.html 与 public/assets/*.js 的静态/动态 import 图，
// 识别 Recharts/CodeMirror 归属并划分入口与六页首屏闭包。只读文件，不写盘、不打印绝对路径。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  LIBRARY_KEYS,
  PAGE_KEYS,
  type AssetSize,
  type BundleAnalysis,
  type ChunkMeta,
  type IndexAssets,
  type LibraryFlags,
  type LibraryKey,
  type PageClosure,
  type PageKey,
} from './bundle-types.ts';

export type {
  AssetSize,
  BundleAnalysis,
  ChunkMeta,
  IndexAssets,
  LibraryFlags,
  LibraryKey,
  PageClosure,
  PageKey,
} from './bundle-types.ts';
export { EXTRA_ROUTE_RULES, LIBRARY_KEYS, PAGE_KEYS, PAGE_RULES } from './bundle-types.ts';

const LIBRARY_MARKERS: Record<LibraryKey, RegExp[]> = {
  recharts: [
    /recharts-(?:wrapper|surface|layer|responsive-container|tooltip)/,
    /rechartsEventEmitter/,
  ],
  codemirror: [/@codemirror\//, /\bcm-editor\b/, /\bcm-content\b/, /\bcm-scroller\b/, /CodeMirror/],
};

const PAGE_PATTERNS: Record<PageKey, RegExp[]> = {
  login: [/^login-page-.*\.js$/],
  resources: [/^resources-page-.*\.js$/],
  aggregates: [/^aggregates-page-.*\.js$/],
  logs: [/^logs-page-.*\.js$/],
  mcp: [/^resources-page-.*\.js$/, /^mcp-resources-view-.*\.js$/],
  settings: [/^settings-page-.*\.js$/],
  'ai-workbench': [/^ai-workbench-page-.*\.js$/],
};

const EXTRA_ROUTE_PATTERNS: Record<string, RegExp> = {
  editor: /^resource-editor-route-.*\.js$/,
  profileEditor: /^profile-editor-page-.*\.js$/,
};

const STATIC_IMPORT_RE = /(?:from|import)\s*["']\.\/([^"']+)["']/g;
const DYNAMIC_IMPORT_RE = /import\(\s*[`"']\.\/([^`"']+)[`"']\s*\)/g;

interface InternalChunk extends ChunkMeta {
  file: string;
  source: string;
}

interface InternalChunkGraph {
  chunks: Map<string, InternalChunk>;
  entry: string;
  entryClosure: Set<string>;
  modulepreloads: string[];
  stylesheets: string[];
}

export function normalizeAssetName(ref: string): string {
  const clean = String(ref || '').split(/[?#]/)[0] || '';
  return clean.split('/').pop() || '';
}

export function detectLibraries(source: string): LibraryFlags {
  return {
    recharts: LIBRARY_MARKERS.recharts.some((pattern) => pattern.test(source)),
    codemirror: LIBRARY_MARKERS.codemirror.some((pattern) => pattern.test(source)),
  };
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`));
  return match ? match[1] : null;
}

export function parseIndexHtml(html: string): IndexAssets {
  const scriptTag = (html.match(/<script\b[^>]*>/g) ?? []).find(
    (tag) => /\btype\s*=\s*["']module["']/.test(tag) && /\bsrc\s*=/.test(tag),
  );
  const entrySrc = scriptTag ? attr(scriptTag, 'src') : null;
  if (!entrySrc) throw new Error('public/index.html 缺少入口 module script');
  if (/^(?:https?:)?\/\//i.test(entrySrc))
    throw new Error('public/index.html 入口脚本必须是同源资源');
  const modulepreloads: string[] = [];
  const stylesheets: string[] = [];
  for (const tag of html.match(/<link\b[^>]*>/g) ?? []) {
    const rel = attr(tag, 'rel') || '';
    const href = attr(tag, 'href') || '';
    if (!href) continue;
    if (rel.split(/\s+/).includes('modulepreload') && /\.js$/i.test(href)) {
      modulepreloads.push(normalizeAssetName(href));
    }
    if (rel.split(/\s+/).includes('stylesheet') && /\.css$/i.test(href)) {
      stylesheets.push(normalizeAssetName(href));
    }
  }
  return { entry: normalizeAssetName(entrySrc), modulepreloads, stylesheets };
}

function matchAllUnique(source: string, pattern: RegExp, group: number): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(pattern)) {
    if (match[group]) found.add(match[group]);
  }
  return [...found];
}

function loadChunk(root: string, file: string): InternalChunk {
  let source: string;
  try {
    source = fs.readFileSync(path.join(root, 'public', 'assets', file), 'utf8');
  } catch {
    throw new Error(`无法读取构建产物：public/assets/${file}`);
  }
  return {
    file,
    source,
    staticImports: matchAllUnique(source, STATIC_IMPORT_RE, 1),
    dynamicImports: matchAllUnique(source, DYNAMIC_IMPORT_RE, 1),
    libraries: detectLibraries(source),
  };
}

function loadChunks(root: string): Map<string, InternalChunk> {
  const dir = path.join(root, 'public', 'assets');
  if (!fs.existsSync(dir)) throw new Error('缺少 public/assets，请先运行 npm run build:web');
  const chunks = new Map<string, InternalChunk>();
  for (const file of fs
    .readdirSync(dir)
    .filter((name) => /\.js$/i.test(name))
    .sort()) {
    chunks.set(file, loadChunk(root, file));
  }
  if (!chunks.size) throw new Error('public/assets 中没有 JS 产物，请先运行 npm run build:web');
  return chunks;
}

function closureOf(chunks: Map<string, InternalChunk>, starts: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...starts];
  while (stack.length) {
    const file = stack.pop();
    if (!file || seen.has(file)) continue;
    const chunk = chunks.get(file);
    if (!chunk) throw new Error(`构建产物缺少被引用 chunk：public/assets/${file}`);
    seen.add(file);
    for (const dependency of chunk.staticImports) stack.push(dependency);
  }
  return seen;
}

function preloadAssets(source: string): string[] {
  const match = source.match(/m\.f=\[([^\]]*)\]/);
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)].map((item) => normalizeAssetName(item[1]));
}

function preloadEdges(source: string): Map<string, string[]> {
  const map = preloadAssets(source);
  const imports = [...source.matchAll(DYNAMIC_IMPORT_RE)];
  const edges = new Map<string, string[]>();
  for (let index = 0; index < imports.length; index += 1) {
    const match = imports[index];
    const start = match.index ?? 0;
    const end = imports[index + 1]?.index ?? source.length;
    const segment = source.slice(start, Math.min(end, start + 800));
    const deps = segment.match(/__vite__mapDeps\(\[([^\]]*)\]\)/);
    const ids = deps
      ? deps[1]
          .split(',')
          .map((value) => Number(value.trim()))
          .filter((value) => Number.isInteger(value) && value >= 0)
      : [];
    edges.set(
      match[1],
      ids.map((id) => map[id]).filter((item): item is string => Boolean(item)),
    );
  }
  return edges;
}

function findRouteFiles(
  chunks: Map<string, InternalChunk>,
  patterns: readonly RegExp[],
  key: string,
): string[] {
  return patterns.map((pattern) => {
    const matches = [...chunks.keys()].filter((file) => pattern.test(file));
    if (matches.length !== 1) {
      throw new Error(
        `无法唯一定位 ${key} 首屏 chunk（匹配 ${pattern}，命中 ${matches.length} 个）`,
      );
    }
    return matches[0];
  });
}

function addEdgeCss(source: string, target: string, css: Set<string>): void {
  for (const asset of preloadEdges(source).get(target) ?? []) {
    if (/\.css$/i.test(asset)) css.add(asset);
  }
}

function collectPageCss(
  chunks: Map<string, InternalChunk>,
  entryFile: string,
  indexCss: readonly string[],
  files: readonly string[],
): string[] {
  const css = new Set(indexCss);
  const entry = chunks.get(entryFile);
  if (!entry) throw new Error(`构建产物缺少入口 chunk：public/assets/${entryFile}`);
  if (files[0]) addEdgeCss(entry.source, files[0], css);
  for (let index = 1; index < files.length; index += 1) {
    const previous = chunks.get(files[index - 1]);
    if (previous) addEdgeCss(previous.source, files[index], css);
  }
  return [...css].sort();
}

function collectExtraRoutes(
  chunks: Map<string, InternalChunk>,
  entryClosure: Set<string>,
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [key, pattern] of Object.entries(EXTRA_ROUTE_PATTERNS)) {
    const matches = [...chunks.keys()].filter((file) => pattern.test(file));
    if (matches.length !== 1) continue;
    const closure = closureOf(chunks, [matches[0]]);
    for (const file of entryClosure) closure.add(file);
    result[key] = [...closure].sort();
  }
  return result;
}

function sortedRecord<T>(entries: Iterable<[string, T]>): Record<string, T> {
  return Object.fromEntries([...entries].sort(([left], [right]) => left.localeCompare(right)));
}

function assetSize(root: string, file: string): AssetSize {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(root, 'public', 'assets', file));
  } catch {
    throw new Error(`无法读取构建产物：public/assets/${file}`);
  }
  return { raw: bytes.length, gzip: zlib.gzipSync(bytes, { level: 9 }).length };
}

function collectSizes(root: string, files: Set<string>): Record<string, AssetSize> {
  const sizes: Record<string, AssetSize> = {};
  for (const file of [...files].sort()) {
    sizes[file] = assetSize(root, file);
  }
  return sizes;
}

function buildGraph(root: string): {
  graph: InternalChunkGraph;
  index: IndexAssets;
} {
  const indexFile = path.join(root, 'public', 'index.html');
  if (!fs.existsSync(indexFile)) {
    throw new Error('缺少 public/index.html，请先运行 npm run build:web');
  }
  const index = parseIndexHtml(fs.readFileSync(indexFile, 'utf8'));
  const chunks = loadChunks(root);
  const entryClosure = closureOf(chunks, [index.entry, ...index.modulepreloads]);
  return {
    index,
    graph: {
      chunks,
      entry: index.entry,
      entryClosure,
      modulepreloads: index.modulepreloads,
      stylesheets: index.stylesheets,
    },
  };
}

function buildPages(graph: InternalChunkGraph): {
  pages: Record<PageKey, PageClosure>;
  extraRoutes: Record<string, string[]>;
} {
  const pages = {} as Record<PageKey, PageClosure>;
  for (const key of PAGE_KEYS) {
    const files = findRouteFiles(graph.chunks, PAGE_PATTERNS[key], key);
    const closure = closureOf(graph.chunks, files);
    for (const file of graph.entryClosure) closure.add(file);
    const css = collectPageCss(graph.chunks, graph.entry, graph.stylesheets, files);
    pages[key] = { closure: [...closure].sort(), css };
  }
  return { pages, extraRoutes: collectExtraRoutes(graph.chunks, graph.entryClosure) };
}

function collectReferencedFiles(
  graph: InternalChunkGraph,
  pages: Record<PageKey, PageClosure>,
  libraryChunks: Record<LibraryKey, string[]>,
): Set<string> {
  const files = new Set<string>(graph.entryClosure);
  for (const page of Object.values(pages)) {
    for (const file of page.closure) files.add(file);
    for (const css of page.css) files.add(css);
  }
  for (const list of Object.values(libraryChunks)) for (const file of list) files.add(file);
  for (const css of graph.stylesheets) files.add(css);
  return files;
}

export function analyzeBundle(root: string): BundleAnalysis {
  const { graph } = buildGraph(root);
  const { pages, extraRoutes } = buildPages(graph);
  const libraryChunks: Record<LibraryKey, string[]> = { recharts: [], codemirror: [] };
  const chunkMeta: Record<string, ChunkMeta> = {};
  for (const [file, chunk] of [...graph.chunks.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    chunkMeta[file] = {
      staticImports: chunk.staticImports,
      dynamicImports: chunk.dynamicImports,
      libraries: chunk.libraries,
    };
    for (const key of LIBRARY_KEYS) {
      if (chunk.libraries[key]) libraryChunks[key].push(file);
    }
  }
  const files = collectReferencedFiles(graph, pages, libraryChunks);
  const sizes = collectSizes(root, files);
  const entryCss = [...graph.stylesheets].sort();
  for (const file of [graph.entry, ...graph.modulepreloads, ...entryCss]) {
    if (!sizes[file]) throw new Error(`构建产物缺少资源：public/assets/${file}`);
  }
  return {
    entryClosure: [...graph.entryClosure].sort(),
    entryCss,
    pages,
    extraRoutes,
    chunks: sortedRecord(Object.entries(chunkMeta)),
    libraryChunks: {
      recharts: libraryChunks.recharts.sort(),
      codemirror: libraryChunks.codemirror.sort(),
    },
    sizes,
  };
}

export { sumSizes, validateAttribution } from './bundle-attribution.ts';
