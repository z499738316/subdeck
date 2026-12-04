/*
 * B3a 节假日路由（6 条）：GET/PUT、reset、refresh、source、cache。
 * 只做 HTTP 编排与错误码映射；业务规则在 holidays 服务与共享校验里。
 */
import { createApiError } from '../errors.js';
import { API_SCHEMAS } from '../contracts/index.js';
import {
  HOLIDAY_CALENDAR_RESPONSE,
  HOLIDAY_REFRESH_REQUEST,
  HOLIDAY_REFRESH_RESPONSE,
  HOLIDAY_SAVE_REQUEST,
  HOLIDAY_SOURCE_REQUEST,
  HOLIDAY_SOURCE_RESPONSE,
} from '../contracts/holiday-contracts.js';
import { EmptyBodySchema, sendData, sendNoContent } from './route-helpers.js';
import { adminUsername, writeAudit } from './audit-helper.js';
import { HOLIDAY_OVERRIDE_STORE_MAX_BYTES } from '../../../shared/ai/holidays/index.js';

function remapBusinessError(error, field) {
  const code = error?.extra?.code;
  if (code === 'invalid_holiday_year' || code === 'invalid_holiday_source') {
    const path = `body.${error?.extra?.field || field}`;
    throw createApiError(422, code, error.message, {
      fieldErrors: [{ path, message: String(error.message || '参数不合法').slice(0, 200) }],
    });
  }
  throw error;
}

function calendarFromResult(result) {
  const calendar = { ...result };
  delete calendar.ok;
  return calendar;
}

function invalidHolidayError(result) {
  const errors = Array.isArray(result.errors) ? result.errors.slice(0, 20) : [];
  return createApiError(422, 'invalid_holidays', errors[0]?.message || '节假日覆盖数据无效', {
    fieldErrors: errors.map((item) => ({
      path: 'body.json',
      message: String(item?.message || '节假日覆盖数据无效').slice(0, 200),
    })),
  });
}

function registerGetHolidays(app, context) {
  app.get(
    '/api/v1/settings/ai-holidays',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        response: { 200: HOLIDAY_CALENDAR_RESPONSE },
      },
    },
    async (request, reply) => {
      sendData(reply, context.services.holidaysService.describeHolidayCalendar());
    },
  );
}

function registerSaveHolidays(app, context) {
  app.put(
    '/api/v1/settings/ai-holidays',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: HOLIDAY_SAVE_REQUEST,
        response: { 200: HOLIDAY_CALENDAR_RESPONSE },
      },
    },
    async (request, reply) => {
      const json = request.body?.json;
      if (typeof json !== 'string') {
        throw createApiError(422, 'invalid_holidays', '节假日覆盖数据必须是字符串', {
          fieldErrors: [{ path: 'body.json', message: '节假日覆盖数据必须是字符串' }],
        });
      }
      if (Buffer.byteLength(json, 'utf8') > HOLIDAY_OVERRIDE_STORE_MAX_BYTES) {
        throw createApiError(413, 'payload_too_large');
      }
      const result = context.services.holidaysService.saveHolidayOverrides(json);
      if (!result.ok) {
        // 归一化后的存储文本超过同一上限：拒绝写入，避免“保存成功但读取回退内置”。
        if (result.tooLarge) throw createApiError(413, 'payload_too_large');
        throw invalidHolidayError(result);
      }
      const calendar = calendarFromResult(result);
      writeAudit(
        context,
        request,
        'holiday.overrides_save',
        {
          targetType: 'settings',
          targetName: '节假日数据',
          detail: {
            years: calendar.overrides?.years ?? [],
            count: calendar.overrides?.years?.length ?? 0,
            version: calendar.overrides?.version ?? '',
          },
        },
        await adminUsername(context),
      );
      sendData(reply, calendar);
    },
  );
}

