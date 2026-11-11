export type CopyResult = { ok: true } | { ok: false; reason: string };

export interface CopyOptions {
  /**
   * 受保护内容（含访问密钥的链接）：Clipboard API 不可用时不再降级到
   * textarea + execCommand，避免明文 token 短暂进入 DOM/选区。
   */
  sensitive?: boolean;
}

function fallbackCopy(value: string): boolean {
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok: boolean;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

export async function copyText(value: string, options: CopyOptions = {}): Promise<CopyResult> {
  if (!value) return { ok: false, reason: '没有可复制的内容' };
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return { ok: true };
    }
  } catch {
    /* 权限失败：公开内容继续走兜底；受保护内容不落 DOM，直接报权限失败。 */
  }
  if (!options.sensitive && fallbackCopy(value)) return { ok: true };
  return { ok: false, reason: '复制失败，请检查浏览器剪贴板权限' };
}
