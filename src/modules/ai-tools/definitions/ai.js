/**
 * AI 工具声明：AI 与聚合。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */

export const AI_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_aggregates',
      description:
        '列出全部聚合配置（substore、rules、tvbox、book_source、file、ai、profile）的名称、类型、启停、公开路径和引用数量。用于回答“我有哪些聚合”或在诊断 TVBox 多仓、规则聚合、书源订阅、文件聚合、AI 网关前定位目标。不会返回访问密钥或缓存内容。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_aggregate',
      description:
        '读取一个聚合配置的详细结构：订阅聚合的成员名称、规则聚合引用的规则资源、TVBox 多仓的来源与自定义源、AI 网关的模型成员与切换策略。只读，不返回访问密钥；第三方来源 URL 会脱敏。',
      parameters: {
        type: 'object',
        properties: {
          aggregate_id: { type: 'integer', description: '聚合配置 id' },
          slug: {
            type: 'string',
            description: '聚合公开路径 slug；aggregate_id 和 slug 至少填一个',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'test_ai_model',
      description:
        '对用户已配置的一个 AI 模型资源发起真实上游连通性测试（Anthropic / OpenAI / Responses 等端点），返回每个端点的状态和延迟。只读取已保存的 API Key，不会把密钥返回给模型或写进结果。诊断 AI 网关失败时使用。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: 'AI 模型资源 id' },
          slug: { type: 'string', description: 'AI 模型资源 slug；resource_id 和 slug 至少填一个' },
        },
      },
    },
  },
];
