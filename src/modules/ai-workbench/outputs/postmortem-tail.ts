/*
 * 复盘草稿根因与改进项段渲染（Phase 3 批次 2；从 postmortem.ts 拆出满足行数上限）。
 * 根因引用诊断摘要；未确定写「待分析」；改进项按故障类型模板逐条标注「建议，待确认」。
 */
import type { PostmortemBuildResult } from './postmortem.js';
import { FIX_STEP_TEMPLATES } from '../forensics/shared.js';
import { safeLabel } from './safe-text.js';

type Diagnosis = NonNullable<PostmortemBuildResult['diagnosis']>;

export function renderRootCauseLines(diagnosis: Diagnosis): string[] {
  const lines = [`- 判定：${diagnosis.statusLabel}`];
  if (diagnosis.typeLabel) lines.push(`- 故障类型：${safeLabel(diagnosis.typeLabel, 40)}`);
  lines.push(`- 候选：${diagnosis.candidates.length > 0 ? diagnosis.candidates.join('；') : '无'}`);
  return lines;
}

export function renderImprovementLines(diagnosis: Diagnosis): string[] {
  if (diagnosis.status === 'undetermined' || !diagnosis.findingType) return ['- 待补充'];
  return FIX_STEP_TEMPLATES[diagnosis.findingType]
    .slice(0, 5)
    .map((step) => `- 建议，待确认：${step.text}`);
}
