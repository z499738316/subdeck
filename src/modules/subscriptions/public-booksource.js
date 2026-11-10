import { buildBookSourceAggregateContent } from '../../aggregates.js';
import { sendPublicContent } from '../../http/public-content.js';

/*
 * `/booksource/<slug>.json` 公开响应。
 *
 * 书源聚合生成保留根级 src/aggregates.js；鉴权与聚合优先/回落由路由层处理，
 * 这里只负责响应头与失败文案（与迁移前一致）。
 */
export function createPublicBookSourceHandlers({ sendText, logError }) {
  async function sendBookSourceAggregateContent(req, res, aggregate) {
    try {
      const result = buildBookSourceAggregateContent(aggregate);
      const headers = {
        'X-SubDeck-Mode': 'book-source-aggregate',
        'X-SubDeck-Book-Sources': String(result.stats.bookSources),
        'X-SubDeck-Skipped': String(result.stats.skipped),
      };
      if (result.lastModified) {
        headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
      }
      sendPublicContent(req, res, result.content, result.contentType, headers);
    } catch (err) {
      logError(`[book-source-aggregate] 「${aggregate.name}」生成失败:`, err.message);
      sendText(res, 502, 'Book Source Aggregate Unavailable');
    }
  }

  return { sendBookSourceAggregateContent };
}
