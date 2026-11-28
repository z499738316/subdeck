import { ExpressionError, previewPricingExpression } from '../../shared/ai/pricing/index.js';
import {
  describeHolidayCalendar,
  loadHolidayCalendar,
  resetHolidayOverrides,
  saveHolidayOverrides,
} from '../holidays/service.js';
import {
  clearHolidayRemoteCache,
  readHolidayRemoteConfig,
  refreshHolidayCalendar,
  saveHolidayRemoteConfig,
  startHolidayRefreshScheduler,
  stopHolidayRefreshScheduler,
} from '../../holiday-fetch.js';
import { findResourceById } from '../../db.js';
import { normalizeAiModelConfig } from '../../resources.js';
import { runAiChat, testAiConnection } from '../ai-assistant/service.js';
import { fetchAiModels, hasEnabledKey, testAiUpstream } from '../ai-gateway/service.js';
import { normalizeAiAuthMode } from '../../shared/ai/protocol/index.js';
import { HttpError } from '../../errors.js';
import { getAiUsageReport, pruneAiUsageCounters } from '../ai-gateway/service.js';

/*
 * P5 AI 管理端 handler 工厂：计费试算、节假日、连通性测试、助手对话与用量统计。
 *
 * 只做 HTTP 参数解析、审计与响应编排；解析/存储/上游调用分别由
 * shared/ai/pricing、infra/holidays*、ai-assistant 与 ai-gateway 提供。
 * 不 import server.js，行为与原先的 server.js 内联实现保持一致。
 */

// 13 个月保留的懒清理节流：与原 server.js 模块级状态一致，每小时最多一次。
let lastAiUsagePruneAt = 0;

export function createAiAdminHandlers({ sendJson, readJson, audit }) {
  return {
    ...createPricingHandlers({ sendJson, readJson }),
    ...createHolidayHandlers({ sendJson, readJson }),
    ...createHolidayRefreshHandlers({ sendJson, readJson, audit }),
    ...createHolidaySourceHandlers({ sendJson, readJson, audit }),
    ...createAiTestHandlers({ sendJson, readJson }),
    ...createAiChatHandlers({ sendJson, readJson, audit }),
    ...createAiUsageHandlers({ sendJson }),
  };
}

function createPricingHandlers({ sendJson, readJson }) {
  /*
   * 计费表达式试算：与保存/统计共用 ai-pricing 的解析与求值逻辑，
   * 不落库、不写审计。错误统一映射成 400 + code/index/length。
   */
  async function handlePreviewAiPricing(req, res) {
    const body = await readJson(req);
    try {
      const result = previewPricingExpression({
        expression: body.expression,
        usage: body.usage,
        time: body.time,
        calendar: loadHolidayCalendar(),
      });
      sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof ExpressionError) {
        throw new HttpError(400, error.message, {
          code: 'invalid_expression',
          field: 'ai.pricing.expression',
          index: error.index,
          length: error.length,
        });
      }
      throw new HttpError(400, `试算失败：${error instanceof Error ? error.message : '未知错误'}`, {
        code: 'invalid_preview',
      });
    }
  }

  return { handlePreviewAiPricing };
}

function createHolidayHandlers({ sendJson, readJson }) {
  async function handleGetAiHolidays(req, res) {
    sendJson(res, 200, describeHolidayCalendar());
  }

  async function handleSaveAiHolidays(req, res) {
    const body = await readJson(req);
    if (body.json !== undefined && typeof body.json !== 'string') {
      throw new HttpError(400, '节假日覆盖数据必须是字符串', {
        code: 'invalid_holidays',
        errors: [{ message: '节假日覆盖数据必须是字符串' }],
      });
    }
    const result = saveHolidayOverrides(body.json ?? '');
    if (!result.ok) {
      const first = result.errors?.[0];
      throw new HttpError(400, first?.message || '节假日覆盖数据无效', {
        code: 'invalid_holidays',
        errors: result.errors || [],
      });
    }
    // 与原实现一致：响应体不含内部 ok 标记，只返回日历字段。
    const calendar = { ...result };
    delete calendar.ok;
    sendJson(res, 200, calendar);
  }

  async function handleResetAiHolidays(req, res) {
    sendJson(res, 200, resetHolidayOverrides());
  }

  return { handleGetAiHolidays, handleSaveAiHolidays, handleResetAiHolidays };
}

function createHolidayRefreshHandlers({ sendJson, readJson, audit }) {
  async function handleRefreshAiHolidays(req, res) {
    const body = await readJson(req);
    const year =
      body.year === undefined || body.year === null || body.year === '' ? null : Number(body.year);
    const result = await refreshHolidayCalendar({ year });
    audit(req, 'holiday.refresh', {
      targetType: 'settings',
      targetName: '节假日数据',
      detail: {
        years: result.years,
        trigger: 'manual',
        results: (result.results || []).map((item) => ({
          year: item.year,
          status: item.status,
          source: item.source,
          httpStatus: item.httpStatus,
          durationMs: item.durationMs,
          entries: item.entries,
          errorCode: item.code || undefined,
        })),
        conflictYears: result.conflictYears,
      },
    });
    sendJson(res, 200, { ...result, remote: describeHolidayCalendar().remote });
  }

  async function handleClearAiHolidayCache(req, res) {
    const result = clearHolidayRemoteCache();
    audit(req, 'holiday.cache_clear', {
      targetType: 'settings',
      targetName: '节假日远程缓存',
      detail: { clearedYears: result.clearedYears },
    });
    sendJson(res, 200, { ...result, remote: describeHolidayCalendar().remote });
  }

  return { handleRefreshAiHolidays, handleClearAiHolidayCache };
}

