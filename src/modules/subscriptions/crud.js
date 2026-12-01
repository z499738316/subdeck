import {
  createSubscription,
  deleteSubscription,
  findHiddenSubscriptionLink,
  getSubscription,
  getSubscriptionAuditSnapshot,
  getSubStoreOverview,
  listSubscriptionSummaries,
  previewSubscription,
  setSubscriptionEnabled,
  subscriptionAccessTokenForLink,
  updateSubscription,
} from '../../substore.js';
import {
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
} from '../../subscription-checks.js';
import {
  subscriptionCreateAudit,
  subscriptionDeleteAudit,
  subscriptionToggleAudit,
  subscriptionUpdateAudit,
} from '../../audit-detail.js';
import { HttpError } from '../../errors.js';
import { subscriptionLinkUrl } from './link.js';

/*
 * subscriptions 管理端 handler（9 条路由中的 8 条；link 在 link.js）。
 *
 * 订阅读写/审计/改名联动全部调用既有 src/substore.js、src/subscription-checks.js
 * 与 src/audit-detail.js；本模块只保留迁移前的响应字段与错误语义。
 * 工厂按读/创建/更新/删除/启停拆分，避免单个工厂函数超出门禁上限。
 */
export function createSubscriptionCrudHandlers(deps) {
  return {
    ...createSubscriptionQueryHandlers(deps),
    ...createSubscriptionCreateHandlers(deps),
    ...createSubscriptionUpdateHandlers(deps),
    ...createSubscriptionDeleteHandlers(deps),
    ...createSubscriptionStateHandlers(deps),
  };
}

function createSubscriptionQueryHandlers({ sendJson, decodeName }) {
  async function handleSubStoreOverview(req, res) {
    const overview = await getSubStoreOverview();
    sendJson(res, 200, overview);
  }

  async function handleListSubStoreSubscriptions(req, res) {
    sendJson(res, 200, { items: await listSubscriptionSummaries() });
  }

  async function handleGetSubStoreSubscription(req, res, { params }) {
    sendJson(res, 200, { subscription: await getSubscription(decodeName(params[0])) });
  }

  return {
    handleSubStoreOverview,
    handleListSubStoreSubscriptions,
    handleGetSubStoreSubscription,
  };
}

function createSubscriptionCreateHandlers({ sendJson, readJson, audit }) {
  async function handleCreateSubStoreSubscription(req, res) {
    const body = await readJson(req);
    const subscription = await createSubscription(body);
    audit(req, 'subscription.create', {
      targetType: 'subscription',
      targetName: subscription?.name || String(body.name || '').slice(0, 200),
      detail: subscriptionCreateAudit(
        { ...subscription, enabled: true },
        { enabled: true, hasAccessToken: Boolean(subscription?.hasAccessToken) },
      ),
    });
    sendJson(res, 201, { subscription });
  }

  return { handleCreateSubStoreSubscription };
}

function createSubscriptionUpdateHandlers({
  sendJson,
  readJson,
  audit,
  decodeName,
  publicBaseFor,
}) {
  async function handleUpdateSubStoreSubscription(req, res, { params }) {
    const body = await readJson(req);
    const oldName = decodeName(params[0]);
    // 审计快照失败不能影响业务保存；取不到时降级为只记录更新后的状态。
    let beforeSubscription = null;
    try {
      beforeSubscription = await getSubscriptionAuditSnapshot(oldName);
    } catch {
      /* 保留 null，仅影响审计差异字段 */
    }
    let beforeToken = '';
    try {
      beforeToken = subscriptionAccessTokenForLink(oldName);
    } catch {
      /* 读取密钥失败按空处理，仅影响审计差异字段 */
    }
    const subscription = await updateSubscription(oldName, body);
    if (subscription?.name && subscription.name !== oldName) {
      // 体检历史与阈值提醒去重状态跟随订阅改名迁移。
      renameSubscriptionCheckData(oldName, subscription.name);
    }
    const name = subscription?.name || oldName;
    const afterToken = subscriptionAccessTokenForLink(name);
    const accessTokenChange =
      beforeToken === afterToken ? '' : !beforeToken ? 'set' : !afterToken ? 'cleared' : 'updated';
    const requestedToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
    const link = findHiddenSubscriptionLink(name);
    const oneTimeLink =
      requestedToken && link
        ? subscriptionLinkUrl(publicBaseFor(req), link, subscriptionAccessTokenForLink(name))
        : '';
    audit(req, 'subscription.update', {
      targetType: 'subscription',
      targetName: name,
      detail: subscriptionUpdateAudit(
        beforeSubscription,
        { ...subscription, enabled: beforeSubscription?.enabled ?? subscription?.enabled ?? true },
        {
          accessTokenChange,
          accessTokenRequested: Boolean(requestedToken) || Boolean(body.clearAccessToken),
        },
      ),
    });
    sendJson(res, 200, {
      subscription,
      ...(oneTimeLink ? { oneTimeLink } : {}),
    });
  }

  return { handleUpdateSubStoreSubscription };
}

function createSubscriptionDeleteHandlers({ sendJson, audit, decodeName }) {
  async function handleDeleteSubStoreSubscription(req, res, { params }) {
    const name = decodeName(params[0]);
    let before = null;
    try {
      before = await getSubscriptionAuditSnapshot(name);
    } catch {
      /* 保留 null，审计降级为只记录删除后的基础信息 */
    }
    // 联动清空计数由 core 层 deleteSubscription 返回；异常形态按 0 兜底，
    // 保证审计 detail 的 clearedAggregates 字段始终写入。
    const { clearedAggregates = 0 } = await deleteSubscription(name);
    purgeSubscriptionCheckData(name);
    audit(req, 'subscription.delete', {
      targetType: 'subscription',
      targetName: name,
      detail: subscriptionDeleteAudit(before || { name }, {
        enabled: before?.enabled ?? true,
        hasAccessToken: Boolean(before?.hasAccessToken),
        clearedAggregates,
      }),
    });
    sendJson(res, 200, { ok: true });
  }

  return { handleDeleteSubStoreSubscription };
}

function createSubscriptionStateHandlers({ sendJson, readJson, audit, decodeName }) {
  async function handleSetSubStoreSubscriptionEnabled(req, res, { params }) {
    const body = await readJson(req);
    if (typeof body.enabled !== 'boolean') {
      throw new HttpError(400, '启用状态必须是布尔值');
    }
    const name = decodeName(params[0]);
    let before = null;
    try {
      before = await getSubscriptionAuditSnapshot(name);
    } catch {
      /* 保留 null，审计按未知前置状态记录 */
    }
    const subscription = await setSubscriptionEnabled(name, body.enabled);
    audit(req, body.enabled ? 'subscription.enable' : 'subscription.disable', {
      targetType: 'subscription',
      targetName: name,
      detail: subscriptionToggleAudit(name, before?.enabled ?? !body.enabled, body.enabled),
    });
    sendJson(res, 200, { subscription });
  }

  async function handlePreviewSubStoreSubscription(req, res) {
    const body = await readJson(req);
    sendJson(res, 200, await previewSubscription(body));
  }

  return {
    handleSetSubStoreSubscriptionEnabled,
    handlePreviewSubStoreSubscription,
  };
}
