import { ADMIN_DEFINITIONS } from './admin.js';
import { AI_DEFINITIONS } from './ai.js';
import { CHECK_DEFINITIONS } from './check.js';
import { CONTENT_DEFINITIONS } from './content.js';
import { RESOURCE_DEFINITIONS } from './resource.js';
import { SUBSCRIPTION_DEFINITIONS } from './subscription.js';
import { SYSTEM_DEFINITIONS } from './system.js';

/**
 * 工具声明的规范顺序（与旧 AI_TOOL_SPEC_DEFINITIONS 完全一致）。
 * 分类拆分只影响文件归属，合并后注册表快照必须逐字节等价。
 */
const TOOL_SPEC_ORDER = [
  'fetch_url',
  'inspect_site',
  'probe_tvbox_api',
  'list_tvbox_resources',
  'get_tvbox_resource',
  'validate_tvbox_config',
  'propose_create_resource',
  'propose_update_resource',
  'propose_merge_tvbox_sites',
  'list_resources',
  'list_aggregates',
  'get_aggregate',
  'list_subscriptions',
  'test_ai_model',
  'analyze_mihomo_rules',
  'inspect_tvbox_resource',
  'propose_remove_tvbox_sites',
  'get_recent_issues',
  'get_app_help',
  'fetch_raw',
  'inspect_page_structure',
  'web_search',
  'read_resource_content',
  'validate_resource',
  'test_tvbox_site',
  'test_legado_book_source',
];

const DEFINITION_BY_NAME = new Map(
  [
    ...CONTENT_DEFINITIONS,
    ...RESOURCE_DEFINITIONS,
    ...ADMIN_DEFINITIONS,
    ...AI_DEFINITIONS,
    ...SUBSCRIPTION_DEFINITIONS,
    ...CHECK_DEFINITIONS,
    ...SYSTEM_DEFINITIONS,
  ].map((spec) => [spec.function.name, spec]),
);

if (DEFINITION_BY_NAME.size !== TOOL_SPEC_ORDER.length) {
  throw new Error('工具声明数量与规范顺序不一致');
}

export const AI_TOOL_SPEC_DEFINITIONS = TOOL_SPEC_ORDER.map((name) => {
  const spec = DEFINITION_BY_NAME.get(name);
  if (!spec) throw new Error(`缺少工具声明：${name}`);
  return spec;
});
