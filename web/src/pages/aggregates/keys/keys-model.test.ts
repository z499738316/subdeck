import { describe, expect, it } from 'vitest';
import type { AggregateKeyQuota, AggregateKeyView, FieldError } from '@/lib/contracts/generated';
import {
  KEY_MAX_COUNT,
  applyQuotaEnabled,
  budgetFormFromView,
  budgetSummary,
  budgetSummaryTitle,
  emptyKeyForm,
  firstEnabledKeyId,
  hasKeyBudgetLimitValue,
  isCardDefaultKey,
  keyBudgetClearVisible,
  keyBudgetPayload,
  keyNameError,
  keyRemarkError,
  keyValueError,
  mapKeyFieldErrors,
  quotaFormFromView,
  quotaPayload,
  quotaSummary,
  unmappedKeyFieldMessages,
  validateKeyBudget,
  validateKeyForm,
  validateKeyQuota,
} from './keys-model';
import { formatCompact, formatCost } from '@/lib/format';

function view(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 1,
    name: '手机',
    remark: '',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T00:00:00Z',
    quota: null,
    budget: null,
    ...overrides,
  };
}

describe('密钥名称校验', () => {
  it('拒绝空、超长、控制字符与不区分大小写的同名', () => {
    expect(keyNameError('', [])).toBe('名称不能为空');
    expect(keyNameError('   ', [])).toBe('名称不能为空');
    expect(keyNameError('a'.repeat(41), [])).toBe('名称需为 1–40 个字符');
    expect(keyNameError('手机\u0007', [])).toBe('名称不能包含控制字符');
    expect(keyNameError('Phone', ['phone'])).toBe('同名密钥已存在');
    expect(keyNameError(' 手机 ', ['手机'])).toBe('同名密钥已存在');
  });

  it('trim 后保存；编辑时排除自身名称', () => {
    expect(keyNameError('  手机  ', [])).toBeUndefined();
    expect(keyNameError('  手机  ', ['手机'])).toBe('同名密钥已存在');
    expect(keyNameError('手机', ['手机'], '手机')).toBeUndefined();
    expect(keyNameError('手机', ['手机', '电视'], '电视')).toBe('同名密钥已存在');
  });
});

describe('备注与密钥值校验', () => {
  it('备注拒绝控制字符与超长', () => {
    expect(keyRemarkError('正常备注')).toBeUndefined();
    expect(keyRemarkError('a'.repeat(121))).toBe('备注不能超过 120 个字符');
    expect(keyRemarkError('第一行\n第二行')).toBe('备注不能包含控制字符');
  });

  it('密钥值留空合法，否则必须 16–128 字符', () => {
    expect(keyValueError('')).toBeUndefined();
    expect(keyValueError('   ')).toBeUndefined();
    expect(keyValueError('a'.repeat(15))).toBe('密钥需为 16–128 个字符');
    expect(keyValueError('a'.repeat(16))).toBeUndefined();
    expect(keyValueError('a'.repeat(128))).toBeUndefined();
    expect(keyValueError('a'.repeat(129))).toBe('密钥需为 16–128 个字符');
  });
});

describe('AI 配额表单', () => {
  it('已保存配额回填；null 视为关闭留空', () => {
    expect(quotaFormFromView(null)).toEqual({
      enabled: false,
      rpm: '',
      tpm: '',
      concurrency: '',
    });
    expect(quotaFormFromView({ enabled: true, rpm: 60, tpm: 200000, concurrency: 4 })).toEqual({
      enabled: true,
      rpm: '60',
      tpm: '200000',
      concurrency: '4',
    });
  });

  it('开启且三项全空填默认值；关闭保留值；已有值不覆盖', () => {
    expect(applyQuotaEnabled({ enabled: false, rpm: '', tpm: '', concurrency: '' }, true)).toEqual({
      enabled: true,
      rpm: '60',
      tpm: '200000',
      concurrency: '4',
    });
    expect(
      applyQuotaEnabled({ enabled: true, rpm: '10', tpm: '', concurrency: '' }, false),
    ).toEqual({ enabled: false, rpm: '10', tpm: '', concurrency: '' });
    expect(
      applyQuotaEnabled({ enabled: false, rpm: '10', tpm: '', concurrency: '' }, true),
    ).toEqual({ enabled: true, rpm: '10', tpm: '', concurrency: '' });
  });

  it('校验：关闭不校验；开启至少一项；0/负数/小数/非数字/超范围拒绝', () => {
    expect(validateKeyQuota({ enabled: false, rpm: '0', tpm: 'x', concurrency: '' })).toEqual({});
    expect(validateKeyQuota({ enabled: true, rpm: '', tpm: '', concurrency: '' })).toEqual({
      quota: '至少填写一项配额，或关闭配额',
    });
    for (const value of ['0', '-1', '1.5', 'abc', '1e3', '10001']) {
      expect(
        validateKeyQuota({ enabled: true, rpm: value, tpm: '', concurrency: '' }),
      ).toHaveProperty('rpm', 'RPM 需为 1–10000 的整数');
    }
    expect(
      validateKeyQuota({ enabled: true, rpm: '1', tpm: '100000001', concurrency: '1001' }),
    ).toMatchObject({
      tpm: 'TPM 需为 1–100000000 的整数',
      concurrency: '并发需为 1–1000 的整数',
    });
    expect(
      validateKeyQuota({ enabled: true, rpm: '10000', tpm: '100000000', concurrency: '1000' }),
    ).toEqual({});
  });
});

