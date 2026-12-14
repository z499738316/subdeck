import { createToolRegistry, toOpenAiSpec } from '../../shared/tool-registry.js';
import { AI_TOOL_SPEC_DEFINITIONS } from './definitions/index.js';
import { toolProposeCreateResource, toolProposeUpdateResource } from './tools/admin.js';
import { toolProposeMergeTvboxSites, toolProposeRemoveTvboxSites } from './tools/admin-tvbox.js';
import { toolGetAggregate, toolListAggregates, toolTestAiModel } from './tools/ai.js';
import {
  toolInspectTvboxResource,
  toolTestLegadoBookSource,
  toolTestTvboxSite,
  toolValidateResource,
} from './tools/check.js';
import {
  toolAnalyzeMihomoRules,
  toolInspectPageStructure,
  toolInspectSite,
} from './tools/content.js';
import { toolFetchRaw, toolFetchUrl, toolWebSearch } from './tools/fetch.js';
import {
  toolGetTvboxResource,
  toolListResources,
  toolListTvboxResources,
  toolProbeTvboxApi,
  toolReadResourceContent,
  toolValidateTvboxConfig,
} from './tools/resource.js';
import { toolListSubscriptions } from './tools/subscription.js';
import { toolGetAppHelp, toolGetRecentIssues } from './tools/system.js';

/** 工具元数据视图：与注册表记录逐字段对应；describe/summarize 只读传入对象。 */
type ToolMeta = {
  title: string;
  category: string;
  risk: string;
  scopes: string[];
  mcpExposed?: boolean;
  defaultEnabled?: boolean;
  label: () => string;
  describe: (value: unknown) => unknown;
  summarize: (result: unknown) => unknown;
};

/*
 * describe/summarize 的唯一调用方（executor 的 describeToolCall/summarizeToolResult）
 * 已保证入参是对象（否则不会调用）；非对象回退空对象只在该不可达路径生效，
 * 与 base 直接读属性抛错的既有行为等价。
 */
function metaPick(value: unknown): Record<string, unknown> {
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}

