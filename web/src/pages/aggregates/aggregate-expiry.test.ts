import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  countdownLabel,
  effectiveEnabled,
  endOfLocalDay,
  expiryBadgeView,
  expiryFact,
  expiryFormError,
  expiryFormFromSaved,
  expiryPayload,
  expiryPreview,
  expiryPresetDays,
  isExpired,
  localDateValue,
  localTimeValue,
  soonestExpiryWithin,
  useExpiryNow,
} from './aggregate-expiry-model';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-30T10:00:00.000Z');
const iso = (time: number) => new Date(time).toISOString();

describe('倒计时文案（01 §3.4.3，向上取整）', () => {
  it('30 天刚保存显示 30 天后到期，过一天显示 29 天', () => {
    expect(countdownLabel(30 * DAY)).toBe('30 天后到期');
    expect(countdownLabel(30 * DAY - 1)).toBe('30 天后到期');
    expect(countdownLabel(29 * DAY)).toBe('29 天后到期');
    expect(countdownLabel(29 * DAY - 1)).toBe('29 天后到期');
  });

  it('6 天 23 小时向上取整为 7 天，23 小时用小时', () => {
    expect(countdownLabel(6 * DAY + 23 * HOUR)).toBe('7 天后到期');
    expect(countdownLabel(23 * HOUR)).toBe('23 小时后到期');
    expect(countdownLabel(2 * HOUR + 1)).toBe('3 小时后到期');
    expect(countdownLabel(HOUR)).toBe('1 小时后到期');
  });

  it('不足 1 小时固定「1 小时内到期」，0 与负数同样', () => {
    expect(countdownLabel(30 * 60_000)).toBe('1 小时内到期');
    expect(countdownLabel(1)).toBe('1 小时内到期');
    expect(countdownLabel(0)).toBe('1 小时内到期');
  });
});

describe('到期徽标矩阵（02 §2.1.3）', () => {
  it('启用且未到期：warn 倒计时，title 给精确时刻', () => {
    const expiresAt = iso(NOW + 30 * DAY - 1000);
    const view = expiryBadgeView(expiresAt, true, NOW);
    expect(view).toMatchObject({ tone: 'warn', label: '30 天后到期' });
    expect(view?.title).toContain('到期时间：');
  });

  it('已到期：danger「到期停止」，不论开关', () => {
    const expiresAt = iso(NOW - 1000);
    expect(expiryBadgeView(expiresAt, true, NOW)).toMatchObject({
      tone: 'danger',
      label: '到期停止',
    });
    expect(expiryBadgeView(expiresAt, false, NOW)).toMatchObject({
      tone: 'danger',
      label: '到期停止',
    });
  });

  it('停用且未到期 / 永久：无徽标', () => {
    expect(expiryBadgeView(iso(NOW + DAY), false, NOW)).toBeNull();
    expect(expiryBadgeView(null, true, NOW)).toBeNull();
    expect(expiryBadgeView(undefined, false, NOW)).toBeNull();
  });

  it('非法到期值按已到期处理（fail-closed，空串/空白同样到期）', () => {
    expect(isExpired('not-a-date', NOW)).toBe(true);
    expect(expiryBadgeView('not-a-date', true, NOW)?.label).toBe('到期停止');
    expect(isExpired(null, NOW)).toBe(false);
    expect(isExpired(undefined, NOW)).toBe(false);
    expect(isExpired('', NOW)).toBe(true);
    expect(isExpired('   ', NOW)).toBe(true);
    expect(expiryBadgeView('', true, NOW)?.label).toBe('到期停止');
    expect(expiryBadgeView('   ', false, NOW)?.label).toBe('到期停止');
  });

  it('展示用已启用 = 开关为开且未到期', () => {
    const future = iso(NOW + DAY);
    const past = iso(NOW - DAY);
    expect(effectiveEnabled(true, future, NOW)).toBe(true);
    expect(effectiveEnabled(false, future, NOW)).toBe(false);
    expect(effectiveEnabled(true, past, NOW)).toBe(false);
    expect(effectiveEnabled(true, null, NOW)).toBe(true);
  });
});

