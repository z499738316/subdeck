/*
 * 采用草稿为正文写提案工具声明（Phase 4 批 6）：非路由来源（source='tool'）。
 * - 入参封闭且只收产出编号 `id`（payload 恒 `{ id }`）；
 * - kind=update / risk=write / elevated（服务端按工具名强制，不依赖能力行）；
 * - 草稿正文不进入入参、提案或工具结果，由服务端在读库时采用。
 */
type Schema = Record<string, unknown>;
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });

export type AdoptDraftToolName = 'adopt_output_draft';

export const ADOPT_DRAFT_TOOL_NAMES: readonly AdoptDraftToolName[] = Object.freeze([
  'adopt_output_draft',
]);

export const ADOPT_DRAFT_TOOL_OPERATIONS: Readonly<
  Record<
    AdoptDraftToolName,
    {
      method: 'PUT';
      path: string;
      operationId: string;
      risk: 'write';
      elevated: boolean;
      source: 'tool';
    }
  >
> = Object.freeze({
  adopt_output_draft: {
    method: 'PUT',
    path: 'tool:output/adopt-draft',
    operationId: 'aiWorkbenchToolOutputAdoptDraft',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
});

export const ADOPT_DRAFT_TOOL_INPUT_SCHEMAS: Readonly<Record<AdoptDraftToolName, Schema>> =
  Object.freeze({
    adopt_output_draft: {
      type: 'object',
      properties: {
        id: int({ minimum: 1, maximum: 999_999_999_999, description: '产出编号，正整数' }),
      },
      required: ['id'],
      additionalProperties: false,
    },
  });

export const ADOPT_DRAFT_TOOL_DESCRIPTIONS: Readonly<Record<AdoptDraftToolName, string>> =
  Object.freeze({
    adopt_output_draft:
      '把事故复盘的取证草稿采用为正文，生成修改提案；草稿内容不回传，需管理员确认后生效',
  });

export function isAdoptDraftToolName(value: unknown): value is AdoptDraftToolName {
  return value === 'adopt_output_draft';
}
