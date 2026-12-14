/*
 * 连接状态/主机/密钥/模型启用的只读派生（页头、连接区、摘要条共用）。
 * 1a：测试连接在模型卡片，连接状态只表示配置是否完整；不再持久化测试结果。
 */
import type { ResourceAi } from '@/lib/contracts/generated';
import type { LampStatus } from '@/components/common/status-lamp';
import { CLUSTER_KEY_STATUS_LABELS, clusterBaseHost, clusterKeyStatus } from '@/lib/ai-cluster';
import type { ClusterEditor } from './use-cluster-editor';

export interface ClusterConnectionView {
  status: LampStatus;
  label: string;
  incomplete: boolean;
}

export function clusterConnectionView(editor: ClusterEditor): ClusterConnectionView {
  const baseUrlMissing = !editor.values.baseUrl.trim();
  const keyMissing = editor.values.auth !== 'none' && !editor.hasEnabledKey;
  if (baseUrlMissing || keyMissing) {
    return { status: 'warn', label: '配置不完整', incomplete: true };
  }
  return { status: 'ok', label: '配置完整', incomplete: false };
}

export function clusterHost(editor: ClusterEditor): string {
  return clusterBaseHost({ baseUrl: editor.values.baseUrl } as ResourceAi);
}

export function clusterKeyLabel(editor: ClusterEditor): string {
  if (editor.values.auth === 'none') return '无需密钥';
  const status = clusterKeyStatus({
    auth: editor.values.auth,
    hasKey: editor.hasEnabledKey,
  } as ResourceAi);
  return CLUSTER_KEY_STATUS_LABELS[status];
}

export function clusterEnabledStats(editor: ClusterEditor): {
  total: number;
  enabled: number;
  allDisabled: boolean;
} {
  const total = editor.rows.length;
  const enabled = editor.rows.filter((row) => row.enabled).length;
  return { total, enabled, allDisabled: total > 0 && enabled === 0 };
}

/** 连接状态 → StatusChip tone（编辑器页头）。 */
export const CONNECTION_TONE: Record<
  LampStatus,
  'success' | 'warn' | 'danger' | 'info' | 'neutral'
> = {
  ok: 'success',
  warn: 'warn',
  error: 'danger',
  idle: 'neutral',
  busy: 'info',
};
