import {
  checkAllFamilyServices,
  checkFamilyService,
  clearFamilyStatusPageToken,
  createFamilyService,
  deleteFamilyService,
  familyStatusPageData,
  getFamilyService,
  getFamilyStatusPageConfig,
  getFamilyStatusPageLink,
  isFamilyProbeEnabled,
  listFamilyChecks,
  listFamilyServices,
  setFamilyProbeEnabled,
  updateFamilyService,
  updateFamilyStatusPage,
} from '../../family.js';
import { HttpError } from '../../errors.js';

/*
 * D11 家庭服务与只读状态页 handler。
 *
 * 只做参数解析与响应编排；探测、状态页 token 的生成/轮换/加解密全部留在
 * src/family.js。token 明文只在 PUT /status-page（仅生成/轮换）与
 * POST /status-page/link 的 url 中出现，审计只记录状态，绝不含 token。
 * parseFamilyId 仅本域使用，随 handler 迁移并保持全仓唯一实现。
 * 工厂按读 / 写 / 探测 / 状态页拆分，避免单个工厂函数超出门禁的 60 行上限。
 */
export function createFamilyHandlers(deps) {
  return {
    ...createFamilyReadHandlers(deps),
    ...createFamilyWriteHandlers(deps),
    ...createFamilyCheckHandlers(deps),
    ...createFamilyStatusPageHandlers(deps),
  };
}

function parseFamilyId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, '家庭服务 ID 无效');
  return id;
}

function createFamilyReadHandlers({ sendJson }) {
  async function handleListFamilyServices(req, res) {
    sendJson(res, 200, {
      items: listFamilyServices(),
      probeEnabled: isFamilyProbeEnabled(),
      statusPage: getFamilyStatusPageConfig(),
    });
  }

  async function handleFamilyStatus(req, res) {
    const data = familyStatusPageData();
    const counts = { online: 0, auth: 0, error: 0, offline: 0, unknown: 0, disabled: 0 };
    for (const service of listFamilyServices()) {
      if (!service.enabled) counts.disabled += 1;
      else if (counts[service.lastStatus] !== undefined) counts[service.lastStatus] += 1;
    }
    sendJson(res, 200, {
      probeEnabled: isFamilyProbeEnabled(),
      statusPage: getFamilyStatusPageConfig(),
      overall: data.overall,
      updatedAt: data.updatedAt,
      counts,
      total: data.services.length + counts.disabled,
    });
  }

  async function handleFamilyChecks(req, res, { params, query }) {
    const id = parseFamilyId(params[0]);
    sendJson(res, 200, {
      items: listFamilyChecks(id, { limit: query?.get('limit') }),
    });
  }

  return { handleListFamilyServices, handleFamilyStatus, handleFamilyChecks };
}

function familyServiceAudit(service) {
  return {
    targetType: 'family_service',
    targetId: service.id,
    targetName: service.name,
    detail: {
      host: service.host,
      group: service.group,
      allowPrivate: service.allowPrivate,
      intervalSeconds: service.intervalSeconds,
      enabled: service.enabled,
    },
  };
}

function createFamilyWriteHandlers({ sendJson, readJson, audit }) {
  async function handleCreateFamilyService(req, res) {
    const body = await readJson(req);
    const service = await createFamilyService(body);
    audit(req, 'family.service.create', familyServiceAudit(service));
    sendJson(res, 201, { service });
  }

  async function handleUpdateFamilyService(req, res, { params }) {
    const id = parseFamilyId(params[0]);
    const body = await readJson(req);
    const service = await updateFamilyService(id, body);
    audit(req, 'family.service.update', familyServiceAudit(service));
    sendJson(res, 200, { service });
  }

  async function handleDeleteFamilyService(req, res, { params }) {
    const id = parseFamilyId(params[0]);
    const existing = getFamilyService(id);
    if (!existing) throw new HttpError(404, '家庭服务不存在');
    deleteFamilyService(id);
    audit(req, 'family.service.delete', {
      targetType: 'family_service',
      targetId: id,
      targetName: existing.name,
      detail: { host: existing.host, group: existing.group },
    });
    sendJson(res, 200, { ok: true });
  }

  async function handleUpdateFamilyProbe(req, res) {
    const body = await readJson(req);
    if (body?.enabled === undefined) {
      throw new HttpError(400, '缺少 enabled 字段', { field: 'enabled' });
    }
    const probeEnabled = setFamilyProbeEnabled(Boolean(body.enabled));
    audit(req, 'family.probe.update', {
      targetType: 'family_service',
      detail: { enabled: probeEnabled },
    });
    sendJson(res, 200, { probeEnabled });
  }

  return {
    handleCreateFamilyService,
    handleUpdateFamilyService,
    handleDeleteFamilyService,
    handleUpdateFamilyProbe,
  };
}

