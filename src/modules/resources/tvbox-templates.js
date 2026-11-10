import { findResourceById, updateResourceTvboxTemplates } from '../../db.js';
import { normalizeTvboxTemplates } from '../../tvbox-templates.js';
import { previewTvboxTemplates } from '../../tvbox-checks.js';
import { HttpError } from '../../errors.js';
import { serializeResource } from './helpers.js';

/*
 * TVBox EPG / 台标模板 handler。
 *
 * 模板校验、更新、预览全部调用既有 src/tvbox*.js；审计只记录模板主机名与
 * 长度，不写完整模板 URL（模板可能带私有参数）。
 */
export function createResourceTvboxTemplateHandlers({ sendJson, readJson, audit }) {
  async function handleUpdateTvboxTemplates(req, res, { params }) {
    const resource = findResourceById(params[0]);
    if (!resource) throw new HttpError(404, '资源不存在');
    if (resource.kind !== 'tvbox_json') {
      throw new HttpError(400, '只有 TVBox 资源支持 EPG / 台标模板');
    }
    const body = await readJson(req);
    const normalized = normalizeTvboxTemplates({
      epgTemplate: body.epgTemplate,
      logoTemplate: body.logoTemplate,
    });
    if (!normalized.ok) {
      throw new HttpError(400, normalized.error, { field: normalized.field });
    }
    const updated = updateResourceTvboxTemplates(resource.id, normalized.value);
    audit(req, 'tvbox.template_update', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: tvboxTemplateAudit(normalized.value),
    });
    sendJson(res, 200, { resource: serializeResource(updated) });
  }

  async function handlePreviewTvboxTemplates(req, res, { params }) {
    const resource = findResourceById(params[0]);
    if (!resource) throw new HttpError(404, '资源不存在');
    const body = await readJson(req);
    const result = await previewTvboxTemplates(resource, {
      epgTemplate: body.epgTemplate,
      logoTemplate: body.logoTemplate,
    });
    audit(req, 'tvbox.template_preview', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: {
        source: result.source,
        channelCount: result.channelCount,
        previewCount: result.channels.length,
      },
    });
    sendJson(res, 200, result);
  }

  return { handleUpdateTvboxTemplates, handlePreviewTvboxTemplates };
}

function templateAuditHost(template) {
  if (!template) return '';
  try {
    const sample = String(template)
      .replace(/\{name\}/g, 'channel')
      .replace(/\{id\}/g, 'channel')
      .replace(/\{group\}/g, 'group')
      .replace(/\{date\}/g, '20260101');
    return new URL(sample).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function tvboxTemplateAudit(templates = {}) {
  return {
    epg: Boolean(templates.epgTemplate),
    logo: Boolean(templates.logoTemplate),
    epgHost: templateAuditHost(templates.epgTemplate),
    logoHost: templateAuditHost(templates.logoTemplate),
    epgLength: String(templates.epgTemplate || '').length,
    logoLength: String(templates.logoTemplate || '').length,
  };
}
