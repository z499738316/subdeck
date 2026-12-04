/*
 * 订阅目录读取：Sub-Store 列表 + 3.0 subscription_states 启停。
 * 只读；返回 name/displayName/remark/source/url/ua/noFlow/enabled，绝不透传其它字段。
 */
import { HttpError } from '../../../infra/errors.js';
import { readSubscriptionStates } from '../repository.js';
import { subscriptionIdForName } from '../../b3b/service.js';

function text(value) {
  return String(value ?? '').trim();
}

function mapSubscription(raw, states) {
  const name = text(raw?.name);
  const url = text(raw?.url);
  return {
    subscriptionId: subscriptionIdForName(name),
    name,
    displayName: text(raw?.displayName || raw?.['display-name']),
    remark: text(raw?.remark),
    source: url ? 'remote' : 'local',
    url,
    ua: text(raw?.ua),
    noFlow: Boolean(raw?.noFlow),
    mergeSources: ['localFirst', 'remoteFirst'].includes(raw?.mergeSources) ? raw.mergeSources : '',
    enabled: states.get(name) !== false,
  };
}

export function createSubscriptionDirectory({ db, substore } = {}) {
  if (!db) throw new Error('订阅目录需要 db');
  async function list() {
    if (!substore || typeof substore.listSubscriptions !== 'function' || !substore.configured) {
      throw new HttpError(503, '订阅引擎未就绪', { code: 'unavailable' });
    }
    let data;
    try {
      data = await substore.listSubscriptions();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, '订阅引擎未就绪', { code: 'unavailable' });
    }
    if (!Array.isArray(data)) {
      throw new HttpError(502, '订阅引擎返回格式异常', { code: 'upstream_error' });
    }
    const states = readSubscriptionStates(db);
    return data
      .map((item) => mapSubscription(item, states))
      .filter((item) => item.name)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }
  return { list };
}
