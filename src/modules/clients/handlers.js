import { HttpError } from '../../errors.js';
import {
  buildClientGuide,
  copyClientGuideValue,
  getClientLabels,
  getClientStatus,
  saveClientLabels,
} from '../../client-guide.js';

/*
 * D7 设备接入向导与客户端状态 handler。
 * parseGuideTarget 只被本域使用，随 handler 一起迁移。
 * 复制接口的完整链接 / token 只在响应体一次性返回，绝不写入审计。
 * 工厂按接入向导 / 状态与标签拆分，避免单个工厂函数超出门禁的 60 行上限。
 */
export function createClientsHandlers(deps) {
  return {
    ...createClientGuideHandlers(deps),
    ...createClientStatusHandlers(deps),
  };
}

function parseGuideTarget(query) {
  const type = String(query?.get('type') || '');
  const id = Number(query?.get('id'));
  if (type !== 'resource' && type !== 'aggregate') {
    throw new HttpError(400, 'type 只支持 resource 或 aggregate', { field: 'type' });
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'id 无效', { field: 'id' });
  }
  return { type, id };
}

function createClientGuideHandlers({ sendJson, readJson, audit, publicBaseFor }) {
  async function handleClientGuide(req, res, { query }) {
    const { type, id } = parseGuideTarget(query);
    sendJson(res, 200, {
      guide: buildClientGuide({ type, id, baseUrl: publicBaseFor(req) }),
    });
  }

  async function handleCopyClientGuide(req, res) {
    const body = await readJson(req);
    const type = String(body?.type || '');
    const id = Number(body?.id);
    if (type !== 'resource' && type !== 'aggregate') {
      throw new HttpError(400, 'type 只支持 resource 或 aggregate', { field: 'type' });
    }
    if (!Number.isInteger(id) || id <= 0) {
      throw new HttpError(400, 'id 无效', { field: 'id' });
    }
    const result = copyClientGuideValue({
      type,
      id,
      kind: body?.kind || 'link',
      baseUrl: publicBaseFor(req),
    });
    // 审计只记录对象与复制类别，绝不记录完整链接或 token。
    audit(req, 'client.guide_copy', {
      targetType: type,
      targetId: id,
      detail: { kind: result.kind },
    });
    sendJson(res, 200, result, { Pragma: 'no-cache', Expires: '0' });
  }

  return { handleClientGuide, handleCopyClientGuide };
}

function createClientStatusHandlers({ sendJson, readJson, audit }) {
  async function handleClientStatus(req, res, { query }) {
    sendJson(res, 200, getClientStatus({ days: query?.get('days') || 7 }));
  }

  async function handleClientLabels(req, res) {
    sendJson(res, 200, { labels: getClientLabels() });
  }

  async function handleUpdateClientLabels(req, res) {
    const body = await readJson(req);
    const labels = saveClientLabels(body);
    audit(req, 'client.labels.update', {
      targetType: 'client',
      detail: {
        families: labels.filter((item) => item.customized).map((item) => item.family),
        count: labels.filter((item) => item.customized).length,
      },
    });
    sendJson(res, 200, { labels });
  }

  return {
    handleClientStatus,
    handleClientLabels,
    handleUpdateClientLabels,
  };
}
