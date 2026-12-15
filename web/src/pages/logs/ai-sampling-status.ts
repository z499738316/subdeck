/** 采样客户端状态码的展示文本与状态色。 */
export function statusTone(status: number): 'success' | 'danger' | 'warn' | 'neutral' {
  if (status === 499) return 'warn';
  if (status >= 200 && status < 400) return 'success';
  if (status >= 400) return 'danger';
  return 'neutral';
}

export function statusText(status: number): string {
  if (status === 499) return '499 中断';
  if (status >= 200 && status < 400) return `${status} 成功`;
  if (status >= 400) return `${status} 失败`;
  return String(status);
}
