import { normalizeResourceInput } from '../../resources.js';

/**
 * 对已保存的资源重新执行一遍保存时的校验。
 *
 * 旧版本保存的数据可能绕过后来新增的规则；这个审计入口只读、不写库，
 * 用于在设置页或 API 中一次性发现历史格式问题。返回结果不包含资源内容、
 * 访问密钥或 AI API Key。
 */
export function auditResource(resource) {
  const issues = [];
  try {
    const { errors, warnings } = normalizeResourceInput(resource, resource);
    for (const message of errors) issues.push({ level: 'error', message });
    for (const message of warnings) issues.push({ level: 'warning', message });
  } catch (err) {
    issues.push({
      level: 'error',
      message: err && err.message ? err.message : '资源校验失败',
    });
  }

  const errorCount = issues.filter((item) => item.level === 'error').length;
  const warningCount = issues.length - errorCount;
  return {
    id: resource.id,
    name: resource.name,
    slug: resource.slug,
    kind: resource.kind,
    ruleType: resource.ruleType || '',
    enabled: Boolean(resource.enabled),
    errors: errorCount,
    warnings: warningCount,
    issues,
  };
}

export function auditResources(resources) {
  const items = [];
  let errorCount = 0;
  let warningCount = 0;
  let clean = 0;

  for (const resource of resources) {
    const result = auditResource(resource);
    errorCount += result.errors;
    warningCount += result.warnings;
    if (!result.issues.length) clean += 1;
    else items.push(result);
  }

  items.sort(
    (a, b) =>
      b.errors - a.errors ||
      b.warnings - a.warnings ||
      String(a.name).localeCompare(String(b.name), 'zh-CN')
  );

  return {
    summary: {
      resources: resources.length,
      clean,
      withIssues: items.length,
      errors: errorCount,
      warnings: warningCount,
    },
    items,
  };
}
