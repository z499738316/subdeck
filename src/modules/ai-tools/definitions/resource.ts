/**
 * AI 工具声明：资源读取与校验。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */
import { KINDS } from '../../b3b/resources/constants.js';

export const RESOURCE_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'probe_tvbox_api',
      description:
        '探测一个采集接口是否为可用 CMS：自动补 ac=list 参数，解析 JSON 或 XML 响应中的分类、视频标题、播放来源和总数。只有探测成功的接口才能写入 TVBox 提案。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '采集接口原始地址（不要手工拼 ac=list）' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tvbox_resources',
      description:
        '列出当前 Sub-Deck 中全部 TVBox 源（id、名称、slug、启停、站点数、直播数）。要往已有源里添加站点时先调用它确定目标；如果名称不明确，先向用户确认再写入。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_tvbox_resource',
      description:
        '读取一个 TVBox 源的完整配置和站点清单，用于修改或合并前检查。不能读取 AI 模型等其他类型资源，也不会返回访问密钥。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: '资源 id' },
          slug: { type: 'string', description: '资源 slug；resource_id 和 slug 至少填一个' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'validate_tvbox_config',
      description:
        '校验一段 TVBox JSON 配置，返回错误、警告、站点/直播统计和重复项。生成或修改配置后应先自检，再提交提案。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'TVBox JSON 文本' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_resources',
      description:
        '列出 Sub-Deck 中的资源（id、名称、slug、类型、启停、统计）。可按 kind 过滤。资源不直接发布，公开链接只在聚合中创建。不会返回资源内容、访问密钥或 AI API Key。用户问“我有哪些资源”、需要确定目标资源或做整体体检时使用。',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: KINDS,
            description: '可选，只列出指定类型；省略时列出全部',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_resource_content',
      description:
        '读取一个资源（规则、TVBox 源、书源合集、OPML、通用文件）的当前内容，用于分析或生成修改提案。只读，不返回访问密钥、AI Key 或订阅密钥；内容中的常见密钥字段会脱敏。默认最多 20000 字符，可调到 50000；超长内容会标记 truncated。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: '资源 id' },
          slug: {
            type: 'string',
            description: '资源 slug（内部标识，不是公开地址）；resource_id 和 slug 至少填一个',
          },
          max_chars: {
            type: 'integer',
            minimum: 1000,
            maximum: 50000,
            description: '最多返回的字符数，默认 20000，最大 50000',
          },
        },
      },
    },
  },
];
