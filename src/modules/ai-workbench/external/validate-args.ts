/*
 * 外部 MCP 参数校验（Phase 4 批 7 / F9，§4.5 / R-15）：
 * 封闭限额（共享纯函数）+ 既有 validateToolArguments 同源语义（不改函数体）+
 * 受控子集 schema 递归校验（enum / min-max / minItems / maxItems / minLength / maxLength）。
 */
import { validateToolArguments } from '../../b5b/mcp/gateway/rpc.js';
import {
  validateExternalArgsBySchema,
  validateExternalArgsShape,
} from '../../../shared/external-mcp/args.js';

/** 返回固定错误类别文案或 null（调用方只在内部使用，不回显参数值）。 */
export function validateExternalToolArgs(
  schema: Record<string, unknown>,
  toolName: string,
  args: Record<string, unknown>,
): string | null {
  const shapeError = validateExternalArgsShape(args);
  if (shapeError !== null) return shapeError;
  const topError = validateToolArguments(
    { name: toolName, inputSchema: schema } as unknown as Parameters<
      typeof validateToolArguments
    >[0],
    args as unknown as Parameters<typeof validateToolArguments>[1],
  );
  if (topError) return topError;
  return validateExternalArgsBySchema(schema, args);
}
