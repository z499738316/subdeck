/*
 * 回滚写提案能力声明契约（Phase 4 批 1，R-02/R-03/R-04/R-05/R-15）：
 * - 按对象两件 restore_resource_version / restore_aggregate_version（不合一）；
 * - 非路由来源 source='tool'、路径 tool:config/<动作>、伪方法 POST；
 * - risk=write、elevated=true（高危，二次确认）；默认停用、无角色可达（registry 首落库规则）；
 * - 入参封闭且不含 id：目标编号由入参 resourceId/aggregateId 经校验后由域端口给出，
 *   提案 target_id 不得直接取模型传入的 id（R-05）。
 */
type Schema = Record<string, unknown>;
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const NUMERIC_ID = int({ minimum: 1, maximum: 999_999_999_999 });
const VERSION_NO = int({ minimum: 1, maximum: 999_999_999_999 });

export const CONFIG_WRITE_TOOL_NAMES = Object.freeze([
  'restore_resource_version',
  'restore_aggregate_version',
] as const);
export type ConfigWriteToolName = (typeof CONFIG_WRITE_TOOL_NAMES)[number];

export interface ConfigWriteToolOperation {
  method: 'POST';
  path: string;
  operationId: string;
  risk: 'write';
  elevated: true;
  source: 'tool';
}

export const CONFIG_WRITE_TOOL_OPERATIONS: Readonly<
  Record<ConfigWriteToolName, ConfigWriteToolOperation>
> = Object.freeze({
  restore_resource_version: {
    method: 'POST',
    path: 'tool:config/restore-resource',
    operationId: 'aiWorkbenchToolConfigRestoreResource',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
  restore_aggregate_version: {
    method: 'POST',
    path: 'tool:config/restore-aggregate',
    operationId: 'aiWorkbenchToolConfigRestoreAggregate',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
});

export const CONFIG_WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<ConfigWriteToolName, Schema>> =
  Object.freeze({
    restore_resource_version: obj(
      {
        resourceId: { ...NUMERIC_ID, description: '资源编号，正整数' },
        versionNo: { ...VERSION_NO, description: '目标版本号，正整数' },
      },
      ['resourceId', 'versionNo'],
    ),
    restore_aggregate_version: obj(
      {
        aggregateId: { ...NUMERIC_ID, description: '聚合编号，正整数' },
        versionNo: { ...VERSION_NO, description: '目标版本号，正整数' },
      },
      ['aggregateId', 'versionNo'],
    ),
  });

export const CONFIG_WRITE_TOOL_DESCRIPTIONS: Readonly<Record<ConfigWriteToolName, string>> =
  Object.freeze({
    restore_resource_version:
      '生成回滚内容类资源到指定历史版本的提案（高危：影响公开输出；需二次确认）；只支持内容类资源，按版本号回滚',
    restore_aggregate_version:
      '生成回滚聚合配置到指定历史版本的提案（高危：影响公开输出与缓存；需二次确认）；保留当前访问密钥与 AI 预算',
  });

export function isConfigWriteToolName(value: unknown): value is ConfigWriteToolName {
  return (
    typeof value === 'string' && (CONFIG_WRITE_TOOL_NAMES as readonly string[]).includes(value)
  );
}
