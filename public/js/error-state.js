import { escapeHtml, icon } from './ui.js';

/*
 * 1.30.0 · 通用错误条与下载工具（W0 底座）
 *
 * - errorMessageFor：只把状态码/异常类别映射为中文，绝不拼接 URL、token、
 *   堆栈或服务端原文，避免错误条泄露敏感信息。
 * - errorBannerHtml：统一的 .grid-note.error.list-error 结构，按钮通过
 *   data-retry-part 交给调用方做局部重试。
 * - downloadResponse：读取 Content-Disposition 文件名并触发浏览器下载；
 *   内容只以 Blob 传递，不插入 DOM，也不自行拼接导出内容。
 */

const STATUS_REASONS = new Map([
  [400, '请求参数有误（400）'],
  [401, '登录已失效'],
  [403, '没有权限（403）'],
  [404, '接口不存在（404）'],
  [409, '状态冲突（409）'],
  [413, '内容过大（413）'],
  [429, '请求过于频繁（429）'],
  [500, '服务器错误（500）'],
  [502, '网关错误（502）'],
  [503, '服务暂不可用（503）'],
  [504, '网关超时（504）'],
]);

export function errorMessageFor(err) {
  if (!err) return '未知错误';
  const status = Number(err.status) || 0;
  if (status === 401) return STATUS_REASONS.get(401);
  if (STATUS_REASONS.has(status)) return STATUS_REASONS.get(status);
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return '请求超时';
  if (status >= 500) return `服务器错误（${status}）`;
  if (status >= 400) return `请求失败（${status}）`;
  if (err instanceof TypeError) return '网络连接失败，请检查网络';
  return '加载失败，请稍后重试';
}

export function errorBannerHtml({
  part = '',
  title = '加载失败',
  message = '',
  detail = '',
  retryLabel = '重试',
  testId = '',
  showRetry = true,
} = {}) {
  const testIdAttr = testId ? ` data-testid="${escapeHtml(testId)}"` : '';
  const retryPart = part ? ` data-retry-part="${escapeHtml(part)}"` : '';
  const detailHtml = detail
    ? `<small class="list-error-detail">${escapeHtml(detail)}</small>`
    : '';
  return `<div class="grid-note error list-error" role="alert"${testIdAttr}>
    <span class="grid-note-icon">${icon('alert', 17)}</span>
    <span class="grid-note-text">
      <strong>${escapeHtml(title)}</strong>
      <small class="list-error-message">${escapeHtml(message)}</small>
      ${detailHtml}
    </span>
    ${
      showRetry
        ? `<span class="list-error-actions"><button type="button" class="btn small ghost"${retryPart}>${escapeHtml(retryLabel)}</button></span>`
        : ''
    }
  </div>`;
}

/** 从 Content-Disposition 解析文件名；支持 RFC 5987 filename*。 */
export function filenameFromDisposition(value, fallback = 'download.bin') {
  const header = String(value || '');
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (encoded) {
    try {
      return sanitizeFilename(decodeURIComponent(encoded[1].trim()), fallback);
    } catch {
      /* 损坏的 filename* 回退普通 filename */
    }
  }
  const plain = header.match(/filename="?([^";]+)"?/i);
  if (plain) return sanitizeFilename(plain[1].trim(), fallback);
  return sanitizeFilename(fallback, 'download.bin');
}

function sanitizeFilename(value, fallback) {
  const cleaned = String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .trim();
  return cleaned || fallback;
}

/** 触发下载；返回 { filename, bytes }。不把响应内容写入页面。 */
export async function downloadResponse(response, fallbackName = 'download.bin') {
  if (!response || !response.ok) {
    const error = new Error('下载失败');
    error.status = response?.status || 0;
    throw error;
  }
  const blob = await response.blob();
  const filename = filenameFromDisposition(
    response.headers.get('content-disposition') || '',
    fallbackName
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { filename, bytes: blob.size };
}
