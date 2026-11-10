import { getPublicFamilyStatusPage } from '../../family.js';
import { sendPublicContent } from '../../http/public-content.js';
import { publicToken } from './public-access.js';

/*
 * `/status/<slug>` 家庭状态页公开响应。
 *
 * 页面渲染与鉴权判断保留根级 src/family.js；这里只负责访问日志上下文、
 * CSP/noindex 响应头与 404 文案。
 */
export function createPublicFamilyHandlers({ sendText, trackAccess, setAccessContext }) {
  async function handlePublicFamilyStatus(req, res, slug, query) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'family',
      targetType: 'family_status',
      slug,
    });
    const html = getPublicFamilyStatusPage(slug, publicToken(req, query));
    if (!html) {
      sendText(res, 404, 'Not Found');
      return;
    }
    setAccessContext(res, { targetName: slug });
    sendPublicContent(req, res, html, 'text/html; charset=utf-8', {
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    });
  }

  return { handlePublicFamilyStatus };
}