describe('AI 配额提交与摘要', () => {
  it('提交值：关闭时三项为 null；开启时数字或 null', () => {
    expect(quotaPayload({ enabled: false, rpm: '60', tpm: '200000', concurrency: '4' })).toEqual({
      enabled: false,
      rpm: 60,
      tpm: 200000,
      concurrency: 4,
    });
    expect(quotaPayload({ enabled: true, rpm: '60', tpm: '', concurrency: '4' })).toEqual({
      enabled: true,
      rpm: 60,
      tpm: null,
      concurrency: 4,
    });
  });

  it('摘要：配额关 / 数值 / 不限', () => {
    expect(quotaSummary(null)).toBe('配额关');
    expect(quotaSummary({ enabled: false, rpm: 60, tpm: null, concurrency: null })).toBe('配额关');
    expect(quotaSummary({ enabled: true, rpm: 60, tpm: 200000, concurrency: 4 })).toBe(
      'RPM 60 · TPM 200,000 · 并发 4',
    );
    expect(quotaSummary({ enabled: true, rpm: 60, tpm: null, concurrency: null })).toBe(
      'RPM 60 · TPM 不限 · 并发 不限',
    );
  });
});

describe('密钥表单整体校验', () => {
  it('非 AI 不校验配额；AI 聚合才校验', () => {
    const values = emptyKeyForm();
    values.name = '手机';
    values.quota = { enabled: true, rpm: '', tpm: '', concurrency: '' };
    expect(validateKeyForm(values, { names: [], isAi: false })).toEqual({});
    expect(validateKeyForm(values, { names: [], isAi: true })).toEqual({
      quota: '至少填写一项配额，或关闭配额',
    });
  });

  it('聚合字段错误并复用排除自身名称', () => {
    const values = emptyKeyForm();
    values.name = '手机';
    values.remark = 'a'.repeat(121);
    values.value = '123';
    expect(validateKeyForm(values, { names: ['手机'], excludeName: '手机', isAi: false })).toEqual({
      remark: '备注不能超过 120 个字符',
      value: '密钥需为 16–128 个字符',
    });
  });
});

describe('服务端字段错误映射', () => {
  it('body.* 路径映射到就近字段', () => {
    const fieldErrors: FieldError[] = [
      { path: 'body.name', message: '同名密钥已存在' },
      { path: 'body.remark', message: '备注不能包含控制字符' },
      { path: 'body.value', message: '密钥已存在' },
      { path: 'body.quota', message: '配额无效' },
      { path: 'body.quota.rpm', message: 'RPM 越界' },
      { path: 'body.quota.tpm', message: 'TPM 越界' },
      { path: 'body.quota.concurrency', message: '并发越界' },
    ];
    expect(mapKeyFieldErrors(fieldErrors)).toEqual({
      name: '同名密钥已存在',
      remark: '备注不能包含控制字符',
      value: '密钥已存在',
      quota: '配额无效',
      rpm: 'RPM 越界',
      tpm: 'TPM 越界',
      concurrency: '并发越界',
    });
    expect(mapKeyFieldErrors([{ path: 'body.other', message: '忽略' }])).toEqual({});
  });
});

describe('卡片默认密钥', () => {
  it('上限常量与第一枚启用密钥', () => {
    expect(KEY_MAX_COUNT).toBe(20);
    const keys = [view({ id: 1, enabled: false }), view({ id: 2 }), view({ id: 3 })];
    expect(firstEnabledKeyId(keys)).toBe(2);
    expect(isCardDefaultKey(keys, keys[1])).toBe(true);
    expect(isCardDefaultKey(keys, keys[2])).toBe(false);
    expect(isCardDefaultKey([view({ id: 9, enabled: false })], keys[0])).toBe(false);
    expect(firstEnabledKeyId([])).toBeNull();
  });
});

