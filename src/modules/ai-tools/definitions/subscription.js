/**
 * AI 工具声明：订阅。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */

export const SUBSCRIPTION_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_subscriptions',
      description:
        '列出 Sub-Store 订阅摘要：名称、显示名、来源类型、host、标签、启停、处理链数量和缓存选项。不会返回订阅 URL、token 或本地节点内容；需要修改订阅时引导用户到「订阅」页面操作。',
      parameters: { type: 'object', properties: {} },
    },
  },
];
