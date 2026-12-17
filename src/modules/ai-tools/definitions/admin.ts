/**
 * AI 工具声明：管理写操作（提案）。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */
import { RULE_TYPES } from '../../legado/rules/index.js';
import { BEHAVIORS, FORMATS } from '../../b3b/resources/constants.js';
import { LIVE_PROPERTIES, SITE_PROPERTIES } from './shared.js';

/** 新建资源白名单（工具与 Legacy 回退统一）；ai_model 由 AI 助手固定拒绝。 */
export const NEW_RESOURCE_KINDS: readonly string[] = [
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
];
export const AI_MODEL_CREATE_DENIED = 'AI 助手不能创建 AI 模型资源';
export const NEW_RESOURCE_KIND_ERROR =
  'kind 必须是 rules、tvbox_json、legado_book_source、opml 或 raw';

/** 返回统一的新建资源 kind 错误文案；合法 5 类返回 null。 */
export function newResourceKindError(kind: unknown): string | null {
  if (kind === 'ai_model') return AI_MODEL_CREATE_DENIED;
  if (typeof kind === 'string' && NEW_RESOURCE_KINDS.includes(kind)) return null;
  return NEW_RESOURCE_KIND_ERROR;
}

export const ADMIN_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'propose_create_resource',
      description:
        '生成“新建资源”提案，但不会写库。只支持白名单 5 类：rules、tvbox_json、legado_book_source、opml、raw，不能创建 AI 模型资源。用户要求新建 TVBox 源、规则、书源合集、OPML 订阅清单或通用文件时使用。rules 通过 rule_type 区分子类型：proxy 是 Mihomo/clash 逐行规则，replace 是 Legado 替换净化规则（每条必须有 pattern），toc 是 Legado TXT 目录规则（每条必须有 rule 或新版字段 chapterRule）。TVBox 源必须是用户自己的配置内容，不能把第三方订阅链接填进 sourceUrl；书源内容必须是 Legado 书源 JSON（对象或数组），每条书源必须有 bookSourceUrl；opml 是规范化 OPML 订阅清单 JSON（对象含 version/title/feeds）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '资源名称，不超过 80 字符' },
          slug: { type: 'string', description: '公开链接标识；省略时自动生成' },
          kind: {
            type: 'string',
            enum: NEW_RESOURCE_KINDS,
            description:
              '资源类型白名单（5 类）：rules 规则、tvbox_json TVBox 源、legado_book_source 书源合集、opml OPML 订阅清单、raw 通用文件',
          },
          rule_type: {
            type: 'string',
            enum: RULE_TYPES,
            description:
              '仅 rules 使用：proxy 代理规则（Mihomo/clash rule-provider）、replace 书源净化规则、toc 书源目录规则（Legado）',
          },
          behavior: {
            type: 'string',
            enum: BEHAVIORS,
            description: '仅 rules + proxy 使用，默认 classical',
          },
          format: {
            type: 'string',
            enum: FORMATS,
            description: '仅 rules + proxy 使用，默认 text',
          },
          description: { type: 'string', description: '资源说明' },
          content: { type: 'string', description: '完整内容' },
          summary: { type: 'string', description: '一句话提案说明' },
        },
        required: ['name', 'kind', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_update_resource',
      description:
        '生成“修改资源”提案，但不会写库。content 必须是修改后的完整内容，未涉及部分原样保留。修改当前打开的资源时可以省略 resource_id/slug。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: '目标资源 id' },
          slug: { type: 'string', description: '目标资源 slug' },
          content: { type: 'string', description: '修改后的完整内容' },
          summary: { type: 'string', description: '一句话说明改了什么' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_merge_tvbox_sites',
      description:
        '把若干站点或直播源合并进一个已有 TVBox 源，生成修改提案但不会写库。会按 api/key/name 和 url/name 自动去重，并返回新增与跳过数量。这是“把采集接口添加到某个 TVBox 源”的首选工具。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: '目标 TVBox 源 id' },
          slug: { type: 'string', description: '目标 TVBox 源 slug' },
          sites: {
            type: 'array',
            description: '要新增的站点列表',
            items: {
              type: 'object',
              properties: SITE_PROPERTIES,
              required: ['name', 'api'],
            },
          },
          lives: {
            type: 'array',
            description: '要新增的直播源列表',
            items: {
              type: 'object',
              properties: LIVE_PROPERTIES,
              required: ['name', 'url'],
            },
          },
          summary: { type: 'string', description: '一句话说明合并了什么' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_remove_tvbox_sites',
      description:
        '从已有 TVBox 源中删除指定站点并生成修改提案，不会写库。通常配合 inspect_tvbox_resource 使用：把探测失败的站点 key 或 api 传入。不能删除全部站点；如果用户想放弃整个源，应改为删除资源。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: '目标 TVBox 源 id' },
          slug: { type: 'string', description: '目标 TVBox 源 slug' },
          site_keys: {
            type: 'array',
            description: '要删除的站点 key 列表',
            items: { type: 'string' },
          },
          site_apis: {
            type: 'array',
            description: '要删除的站点 api 列表（按规范化后的地址匹配）',
            items: { type: 'string' },
          },
          site_names: {
            type: 'array',
            description: '要删除的站点名称列表（仅在 key/api 不明确时使用）',
            items: { type: 'string' },
          },
          summary: { type: 'string', description: '一句话说明删除了什么以及原因' },
        },
      },
    },
  },
];
