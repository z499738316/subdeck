/*
 * B5b MCP 聚合版本快照：非敏感字段白名单、共享脱敏、确定性 JSON 与差异摘要。
 * 内部使用共享脱敏标记；展示/哈希文本统一显示为 ••••，字面 •••• 原样保留。
 */
import { HttpError } from '../../../infra/errors.js';
import { sha1Text } from '../../b3c/hash.js';
import {
  containsRedactionMarker,
  displayRedactionText,
  isRecord,
  sanitizeVersionValue,
  VERSION_PLACEHOLDER,
} from '../../../shared/version-redaction.js';
import type { RedactionReport } from '../../../shared/version-redaction.js';
import { mergeRedactedText } from '../../../shared/version-redaction-merge.js';

export const MCP_AGGREGATION_VERSION_NOTE =
  '仅保存配置快照；访问密钥、Token 与预算不进入快照。恢复会记录为新版本。';
export const MCP_VERSION_TEXT_MAX_CHARS = 20_000;
export const MCP_VERSION_PLACEHOLDER = VERSION_PLACEHOLDER;

export interface McpVersionMember {
  id: number;
  name: string;
  slug: string;
  transport: string;
  host: string;
  enabled: boolean;
}

export interface McpVersionTool {
  serverId: number;
  toolName: string;
  enabled: boolean;
}

export interface McpVersionSnapshot {
  description: string;
  members: McpVersionMember[];
  tools: McpVersionTool[];
}

function cleanText(value: unknown, report?: RedactionReport): string {
  return String(sanitizeVersionValue(String(value ?? ''), report));
}