function createHolidaySourceHandlers({ sendJson, readJson, audit }) {
  async function handleUpdateAiHolidaySource(req, res) {
    const body = await readJson(req);
    const before = readHolidayRemoteConfig();
    const config = saveHolidayRemoteConfig(body);
    if (config.enabled) startHolidayRefreshScheduler();
    else stopHolidayRefreshScheduler();
    audit(req, 'holiday.source', {
      targetType: 'settings',
      targetName: '节假日数据源',
      detail: {
        enabled: config.enabled,
        refreshHours: config.refreshHours,
        beforeEnabled: before.enabled,
        beforeRefreshHours: before.refreshHours,
      },
    });
    sendJson(res, 200, { remote: describeHolidayCalendar().remote });
  }

  return { handleUpdateAiHolidaySource };
}

function createAiTestHandlers({ sendJson, readJson }) {
  async function handleTestAi(req, res) {
    const result = await testAiConnection();
    sendJson(res, 200, result);
  }

  function requireAiModel(id) {
    if (id === undefined || id === null || id === '') return null;
    const resource = findResourceById(id);
    if (!resource) throw new HttpError(404, 'AI 模型不存在');
    if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
    return resource;
  }

  /** 测试连接密钥要求：auto 且未提交密钥且无启用密钥时才要求填写。 */
  function testRequiresKey(aiInput, resource) {
    const auth = normalizeAiAuthMode(aiInput.auth ?? resource?.ai?.auth);
    if (auth === 'none') return false;
    if (String(aiInput.apiKey || '').trim()) return false;
    return !(resource?.id && hasEnabledKey(resource.id));
  }

  async function handleTestAiModel(req, res) {
    const body = await readJson(req);
    const resource = requireAiModel(body.resourceId);
    const aiInput = body.ai && typeof body.ai === 'object' ? body.ai : {};
    const { errors, warnings, value } = normalizeAiModelConfig(aiInput, resource?.ai, {
      requireKey: testRequiresKey(aiInput, resource),
      /* 测试连接不校验计费，保证计费输入有误时仍可验证上游。 */
      validatePricing: false,
    });
    if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });
    const result = await testAiUpstream({ resource, ai: value, apiKey: value.apiKey });
    sendJson(res, 200, { result, warnings });
  }

  async function handleFetchAiModels(req, res) {
    const body = await readJson(req);
    const resource = requireAiModel(body.resourceId);
    const result = await fetchAiModels({
      resource,
      baseUrl: body.baseUrl,
      auth: body.auth,
      apiKey: body.apiKey,
    });
    sendJson(res, 200, result);
  }

  return { handleTestAi, handleTestAiModel, handleFetchAiModels };
}

function createAiChatHandlers({ sendJson, readJson, audit }) {
  async function handleAiChat(req, res) {
    const body = await readJson(req);
    let resource = null;
    if (body.resourceId !== undefined && body.resourceId !== null && body.resourceId !== '') {
      resource = findResourceById(body.resourceId);
      if (!resource) throw new HttpError(404, '资源不存在');
    }
    const currentContent =
      typeof body.currentContent === 'string' ? body.currentContent : undefined;
    const result = await runAiChat({
      messages: body.messages,
      resource,
      content: currentContent,
      desiredKind: body.desiredKind,
      task: body.task,
    });
    audit(req, 'ai.chat', {
      targetType: resource ? 'resource' : 'settings',
      targetId: resource?.id ?? null,
      targetName: resource?.name || 'AI 助手',
      detail: {
        desiredKind: body.desiredKind || '',
        task: result.budget?.task || body.task || 'chat',
      },
    });
    sendJson(res, 200, result);
  }

  return { handleAiChat };
}

function createAiUsageHandlers({ sendJson }) {
  async function handleAiUsage(req, res, { query }) {
    // 13 个月保留：查询时懒清理，每小时最多一次，避免每次统计都扫表。
    if (Date.now() - lastAiUsagePruneAt > 60 * 60 * 1000) {
      lastAiUsagePruneAt = Date.now();
      try {
        pruneAiUsageCounters();
      } catch {
        /* 清理失败不影响用量查询 */
      }
    }
    sendJson(
      res,
      200,
      getAiUsageReport({
        scope: query?.get('scope') || 'aggregate',
        period: query?.get('period') || 'day',
      }),
    );
  }

  return { handleAiUsage };
}
