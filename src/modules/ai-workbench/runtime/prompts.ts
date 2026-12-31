/*
 * 提示词组装与工具结果信封（T6-02 / T6-03 / T6-04 / T6-05）：
 * - system = 固定安全块 + 角色提示词 + 固定重申；动态字符串不进 system；
 * - 上游角色映射白名单（只有 user / assistant）；
 * - 工具结果信封：source 由常量表写入、content 恒为 JSON 字符串、trust 恒 untrusted；
 * - 顺序固定：投影 → 脱敏 → 复扫失败关闭 → 按字段截断 → 序列化 → 包裹（随机分隔符，
 *   内容中不出现分隔符原文，不依赖转义）；不对序列化后的文本切片。
 */
import { randomBytes } from 'node:crypto';
import { hasSensitiveResidue, sanitizeValue } from '../../../shared/version-redaction.js';
import {
  RESERVED_ENVELOPE_KEYS,
  SYSTEM_HISTORY_NOTE,
  SYSTEM_KNOWLEDGE_CITATION_NOTE,
  SYSTEM_OUTPUT_CONVENTION,
  SYSTEM_PROPOSAL_BRIDGE,
  TOOL_RESULT_LEAF_MIN_CHARS,
  TOOL_RESULT_MAX_CHARS,
  TOOL_RESULT_TOTAL_MAX_CHARS,
  TOOL_SOURCE_BY_NAME,
  mapRoleForUpstream,
  safetyBranchOf,
  safetyText,
  type ToolRiskMix,
} from './constants.js';
import { SYSTEM_EXTERNAL_MCP_NOTE } from '../../../shared/external-mcp/constants.js';

export interface UpstreamMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
}

/**
 * system 组装（A7 修复后唯一产出入口：安全块 + 角色提示词 + 衔接句 + 约定 + 重申）：
 * 固定安全块在前（文案按角色可见工具 risk 分布分支：无写能力=只读文案不变；有写能力=
 * 提案分支文案）→ 角色提示词 →（提案分支）衔接句 → 输出约定 → （有历史时）历史边界说明
 * → 固定重申收尾（T6-04-1）。除角色提示词外全部为编译期常量（分支选择，非插值）；
 * 动态字符串不进 system；「安全块不可被角色提示词覆盖」机制不变。
 */
export function buildSystemPrompt(
  agentPrompt: string,
  options: {
    hasHistory?: boolean;
    toolRiskMix?: ToolRiskMix;
    hasKnowledgeTool?: boolean;
    hasExternalTools?: boolean;
  } = {
    hasHistory: false,
  },
): string {
  const mix: ToolRiskMix = options.toolRiskMix ?? { read: 0, write: 0 };
  const { preamble, epilogue } = safetyText(mix);
  const parts = [preamble, agentPrompt];
  if (safetyBranchOf(mix) === 'with-proposals') parts.push(SYSTEM_PROPOSAL_BRIDGE);
  if (options.hasKnowledgeTool === true) parts.push(SYSTEM_KNOWLEDGE_CITATION_NOTE);
  // 仅当可见工具集合含 ≥1 个外部 MCP 工具时注入固定不可信提示（内置-only system 逐字节不变）。
  if (options.hasExternalTools === true) parts.push(SYSTEM_EXTERNAL_MCP_NOTE);
  parts.push(SYSTEM_OUTPUT_CONVENTION);
  if (options.hasHistory) parts.push(SYSTEM_HISTORY_NOTE);
  parts.push(epilogue);
  return parts.join('\n\n');
}

/** 历史 → 上游消息：只带 user / assistant / clarification 纯文本（T6-05-1）。 */
export function historyToMessages(
  history: Array<{ role: string; content: string }>,
): UpstreamMessage[] {
  const messages: UpstreamMessage[] = [];
  for (const item of history) {
    const role = mapRoleForUpstream(item.role);
    if (!role || (role !== 'user' && role !== 'assistant')) continue;
    messages.push({ role, content: item.content });
  }
  return messages;
}

