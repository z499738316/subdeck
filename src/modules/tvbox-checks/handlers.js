import { previewTvboxAggregate } from '../../tvbox-aggregates.js';
import {
  cancelTvboxCheckRun,
  getTvboxCheckDetail,
  getTvboxCheckSummary,
  listTvboxCheckRuns,
  startTvboxCheckRun,
} from '../../tvbox-checks.js';

/*
 * W2-D4 TVBox 体检与预览 handler。
 * EPG / 台标模板的资源级 handler 仍留在 server.js（不属于本波 37 条），
 * 因此 templateAuditHost / tvboxTemplateAudit 不在此模块。
 */
export function createTvboxChecksHandlers({ sendJson, readJson, audit, publicBaseFor }) {
  async function handlePreviewTvbox(req, res) {
    const body = await readJson(req);
    const preview = previewTvboxAggregate(body.config ?? body.content ?? {}, publicBaseFor(req));
    sendJson(res, 200, { preview });
  }

  async function handleTvboxCheckSummary(req, res) {
    sendJson(res, 200, { summary: getTvboxCheckSummary() });
  }

  async function handleListTvboxCheckRuns(req, res, { query }) {
    sendJson(res, 200, {
      items: listTvboxCheckRuns(Number(query.get('limit') || 50) || 50),
    });
  }

  async function handleStartTvboxCheckRun(req, res) {
    const body = await readJson(req);
    const run = await startTvboxCheckRun({
      scope: body.scope || body,
      sampleChannels: Boolean(body.sampleChannels),
    });
    audit(req, 'tvbox.check_run', {
      targetType: 'tvbox',
      targetName: 'TVBox 体检',
      detail: {
        runId: run.runId,
        total: run.total,
        resources: run.resources,
        sampleChannels: Boolean(body.sampleChannels),
      },
    });
    sendJson(res, 202, { run });
  }

  async function handleGetTvboxCheckDetail(req, res, { params }) {
    sendJson(res, 200, getTvboxCheckDetail(params[0]));
  }

  async function handleCancelTvboxCheckRun(req, res, { params }) {
    const result = cancelTvboxCheckRun(params[0]);
    audit(req, 'tvbox.check_cancel', {
      targetType: 'tvbox',
      targetName: 'TVBox 体检',
      detail: { runId: result.runId },
    });
    sendJson(res, 200, result);
  }

  return {
    handlePreviewTvbox,
    handleTvboxCheckSummary,
    handleListTvboxCheckRuns,
    handleStartTvboxCheckRun,
    handleGetTvboxCheckDetail,
    handleCancelTvboxCheckRun,
  };
}
