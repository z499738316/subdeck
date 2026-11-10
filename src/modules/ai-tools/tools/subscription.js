import { isSubStoreConfigured, listSubscriptionSummaries } from '../../../substore.js';
import { MAX_LISTED_RESOURCES } from '../constants.js';
import { clipText } from './text.js';

export async function toolListSubscriptions() {
  if (!isSubStoreConfigured()) {
    return {
      ok: true,
      configured: false,
      subscriptions: [],
      notice: '尚未配置 Sub-Store；请到「订阅」页面先完成引擎配置。',
    };
  }
  try {
    const items = await listSubscriptionSummaries();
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
  } catch (err) {
    return {
      ok: false,
      configured: true,
      subscriptions: [],
      error: clipText(err.message || '无法连接订阅引擎', 300),
    };
  }
}