describe('有效期表单与保存入参', () => {
  it('已保存值回填为自定义 + 本地日期（不换算快捷项）；永久回填永久', () => {
    expect(expiryFormFromSaved(null)).toEqual({ preset: 'never', date: '' });
    expect(expiryFormFromSaved('')).toEqual({ preset: 'never', date: '' });
    const saved = iso(NOW);
    const form = expiryFormFromSaved(saved);
    expect(form.preset).toBe('custom');
    expect(form.date).toBe(localDateValue(NOW));
    expect(expiryFormError(form)).toBe('');
  });

  it('快捷保存后不改有效期再保存：原绝对时刻原样提交，不顺延到当天结束（02 §4.1）', () => {
    const saved = '2026-12-30T02:00:00.000Z';
    const form = expiryFormFromSaved(saved);
    expect(form).toMatchObject({
      preset: 'custom',
      date: localDateValue(Date.parse(saved)),
      savedAt: saved,
    });
    // 即使当前时刻已过去数天，原时刻也不重新起算。
    expect(expiryPayload(form, NOW + 5 * DAY)).toBe(saved);
    expect(expiryPreview(form, NOW)?.text).toContain(localTimeValue(Date.parse(saved)));
    // 一旦改成日期（丢弃 savedAt），按该日期当天结束提交。
    expect(expiryPayload({ preset: 'custom', date: form.date }, NOW)).toBe(
      iso(endOfLocalDay(form.date) as number),
    );
  });

  it('自定义日期按浏览器本地时区当天 23:59:59.999 提交', () => {
    const end = endOfLocalDay('2026-12-30');
    expect(end).not.toBeNull();
    const local = new Date(end as number);
    expect(local.getFullYear()).toBe(2026);
    expect(local.getMonth()).toBe(11);
    expect(local.getDate()).toBe(30);
    expect(local.getHours()).toBe(23);
    expect(local.getMinutes()).toBe(59);
    expect(local.getSeconds()).toBe(59);
    expect(local.getMilliseconds()).toBe(999);
    expect(expiryPayload({ preset: 'custom', date: '2026-12-30' }, NOW)).toBe(iso(end as number));
  });

  it('永久提交 null；快捷按保存时刻 + N 天（保存时计算，不提前起算）', () => {
    expect(expiryPayload({ preset: 'never', date: '' }, NOW)).toBeNull();
    expect(expiryPresetDays('never')).toBeNull();
    expect(expiryPresetDays('custom')).toBeNull();
    expect(expiryPayload({ preset: '7', date: '' }, NOW)).toBe(iso(NOW + 7 * DAY));
    expect(expiryPayload({ preset: '30', date: '' }, NOW)).toBe(iso(NOW + 30 * DAY));
    expect(expiryPayload({ preset: '90', date: '' }, NOW)).toBe(iso(NOW + 90 * DAY));
    expect(expiryPayload({ preset: '365', date: '' }, NOW)).toBe(iso(NOW + 365 * DAY));
  });
});

describe('有效期表单校验与预览', () => {
  it('自定义空日期是唯一阻断项：错误文案逐字', () => {
    expect(expiryFormError({ preset: 'custom', date: '' })).toBe('请选择到期日期');
    expect(expiryFormError({ preset: 'custom', date: '2026-13-40' })).toBe('请选择到期日期');
    expect(expiryFormError({ preset: '30', date: '' })).toBe('');
    expect(expiryFormError({ preset: 'never', date: '' })).toBe('');
  });

  it('预览文案逐字：预设 / 自定义 / 过去日期警告 / 永久不显示', () => {
    expect(expiryPreview({ preset: '30', date: '' }, NOW)).toEqual({
      text: '保存后 30 天到期',
      warning: '',
    });
    const future = expiryPreview({ preset: 'custom', date: '2026-12-30' }, NOW);
    expect(future?.text).toMatch(/^将于 \d{4}\/\d{2}\/\d{2} 23:59 到期$/);
    expect(future?.warning).toBe('');
    expect(expiryPreview({ preset: 'custom', date: '2020-01-01' }, NOW)?.warning).toBe(
      '该日期已过去，保存后立即停用。',
    );
    expect(expiryPreview({ preset: 'never', date: '' }, NOW)).toBeNull();
    expect(expiryPreview({ preset: 'custom', date: '' }, NOW)).toBeNull();
  });
});

describe('数据区「到期」格（AC-20）', () => {
  it('永久显示「永久」，有到期显示日期与完整时刻 title', () => {
    expect(expiryFact(null)).toEqual({ label: '到期', value: '永久' });
    expect(expiryFact(undefined).value).toBe('永久');
    // 读取侧 fail-closed：库内异常值不得展示成「永久」。
    expect(expiryFact('')).toEqual({ label: '到期', value: '无效', title: '到期时间无效' });
    expect(expiryFact('not-a-date').value).toBe('无效');
    const fact = expiryFact(iso(NOW));
    expect(fact.label).toBe('到期');
    expect(fact.title).toContain('2026/11/30');
    const html = renderToStaticMarkup(createElement('span', null, fact.value));
    expect(html).toContain('font-mono');
    expect(html).toContain('text-[13px]');
    expect(html).toContain('tabular-nums');
    expect(html).toMatch(/\d{4}\/\d{2}\/\d{2}/);
  });
});

describe('到期时钟', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('只调度 60 秒内且未到期的最近一个到期时刻', () => {
    expect(soonestExpiryWithin([iso(NOW + 30_000), iso(NOW + 10_000), null], NOW, 60_000)).toBe(
      NOW + 10_000,
    );
    expect(soonestExpiryWithin([iso(NOW - 1)], NOW, 60_000)).toBeNull();
    expect(soonestExpiryWithin([iso(NOW + 90_000)], NOW, 60_000)).toBeNull();
    expect(soonestExpiryWithin([], NOW, 60_000)).toBeNull();
  });

  it('60 秒内到期的聚合在到期瞬间重渲染，30 秒时钟兜底', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const expiresAt = iso(NOW + 30_000);
    const { result } = renderHook(() => useExpiryNow([expiresAt]));
    expect(result.current).toBe(NOW);
    expect(isExpired(expiresAt, result.current)).toBe(false);
    act(() => {
      vi.advanceTimersByTime(30_100);
    });
    expect(result.current).toBeGreaterThanOrEqual(NOW + 30_000);
    expect(isExpired(expiresAt, result.current)).toBe(true);
  });
});