describe('密钥费用/用量限额模型 · 表单与视图', () => {
  it('空表单默认关闭+四项空+软阈值 80+reject；视图回填 null/既有值', () => {
    expect(emptyKeyForm().budget).toEqual({
      enabled: false,
      dailyTokens: '',
      monthlyTokens: '',
      dailyCost: '',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'reject',
    });
    expect(emptyKeyForm().budgetCleared).toBe(false);
    expect(budgetFormFromView(null)).toEqual(emptyKeyForm().budget);
    expect(
      budgetFormFromView({
        enabled: true,
        dailyTokens: 0,
        monthlyTokens: 1_000_000_000_000,
        dailyCost: 0.123456,
        monthlyCost: 10,
        softPercent: 95,
        hardAction: 'warn',
      }),
    ).toEqual({
      enabled: true,
      dailyTokens: '0',
      monthlyTokens: '1000000000000',
      dailyCost: '0.123456',
      monthlyCost: '10',
      softPercent: '95',
      hardAction: 'warn',
    });
    expect(budgetFormFromView({ enabled: false })).toEqual(emptyKeyForm().budget);
  });
});

describe('密钥费用/用量限额模型 · 校验结果', () => {
  it('校验：关闭全空合法；开启至少一项；边界/小数/软阈值/硬动作文案与服务端一致', () => {
    expect(validateKeyBudget(emptyKeyForm().budget)).toEqual({});
    expect(validateKeyBudget({ ...emptyKeyForm().budget, enabled: true })).toEqual({
      budget: '开启密钥限额时至少填写一项限额',
    });
    expect(
      validateKeyBudget({
        ...emptyKeyForm().budget,
        enabled: true,
        dailyTokens: '0',
        monthlyTokens: '1000000000000',
        dailyCost: '0',
        monthlyCost: '1000000000',
        softPercent: '50',
        hardAction: 'warn',
      }),
    ).toEqual({});
    expect(
      validateKeyBudget({
        ...emptyKeyForm().budget,
        enabled: true,
        dailyTokens: '-1',
        monthlyTokens: '1000000000001',
        dailyCost: '0.1234567',
        monthlyCost: '1000000001',
        softPercent: '96',
      }),
    ).toEqual({
      dailyTokens: 'Token 限额必须是 0–1000000000000 的整数',
      monthlyTokens: 'Token 限额必须是 0–1000000000000 的整数',
      dailyCost: '费用限额最多 6 位小数',
      monthlyCost: '费用限额必须是 0–1000000000 的数字',
      softPercent: '软阈值必须是 50–95 的整数',
    });
  });
});

describe('密钥费用/用量限额模型 · 校验格式', () => {
  it('校验：小数/软阈值/硬动作、关闭状态字段与科学计数/十六进制格式', () => {
    expect(
      validateKeyBudget({
        ...emptyKeyForm().budget,
        enabled: true,
        dailyTokens: '1.5',
        softPercent: '49',
        hardAction: 'block' as never,
      }),
    ).toEqual({
      dailyTokens: 'Token 限额必须是 0–1000000000000 的整数',
      softPercent: '软阈值必须是 50–95 的整数',
      hardAction: '硬限额动作必须是 reject 或 warn',
    });
    expect(
      validateKeyBudget({
        ...emptyKeyForm().budget,
        enabled: false,
        dailyTokens: 'abc',
      }),
    ).toEqual({ dailyTokens: 'Token 限额必须是 0–1000000000000 的整数' });
    expect(
      validateKeyBudget({
        ...emptyKeyForm().budget,
        enabled: true,
        dailyTokens: '1e3',
        monthlyTokens: '0x10',
        dailyCost: '.5',
        monthlyCost: '+1',
        softPercent: '0x50',
      }),
    ).toEqual({
      dailyTokens: 'Token 限额必须是 0–1000000000000 的整数',
      monthlyTokens: 'Token 限额必须是 0–1000000000000 的整数',
      dailyCost: '费用限额必须是 0–1000000000 的数字',
      monthlyCost: '费用限额必须是 0–1000000000 的数字',
      softPercent: '软阈值必须是 50–95 的整数',
    });
  });
});

describe('密钥费用/用量限额模型 · 提交形状', () => {
  it('提交形状：清空/未配置 null；关闭保留值 enabled=false；开启带数值', () => {
    expect(keyBudgetPayload(emptyKeyForm().budget, true)).toBeNull();
    expect(keyBudgetPayload({ ...emptyKeyForm().budget, enabled: false }, false)).toBeNull();
    expect(
      keyBudgetPayload({ ...emptyKeyForm().budget, enabled: false, dailyTokens: '500' }, false),
    ).toEqual({
      enabled: false,
      dailyTokens: 500,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    });
    expect(
      keyBudgetPayload(
        {
          ...emptyKeyForm().budget,
          enabled: true,
          dailyCost: '0.500000',
          softPercent: '90',
          hardAction: 'warn',
        },
        false,
      ),
    ).toEqual({
      enabled: true,
      dailyTokens: null,
      monthlyTokens: null,
      dailyCost: 0.5,
      monthlyCost: null,
      softPercent: 90,
      hardAction: 'warn',
    });
  });
});

