import { z } from 'zod';
import type { SettingsResponse } from '@/lib/contracts/generated';

export const PUBLIC_BASE_INVALID_MESSAGE =
  '请填写完整的 http(s) 地址，不能包含查询参数、锚点或账号密码。';

const PUBLIC_SOURCE_LABELS: Record<string, string> = {
  configured: '手动配置',
  request: '当前访问地址',
  relative: '相对路径',
};

export function publicSourceLabel(source: string | undefined): string {
  return PUBLIC_SOURCE_LABELS[source ?? ''] ?? PUBLIC_SOURCE_LABELS.relative;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function hasControlChars(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** 与后端 normalizePublicBaseUrl 保持同一组规则：http(s)、无凭据/查询/锚点、≤255。 */
function validatePublicBaseUrl(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (text.length > 255) return PUBLIC_BASE_INVALID_MESSAGE;
  if (hasControlChars(text) || /[?#@\\]/.test(text)) {
    return PUBLIC_BASE_INVALID_MESSAGE;
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return PUBLIC_BASE_INVALID_MESSAGE;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return PUBLIC_BASE_INVALID_MESSAGE;
  }
  if (!parsed.host || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return PUBLIC_BASE_INVALID_MESSAGE;
  }
  return null;
}

export const publicBaseSchema = z.object({
  publicBaseUrl: z
    .string()
    .refine((value) => validatePublicBaseUrl(value) === null, PUBLIC_BASE_INVALID_MESSAGE),
});

export type PublicBaseValues = z.infer<typeof publicBaseSchema>;

export function publicPreview(baseUrl: string): { mcp: string; subscription: string } {
  const base = stripTrailingSlash(baseUrl.trim());
  return {
    mcp: `${base}/mcp/s/subdeck`,
    subscription: `${base}/sub/example`,
  };
}

/** 公开地址警告：只用可读文案，不回显内部字段或上游响应。 */
export function publicWarnings(data: SettingsResponse): string[] {
  const warnings: string[] = [];
  const publicBase = data.data.publicBase;
  if (publicBase.warning?.message) warnings.push(publicBase.warning.message);
  if (publicBase.configuredInvalid) {
    warnings.push('已保存的对外地址无效，当前已回退到按访问地址生成。请修正后保存。');
  }
  if (publicBase.publicUrlAvailable === false) {
    warnings.push(
      '无法生成绝对地址。复制时会使用当前访问地址；导出将使用相对路径。可在上方填写对外地址。',
    );
  }
  return [...new Set(warnings)];
}
