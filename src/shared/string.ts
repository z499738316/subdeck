/**
 * 跨域字符串工具单副本（S6-Opt-5 D4/D5/D8/D11）。
 * 纯函数：不读环境、不读写文件、不打日志。
 */

/**
 * JSON 字符串转义，用作 YAML 双引号标量。
 */
export function quote(value: unknown): string {
  return JSON.stringify(String(value ?? ''));
}

/**
 * 把 {{BASE}} 占位符替换为实际公开地址（尾部斜杠归并）。
 */
export function replaceBaseTemplate(content: unknown, baseUrl: unknown): string {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  return String(content || '').replaceAll('{{BASE}}', () => base);
}

/**
 * 清洗 C0/DEL 控制字符、trim 并截断到 max。
 */
export function clampText(value: unknown, max = 200): string {
  return (
    String(value ?? '')
      // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/**
 * 两位数补零。
 */
export function pad2(value: unknown): string {
  return String(value).padStart(2, '0');
}
