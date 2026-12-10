/**
 * 跨域字符串工具单副本（S6-Opt-5 D4/D5/D8/D11）。
 * 纯函数：不读环境、不读写文件、不打日志。
 */

/**
 * JSON 字符串转义，用作 YAML 双引号标量。
 * @param {unknown} value
 * @returns {string}
 */
export function quote(value) {
  return JSON.stringify(String(value ?? ''));
}

/**
 * 把 {{BASE}} 占位符替换为实际公开地址（尾部斜杠归并）。
 * @param {unknown} content
 * @param {unknown} baseUrl
 * @returns {string}
 */
export function replaceBaseTemplate(content, baseUrl) {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  return String(content || '').replaceAll('{{BASE}}', () => base);
}

/**
 * 清洗 C0/DEL 控制字符、trim 并截断到 max。
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function clampText(value, max = 200) {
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
 * @param {unknown} value
 * @returns {string}
 */
export function pad2(value) {
  return String(value).padStart(2, '0');
}
