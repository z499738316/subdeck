/*
 * 知识块构建与检索（Phase 1 批次 3，knowledge-plan / T15）：
 * - 来源：docs/README.md 标记 current 的文档 + AGENTS.md / DESIGN.md / README.md；docs/archive/** 不入库；
 *   路径解析后必须落在仓库 docs 目录与三个根文件之内（拒绝 `..`、绝对路径，T15-02）；
 * - 切分：按 Markdown 二级/三级标题切块；入库前脱敏扫描（凭据样式命中拒绝入库并告警，T15-03）；
 * - content_hash 判重：未变不重写；保留当前 + 上一版本，更早版本构建时清理；
 * - 检索：LIKE + 关键词打分（不引入向量库）；参数化、通配符转义；未就绪返回失败不回退旧版本；
 * - 结果片段走批次 2 工具信封（source=文档知识、trust=untrusted、随机分隔符）。
 */
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { VERSION } from '../../../infra/config.js';
import { hasSensitiveResidue, sanitizeValue } from '../../../shared/version-redaction.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** 知识版本跟随产品版本：升级后首次启动自动重建（buildKnowledgeNow 在 listen 后触发）。 */
export const KNOWLEDGE_VERSION = VERSION;
export const KNOWLEDGE_MAX_RESULTS = 5;
export const KNOWLEDGE_QUERY_MAX_CHARS = 200;
export const KNOWLEDGE_CHUNK_MAX_CHARS = 8000;
const ROOT_DOC_FILES = ['AGENTS.md', 'DESIGN.md', 'README.md'] as const;

/** 根文档清单（编译期常量）；docs 内文档由索引解析并做目录逃逸检查。 */
export const KNOWLEDGE_ROOT_FILES: readonly string[] = ROOT_DOC_FILES;

export interface KnowledgeChunkInput {
  docPath: string;
  title: string;
  content: string;
  chunkIndex: number;
}

export interface BuildReport {
  version: string;
  total: number;
  inserted: number;
  rewritten: number;
  rejected: number;
  ready: boolean;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  let nonAscii = 0;
  for (const ch of text) if (ch.charCodeAt(0) > 0x7f) nonAscii += 1;
  return nonAscii + Math.ceil((text.length - nonAscii) / 4);
}

/** 路径收窄（T15-02）：相对仓库根；拒绝绝对路径、`..` 与 docs/archive；解析后必须仍在允许根内。 */
export function isAllowedDocPath(repoRoot: string, docPath: string): boolean {
  if (path.isAbsolute(docPath) || docPath.includes('..')) return false;
  const normalized = docPath.split(path.sep).join('/');
  if (normalized.startsWith('docs/archive/')) return false;
  const allowed =
    (ROOT_DOC_FILES as readonly string[]).includes(normalized) || normalized.startsWith('docs/');
  if (!allowed) return false;
  const full = path.join(repoRoot, normalized);
  if (!existsSync(full)) return false;
  try {
    const real = realpathSync(full);
    return real.startsWith(realpathSync(repoRoot));
  } catch {
    return false;
  }
}

/** Markdown 切块：按二级/三级标题分组；标题为最近的上级标题锚点。 */
export function splitMarkdown(docPath: string, text: string): KnowledgeChunkInput[] {
  const lines = text.split('\n');
  const chunks: KnowledgeChunkInput[] = [];
  let title = docPath;
  let buffer: string[] = [];
  let index = 0;
  const flush = (): void => {
    const content = buffer.join('\n').trim();
    if (content.length === 0) return;
    for (const part of splitLong(content)) {
      chunks.push({ docPath, title, content: part, chunkIndex: index });
      index += 1;
    }
    buffer = [];
  };
  for (const line of lines) {
    const heading = /^#{2,3}\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      title = heading[1].trim().slice(0, 200);
      continue;
    }
    buffer.push(line);
  }
  flush();
  return chunks;
}

function splitLong(content: string): string[] {
  if (content.length <= KNOWLEDGE_CHUNK_MAX_CHARS) return [content];
  const parts: string[] = [];
  for (let offset = 0; offset < content.length; offset += KNOWLEDGE_CHUNK_MAX_CHARS) {
    parts.push(content.slice(offset, offset + KNOWLEDGE_CHUNK_MAX_CHARS));
  }
  return parts;
}

