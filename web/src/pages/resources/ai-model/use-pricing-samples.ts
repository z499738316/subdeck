import { useMemo, useState } from 'react';
import { buildTimePresets, defaultUnitSize } from './constants';
import { computeLocalCost, parseOptionalInteger, sampleUsage } from './form-mapping';
import type { AiModelFormValues } from './schema';

export interface PricingSamplesState {
  sampleInput: string;
  setSampleInput: (value: string) => void;
  sampleOutput: string;
  setSampleOutput: (value: string) => void;
  time: string;
  setTime: (value: string) => void;
  presets: { label: string; value: string }[];
  unitSize: number;
  localCost: number | null;
  sampleText: string;
}

export function usePricingSamples(values: AiModelFormValues): PricingSamplesState {
  const [sampleInput, setSampleInput] = useState('1000');
  const [sampleOutput, setSampleOutput] = useState('1000');
  const [time, setTime] = useState(() => buildTimePresets()[0]?.value ?? '');
  const presets = useMemo(() => buildTimePresets(), []);
  const unitSize = parseOptionalInteger(
    String(values.pricingUnitSize ?? ''),
    defaultUnitSize(values.pricingUnit),
  );
  const localCost = useMemo(() => {
    if (values.pricingMode === 'expression') return null;
    return computeLocalCost(values, sampleUsage(values.pricingUnit, unitSize));
  }, [unitSize, values]);
  const sampleText = useMemo(() => {
    if (values.pricingMode === 'usage') return '样例：输入 1,000 / 输出 1,000 tokens，请求 1 次';
    if (values.pricingMode === 'per_request') return '样例：请求 1 次';
    if (values.pricingMode === 'per_unit') {
      const unit = values.pricingUnit === 'requests' ? '次请求' : `${unitSize} 单位`;
      return `样例：${unit}`;
    }
    return '样例：输入/输出 token 与 1 次请求，可调整';
  }, [unitSize, values.pricingMode, values.pricingUnit]);

  return {
    sampleInput,
    setSampleInput,
    sampleOutput,
    setSampleOutput,
    time,
    setTime,
    presets,
    unitSize,
    localCost,
    sampleText,
  };
}
