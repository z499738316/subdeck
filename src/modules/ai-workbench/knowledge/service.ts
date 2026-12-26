/*
 * 知识块服务（Phase 1 批次 3）：构建（幂等）与只读检索（工具与管理接口共用同一函数，T15-01）。
 * 未就绪返回「知识库准备中」失败信封语义（ready=false），不回退旧版本（T15-03）。
 */
import { buildKnowledge, searchKnowledge, type BuildReport, type KnowledgeHit } from './builder.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface KnowledgeSearchResult {
  ready: boolean;
  message: string;
  hits: Array<{ docPath: string; title: string; snippet: string; version: string }>;
}

export interface KnowledgeService {
  build(now?: number): BuildReport;
  search(query: string): KnowledgeSearchResult;
  isReady(): boolean;
}

export function createKnowledgeService(deps: {
  db: PlatformDatabase;
  repoRoot: string;
  docs: Array<{ docPath: string; text: string }>;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  now?: () => number;
}): KnowledgeService {
  const now = deps.now ?? Date.now;
  const warn = deps.warn ?? (() => {});
  return {
    build: (current?: number) =>
      buildKnowledge(deps.db, deps.repoRoot, deps.docs, current ?? now(), warn),
    search(query: string): KnowledgeSearchResult {
      const result = searchKnowledge(deps.db, query);
      if (!result.ready) {
        return { ready: false, message: '知识库准备中', hits: [] };
      }
      if (result.hits.length === 0) {
        return { ready: true, message: '未找到', hits: [] };
      }
      return {
        ready: true,
        message: `命中 ${result.hits.length} 条`,
        hits: result.hits.map((hit: KnowledgeHit) => ({
          docPath: hit.docPath,
          title: hit.title,
          snippet: hit.snippet,
          version: hit.version,
        })),
      };
    },
    isReady: () => searchKnowledge(deps.db, '配置').ready,
  };
}
