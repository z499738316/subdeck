import { request } from '@playwright/test';
import e2eGlobalSetup from '../global-setup';
import { loginApi, seedFixtures, seedSubstoreAggregate } from '../helpers/e2e-helpers';

/*
 * ui:check 全局准备：先复用 e2e global-setup（视觉目录已被配置改到系统临时目录），
 * 再用唯一前缀 uicheck- 造一套资源/聚合/MCP/联系人夹具，并打一次规则公开地址生成访问日志，
 * 让资源、聚合、MCP、日志页渲染出卡片/行。数据随临时 DATA_DIR 一起销毁，不单独清理。
 * AI 工作台页与设置页无可造对象，按空态/默认态检测。
 */
export default async function uiCheckGlobalSetup(): Promise<void> {
  await e2eGlobalSetup();
  const api = await request.newContext({ baseURL: process.env.E2E_BASE_URL });
  try {
    await loginApi(api);
    const fixtures = await seedFixtures(api, 'uicheck-');
    const token = encodeURIComponent(fixtures.aggRules.accessToken);
    await api.get(`/rules/proxy/${fixtures.aggRules.slug}?token=${token}`);
    // 订阅聚合夹具（015 节点测速分区所在弹窗的布局自检入口；随临时 DATA_DIR 销毁）。
    await seedSubstoreAggregate(api, { name: 'UI Check 订阅', slug: 'uicheck-substore' });
  } finally {
    await api.dispose();
  }
}
