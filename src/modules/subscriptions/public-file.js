/*
 * `/opml/<slug>.xml`、`/raw/<slug>.txt` 文件聚合公开响应。
 *
 * 只按 kind=file 聚合解析；路径里的格式必须与 config.format 一致，否则 404。
 * 停用/不存在/token 错误统一 404（sendText no-store），生成失败 502 通用文案；
 * 200/304/HEAD/CORS 与其它聚合共用 sendPublicContent。
 */
import { buildFileAggregateContent, findAggregateBySlugAndKind } from '../../aggregates.js';
import { sendPublicContent } from '../../http/public-content.js';
import { getPublicAggregate } from './public-access.js';

export function createPublicFileHandlers({ sendText, logError, setAccessContext }) {
  async function serveFileAggregate(req, res, slug, format, query) {
    const aggregate = findAggregateBySlugAndKind(slug, 'file');
    if (!aggregate || aggregate.config?.format !== format) return false;
    setAccessContext(res, {
      kind: 'file',
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: format,
    });
    const allowed = getPublicAggregate(req, slug, query, 'file');
    if (!allowed) {
      sendText(res, 404, 'Not Found');
      return true;
    }
    try {
      const built = buildFileAggregateContent(allowed);
      const headers = {
        'X-SubDeck-Mode': 'file-aggregate',
        'X-SubDeck-Format': format,
        'Last-Modified': new Date(allowed.updatedAt).toUTCString(),
      };
      if (built.partial) headers['X-SubDeck-Partial'] = '1';
      sendPublicContent(req, res, built.content, built.contentType, headers);
    } catch (err) {
      logError(`[file-aggregate] 「${allowed.name}」生成失败:`, err.message);
      sendText(res, 502, 'File Aggregate Unavailable');
    }
    return true;
  }

  return { serveFileAggregate };
}
