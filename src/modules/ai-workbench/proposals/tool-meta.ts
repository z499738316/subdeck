/*
 * 写工具服务端强制元数据（Phase 4 批 6，R-03）：按工具名常量判定 risk / elevated，
 * 不依赖能力行被管理员或库改值；既有 29 件工具口径保持不变（配置 / 预算强制 write+elevated，
 * 触发器来源放行的 create_output(postmortem) 强制 elevated）。
 */
import { isConfigWriteToolName } from '../tools/config-write-schemas.js';
import { isBudgetWriteToolName } from '../tools/budget-write-schemas.js';
import { isTriggerRunOutputAllowed } from '../tools/output-write-schemas.js';

export interface ForcedMetaInput {
  toolName: string;
  path: string;
  risk: string;
  elevated: number;
  args: Record<string, unknown>;
}

/** 服务端强制后的 risk / elevated（返回值即落库值）。 */
export function forcedRiskElevated(input: ForcedMetaInput): { risk: string; elevated: boolean } {
  const isTvboxMerge = input.toolName === 'merge_tvbox_sites';
  const isTvboxRemove = input.toolName === 'remove_tvbox_sites';
  const isAdopt = input.toolName === 'adopt_output_draft';
  const isPlan = input.toolName === 'propose_plan';
  const forcedWrite =
    isConfigWriteToolName(input.toolName) ||
    isBudgetWriteToolName(input.toolName) ||
    isTvboxMerge ||
    isAdopt ||
    isPlan;
  const risk = isTvboxRemove ? 'delete' : forcedWrite ? 'write' : input.risk;
  const elevated = isTvboxRemove
    ? false
    : input.elevated === 1 ||
      forcedWrite ||
      isTriggerRunOutputAllowed({
        toolName: input.toolName,
        path: input.path,
        risk: input.risk,
        args: input.args,
      });
  return { risk, elevated };
}