/** 单一阈值：每个叶子字符串超过 limit 即截断并标记（不做「对象内更严」的第二阈值，口径单调）。 */
function truncateLeaves(value: unknown, limit: number): { value: unknown; truncated: boolean } {
  let truncated = false;
  const visit = (node: unknown): unknown => {
    if (typeof node === 'string') {
      if (node.length > limit) {
        truncated = true;
        return `${node.slice(0, limit)}…[截断]`;
      }
      return node;
    }
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        out[key] = visit(child);
      }
      return out;
    }
    return node;
  };
  return { value: visit(value), truncated };
}

/**
 * 递归按字段截断（T6-03-1）：叶子限长 TOOL_RESULT_MAX_CHARS（单调，不分对象内 / 外）；
 * 序列化总量超过 TOOL_RESULT_TOTAL_MAX_CHARS 时按字段限长折半重截（始终从脱敏后的原值重截，
 * 不切序列化文本），直到总量达标或限长降到下限。
 */
export function truncateByField(
  value: unknown,
  maxChars = TOOL_RESULT_MAX_CHARS,
): { value: unknown; truncated: boolean } {
  let limit = maxChars;
  for (;;) {
    const result = truncateLeaves(value, limit);
    if (JSON.stringify(result.value).length <= TOOL_RESULT_TOTAL_MAX_CHARS) return result;
    if (limit <= TOOL_RESULT_LEAF_MIN_CHARS) return result;
    limit = Math.floor(limit / 2);
  }
}

/** 凭据样式复扫（与工具层分发器同一口径的纵深）：脱敏器覆盖已知结构化形态，裸密钥样式由此兜底。 */
const CREDENTIAL_PATTERN = /(?:^|[^A-Za-z])sk-|\bpat_|\bspt_|\bhk_|\bBearer\s|\btoken=/;

function envelopeBlocked(serialized: string): boolean {
  return hasSensitiveResidue(serialized) || CREDENTIAL_PATTERN.test(serialized);
}

export interface ToolResultEnvelopeInput {
  seq: number;
  tool: string;
  result: unknown;
  /** 分隔符（默认每次随机；测试可注入固定值做对抗用例）。 */
  delimiter?: string;
  /** 显式来源（外部 MCP 调用传 'external-mcp'；内置不传，按常量表/默认值）。 */
  source?: string;
  /** 外部结果已按 20,000 字符预截断时置 true，与按字段截断结果合并为 truncated。 */
  preTruncated?: boolean;
}

/**
 * 分隔符打断：内容中出现分隔符原文的位置一律替换为占位符 ␀（分隔符原文不得留在 content 中）。
 * 占位符非十六进制字符，替换后不会跨占位符拼出新的分隔符；不依赖反斜杠转义。
 */
export function breakDelimiter(text: string, delimiter: string): string {
  if (!delimiter) return text;
  return text.split(delimiter).join('␀');
}

export function buildToolResultEnvelope(
  input: ToolResultEnvelopeInput,
): { envelope: Record<string, unknown>; content: string } | undefined {
  const source = input.source ?? TOOL_SOURCE_BY_NAME[input.tool] ?? 'internal-data';
  // 投影后剔除保留键（T6-02-4）。
  const stripped = stripReservedKeys(input.result);
  const clean = sanitizeValue(stripped);
  const serialized = JSON.stringify(clean);
  if (envelopeBlocked(serialized)) return undefined;
  const byField = truncateByField(clean);
  const value = byField.value;
  const truncated = byField.truncated || input.preTruncated === true;
  const finalSerialized = JSON.stringify(value);
  if (envelopeBlocked(finalSerialized)) return undefined;
  const delimiter = input.delimiter ?? randomBytes(12).toString('hex');
  // 内容中不出现分隔符原文（T6-03-2）：开 / 闭分隔符在整个消息里各恰一次。
  const safeContent = breakDelimiter(finalSerialized, delimiter);
  const envelope = {
    type: 'tool_result' as const,
    seq: input.seq,
    tool: input.tool,
    source,
    trust: 'untrusted' as const,
    truncated,
    content: safeContent,
  };
  return {
    envelope,
    content: `←${delimiter} ${JSON.stringify(envelope)} ${delimiter}→`,
  };
}

function stripReservedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripReservedKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (RESERVED_ENVELOPE_KEYS.has(key.toLowerCase())) continue;
      out[key] = stripReservedKeys(child);
    }
    return out;
  }
  return value;
}