/** 凭据样式扫描（与公开树检查同族；命中拒绝入库，T15-03）。导出供导出/反馈清洗链复用（不新增第四份）。 */
export const CREDENTIAL_PATTERN =
  /(?:^|[^A-Za-z])sk-|\bpat_|\bspt_|\bhk_|\bBearer\s+\w|\btoken=[A-Za-z0-9]|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export function chunkBlocked(content: string): boolean {
  return CREDENTIAL_PATTERN.test(content) || hasSensitiveResidue(content);
}

/** 全量构建（幂等；失败只关失败块；拒绝率超阈值或当前版本 0 块即未就绪）。 */
interface ChunkStats {
  inserted: number;
  rewritten: number;
  rejected: number;
  total: number;
}

function ingestChunk(
  db: PlatformDatabase,
  chunk: KnowledgeChunkInput,
  version: string,
  now: number,
  warn: (message: string, fields?: Record<string, unknown>) => void,
  stats: ChunkStats,
): void {
  stats.total += 1;
  const sanitized = String(sanitizeValue(chunk.content));
  if (chunkBlocked(chunk.content) || chunkBlocked(sanitized)) {
    stats.rejected += 1;
    warn('知识块含密钥样式或敏感残留，拒绝入库', {
      docPath: chunk.docPath,
      chunk: chunk.chunkIndex,
    });
    return;
  }
  const hash = sha256(sanitized);
  const existing = db
    .prepare(
      'SELECT content_hash FROM ai_workbench_knowledge_chunks WHERE doc_path = ? AND doc_version = ? AND chunk_index = ?',
    )
    .get(chunk.docPath, version, chunk.chunkIndex) as { content_hash: string } | undefined;
  if (existing?.content_hash === hash) return;
  db.prepare(
    `INSERT INTO ai_workbench_knowledge_chunks
       (doc_path, doc_version, chunk_index, title, content, content_hash, token_count, built_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(doc_path, doc_version, chunk_index) DO UPDATE SET
       title = excluded.title, content = excluded.content,
       content_hash = excluded.content_hash, token_count = excluded.token_count,
       built_at = excluded.built_at`,
  ).run(
    chunk.docPath,
    version,
    chunk.chunkIndex,
    chunk.title,
    sanitized,
    hash,
    estimateTokens(sanitized),
    now,
  );
  if (existing) stats.rewritten += 1;
  else stats.inserted += 1;
}

/** 全量构建（幂等；失败只关失败块；拒绝率超阈值或当前版本 0 块即未就绪）。 */
export function buildKnowledge(
  db: PlatformDatabase,
  repoRoot: string,
  docs: Array<{ docPath: string; text: string }>,
  now: number,
  warn: (message: string, fields?: Record<string, unknown>) => void = () => {},
  version: string = KNOWLEDGE_VERSION,
): BuildReport {
  const stats: ChunkStats = { inserted: 0, rewritten: 0, rejected: 0, total: 0 };
  const seen: Array<{ docPath: string; chunkIndex: number }> = [];
  for (const doc of docs) {
    if (!isAllowedDocPath(repoRoot, doc.docPath)) {
      warn('知识块来源路径不在允许清单内，拒绝入库', { docPath: doc.docPath });
      stats.rejected += 1;
      continue;
    }
    for (const chunk of splitMarkdown(doc.docPath, doc.text)) {
      seen.push({ docPath: chunk.docPath, chunkIndex: chunk.chunkIndex });
      ingestChunk(db, chunk, version, now, warn, stats);
    }
  }
  pruneStale(db, version, seen);
  const currentCount = db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks WHERE doc_version = ?')
    .get(version) as { n: number };
  const ready = Number(currentCount.n) > 0 && stats.rejected / Math.max(1, stats.total) < 0.5;
  return {
    version,
    total: stats.total,
    inserted: stats.inserted,
    rewritten: stats.rewritten,
    rejected: stats.rejected,
    ready,
  };
}

