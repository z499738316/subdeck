// 首屏 bundle 基线共享类型与归属规则（纯类型/常量，无 I/O 依赖）。
export type LibraryKey = 'recharts' | 'codemirror';
export type PageKey =
  'login' | 'resources' | 'aggregates' | 'logs' | 'mcp' | 'settings' | 'ai-workbench';

export interface LibraryFlags {
  recharts: boolean;
  codemirror: boolean;
}

export interface AssetSize {
  raw: number;
  gzip: number;
}

export interface ChunkMeta {
  staticImports: string[];
  dynamicImports: string[];
  libraries: LibraryFlags;
}

export interface PageClosure {
  closure: string[];
  css: string[];
}

export interface BundleAnalysis {
  entryClosure: string[];
  entryCss: string[];
  pages: Record<PageKey, PageClosure>;
  extraRoutes: Record<string, string[]>;
  chunks: Record<string, ChunkMeta>;
  libraryChunks: Record<LibraryKey, string[]>;
  sizes: Record<string, AssetSize>;
}

export interface IndexAssets {
  entry: string;
  modulepreloads: string[];
  stylesheets: string[];
}

export const LIBRARY_KEYS: readonly LibraryKey[] = ['recharts', 'codemirror'];
export const PAGE_KEYS: readonly PageKey[] = [
  'login',
  'resources',
  'aggregates',
  'logs',
  'mcp',
  'settings',
  'ai-workbench',
];

// 日志默认流量页确实渲染图表，允许 Recharts；其余各页与入口首屏禁止两库静态进入
// （AI 工作台图表走懒加载 chunk，首屏闭包不含两库）。
// 编辑器页（额外校验）允许 CodeMirror，但不得被 Recharts 拖入。
export const PAGE_RULES: Record<PageKey, Record<LibraryKey, boolean>> = {
  login: { recharts: false, codemirror: false },
  resources: { recharts: false, codemirror: false },
  aggregates: { recharts: false, codemirror: false },
  logs: { recharts: true, codemirror: false },
  mcp: { recharts: false, codemirror: false },
  settings: { recharts: false, codemirror: false },
  'ai-workbench': { recharts: false, codemirror: false },
};

export const EXTRA_ROUTE_RULES: Record<string, Record<LibraryKey, boolean>> = {
  editor: { recharts: false, codemirror: true },
  profileEditor: { recharts: false, codemirror: true },
};