const TOOL_META: Record<string, ToolMeta> = {
  fetch_url: {
    title: '抓取网页',
    category: 'content',
    risk: 'network',
    scopes: ['read'],
    label: () => '抓取网页',
    describe: (value) => String(metaPick(value).url ?? ''),
    summarize: (result) => `已抓取 ${metaPick(result).bytes || 0} 字节`,
  },
  inspect_site: {
    title: '分析网站',
    category: 'content',
    risk: 'network',
    scopes: ['read'],
    label: () => '分析网站',
    describe: (value) => String(metaPick(value).url ?? ''),
    summarize: (result) => {
      const count = Array.isArray(metaPick(result).candidates)
        ? (metaPick(result).candidates as unknown[]).length
        : 0;
      return `发现 ${count} 个接口候选${metaPick(result).title ? ` · ${metaPick(result).title}` : ''}`;
    },
  },
  probe_tvbox_api: {
    title: '探测采集接口',
    category: 'resource',
    risk: 'network',
    scopes: ['read'],
    label: () => '探测采集接口',
    describe: (value) => String(metaPick(value).url ?? ''),
    summarize: (result) =>
      metaPick(result).isCms
        ? `可用 ${metaPick(result).format} CMS · ${metaPick(result).total || 0} 条`
        : '未识别为 CMS 接口',
  },
  list_tvbox_resources: {
    title: '列出 TVBox 源',
    category: 'resource',
    risk: 'read',
    scopes: ['read'],
    label: () => '列出 TVBox 源',
    describe: () => '',
    summarize: (result) =>
      `${Array.isArray(metaPick(result).resources) ? (metaPick(result).resources as unknown[]).length : 0} 个 TVBox 源`,
  },
  get_tvbox_resource: {
    title: '读取 TVBox 源',
    category: 'resource',
    risk: 'read',
    scopes: ['read'],
    label: () => '读取 TVBox 源',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '当前资源',
    summarize: (result) =>
      `${metaPick(result).name || ''} · 站点 ${metaPick(metaPick(result).stats).sites ?? 0}`,
  },
  validate_tvbox_config: {
    title: '校验 TVBox 配置',
    category: 'resource',
    risk: 'read',
    scopes: ['read'],
    label: () => '校验配置',
    describe: () => '校验 TVBox JSON',
    summarize: (result) =>
      metaPick(result).ok
        ? `通过，${(metaPick(result).warnings as unknown[] | undefined)?.length || 0} 条提醒`
        : `发现 ${(metaPick(result).errors as unknown[] | undefined)?.length || 0} 个错误`,
  },
  propose_create_resource: {
    title: '生成创建提案',
    category: 'admin',
    risk: 'write',
    scopes: ['read', 'write'],
    mcpExposed: false,
    defaultEnabled: false,
    label: () => '生成创建提案',
    describe: (value) => `${metaPick(value).name ?? ''}（${metaPick(value).kind ?? ''}）`,
    summarize: (result) => `待确认：${metaPick(metaPick(result).resource).name || ''}`,
  },
  propose_update_resource: {
    title: '生成修改提案',
    category: 'admin',
    risk: 'write',
    scopes: ['read', 'write'],
    mcpExposed: false,
    defaultEnabled: false,
    label: () => '生成修改提案',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '当前资源',
    summarize: (result) => `待确认：${metaPick(metaPick(result).resource).name || ''}`,
  },
  propose_merge_tvbox_sites: {
    title: '生成合并提案',
    category: 'admin',
    risk: 'write',
    scopes: ['read', 'write'],
    mcpExposed: false,
    defaultEnabled: false,
    label: () => '生成合并提案',
    describe: (value) => {
      const sites = metaPick(value).sites;
      const lives = metaPick(value).lives;
      const siteCount = Array.isArray(sites) ? sites.length : 0;
      const liveCount = Array.isArray(lives) ? lives.length : 0;
      return `站点 ${siteCount}、直播 ${liveCount}`;
    },
    summarize: (result) =>
      `新增站点 ${metaPick(metaPick(result).added).sites ?? 0}、直播 ${metaPick(metaPick(result).added).lives ?? 0}`,
  },
  list_resources: {
    title: '列出资源',
    category: 'resource',
    risk: 'read',
    scopes: ['read'],
    label: () => '列出资源',
    describe: (value) => (metaPick(value).kind ? `类型 ${metaPick(value).kind}` : '全部资源'),
    summarize: (result) =>
      `${(metaPick(result).resources as unknown[] | undefined)?.length ?? 0} 个资源${metaPick(result).truncated ? '（已截断）' : ''}`,
  },
  list_aggregates: {
    title: '列出聚合',
    category: 'ai',
    risk: 'read',
    scopes: ['read'],
    label: () => '列出聚合',
    describe: () => '',
    summarize: (result) =>
      `${(metaPick(result).aggregates as unknown[] | undefined)?.length ?? 0} 个聚合${metaPick(result).truncated ? '（已截断）' : ''}`,
  },
  get_aggregate: {
    title: '读取聚合',
    category: 'ai',
    risk: 'read',
    scopes: ['read'],
    label: () => '读取聚合',
    describe: (value) => metaPick(value).aggregate_id ?? metaPick(value).slug ?? '',
    summarize: (result) => `${metaPick(result).name || ''} · ${metaPick(result).kind || ''}`,
  },
  list_subscriptions: {
    title: '列出订阅',
    category: 'subscription',
    risk: 'read',
    scopes: ['read'],
    label: () => '列出订阅',
    describe: () => '',
    summarize: (result) =>
      metaPick(result).configured ? `${metaPick(result).total ?? 0} 个订阅` : '未配置 Sub-Store',
  },
  test_ai_model: {
    title: '测试 AI 模型',
    category: 'ai',
    risk: 'network',
    scopes: ['read'],
    label: () => '测试 AI 模型',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '',
    summarize: (result) => `通过 · ${metaPick(result).latencyMs ?? 0} ms`,
  },
  analyze_mihomo_rules: {
    title: '审计规则',
    category: 'content',
    risk: 'read',
    scopes: ['read'],
    label: () => '审计规则',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '规则内容',
    summarize: (result) =>
      `${metaPick(metaPick(result).stats).entries ?? 0} 条规则 · 重复 ${metaPick(metaPick(result).stats).duplicateLines ?? 0} 行、冲突 ${metaPick(metaPick(result).stats).conflictCount ?? 0}`,
  },
  inspect_tvbox_resource: {
    title: '体检 TVBox 源',
    category: 'check',
    risk: 'network',
    scopes: ['read'],
    label: () => '体检 TVBox 源',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '当前资源',
    summarize: (result) =>
      metaPick(result).multiRepo
        ? `多仓索引 · ${metaPick(result).urlCount ?? 0} 个子源`
        : `检查 ${metaPick(metaPick(result).summary).checked ?? 0} 个 · 可用 ${metaPick(metaPick(result).summary).available ?? 0}、失败 ${metaPick(metaPick(result).summary).failed ?? 0}`,
  },
  propose_remove_tvbox_sites: {
    title: '生成清理提案',
    category: 'admin',
    risk: 'write',
    scopes: ['read', 'write'],
    mcpExposed: false,
    defaultEnabled: false,
    label: () => '生成清理提案',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '当前资源',
    summarize: (result) => `待确认：删除 ${metaPick(result).removedCount ?? 0} 个站点`,
  },
  get_recent_issues: {
    title: '汇总访问日志',
    category: 'system',
    risk: 'read',
    scopes: ['read'],
    label: () => '汇总访问日志',
    describe: (value) =>
      `${metaPick(value).range ?? '24h'}${metaPick(value).kind ? ` · ${metaPick(value).kind}` : ''}`,
    summarize: (result) =>
      `${metaPick(result).total ?? 0} 次访问 · 错误 ${metaPick(result).errors ?? 0}`,
  },
  get_app_help: {
    title: '查询功能说明',
    category: 'system',
    risk: 'read',
    scopes: ['read'],
    label: () => '查询功能说明',
    describe: (value) => String(metaPick(value).topic ?? ''),
    summarize: (result) => `${metaPick(result).count ?? 0} 个主题`,
  },
  fetch_raw: {
    title: '抓取原始文本',
    category: 'content',
    risk: 'network',
    scopes: ['read'],
    label: () => '抓取原始文本',
    describe: (value) => String(metaPick(value).url ?? ''),
    summarize: (result) =>
      `已抓取 ${metaPick(result).bytes || 0} 字节${metaPick(result).truncated ? '（已截断）' : ''}`,
  },
  inspect_page_structure: {
    title: '分析页面结构',
    category: 'content',
    risk: 'network',
    scopes: ['read'],
    label: () => '分析页面结构',
    describe: (value) => String(metaPick(value).url ?? 'HTML 文本'),
    summarize: (result) => {
      const api = metaPick(metaPick(result).api);
      const count = Array.isArray(api.candidates) ? api.candidates.length : 0;
      const selectors = metaPick(metaPick(result).selectors);
      const classes = Array.isArray(selectors.classes) ? selectors.classes.length : 0;
      return `选择器 ${classes} 个 · 接口候选 ${count} 个${metaPick(result).truncated ? '（已截断）' : ''}`;
    },
  },
  web_search: {
    title: '网页搜索',
    category: 'content',
    risk: 'network',
    scopes: ['read'],
    label: () => '网页搜索',
    describe: (value) => String(metaPick(value).query ?? ''),
    summarize: (result) =>
      `${metaPick(result).count ?? 0} 条结果${metaPick(result).cached ? '（缓存）' : ''}`,
  },
  read_resource_content: {
    title: '读取资源内容',
    category: 'resource',
    risk: 'read',
    scopes: ['read'],
    label: () => '读取资源内容',
    describe: (value) => metaPick(value).resource_id ?? metaPick(value).slug ?? '当前资源',
    summarize: (result) =>
      `${metaPick(result).name || ''} · ${metaPick(result).bytes ?? 0} 字节${metaPick(result).truncated ? '（已截断）' : ''}`,
  },
  validate_resource: {
    title: '校验资源内容',
    category: 'check',
    risk: 'read',
    scopes: ['read'],
    label: () => '校验资源内容',
    describe: (value) => String(metaPick(value).kind ?? ''),
    summarize: (result) =>
      metaPick(result).ok
        ? `通过${
            (metaPick(result).warnings as unknown[] | undefined)?.length
              ? `，${(metaPick(result).warnings as unknown[]).length} 条提醒`
              : ''
          }`
        : `发现 ${(metaPick(result).errors as unknown[] | undefined)?.length || 0} 个错误`,
  },
  test_tvbox_site: {
    title: '实测 TVBox 站点',
    category: 'check',
    risk: 'network',
    scopes: ['read'],
    label: () => '实测 TVBox 站点',
    describe: (value) => String(metaPick(value).url ?? ''),
    summarize: (result) => `结论：${metaPick(result).verdict || '未知'}`,
  },
  test_legado_book_source: {
    title: '实测 Legado 书源',
    category: 'check',
    risk: 'network',
    scopes: ['read'],
    label: () => '实测 Legado 书源',
    describe: (value) => {
      const source = metaPick(metaPick(value).book_source);
      return String(source.bookSourceName ?? source.bookSourceUrl ?? '');
    },
    summarize: (result) => `结论：${metaPick(result).verdict || '未知'}`,
  },
};

