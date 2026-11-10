export type CopyResult = { ok: true } | { ok: false; reason: string };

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

export async function copyText(value: string): Promise<CopyResult> {
  if (!value) return { ok: false, reason: '没有可复制的内容' };
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return { ok: true };
    }
  } catch {
    /* 权限失败时走兜底 */
  }
  if (fallbackCopy(value)) return { ok: true };
  return { ok: false, reason: '复制失败，请检查浏览器剪贴板权限' };
}