function registerResetHolidays(app, context) {
  app.post(
    '/api/v1/settings/ai-holidays/reset',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: EmptyBodySchema,
        response: { 200: HOLIDAY_CALENDAR_RESPONSE },
      },
    },
    async (request, reply) => {
      const calendar = context.services.holidaysService.resetHolidayOverrides();
      writeAudit(
        context,
        request,
        'holiday.overrides_reset',
        { targetType: 'settings', targetName: '节假日数据', detail: { years: [], count: 0 } },
        await adminUsername(context),
      );
      sendData(reply, calendar);
    },
  );
}

function validateYear(request) {
  const rawYear = request.body?.year;
  if (rawYear !== undefined && (!Number.isInteger(rawYear) || rawYear < 2000 || rawYear > 2100)) {
    throw createApiError(422, 'invalid_holiday_year', '年份必须在 2000–2100 之间', {
      fieldErrors: [{ path: 'body.year', message: '年份必须在 2000–2100 之间' }],
    });
  }
  return rawYear ?? null;
}

function refreshAuditDetail(result) {
  return {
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
  };
}

function registerRefreshHolidays(app, context) {
  app.post(
    '/api/v1/settings/ai-holidays/refresh',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: HOLIDAY_REFRESH_REQUEST,
        response: { 200: HOLIDAY_REFRESH_RESPONSE },
      },
    },
    async (request, reply) => {
      const year = validateYear(request);
      let result;
      try {
        result = await context.services.holidayFetch.refreshHolidayCalendar({ year });
      } catch (error) {
        remapBusinessError(error, 'year');
      }
      const calendar = context.services.holidaysService.describeHolidayCalendar();
      writeAudit(
        context,
        request,
        'holiday.refresh',
        {
          targetType: 'settings',
          targetName: '节假日数据',
          detail: refreshAuditDetail(result),
        },
        await adminUsername(context),
      );
      sendData(reply, {
        years: result.years,
        results: result.results,
        conflictYears: result.conflictYears,
        remote: calendar.remote,
      });
    },
  );
}

function registerSourceHolidays(app, context) {
  app.put(
    '/api/v1/settings/ai-holidays/source',
    {
      schema: {
        querystring: API_SCHEMAS.EmptyQuery,
        body: HOLIDAY_SOURCE_REQUEST,
        response: { 200: HOLIDAY_SOURCE_RESPONSE },
      },
    },
    async (request, reply) => {
      const remote = context.services.holidayFetch;
      const before = remote.readHolidayRemoteConfig();
      let config;
      try {
        // B3a 不启动后台调度：生产入口仍是旧 HTTP；B7 切换时统一接线。
        config = remote.saveHolidayRemoteConfig(request.body || {});
      } catch (error) {
        remapBusinessError(error, 'enabled');
      }
      const calendar = context.services.holidaysService.describeHolidayCalendar();
      writeAudit(
        context,
        request,
        'holiday.source',
        {
          targetType: 'settings',
          targetName: '节假日数据源',
          detail: {
            enabled: config.enabled,
            refreshHours: config.refreshHours,
            beforeEnabled: before.enabled,
            beforeRefreshHours: before.refreshHours,
          },
        },
        await adminUsername(context),
      );
      sendData(reply, { remote: calendar.remote });
    },
  );
}

function registerClearCache(app, context) {
  app.delete(
    '/api/v1/settings/ai-holidays/cache',
    { schema: { querystring: API_SCHEMAS.EmptyQuery } },
    async (request, reply) => {
      const result = context.services.holidayFetch.clearHolidayRemoteCache();
      writeAudit(
        context,
        request,
        'holiday.cache_clear',
        {
          targetType: 'settings',
          targetName: '节假日远程缓存',
          detail: { clearedYears: result.clearedYears },
        },
        await adminUsername(context),
      );
      sendNoContent(reply);
    },
  );
}

export function registerHolidayRoutes(app, context) {
  registerGetHolidays(app, context);
  registerSaveHolidays(app, context);
  registerResetHolidays(app, context);
  registerRefreshHolidays(app, context);
  registerSourceHolidays(app, context);
  registerClearCache(app, context);
}