/** 版本轮换：保留当前 + 上一版本；本轮未见的当前版本块清理。 */
function pruneStale(
  db: PlatformDatabase,
  version: string,
  seen: Array<{ docPath: string; chunkIndex: number }>,
): void {
  const keyOf = (item: { docPath: string; chunkIndex: number }): string =>
    `${item.docPath}#${item.chunkIndex}`;
  const keys = new Set(seen.map(keyOf));
  const stale = (
    db
      .prepare(
        'SELECT id, doc_path, chunk_index FROM ai_workbench_knowledge_chunks WHERE doc_version = ?',
      )
      .all(version) as Array<{ id: number; doc_path: string; chunk_index: number }>
  ).filter((row) => !keys.has(`${row.doc_path}#${row.chunk_index}`));
  for (const row of stale) {
    db.prepare('DELETE FROM ai_workbench_knowledge_chunks WHERE id = ?').run(row.id);
  }
  const versions = db
    .prepare(
      'SELECT DISTINCT doc_version FROM ai_workbench_knowledge_chunks ORDER BY doc_version DESC',
    )
    .all() as Array<{ doc_version: string }>;
  for (const item of versions.slice(2)) {
    db.prepare('DELETE FROM ai_workbench_knowledge_chunks WHERE doc_version = ?').run(
      item.doc_version,
    );
  }
}

export interface KnowledgeHit {
  docPath: string;
  title: string;
  snippet: string;
  version: string;
  score: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 检索（当前版本；关键词打分；参数化 + LIKE 转义，T15-04）。 */
export function searchKnowledge(
  db: PlatformDatabase,
  query: string,
  version: string = KNOWLEDGE_VERSION,
): { ready: boolean; hits: KnowledgeHit[] } {
  const trimmed = query.trim().slice(0, KNOWLEDGE_QUERY_MAX_CHARS);
  const currentCount = db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks WHERE doc_version = ?')
    .get(version) as { n: number };
  if (Number(currentCount.n) === 0) return { ready: false, hits: [] };
  const terms = trimmed
    .split(/\s+/)
    .filter((term) => term.length >= 2)
    .slice(0, 6);
  if (terms.length === 0) return { ready: true, hits: [] };
  const candidates = db
    .prepare(
      `SELECT doc_path, title, content FROM ai_workbench_knowledge_chunks
        WHERE doc_version = ? AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
        ORDER BY chunk_index LIMIT 200`,
    )
    .all(version, `%${escapeLike(terms[0])}%`, `%${escapeLike(terms[0])}%`) as Array<{
    doc_path: string;
    title: string;
    content: string;
  }>;
  const hits: KnowledgeHit[] = [];
  for (const row of candidates) {
    const haystack = `${row.title}\n${row.content}`;
    let score = 0;
    for (const term of terms) {
      if (row.title.includes(term)) score += 3;
      const occurrences = haystack.split(term).length - 1;
      score += Math.min(4, occurrences);
    }
    if (score > 0) {
      hits.push({
        docPath: row.doc_path,
        title: row.title,
        snippet: row.content.slice(0, 600),
        version,
        score,
      });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return { ready: true, hits: hits.slice(0, KNOWLEDGE_MAX_RESULTS) };
}

/** 读取仓库文档作为知识块来源（根文档 + docs/** 现行文档；docs/archive 排除，T15-02）。 */
export function loadKnowledgeDocs(repoRoot: string): Array<{ docPath: string; text: string }> {
  const docs: Array<{ docPath: string; text: string }> = [];
  for (const rootFile of ROOT_DOC_FILES) {
    const full = path.join(repoRoot, rootFile);
    if (!existsSync(full)) continue;
    try {
      docs.push({ docPath: rootFile, text: readFileSync(full, 'utf8') });
    } catch {
      /* 缺文件即跳过，不静默建空库（ready 由入库结果判定） */
    }
  }
  const docsRoot = path.join(repoRoot, 'docs');
  if (existsSync(docsRoot)) {
    for (const entry of readdirSync(docsRoot, { recursive: true })) {
      const rel = String(entry).split(path.sep).join('/');
      if (!rel.endsWith('.md')) continue;
      const docPath = `docs/${rel}`;
      if (docPath.startsWith('docs/archive/')) continue;
      try {
        docs.push({ docPath, text: readFileSync(path.join(docsRoot, rel), 'utf8') });
      } catch {
        /* 读取失败跳过该文档 */
      }
    }
  }
  return docs;
}
