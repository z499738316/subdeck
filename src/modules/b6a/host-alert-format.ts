/*
 * B6a 主机告警文案清洗（4.5.0）：名称/分组进入第三方通知前统一去 C0/DEL
 * 控制字符、折叠空白并限长（SEC 红线 3）。主机离线与阈值告警共用。
 */
// eslint-disable-next-line no-control-regex -- 有意剥离 C0/DEL 控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;

export function alertText(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, max);
}

export function alertNameOf(value: unknown, fallback: string): string {
  return alertText(value, 60) || fallback;
}

export function alertGroupOf(value: unknown): string {
  return alertText(value, 20) || '未分组';
}