describe('密钥费用/用量限额模型 · 清空与摘要', () => {
  it('清空按钮显示条件与极限值判断', () => {
    expect(hasKeyBudgetLimitValue(emptyKeyForm().budget)).toBe(false);
    expect(hasKeyBudgetLimitValue({ ...emptyKeyForm().budget, dailyTokens: '0' })).toBe(true);
    expect(keyBudgetClearVisible(emptyKeyForm().budget, false, false)).toBe(false);
    expect(keyBudgetClearVisible(emptyKeyForm().budget, true, false)).toBe(true);
    expect(keyBudgetClearVisible({ ...emptyKeyForm().budget, enabled: true }, false, false)).toBe(
      true,
    );
    expect(keyBudgetClearVisible(emptyKeyForm().budget, true, true)).toBe(false);
  });

  it('行摘要：未配置/关闭/启用项顺序与动作/未设上限，title 含软阈值', () => {
    expect(budgetSummary(null)).toBe('限额：未配置');
    expect(budgetSummaryTitle(null)).toBe('限额：未配置');
    expect(budgetSummary({ enabled: false, dailyTokens: 100 })).toBe('限额：关闭');
    expect(budgetSummaryTitle({ enabled: false, dailyTokens: 100 })).toBe(
      '限额：关闭 · 软阈值 80%',
    );
    const enabled = {
      enabled: true,
      dailyTokens: 1200,
      monthlyTokens: 2_000_000,
      dailyCost: 0.5,
      monthlyCost: 10,
      softPercent: 90,
      hardAction: 'warn',
    };
    const expected = `限额：日 ${formatCompact(1200)} Token · 月 ${formatCompact(2_000_000)} Token · 日 ${formatCost(0.5)} · 月 ${formatCost(10)} · 超限告警`;
    expect(budgetSummary(enabled)).toBe(expected);
    expect(budgetSummaryTitle(enabled)).toBe(`${expected} · 软阈值 90%`);
    expect(budgetSummary({ enabled: true, hardAction: 'reject', softPercent: 80 })).toBe(
      '限额：启用，未设上限',
    );
    expect(budgetSummaryTitle({ enabled: true, hardAction: 'reject', softPercent: 80 })).toBe(
      '限额：启用，未设上限 · 软阈值 80%',
    );
    expect(
      budgetSummary({ enabled: true, dailyTokens: 0, dailyCost: 0, hardAction: 'reject' }),
    ).toBe(`限额：日 ${formatCompact(0)} Token · 日 ${formatCost(0)} · 超限拒绝`);
  });
});

describe('密钥费用/用量限额模型 · AI 校验与错误映射', () => {
  it('AI 校验包含限额，非 AI 不校验限额', () => {
    const values = emptyKeyForm();
    values.name = '手机';
    values.budget = { ...values.budget, enabled: true };
    expect(validateKeyForm(values, { names: [], isAi: false })).toEqual({});
    expect(validateKeyForm(values, { names: [], isAi: true })).toEqual({
      budget: '开启密钥限额时至少填写一项限额',
    });
  });

  it('服务端预算字段错误映射与未知路径提取', () => {
    const fieldErrors: FieldError[] = [
      { path: 'body.budget', message: '开启密钥限额时至少填写一项限额' },
      { path: 'body.budget.dailyTokens', message: 'Token 错误' },
      { path: 'body.budget.monthlyTokens', message: '月 Token 错误' },
      { path: 'body.budget.dailyCost', message: '日费用错误' },
      { path: 'body.budget.monthlyCost', message: '月费用错误' },
      { path: 'body.budget.softPercent', message: '软阈值错误' },
      { path: 'body.budget.hardAction', message: '硬动作错误' },
      { path: 'body.budget.unknown', message: '未知预算错误' },
      { path: 'body.other', message: '未知其他错误' },
    ];
    expect(mapKeyFieldErrors(fieldErrors)).toEqual({
      budget: '开启密钥限额时至少填写一项限额',
      dailyTokens: 'Token 错误',
      monthlyTokens: '月 Token 错误',
      dailyCost: '日费用错误',
      monthlyCost: '月费用错误',
      softPercent: '软阈值错误',
      hardAction: '硬动作错误',
    });
    expect(unmappedKeyFieldMessages(fieldErrors)).toEqual(['未知预算错误', '未知其他错误']);
  });
});

describe('配额类型与默认值', () => {
  it('默认配额结构符合契约', () => {
    const quota: AggregateKeyQuota = quotaPayload({
      enabled: true,
      rpm: '60',
      tpm: '200000',
      concurrency: '4',
    });
    expect(quota).toEqual({ enabled: true, rpm: 60, tpm: 200000, concurrency: 4 });
  });
});
