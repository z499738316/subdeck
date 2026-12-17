import { ttsBaseUrlRule } from '../ai-model/tts-config';
import type { ClusterRowView } from './row-view';
import type { ClusterEditor } from './use-cluster-editor';

/**
 * 卡片「测试连接」禁用原因（02 §2.6）：视频/缺 baseUrl/无启用密钥/保存中/密钥操作中。
 * 端点未配置不再是阻断项：测试使用该行有效类型默认端点；纯 TTS + 可默认地址 provider 的
 * 空 baseUrl 不算缺失。返回 undefined 表示可测试。
 */
export function modelTestDisabledReason(
  editor: ClusterEditor,
  row: ClusterRowView,
): string | undefined {
  if (editor.saving) return '正在保存，请稍候';
  if (editor.test.testing) return '测试中，请稍候';
  if (editor.keys.mutating) return '密钥操作进行中，请稍候';
  const baseUrlRule = ttsBaseUrlRule(editor.values);
  if (!String(editor.values.baseUrl ?? '').trim() && baseUrlRule.required) {
    return '先填写接口地址。';
  }
  if (editor.values.auth !== 'none' && !editor.hasEnabledKey) {
    return '先新增并启用一个密钥，或选择「上游不需要鉴权」。';
  }
  if (row.effectiveType === 'video') return '视频不支持测试，用 /v1/videos 创建任务验证。';
  return undefined;
}
