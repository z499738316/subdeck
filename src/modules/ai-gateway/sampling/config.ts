/*
 * AI 请求采样配置（4.11.0）：默认关闭、数值范围校验、进程内单例即时生效。
 * 配置保存在 settings 表的新增键；不进入通用 /api/v1/settings 的读写视图与白名单。
 * 解析失败一律 fail-closed（只有明确 '1' 才视为开启）。
 */
import type { PlatformDatabase, SqlValue } from '../../../types/db.js';

export const SAMPLING_TOTAL_LIMIT = 20_000;

export const SAMPLING_DEFAULTS = Object.freeze({
  enabled: false,
  ratioPercent: 10,
  maxPerHour: 100,
  retentionHours: 24,
});

export const SAMPLING_LIMITS: Readonly<Record<string, readonly number[]>> = Object.freeze({
  ratioPercent: [1, 100],
  maxPerHour: [1, 1000],
  retentionHours: [1, 72],
});

export const SAMPLING_SETTING_KEYS = Object.freeze({
  enabled: 'ai_sampling_enabled',
  ratioPercent: 'ai_sampling_ratio_percent',
  maxPerHour: 'ai_sampling_max_per_hour',
  retentionHours: 'ai_sampling_retention_hours',
});

/** 单键读取 seam：key 与默认值由调用方给出，返回原始 stored 值。 */
type SettingGetter = (key: string, fallback: string) => unknown;

/** 校验通过后的四键配置值（maxTotal 由调用侧补齐）。 */
interface SamplingConfigValues {
  enabled: boolean;
  ratioPercent: number;
  maxPerHour: number;
  retentionHours: number;
}

/** 进程内配置视图：四键 + 固定总量上限。 */
interface SamplingConfigView extends SamplingConfigValues {
  maxTotal: number;
}

/** 更新体读取视图：来自 HTTP JSON，字段保持 unknown，逐项校验。 */
interface SamplingUpdateInput {
  enabled?: unknown;
  ratioPercent?: unknown;
  maxPerHour?: unknown;
  retentionHours?: unknown;
  [key: string]: unknown;
}

interface SamplingFieldError {
  path: string;
  message: string;
}

type SamplingUpdateResult =
  { ok: true; value: SamplingConfigValues } | { ok: false; fieldErrors: SamplingFieldError[] };

interface SamplingConfigOptions {
  db?: PlatformDatabase;
  getSetting?: SettingGetter | null;
}

function parseBoundedInt(value: unknown, [min, max]: readonly number[], fallback: number): number {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return fallback;
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < min || number > max) return fallback;
  return number;
}

/** 读取（fail-closed）：开关只认 '1'；数值越界/损坏回落到默认值。 */
export function readSamplingConfig(getSetting: unknown) {
  const read: SettingGetter =
    typeof getSetting === 'function' ? (getSetting as SettingGetter) : () => null;
  return {
    enabled: String(read(SAMPLING_SETTING_KEYS.enabled, '0') ?? '') === '1',
    ratioPercent: parseBoundedInt(
      read(SAMPLING_SETTING_KEYS.ratioPercent, ''),
      SAMPLING_LIMITS.ratioPercent,
      SAMPLING_DEFAULTS.ratioPercent,
    ),
    maxPerHour: parseBoundedInt(
      read(SAMPLING_SETTING_KEYS.maxPerHour, ''),
      SAMPLING_LIMITS.maxPerHour,
      SAMPLING_DEFAULTS.maxPerHour,
    ),
    retentionHours: parseBoundedInt(
      read(SAMPLING_SETTING_KEYS.retentionHours, ''),
      SAMPLING_LIMITS.retentionHours,
      SAMPLING_DEFAULTS.retentionHours,
    ),
    maxTotal: SAMPLING_TOTAL_LIMIT,
  };
}

/**
 * 严格校验更新体；返回 { ok:true, value } 或 { ok:false, fieldErrors }。
 * fieldErrors.path 与 HTTP 422 契约一致（body.<field>）。
 */
export function validateSamplingUpdate(input: unknown = {}): SamplingUpdateResult {
  // 边界：HTTP 更新体 JSON 对象；字段保持 unknown，逐项做类型/范围校验。
  const body = (
    input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  ) as SamplingUpdateInput;
  const fieldErrors: SamplingFieldError[] = [];
  const fail = (path: string, message: string) =>
    fieldErrors.push({ path: `body.${path}`, message });
  for (const field of ['enabled', 'ratioPercent', 'maxPerHour', 'retentionHours']) {
    if (!Object.hasOwn(body, field)) fail(field, '缺少必填字段');
  }
  if (Object.hasOwn(body, 'enabled') && typeof body.enabled !== 'boolean') {
    fail('enabled', '类型不正确');
  }
  for (const [field, label] of [
    ['ratioPercent', '采样比例需为 1–100 的整数'],
    ['maxPerHour', '每小时上限需为 1–1000 的整数'],
    ['retentionHours', '保留期需为 1–72 小时的整数'],
  ]) {
    if (!Object.hasOwn(body, field)) continue;
    const [min, max] = SAMPLING_LIMITS[field];
    const value = body[field];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      fail(field, label);
    }
  }
  if (fieldErrors.length) return { ok: false, fieldErrors: fieldErrors.slice(0, 20) };
  // 边界：fieldErrors 为空即已通过上面的类型/范围校验；运行期取值保持原对象。
  return {
    ok: true,
    value: {
      enabled: body.enabled,
      ratioPercent: body.ratioPercent,
      maxPerHour: body.maxPerHour,
      retentionHours: body.retentionHours,
    } as SamplingConfigValues,
  };
}

function readSettingRow(db: PlatformDatabase, key: string): SqlValue | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

/**
 * 配置单例：启动从 DB 读取；保存成功即更新内存，下一条请求立即生效。
 * 写库失败时不更新内存（保持旧配置），由路由返回 500 并就地提示。
 */
export function createSamplingConfig({ db, getSetting = null }: SamplingConfigOptions = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('采样配置需要数据库连接');
  // 别名：通过校验后连接类型收窄为 PlatformDatabase；运行期同一连接对象。
  const database: PlatformDatabase = db;
  const read: SettingGetter = getSetting || ((key: string) => readSettingRow(database, key));
  let current: SamplingConfigView = readSamplingConfig(read);
  return {
    read() {
      return { ...current };
    },
    save(value: SamplingConfigValues) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const statement = database.prepare(
          `INSERT INTO settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        );
        statement.run(SAMPLING_SETTING_KEYS.enabled, value.enabled ? '1' : '0');
        statement.run(SAMPLING_SETTING_KEYS.ratioPercent, String(value.ratioPercent));
        statement.run(SAMPLING_SETTING_KEYS.maxPerHour, String(value.maxPerHour));
        statement.run(SAMPLING_SETTING_KEYS.retentionHours, String(value.retentionHours));
        database.exec('COMMIT');
      } catch (err) {
        try {
          database.exec('ROLLBACK');
        } catch {
          /* 事务已回滚 */
        }
        throw err;
      }
      current = { ...value, maxTotal: SAMPLING_TOTAL_LIMIT };
      return this.read();
    },
  };
}

/** 测试/重启场景：从 DB 重新读取（不改变已有配置）。 */
export function reloadSamplingConfig(store: unknown, getSetting: unknown) {
  return readSamplingConfig(getSetting);
}
