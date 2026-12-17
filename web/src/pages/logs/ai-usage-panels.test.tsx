import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import type { TrafficResponse } from '@/lib/contracts/generated';
import { AiCostCard } from './ai-usage-panels';
import { makeTraffic, makeTrafficAi } from './logs-fixtures';
import { parseTraffic, type TrafficAi } from './traffic-model';

const BASE_CHANNEL = (makeTrafficAi().channels as Record<string, unknown>[])[0];

function aiWithModes(modes: string[]): TrafficAi {
  const ai = makeTrafficAi({
    channels: modes.map((billingMode) => ({ ...BASE_CHANNEL, billingMode })),
  });
  return parseTraffic(makeTraffic({ ai }) as unknown as TrafficResponse).ai;
}

function aiWithoutChannels(): TrafficAi {
  return parseTraffic(
    makeTraffic({ ai: makeTrafficAi({ channels: [] }) }) as unknown as TrafficResponse,
  ).ai;
}

function renderCard(ai: TrafficAi) {
  return renderWithProviders(<AiCostCard ai={ai} />);
}

const SINGLE_CASES: [string, string][] = [
  ['usage', '按量'],
  ['per_token', '按量'],
  ['per_request', '按次'],
  ['per_unit', '按单位'],
  ['expression', '表达式'],
  ['mystery_mode', '未知计费方式'],
  ['', '—'],
  ['   ', '—'],
];

describe('F10 计费模式中文标签矩阵', () => {
  it.each(SINGLE_CASES)('模式 %s 显示 %s 且不出现英文原值', (mode, expected) => {
    const { container } = renderCard(aiWithModes([mode]));
    expect(screen.getByText(`计费方式：${expected}`)).toBeInTheDocument();
    if (mode.trim()) expect(container.textContent).not.toContain(mode);
  });

  it('混合模式按中文标签去重后以 + 连接', () => {
    const cases: [string[], string][] = [
      [['usage', 'per_token'], '按量'],
      [['usage', 'per_request', 'usage', 'per_request'], '按量 + 按次'],
      [['expression', 'per_unit', 'mystery_mode'], '表达式 + 按单位 + 未知计费方式'],
      [['mystery_mode', 'mystery_mode'], '未知计费方式'],
      [['', '   ', 'usage', ''], '按量'],
    ];
    for (const [modes, expected] of cases) {
      const { container, unmount } = renderCard(aiWithModes(modes));
      expect(screen.getByText(`计费方式：${expected}`)).toBeInTheDocument();
      expect(container.textContent).not.toContain('mystery_mode');
      unmount();
    }
  });

  it('无渠道或全部空值显示破折号', () => {
    for (const ai of [aiWithModes([]), aiWithModes(['', ' ']), aiWithoutChannels()]) {
      const { unmount } = renderCard(ai);
      expect(screen.getByText('计费方式：—')).toBeInTheDocument();
      unmount();
    }
  });
});

describe('F10 总费用卡片渲染', () => {
  it('渲染中文计费标签、金额与调用口径，不出现英文原值', () => {
    renderCard(aiWithModes(['usage', 'per_request']));
    expect(screen.getByText('总费用')).toBeInTheDocument();
    expect(screen.getByText('计费方式：按量 + 按次')).toBeInTheDocument();
    expect(screen.getByText('$0.02')).toBeInTheDocument();
    expect(screen.queryByText(/usage|per_request/)).toBeNull();
  });

  it('未知模式渲染未知计费方式，不显示原始值', () => {
    renderCard(aiWithModes(['mystery_mode']));
    expect(screen.getByText('计费方式：未知计费方式')).toBeInTheDocument();
    expect(screen.queryByText(/mystery_mode/)).toBeNull();
  });

  it('无渠道渲染破折号', () => {
    renderCard(aiWithoutChannels());
    expect(screen.getByText('计费方式：—')).toBeInTheDocument();
  });
});
