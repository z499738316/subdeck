/**
 * 小型文本工具：HTML 解码、正文提取与 CMS 特征识别。
 *
 * 从旧 src/ai-tools.js 原样搬运，行为保持不变。
 */
export function clipText(value: unknown, max: number): string {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n…（内容已截断，共 ${text.length} 字符）`;
}

export function decodeHtmlEntities(value: unknown): string {
  return String(value ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

export function htmlToText(html: unknown): string {
  const text = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|table|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(text)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractTitle(html: unknown): string {
  const match = String(html ?? '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (match) {
    const title = decodeHtmlEntities(htmlToText(match[1])).replace(/\s+/g, ' ').trim();
    if (title) return title.slice(0, 200);
  }
  const og = String(html ?? '').match(
    /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i,
  );
  return og ? decodeHtmlEntities(og[1]).slice(0, 200) : '';
}

export function detectCms(html: unknown): string[] {
  const source = String(html ?? '');
  const hits: string[] = [];
  const signatures: Array<[string, RegExp]> = [
    ['苹果CMS / maccms', /maccms|mac_cms|苹果cms|苹果 CMS/i],
    ['苹果CMS V10 采集接口', /provide\/vod|api\.php\/provide/i],
    ['海洋CMS / seacms', /seacms|海洋cms|海洋 CMS/i],
    ['DedeCMS', /dedecms|dede\//i],
    ['WordPress', /wp-content|wordpress/i],
    ['Discuz', /discuz/i],
  ];
  for (const [name, re] of signatures) {
    if (re.test(source)) hits.push(name);
  }
  return hits;
}
