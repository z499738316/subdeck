import { MAX_LISTED_RESOURCES } from '../constants.js';
import { resolveToolData } from '../data.js';
import { clipText } from './text.js';
import type { ToolContextView, ToolDataView } from './shared.js';

/** 订阅列表结果：失败/未配置分支共用同一形状（键集与 base 一致）。 */
type SubscriptionsResult = {
  ok: boolean;
  configured: boolean;
  subscriptions: unknown[];
  total?: number;
  truncated?: boolean;
  error?: unknown;
  notice?: string;
};

export async function toolListSubscriptions(
  args: unknown,
  ctx: unknown,
): Promise<SubscriptionsResult> {
  const data = resolveToolData(ctx as ToolContextView) as ToolDataView;
  let items: unknown;
  try {
    items = await data.listSubscriptions();
  } catch (err) {
    // 异常对象边界：只按既有 message 分支读取（运行期原值透传，同 base）。
    const failureView = err as { message?: unknown };
    return {
      ok: false,
      configured: true,
      subscriptions: [],
      error: clipText(failureView.message || '无法连接订阅引擎', 300),
    };
  }
  if (!Array.isArray(items)) {
    return {
      ok: true,
      configured: false,
      subscriptions: [],
      notice: '尚未配置 Sub-Store；请到「订阅」页面先完成引擎配置。',
    };
  }
  return {
    ok: true,
    configured: true,
    total: items.length,
    subscriptions: items.slice(0, MAX_LISTED_RESOURCES).map((item) => {
      const rest = { ...item };
      delete rest.link;
      return rest;
    }),
    truncated: items.length > MAX_LISTED_RESOURCES,
    notice:
      '这里不包含订阅 URL、token 或节点内容。需要修改订阅或处理链时，引导用户到「订阅」页面操作。',
  };
}
