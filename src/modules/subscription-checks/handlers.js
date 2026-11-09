import {
  getRun,
  getSubscriptionCheckDetail,
  getSubscriptionCheckOverview,
  runSubscriptionCheck,
  startRunAll,
} from '../../subscription-checks.js';

/*
 * D2 订阅体检 handler。
 * decodeName 由 server.js 注入：它同时服务本波范围外的 Sub-Store 订阅 handler，
 * 因此保留单一实现，不在模块内复制。
 */
export function createSubscriptionChecksHandlers({ sendJson, audit, decodeName }) {
  async function handleSubscriptionCheckOverview(req, res) {
    sendJson(res, 200, await getSubscriptionCheckOverview());
  }

  async function handleSubscriptionCheckDetail(req, res, { params }) {
    sendJson(res, 200, await getSubscriptionCheckDetail(decodeName(params[0])));
  }

  async function handleRunSubscriptionCheck(req, res, { params }) {
    const name = decodeName(params[0]);
    const result = await runSubscriptionCheck(name, { trigger: 'manual' });
    audit(req, 'subscription.check', {
      targetType: 'subscription',
      targetName: name,
      detail: { status: result.check?.status || 'unknown' },
    });
    sendJson(res, 200, result);
  }

  async function handleRunAllSubscriptionChecks(req, res) {
    const run = await startRunAll();
    audit(req, 'subscription.check_all', {
      targetType: 'subscription',
      targetName: '全部订阅',
      detail: { total: run.total, skippedRecent: run.skippedRecent },
    });
    sendJson(res, 202, { run });
  }

  async function handleGetSubscriptionCheckRun(req, res, { params }) {
    sendJson(res, 200, { run: getRun(decodeName(params[0])) });
  }

  return {
    handleSubscriptionCheckOverview,
    handleSubscriptionCheckDetail,
    handleRunSubscriptionCheck,
    handleRunAllSubscriptionChecks,
    handleGetSubscriptionCheckRun,
  };
}
