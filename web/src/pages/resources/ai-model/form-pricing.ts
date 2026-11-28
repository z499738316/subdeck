import type { PricingFieldValues } from './billing/pricing-values';
import { defaultUnitSize } from './constants';
import { parseOptionalInteger, parseOptionalNumber } from './form-write';

export interface UsageSample {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  requests: number;
  units: number;
}

export function sampleUsage(unit: string, unitSize: number): UsageSample {
  return {
    input: 1000,
    output: 1000,
    cacheWrite: 0,
    cacheRead: 0,
    requests: 1,
    units: unit === 'requests' ? 1 : Math.max(1, unitSize),
  };
}

export function computeLocalCost(values: PricingFieldValues, sample: UsageSample): number | null {
  const multiplier = parseOptionalNumber(values.multiplier, 1);
  if (values.mode === 'usage') {
    const tokenCost =
      (sample.input * parseOptionalNumber(values.input) +
        sample.output * parseOptionalNumber(values.output) +
        sample.cacheWrite * parseOptionalNumber(values.cacheWrite) +
        sample.cacheRead * parseOptionalNumber(values.cacheRead)) /
      1_000_000;
    return (tokenCost + sample.requests * parseOptionalNumber(values.request)) * multiplier;
  }
  if (values.mode === 'per_request') {
    return sample.requests * parseOptionalNumber(values.request);
  }
  if (values.mode === 'per_unit') {
    const size = parseOptionalInteger(values.unitSize, defaultUnitSize(values.unit));
    return (sample.units / Math.max(1, size)) * parseOptionalNumber(values.unitPrice) * multiplier;
  }
  return null;
}

export function formulaText(values: PricingFieldValues): string {
  if (values.mode === 'usage') {
    return '(输入×单价 + 输出×单价 + 缓存写×单价 + 缓存读×单价) ÷ 1,000,000 + 请求数×附加费，再乘倍率';
  }
  if (values.mode === 'per_request') return '请求次数 × 每次价格';
  if (values.mode === 'per_unit') return '(实际单位用量 ÷ 单位数量) × 单位价格 × 倍率';
  return '由表达式与请求变量计算，试算结果来自服务端';
}
