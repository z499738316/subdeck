import { describe, expect, it } from 'vitest';
import {
  accessAttributionQuery,
  activeTabOf,
  applyLogsPatch,
  attributionFilterCleanup,
  attributionFilterParams,
  rangeCleanupForTab,
  tabRangeToast,
  tabSwitchPatch,
  type LogsPatch,
} from './logs-url';

function searchOf(raw: string, changes: LogsPatch): URLSearchParams {
  return applyLogsPatch(new URLSearchParams(raw), changes);
}

describe('URL 当前 tab 判定', () => {
  it('缺失按流量，合法值原样，非法值返回 null', () => {
    expect(activeTabOf(new URLSearchParams(''))).toBe('traffic');
    expect(activeTabOf(new URLSearchParams('tab=audit'))).toBe('audit');
    expect(activeTabOf(new URLSearchParams('tab=export'))).toBeNull();
  });
});

describe('流量与 AI 范围白名单', () => {
  it('仅接受 24h/7d/30d，缺失回退 24h 且不写补丁', () => {
    for (const tab of ['traffic', 'ai'] as const) {
      expect(rangeCleanupForTab(tab, new URLSearchParams(''))).toEqual({
        range: '24h',
        invalid: false,
        patch: null,
      });
      expect(rangeCleanupForTab(tab, new URLSearchParams('range=7d'))).toEqual({
        range: '7d',
        invalid: false,
        patch: null,
      });
      expect(rangeCleanupForTab(tab, new URLSearchParams('range=24h'))).toEqual({
        range: '24h',
        invalid: false,
        patch: null,
      });
      for (const raw of ['90d', '180d', '365d', 'all', 'bad', '']) {
        expect(rangeCleanupForTab(tab, new URLSearchParams(`range=${raw}`))).toEqual({
          range: '24h',
          invalid: true,
          patch: { range: null, page: null },
        });
      }
    }
  });
});

describe('操作日志与访问日志范围白名单', () => {
  it('操作日志接受 7d/30d/90d/all，其余回退 7d', () => {
    for (const raw of ['7d', '30d', '90d', 'all']) {
      expect(rangeCleanupForTab('audit', new URLSearchParams(`range=${raw}`))).toEqual({
        range: raw,
        invalid: false,
        patch: null,
      });
    }
    for (const raw of ['24h', '180d', 'bad', '']) {
      expect(rangeCleanupForTab('audit', new URLSearchParams(`range=${raw}`))).toEqual({
        range: '7d',
        invalid: true,
        patch: { range: null, page: null },
      });
    }
  });

  it('访问日志接受完整集合；默认 7d，365d 合法性留给保留期收敛', () => {
    expect(rangeCleanupForTab('access', new URLSearchParams(''))).toEqual({
      range: '7d',
      invalid: false,
      patch: null,
    });
    for (const raw of ['24h', '7d', '30d', '90d', '180d', '365d']) {
      expect(rangeCleanupForTab('access', new URLSearchParams(`range=${raw}`))).toEqual({
        range: raw,
        invalid: false,
        patch: null,
      });
    }
    expect(rangeCleanupForTab('access', new URLSearchParams('range=all'))).toEqual({
      range: '7d',
      invalid: true,
      patch: { range: null, page: null },
    });
  });
});

describe('采样与通知不使用 range', () => {
  it('出现即清理', () => {
    for (const tab of ['sampling', 'notify'] as const) {
      expect(rangeCleanupForTab(tab, new URLSearchParams('sampleRange=6h'))).toEqual({
        range: null,
        invalid: false,
        patch: null,
      });
      expect(rangeCleanupForTab(tab, new URLSearchParams('range=24h&sampleRange=6h'))).toEqual({
        range: null,
        invalid: true,
        patch: { range: null, page: null },
      });
    }
  });
});

describe('范围清理轻提示文案', () => {
  it('各 tab 标题与默认范围说明', () => {
    for (const tab of ['traffic', 'ai'] as const) {
      expect(tabRangeToast(tab)).toEqual({
        title: '该页签不支持原时间范围',
        description: '使用默认范围：24 小时',
      });
    }
    for (const tab of ['access', 'audit'] as const) {
      expect(tabRangeToast(tab)).toEqual({
        title: '该页签不支持原时间范围',
        description: '使用默认范围：7 天',
      });
    }
    expect(tabRangeToast('sampling')).toEqual({ title: 'AI 采样使用独立的采样范围' });
    expect(tabRangeToast('notify')).toEqual({
      title: '通知记录固定查看最近 30 天，没有时间范围筛选',
    });
  });
});