/** 工具处理器端口：所有 handler 由工具模块提供，运行期入参由执行器准备。 */
type ToolHandler = (args: unknown, ctx: unknown) => unknown;

export const HANDLERS: Record<string, ToolHandler> = {
  fetch_url: toolFetchUrl,
  inspect_site: toolInspectSite,
  probe_tvbox_api: toolProbeTvboxApi,
  list_tvbox_resources: toolListTvboxResources,
  get_tvbox_resource: toolGetTvboxResource,
  validate_tvbox_config: toolValidateTvboxConfig,
  propose_create_resource: toolProposeCreateResource,
  propose_update_resource: toolProposeUpdateResource,
  propose_merge_tvbox_sites: toolProposeMergeTvboxSites,
  list_resources: toolListResources,
  list_aggregates: toolListAggregates,
  get_aggregate: toolGetAggregate,
  list_subscriptions: toolListSubscriptions,
  test_ai_model: toolTestAiModel,
  analyze_mihomo_rules: toolAnalyzeMihomoRules,
  inspect_tvbox_resource: toolInspectTvboxResource,
  propose_remove_tvbox_sites: toolProposeRemoveTvboxSites,
  get_recent_issues: toolGetRecentIssues,
  get_app_help: toolGetAppHelp,
  fetch_raw: toolFetchRaw,
  inspect_page_structure: toolInspectPageStructure,
  web_search: toolWebSearch,
  read_resource_content: toolReadResourceContent,
  validate_resource: toolValidateResource,
  test_tvbox_site: toolTestTvboxSite,
  test_legado_book_source: toolTestLegadoBookSource,
};

