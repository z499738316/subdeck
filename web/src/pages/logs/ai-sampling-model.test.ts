import { describe, expect, it } from 'vitest';
import {
  SAMPLING_DEFAULTS,
  SAMPLING_ERROR_LABELS,
  formDirty,
  formOf,
  parseInteger,
  responseTypeLabel,
  resultOf,
  retentionHint,
  samplingEmptyText,
  stopReasonLabel,
  toSamplingUpdate,
  validateSamplingField,
} from './ai-sampling-model';

describe('采样配置校验', () => {
  it('比例 1–100、每小时 1–1000、保留 1–72 的整数', () => {
    expect(validateSamplingField('ratioPercent', '1')).toBeNull();
    expect(validateSamplingField('ratioPercent', '100')).toBeNull();
    expect(validateSamplingField('ratioPercent', '0')).toBe('比例最小 1%；关闭采样请使用开关');
    expect(validateSamplingField('ratioPercent', '101')).toBe('采样比例需为 1–100 的整数');
    expect(validateSamplingField('ratioPercent', '1.5')).toBe('请输入整数');
    expect(validateSamplingField('maxPerHour', '1000')).toBeNull();
    expect(validateSamplingField('maxPerHour', '1001')).toBe('每小时上限需为 1–1000 的整数');
    expect(validateSamplingField('retentionHours', '72')).toBeNull();
    expect(validateSamplingField('retentionHours', '73')).toBe('保留期需为 1–72 小时的整数');
    expect(validateSamplingField('retentionHours', '')).toBe('请输入整数');
  });

  it('表单 → 配置与 dirty 判定', () => {
    const form = formOf({ ...SAMPLING_DEFAULTS });
    expect(form).toEqual({ ratioPercent: '10', maxPerHour: '100', retentionHours: '24' });
    expect(formDirty({ ...SAMPLING_DEFAULTS }, form)).toBe(false);
    expect(formDirty({ ...SAMPLING_DEFAULTS }, { ...form, ratioPercent: '20' })).toBe(true);
    expect(toSamplingUpdate(false, form)).toEqual({
      enabled: false,
      ratioPercent: 10,
      maxPerHour: 100,
      retentionHours: 24,
    });
    expect(toSamplingUpdate(true, { ...form, ratioPercent: '0' })).toBeNull();
    expect(parseInteger('12')).toBe(12);
    expect(parseInteger('1.2')).toBeNull();
  });
});

describe('采样展示映射', () => {
  it('保留期提示与结果分类', () => {
    expect(retentionHint('24h', 24)).toBe('');
    expect(retentionHint('72h', 24)).toContain('只含仍在保留期内的样本');
    expect(retentionHint('all', 24)).toContain('全部保留');
    expect(resultOf({ clientStatus: 200 })).toBe('success');
    expect(resultOf({ clientStatus: 499 })).toBe('aborted');
    expect(resultOf({ clientStatus: 502 })).toBe('failed');
  });

  it('采样列表空态文案区分无匹配、开启无记录与关闭保留期无历史', () => {
    expect(samplingEmptyText({ enabled: true, retainedTotal: 5, filteredTotal: 0 })).toBe(
      '没有匹配的采样记录，调整时间范围或筛选条件。',
    );
    expect(samplingEmptyText({ enabled: false, retainedTotal: 5, filteredTotal: 0 })).toBe(
      '没有匹配的采样记录，调整时间范围或筛选条件。',
    );
    expect(samplingEmptyText({ enabled: true, retainedTotal: 0, filteredTotal: 0 })).toBe(
      '还没有采样记录，等下一次 AI 请求后再看。',
    );
    expect(samplingEmptyText({ enabled: false, retainedTotal: 0, filteredTotal: 0 })).toBe(
      '保留期内还没有历史样本。',
    );
    expect(samplingEmptyText({ enabled: true, retainedTotal: 5, filteredTotal: 2 })).toBe('');
  });

  it('响应类型映射：已知枚举中文、空值破折号、未知原样', () => {
    expect(responseTypeLabel('json')).toBe('JSON');
    expect(responseTypeLabel('sse')).toBe('SSE');
    expect(responseTypeLabel('binary')).toBe('二进制');
    expect(responseTypeLabel(' sse ')).toBe('SSE');
    expect(responseTypeLabel('')).toBe('—');
    expect(responseTypeLabel('   ')).toBe('—');
    expect(responseTypeLabel(null)).toBe('—');
    expect(responseTypeLabel(undefined)).toBe('—');
    expect(responseTypeLabel('custom-type')).toBe('custom-type');
  });

  it('中文标签与未知 stop_reason', () => {
    expect(SAMPLING_ERROR_LABELS.upstream_rate_limited).toBe('上游限流');
    expect(stopReasonLabel('end_turn')).toBe('正常结束 · end_turn');
    expect(stopReasonLabel('weird-value')).toBe('weird-value');
    expect(stopReasonLabel('')).toBe('');
  });
});