describe('切换 tab 的单次补丁', () => {
  it('目标不支持当前 range 时删除 range 与 page 并给出提示', () => {
    const params = new URLSearchParams('tab=access&range=365d&page=2&accessQ=x');
    const toTraffic = tabSwitchPatch(params, 'traffic');
    expect(toTraffic.patch).toEqual({ tab: null, page: null, range: null });
    expect(toTraffic.toast).toEqual({
      title: '该页签不支持原时间范围',
      description: '使用默认范围：24 小时',
    });
    const toAi = tabSwitchPatch(params, 'ai');
    expect(toAi.patch).toEqual({ tab: 'ai', page: null, range: null });
    expect(toAi.toast?.description).toBe('使用默认范围：24 小时');

    const audit90 = tabSwitchPatch(new URLSearchParams('tab=audit&range=90d&page=3'), 'traffic');
    expect(audit90.patch).toEqual({ tab: null, page: null, range: null });
    expect(audit90.toast?.description).toBe('使用默认范围：24 小时');
  });

  it('目标支持当前 range 时保留 range，只移除共享 page', () => {
    const params = new URLSearchParams('tab=access&range=7d&page=2&accessQ=x&sampleRange=6h');
    const toTraffic = tabSwitchPatch(params, 'traffic');
    expect(toTraffic).toEqual({ patch: { tab: null, page: null }, toast: null });
    const next = searchOf(params.toString(), toTraffic.patch);
    expect(next.get('range')).toBe('7d');
    expect(next.get('accessQ')).toBe('x');
    expect(next.get('sampleRange')).toBe('6h');
    expect(next.has('page')).toBe(false);
    expect(next.has('tab')).toBe(false);

    const toAccess = tabSwitchPatch(new URLSearchParams('range=7d&page=2'), 'access');
    expect(toAccess).toEqual({ patch: { tab: 'access', page: null }, toast: null });
    expect(toAccess.patch).not.toHaveProperty('range');
  });

  it('切到采样/通知移除 range 与共享 page，保留 sampleRange 与其他参数', () => {
    const raw = 'tab=access&range=365d&page=2&sampleRange=6h&sampleQ=req&budgetScope=model';
    for (const target of ['sampling', 'notify'] as const) {
      const plan = tabSwitchPatch(new URLSearchParams(raw), target);
      expect(plan.patch).toEqual({ tab: target, page: null, range: null });
      expect(plan.toast).toEqual(tabRangeToast(target));
      const next = searchOf(raw, plan.patch);
      expect(next.get('tab')).toBe(target);
      expect(next.get('sampleRange')).toBe('6h');
      expect(next.get('sampleQ')).toBe('req');
      expect(next.get('budgetScope')).toBe('model');
      expect(next.has('range')).toBe(false);
      expect(next.has('page')).toBe(false);
    }
    const noRange = tabSwitchPatch(new URLSearchParams('tab=traffic'), 'sampling');
    expect(noRange).toEqual({ patch: { tab: 'sampling', page: null }, toast: null });
  });
});

describe('密钥用量 URL 参数清理', () => {
  it('切换 tab 清理 keyPage 并保留 keyAggregate', () => {
    const params = new URLSearchParams('tab=ai&keyAggregate=2&keyPage=3&range=7d');
    const plan = tabSwitchPatch(params, 'traffic');
    expect(plan.patch).toEqual({ tab: null, page: null, keyPage: null });
    const next = searchOf(params.toString(), plan.patch);
    expect(next.has('keyPage')).toBe(false);
    expect(next.get('keyAggregate')).toBe('2');
    expect(next.get('range')).toBe('7d');

    const toOther = tabSwitchPatch(params, 'sampling');
    expect(toOther.patch).toEqual({
      tab: 'sampling',
      page: null,
      keyPage: null,
      range: null,
    });
    const other = searchOf(params.toString(), toOther.patch);
    expect(other.has('keyPage')).toBe(false);
    expect(other.get('keyAggregate')).toBe('2');
  });

  it('非法 range 清理一并清除 keyPage', () => {
    const cleanup = rangeCleanupForTab(
      'ai',
      new URLSearchParams('range=365d&page=2&keyPage=3&keyAggregate=2'),
    );
    expect(cleanup.invalid).toBe(true);
    expect(cleanup.patch).toEqual({ range: null, page: null, keyPage: null });
  });
});

describe('归因筛选 URL 解析与清理', () => {
  it('合法枚举与 1 值解析；空/非法回落默认', () => {
    const parsed = attributionFilterParams(
      new URLSearchParams('errorCategory=upstream_auth&retried=1&failover=1'),
    );
    expect(parsed).toEqual({
      errorCategory: 'upstream_auth',
      retried: true,
      failover: true,
    });
    expect(attributionFilterParams(new URLSearchParams(''))).toEqual({
      errorCategory: 'all',
      retried: false,
      failover: false,
    });
    expect(
      attributionFilterParams(new URLSearchParams('errorCategory=bogus&retried=true&failover=0')),
    ).toEqual({ errorCategory: 'all', retried: false, failover: false });
    expect(attributionFilterParams(new URLSearchParams('errorCategory=all'))).toEqual({
      errorCategory: 'all',
      retried: false,
      failover: false,
    });
  });

  it('仅清理非法/非规范参数，合法值不产生清理键', () => {
    expect(attributionFilterCleanup(new URLSearchParams(''))).toEqual({});
    expect(
      attributionFilterCleanup(
        new URLSearchParams('errorCategory=none&retried=1&failover=1&openAttribution=1'),
      ),
    ).toEqual({});
    expect(
      attributionFilterCleanup(
        new URLSearchParams('errorCategory=all&retried=0&failover=true&openAttribution=2'),
      ),
    ).toEqual({
      errorCategory: null,
      retried: null,
      failover: null,
      openAttribution: null,
    });
  });

  it('访问日志查询仅 kind=ai 附带合法归因参数且不传 false', () => {
    const params = new URLSearchParams('errorCategory=upstream_auth&retried=1&failover=0&kind=ai');
    expect(accessAttributionQuery(params, 'ai')).toEqual({
      errorCategory: 'upstream_auth',
      retried: true,
    });
    expect(accessAttributionQuery(params, 'subscription')).toEqual({});
    expect(
      accessAttributionQuery(new URLSearchParams('errorCategory=bogus&retried=1&failover=1'), 'ai'),
    ).toEqual({ retried: true, failover: true });
  });
});