function snapshotMembers(raw: unknown, report?: RedactionReport): McpVersionMember[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: McpVersionMember[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = Number(item.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    out.push({
      id,
      name: cleanText(item.name, report),
      slug: cleanText(item.slug, report),
      transport: cleanText(item.transport, report),
      host: cleanText(item.host, report),
      enabled: Boolean(item.enabled),
    });
  }
  return out.sort((left, right) => left.id - right.id);
}

function snapshotTools(raw: unknown, report?: RedactionReport): McpVersionTool[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: McpVersionTool[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const serverId = Number(item.serverId);
    if (!Number.isInteger(serverId) || serverId <= 0) continue;
    out.push({
      serverId,
      toolName: cleanText(item.toolName, report),
      enabled: Boolean(item.enabled),
    });
  }
  return out.sort((left, right) => {
    if (left.serverId !== right.serverId) return left.serverId - right.serverId;
    if (left.toolName === right.toolName) return 0;
    return left.toolName < right.toolName ? -1 : 1;
  });
}

export function normalizeMcpVersionSnapshot(
  raw: unknown,
  report?: RedactionReport,
): McpVersionSnapshot {
  const source = isRecord(raw) ? raw : {};
  return {
    description: cleanText(source.description, report),
    members: snapshotMembers(source.members, report),
    tools: snapshotTools(source.tools, report),
  };
}

export function snapshotText(snapshot: McpVersionSnapshot): string {
  const normalized = normalizeMcpVersionSnapshot(snapshot);
  return `${displayRedactionText(JSON.stringify(normalized, null, 2))}\n`;
}

export interface McpSnapshotMeta {
  text: string;
  bytes: number;
  hash: string;
}

export function snapshotMeta(snapshot: McpVersionSnapshot): McpSnapshotMeta {
  const text = snapshotText(snapshot);
  return { text, bytes: Buffer.byteLength(text, 'utf8'), hash: sha1Text(text) };
}

export function mcpAggregationSnapshotHash(snapshot: McpVersionSnapshot): string {
  return snapshotMeta(snapshot).hash;
}

export function changedSnapshotSummary(previous: unknown, next: McpVersionSnapshot) {
  const before = isRecord(previous) ? normalizeMcpVersionSnapshot(previous) : {};
  const keys = ['description', 'members', 'tools'] as const;
  const changed = keys.filter(
    (key) => JSON.stringify((before as Record<string, unknown>)[key]) !== JSON.stringify(next[key]),
  );
  return { changed };
}

export function truncateMcpVersionText(text: string) {
  if (text.length <= MCP_VERSION_TEXT_MAX_CHARS) return { content: text, truncated: false };
  let out = '';
  for (const line of text.split('\n')) {
    const addition = out ? `\n${line}` : line;
    if (out.length + addition.length > MCP_VERSION_TEXT_MAX_CHARS) {
      if (!out) {
        return { content: text.slice(0, MCP_VERSION_TEXT_MAX_CHARS), truncated: true };
      }
      break;
    }
    out += addition;
  }
  return { content: out, truncated: true };
}

/** 恢复文本中的脱敏标记：按当前同字段值回填，无法匹配/跨 host 省略；字面 •••• 保留。 */
export function resolvePlaceholderText(snapshotTextValue: string, currentText: string): string {
  return mergeRedactedText(String(snapshotTextValue ?? ''), String(currentText ?? ''));
}

import type { McpRepository } from './repository.js';

export function missingMembers(members: McpVersionMember[], currentIds: Set<number>) {
  return members.filter((member) => !currentIds.has(member.id));
}

const MISSING_MEMBERS_REDACTED_MESSAGE =
  '版本包含当前不存在的成员；补齐成员或选择其他版本后再恢复。';

export function missingMembersError(missing: McpVersionMember[]): HttpError {
  const redacted = missing.some((member) => containsRedactionMarker(member.name));
  const names = missing.map((member) => memberNameForError(member.name, member.id)).join('、');
  const message = redacted
    ? MISSING_MEMBERS_REDACTED_MESSAGE
    : `版本包含当前不存在的成员：${names}；补齐成员或选择其他版本后再恢复。`;
  return new HttpError(409, message, { code: 'missing_members' });
}

interface CurrentMemberFields {
  name: string;
  slug: string;
  transport: string;
  host: string;
}

function currentMemberFields(repo: McpRepository, aggregationId: unknown) {
  const out = new Map<number, CurrentMemberFields>();
  for (const row of repo.listMemberRows(aggregationId)) {
    out.set(Number(row.id), {
      name: String(row.name ?? ''),
      slug: String(row.slug ?? ''),
      transport: String(row.transport ?? ''),
      host: String(row.host ?? ''),
    });
  }
  return out;
}

export function applyRestoreMembers(
  repo: McpRepository,
  aggregationId: unknown,
  members: McpVersionMember[],
) {
  const current = currentMemberFields(repo, aggregationId);
  const update = repo.db.prepare(
    `UPDATE mcp_aggregation_servers
        SET name = ?, slug = ?, transport = ?, host = ?, enabled = ?
      WHERE aggregation_id = ? AND id = ?`,
  );
  for (const member of members) {
    const base = current.get(member.id);
    update.run(
      resolvePlaceholderText(member.name, base?.name || ''),
      resolvePlaceholderText(member.slug, base?.slug || ''),
      resolvePlaceholderText(member.transport, base?.transport || ''),
      resolvePlaceholderText(member.host, base?.host || ''),
      member.enabled ? 1 : 0,
      Number(aggregationId),
      member.id,
    );
  }
}

export function applyRestoreTools(
  repo: McpRepository,
  aggregationId: unknown,
  matchedIds: number[],
  tools: McpVersionTool[],
) {
  if (!matchedIds.length) return;
  const marks = matchedIds.map(() => '?').join(',');
  repo.db
    .prepare(
      `DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id IN (${marks})`,
    )
    .run(Number(aggregationId), ...matchedIds);
  const matched = new Set(matchedIds);
  const insert = repo.db.prepare(
    `INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled)
     VALUES (?, ?, ?, ?)`,
  );
  for (const tool of tools) {
    if (!matched.has(tool.serverId) || containsRedactionMarker(tool.toolName)) continue;
    insert.run(Number(aggregationId), tool.serverId, tool.toolName, tool.enabled ? 1 : 0);
  }
}

export function memberNameForError(name: string, id: number): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '') // eslint-disable-line no-control-regex -- 错误文案剥离控制字符
    .trim()
    .slice(0, 60);
  return cleaned || `#${id}`;
}