function createFamilyCheckHandlers({ sendJson, audit }) {
  async function handleCheckFamilyService(req, res, { params }) {
    const id = parseFamilyId(params[0]);
    const result = await checkFamilyService(id);
    audit(req, 'family.service.check', {
      targetType: 'family_service',
      targetId: id,
      targetName: result.name,
      detail: {
        status: result.status,
        httpStatus: result.httpStatus,
        elapsedMs: result.elapsedMs,
      },
    });
    sendJson(res, 200, { result, service: getFamilyService(id) });
  }

  async function handleCheckAllFamilyServices(req, res) {
    const result = await checkAllFamilyServices({ manual: true });
    audit(req, 'family.check_all', {
      targetType: 'family_service',
      detail: {
        checked: result.checked,
        online: result.online,
        auth: result.auth,
        error: result.error,
        offline: result.offline,
      },
    });
    sendJson(res, 200, result);
  }

  return { handleCheckFamilyService, handleCheckAllFamilyServices };
}

function createFamilyStatusPageHandlers(deps) {
  return {
    ...createFamilyStatusPageConfigHandlers(deps),
    ...createFamilyStatusPageTokenHandlers(deps),
  };
}

function createFamilyStatusPageConfigHandlers({ sendJson, readJson, audit, publicBaseFor }) {
  async function handleUpdateFamilyStatusPage(req, res) {
    const body = await readJson(req);
    const { config, token } = updateFamilyStatusPage(body);
    audit(req, 'family.status_page.update', {
      targetType: 'family_status',
      targetName: config.slug,
      detail: {
        enabled: config.enabled,
        hasToken: config.hasToken,
        rotated: Boolean(token),
      },
    });
    // token 只在启用/轮换的这次响应里出现一次；前端必须直接写剪贴板。
    sendJson(res, 200, {
      statusPage: config,
      ...(token ? { token } : {}),
    });
  }

  async function handleFamilyStatusPageLink(req, res) {
    const link = getFamilyStatusPageLink();
    const base = publicBaseFor(req).replace(/\/+$/, '');
    audit(req, 'family.status_page.link', {
      targetType: 'family_status',
      targetName: link.path.replace(/^\/status\//, ''),
      detail: { hasToken: true },
    });
    sendJson(res, 200, { url: `${base}${link.queryPath}` }, { Pragma: 'no-cache', Expires: '0' });
  }

  return { handleUpdateFamilyStatusPage, handleFamilyStatusPageLink };
}

function createFamilyStatusPageTokenHandlers({ sendJson, audit }) {
  async function handleFamilyStatusPageClear(req, res) {
    const result = clearFamilyStatusPageToken();
    if (result.cleared) {
      audit(req, 'family.status_page.clear', {
        targetType: 'family_status',
        targetName: result.previousSlug,
        detail: {
          slug: result.previousSlug,
          enabled: result.previousEnabled,
          hadToken: true,
        },
      });
    }
    // 响应只返回状态摘要与脱敏配置，绝不包含 token 明/密文或掩码。
    sendJson(res, 200, {
      ok: true,
      cleared: result.cleared,
      statusPage: result.config,
    });
  }

  return { handleFamilyStatusPageClear };
}
