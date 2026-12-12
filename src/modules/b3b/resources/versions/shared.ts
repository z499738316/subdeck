/*
 * 资源版本共享基础件（S6-2 自 src/versions.js 原样移出）。
 * 只放跨域基础常量与无副作用 helper：公共常量、日志单例、错误构造、解析与文本工具。
 * 本文件不 import 任何业务域或根门面，也不读写 DB/文件/环境变量/网络。
 */
import { HttpError } from '../../../../infra/errors.js';
import { createLogger, moduleLogger } from '../../../../infra/logger.js';

export const VERSION_PAYLOAD_VERSION = 1;
export const versionLogger = createLogger({ base: { module: 'versions' } }); // 只记资源 id/动作/错误类型名，不记 message/内容
export const VERSIONED_KINDS = new Set([
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'ai_model',
  'raw',
]);

export const VERSION_SOURCES = ['manual', 'sync', 'ai', 'restore'];
export const VERSION_SOURCE_LABELS = {
  manual: '手动保存',
  sync: '自动同步',
  ai: 'AI 应用',
  restore: '版本恢复',
};

export const VERSION_NOTE =
  '版本只记录内容与 AI 连接配置；名称、启停、访问密钥、来源链接与自动更新设置不记录，恢复也不会改变它们。';

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function splitLines(text: unknown): string[] {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function versionError(status: number, code: string, message: string): Error {
  return new HttpError(status, message, { code });
}

export { parsePositiveInt } from '../../../../shared/number.js';

export function logVersionError(
  action: string,
  resourceId: unknown,
  err: unknown,
  logger: unknown = versionLogger,
) {
  const error = err as { name?: string } | null | undefined;
  const ctx = { resourceId: Number(resourceId) || 0, action, error: error?.name || 'Error' };
  // module 始终以源码默认 versions 为准：注入 logger 自带其它 module 时也会被覆盖。
  moduleLogger('versions', logger).warn(
    `[versions] 资源 #${ctx.resourceId} 版本${action}（${ctx.error}）`,
    ctx,
  );
}
