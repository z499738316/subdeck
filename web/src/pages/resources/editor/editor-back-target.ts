import type { ResourceView } from '@/lib/contracts/generated';

const RULE_TYPE_PAGE: Record<string, string> = {
  proxy: '/rules/proxy',
  replace: '/rules/replace',
  toc: '/rules/toc',
};

/**
 * 资源编辑器的静态回退页（02-ui §4.4）：无来路、加载失败（不知道类型时回 `/`）、
 * 删除后的落点共用，避免三处写死。
 */
export function editorBackTarget(resource: Pick<ResourceView, 'kind' | 'ruleType'>): string {
  if (resource.kind === 'rules') return RULE_TYPE_PAGE[resource.ruleType ?? ''] ?? '/rules';
  if (resource.kind === 'tvbox_json') return '/tvbox';
  if (resource.kind === 'legado_book_source') return '/booksources';
  if (resource.kind === 'opml') return '/opml';
  if (resource.kind === 'raw') return '/generic';
  if (resource.kind === 'ai_model') return '/ai-models';
  return '/';
}
