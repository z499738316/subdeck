/**
 * AI 工具声明：检测与校验。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */
import { HEALTH_DEFAULT_SITES, HEALTH_MAX_SITES } from '../constants.js';

export const CHECK_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'inspect_tvbox_resource',
      description:
        '对当前或指定的 TVBox 源做体检：逐个探测站点采集接口，返回可用/失败、延迟、格式、分类和样例标题。默认检查 6 个站点，最多 12 个；Spider 类站点会跳过。多仓索引只返回子源清单，不展开。探测结果是只读的，不会修改配置。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: 'TVBox 资源 id' },
          slug: { type: 'string', description: 'TVBox 资源 slug' },
          limit: {
            type: 'integer',
            description: `最多检查多少个站点，默认 ${HEALTH_DEFAULT_SITES}，范围 1-${HEALTH_MAX_SITES}`,
          },
          site_keys: {
            type: 'array',
            description: '只检查这些站点 key；省略时按配置顺序检查前 limit 个',
            items: { type: 'string' },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'validate_resource',
      description:
        '在本地校验一份资源内容，不发起网络请求。支持 rules（需 rule_type）、tvbox_json、legado_book_source、opml、raw、ai_model。返回错误与警告，错误尽量定位到字段或行号；未知 kind 返回 unsupported_kind；@js: 等不支持的 Legado 规则返回 unsupported_rule。用于保存前发现问题。',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model'],
            description: '资源类型',
          },
          rule_type: {
            type: 'string',
            enum: ['proxy', 'replace', 'toc'],
            description: 'kind=rules 时必填：代理 / 书源净化 / 书源目录',
          },
          content: { type: 'string', description: '要校验的内容文本' },
          behavior: {
            type: 'string',
            enum: ['classical', 'domain', 'ipcidr'],
            description: '可选，代理规则行为，默认 classical',
          },
        },
        required: ['kind', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'test_tvbox_site',
      description:
        '对一个 TVBox 采集站点做逐段实际测试：搜索、详情、播放地址可达性。type=0 走 XML 聚合接口；type=1（JSON 爬虫站点）返回 unsupported_type；type=3（Spider）返回 unsupported_spider。每段返回 ok、url、HTTP 状态、耗时、条目数和样例，不会把空结果当成通过。用于验证站点是否真的可用。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '采集接口完整地址' },
          type: {
            type: 'integer',
            enum: [0, 1, 3],
            description: '站点类型，默认 0（XML 聚合接口）',
          },
          keyword: { type: 'string', description: '可选测试关键词，默认“测试”' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'test_legado_book_source',
      description:
        '对一条 Legado 书源做逐段实际测试：搜索、详情、目录、正文。支持 @css:、@json:、简单 class/id 选择器、## 正则替换和基础 {{key}} 变量；@js: 或 XPath 等不支持的规则返回 unsupported_rule，不会伪装通过。每段返回状态、耗时、命中的选择器和样例。用于验证书源规则是否可用。',
      parameters: {
        type: 'object',
        properties: {
          book_source: {
            type: 'object',
            description: '一条 Legado 书源对象（bookSourceUrl、searchUrl、ruleSearch 等）',
          },
          keyword: { type: 'string', description: '可选搜索关键词，默认“测试”' },
          max_items: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: '每段最多返回的条目数，默认 5，最大 20',
          },
        },
        required: ['book_source'],
      },
    },
  },
];
