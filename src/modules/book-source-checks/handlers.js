import {
  cancelBookSourceCheckRun,
  estimateBookSourceCheckScope,
  exportBookSourceCheckCsv,
  getBookSourceCheckDetail,
  getBookSourceCheckOverview,
  getBookSourceCheckRun,
  listBookSourceCheckRuns,
  previewBookSourceHealthAggregate,
  runSingleBookSourceCheck,
  startBookSourceCheckRun,
} from '../../book-source-checks.js';

/*
 * D3 书源可达性体检 handler。
 * parseIdList / readBookSourceScope 只被本域使用，随 handler 一起迁移；
 * 路由注册顺序仍由 server.js 决定，literal 路由必须先于 /:hash。
 * 工厂按查询 / 发起 / 导出拆分，避免单个工厂函数超出门禁的 60 行上限。
 */
export function createBookSourceChecksHandlers(deps) {
  return {
    ...createBookSourceCheckQueryHandlers(deps),
    ...createBookSourceCheckRunHandlers(deps),
    ...createBookSourceCheckExportHandlers(deps),
  };
}

function parseIdList(value) {
  if (Array.isArray(value)) return value.flatMap((item) => parseIdList(item));
  return String(value || '')
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isInteger(item) && item > 0);
}

function readBookSourceScope(query) {
  const mode = String(query.get('mode') || 'all') === 'selected' ? 'selected' : 'all';
  return { mode, resourceIds: parseIdList(query.get('resourceIds')) };
}

function createBookSourceCheckQueryHandlers({ sendJson }) {
  async function handleBookSourceCheckOverview(req, res, { query }) {
    const collectionId = Number(query.get('collectionId') || 0) || 0;
    sendJson(
      res,
      200,
      getBookSourceCheckOverview({
        status: query.get('status') || 'all',
        collectionId,
        q: query.get('q') || '',
        page: Number(query.get('page') || 1) || 1,
        pageSize: Number(query.get('pageSize') || 50) || 50,
      }),
    );
  }

  async function handleEstimateBookSourceCheck(req, res, { query }) {
    sendJson(res, 200, estimateBookSourceCheckScope(readBookSourceScope(query)));
  }

  async function handlePreviewBookSourceHealthAggregate(req, res, { query }) {
    const scope = readBookSourceScope(query);
    sendJson(
      res,
      200,
      previewBookSourceHealthAggregate({
        mode: scope.mode,
        resourceIds: scope.resourceIds,
        healthFilter: String(query.get('healthFilter') || 'all'),
      }),
    );
  }

  async function handleListBookSourceCheckRuns(req, res, { query }) {
    sendJson(res, 200, {
      items: listBookSourceCheckRuns(Number(query.get('limit') || 10) || 10),
    });
  }

  async function handleGetBookSourceCheckRun(req, res, { params }) {
    sendJson(res, 200, { run: getBookSourceCheckRun(params[0]) });
  }

  async function handleBookSourceCheckDetail(req, res, { params }) {
    sendJson(res, 200, getBookSourceCheckDetail(params[0]));
  }

  return {
    handleBookSourceCheckOverview,
    handleEstimateBookSourceCheck,
    handlePreviewBookSourceHealthAggregate,
    handleListBookSourceCheckRuns,
    handleGetBookSourceCheckRun,
    handleBookSourceCheckDetail,
  };
}

function createBookSourceCheckRunHandlers({ sendJson, readJson, audit }) {
  async function handleStartBookSourceCheckRun(req, res) {
    const body = await readJson(req);
    const run = await startBookSourceCheckRun({
      scope: body.scope || body,
      trigger: 'manual',
    });
    audit(req, 'book_source.check_run', {
      targetType: 'book_source',
      targetName: '书源体检',
      detail: { runId: run.runId, total: run.total, remaining: run.remaining },
    });
    sendJson(res, 202, { run });
  }

  async function handleCancelBookSourceCheckRun(req, res, { params }) {
    const result = cancelBookSourceCheckRun(params[0]);
    audit(req, 'book_source.check_cancel', {
      targetType: 'book_source',
      targetName: '书源体检',
      detail: { runId: result.runId },
    });
    sendJson(res, 200, result);
  }

  async function handleRecheckBookSource(req, res, { params }) {
    const result = await runSingleBookSourceCheck(params[0]);
    audit(req, 'book_source.check_single', {
      targetType: 'book_source',
      targetName: result.check?.name || '书源',
      detail: { status: result.check?.status || 'unknown' },
    });
    sendJson(res, 200, result);
  }

  return {
    handleStartBookSourceCheckRun,
    handleCancelBookSourceCheckRun,
    handleRecheckBookSource,
  };
}

function createBookSourceCheckExportHandlers({ audit }) {
  async function handleExportBookSourceCheckRun(req, res, { params, query }) {
    const result = exportBookSourceCheckCsv({
      runId: params[0],
      status: query.get('status') || 'all',
      collectionId: Number(query.get('collectionId') || 0) || 0,
      q: query.get('q') || '',
    });
    // 审计只记录批次、行数与筛选指纹，不写 CSV 内容。
    audit(req, 'book_source.export', {
      targetType: 'book_source',
      targetName: '书源体检导出',
      detail: {
        runId: result.runId,
        rows: result.rowCount,
        filterHash: result.filterHash,
      },
    });
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Length': Buffer.byteLength(result.csv),
      'Content-Disposition': `attachment; filename="${result.filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Export-Rows': String(result.rowCount),
    });
    res.end(result.csv);
  }

  return { handleExportBookSourceCheckRun };
}