/**
 * 单一事实来源：每个工具一条记录，声明、执行与展示全部从这里派生。
 * 旧 19 个工具的名称、参数与结果结构保持不变。
 */
export const AI_TOOL_REGISTRY = createToolRegistry(
  AI_TOOL_SPEC_DEFINITIONS.map((spec) => {
    const meta = TOOL_META[spec.function.name];
    if (!meta) throw new Error(`缺少工具元数据：${spec.function.name}`);
    return {
      name: spec.function.name,
      title: meta.title,
      description: spec.function.description,
      inputSchema: spec.function.parameters,
      handler: HANDLERS[spec.function.name],
      category: meta.category,
      risk: meta.risk,
      scopes: meta.scopes,
      mcpExposed: meta.mcpExposed !== false,
      defaultEnabled: meta.defaultEnabled !== false,
      /*
       * 边界：ToolRecord 端口把 label/describe/summarize 声明为 (...args: unknown[]) => ...。
       * 运行期唯一调用方（executor 的 describeToolCall/summarizeToolResult）已用 typeof
       * 守卫保证对象入参，并把结果统一 String()/?? '' 归一；记录本身由 createToolRegistry
       * 逐字段做运行期校验与冻结。
       */
      label: meta.label as (...args: unknown[]) => string,
      describe: meta.describe as (...args: unknown[]) => string,
      summarize: meta.summarize as (...args: unknown[]) => unknown,
    };
  }),
);

/** OpenAI function calling 声明由注册表生成，保证与执行/展示一致。 */
export const AI_TOOL_SPECS = AI_TOOL_REGISTRY.map(toOpenAiSpec);
