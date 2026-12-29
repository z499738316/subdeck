/*
 * 诊断工具共享结果形状（Phase 3 批次 2，R21 / AC-10）：
 * 结构化时间线（≤50）、判定清单（5 类固定，confirmed / suspected / excluded）、
 * 根因三态、修复步骤模板（只作文本参考，不执行）、取证面覆盖说明。
 */
import type { ForensicsFaultType } from './shared.js';
import { FAULT_FINDING_IDS, FAULT_TYPE_LABELS, FIX_STEP_TEMPLATES } from './shared.js';

export interface TimelineItem {
  at: number;
  source: string;
  description: string;
  mark: 'confirmed' | 'suspected';
  evidence: string;
}

export interface Finding {
  id: string;
  type: ForensicsFaultType;
  typeLabel: string;
  status: 'confirmed' | 'suspected' | 'excluded';
  confidence: '高' | '中' | '低';
  evidence: string;
  summary: string;
}

export interface Detection {
  finding: Finding;
  timeline: TimelineItem[];
}

export function makeFinding(
  type: ForensicsFaultType,
  status: Finding['status'],
  evidence: string,
  summary: string,
): Finding {
  const confidence: Finding['confidence'] =
    status === 'confirmed' ? '高' : status === 'suspected' ? '中' : '低';
  return {
    id: FAULT_FINDING_IDS[type],
    type,
    typeLabel: FAULT_TYPE_LABELS[type],
    status,
    confidence,
    evidence: evidence.slice(0, 120),
    summary: summary.slice(0, 500),
  };
}

export function excluded(type: ForensicsFaultType, summary: string): Detection {
  return { finding: makeFinding(type, 'excluded', '', summary), timeline: [] };
}

export function fixStepsFor(type: ForensicsFaultType): Array<{
  id: string;
  mode: 'manual' | 'proposal';
  text: string;
  proposalHint: string;
}> {
  return FIX_STEP_TEMPLATES[type].map((step, index) => ({
    id: `S${index + 1}`,
    mode: step.mode,
    text: step.text,
    proposalHint:
      step.mode === 'proposal' ? '可生成提案（仅参考，写入仍经管理员审批）' : '手动操作',
  }));
}
