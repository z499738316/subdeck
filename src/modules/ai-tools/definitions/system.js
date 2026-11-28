/**
 * AI 工具声明：系统与帮助。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */
import { ACCESS_KINDS } from '../../../logs.js';

export const SYSTEM_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_recent_issues',
      description:
        '汇总最近的公开访问日志：按范围统计请求数、错误率、各类型状态分布、失败最多的路径和 AI 模型。用于诊断订阅、规则、TVBox、AI 网关的近期问题。只返回聚合计数，不返回 IP、User-Agent 或查询串。',
      parameters: {
        type: 'object',
        properties: {
          range: {
            type: 'string',
            enum: ['24h', '7d', '30d'],
            description: '统计范围，默认 24h',
          },
          kind: {
            type: 'string',
            enum: ACCESS_KINDS,
            description: '可选，只看某一类公开请求',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_app_help',
      description:
        '返回订阅控制台（Sub-Deck）的功能地图：资源类型、TVBox 聚合、规则聚合、文件聚合、AI 网关、Sub-Store 订阅、聚合公开链接（资源不直接发布）和 AI 助手的能力边界。用户询问“怎么用/支持什么/某个功能在哪”时使用，避免凭空回答。',
      parameters: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            description:
              '可选主题关键词，例如 tvbox、规则、聚合、ai、substore、链接；省略时返回全部',
          },
        },
      },
    },
  },
];
