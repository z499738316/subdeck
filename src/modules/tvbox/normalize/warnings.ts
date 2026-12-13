/*
 * TVBox 单仓配置的结构性警告收集（S4-11 自 src/tvbox.js 原样移出）。
 * 只返回 warning：这些字段缺失通常仍能被客户端加载，但会导致站点被覆盖、
 * 播放失败或显示为空白；保存与导入共用同一套规则，避免两处提示不一致。
 */
type SiteIssues = {
  notObjects: string[];
  missingKey: string[];
  missingName: string[];
  missingApi: string[];
  invalidFields: string[];
  duplicateKeys: Map<string, number[]>;
};

function warningExamples(values: string[], limit = 5): string {
  const shown = values.slice(0, limit);
  return shown.length
    ? `，例如 ${shown.join('、')}${values.length > shown.length ? ' 等' : ''}`
    : '';
}

function inspectSiteEntries(sites: unknown[]): SiteIssues {
  const notObjects: string[] = [];
  const missingKey: string[] = [];
  const missingName: string[] = [];
  const missingApi: string[] = [];
  const invalidFields: string[] = [];
  const keyFirstIndex = new Map<string, number>();
  const duplicateKeys = new Map<string, number[]>();
  sites.forEach((site, index) => {
    const where = `sites[${index}]`;
    if (!site || typeof site !== 'object' || Array.isArray(site)) {
      notObjects.push(where);
      return;
    }
    // 边界：站点项已判定为非 null 非数组对象；base 直接读取各字段。
    const record = site as Record<string, unknown>;
    const key = typeof record.key === 'string' ? record.key.trim() : '';
    if (!key) {
      missingKey.push(where);
    } else {
      const first = keyFirstIndex.get(key);
      if (first === undefined) {
        keyFirstIndex.set(key, index);
      } else {
        const indexes = duplicateKeys.get(key);
        if (indexes) indexes.push(index);
        else duplicateKeys.set(key, [first, index]);
      }
    }
    if (!record.name) missingName.push(where);
    if (!record.api) missingApi.push(where);
    if (record.api !== undefined && typeof record.api !== 'string') {
      invalidFields.push(`${where}.api`);
    }
    if (record.type !== undefined && typeof record.type !== 'number') {
      invalidFields.push(`${where}.type`);
    }
    if (
      record.ext !== undefined &&
      typeof record.ext !== 'string' &&
      (typeof record.ext !== 'object' || record.ext === null || Array.isArray(record.ext))
    ) {
      invalidFields.push(`${where}.ext`);
    }
    if (record.jar !== undefined && typeof record.jar !== 'string') {
      invalidFields.push(`${where}.jar`);
    }
    for (const flag of ['searchable', 'quickSearch', 'filterable', 'changeable']) {
      if (
        record[flag] !== undefined &&
        typeof record[flag] !== 'boolean' &&
        typeof record[flag] !== 'number'
      ) {
        invalidFields.push(`${where}.${flag}`);
      }
    }
  });
  return { notObjects, missingKey, missingName, missingApi, invalidFields, duplicateKeys };
}

function reportSiteIssues(issues: SiteIssues, warnings: string[]): void {
  const { notObjects, missingKey, missingName, missingApi, invalidFields, duplicateKeys } = issues;
  if (notObjects.length) {
    warnings.push(`有 ${notObjects.length} 个站点不是对象${warningExamples(notObjects)}`);
  }
  if (missingKey.length) {
    warnings.push(`有 ${missingKey.length} 个站点缺少 key${warningExamples(missingKey)}`);
  }
  if (missingName.length) {
    warnings.push(`有 ${missingName.length} 个站点缺少 name${warningExamples(missingName)}`);
  }
  if (missingApi.length) {
    warnings.push(`有 ${missingApi.length} 个站点缺少 api${warningExamples(missingApi)}`);
  }
  if (duplicateKeys.size) {
    const sample = [...duplicateKeys.entries()]
      .slice(0, 3)
      .map(
        ([key, indexes]) => `「${key}」${indexes.map((index) => `sites[${index}]`).join(' / ')}`,
      );
    warnings.push(
      `有 ${duplicateKeys.size} 个站点 key 重复${sample.length ? `（${sample.join('；')}）` : ''}；TVBox 会以后出现的站点覆盖前者`,
    );
  }
  if (invalidFields.length) {
    warnings.push(
      `有 ${invalidFields.length} 处站点字段类型不符合预期${warningExamples(invalidFields)}`,
    );
  }
}

function collectSiteWarnings(config: Record<string, unknown>, warnings: string[]): void {
  if (!Array.isArray(config.sites)) return;
  reportSiteIssues(inspectSiteEntries(config.sites), warnings);
}

function collectLiveWarnings(config: Record<string, unknown>, warnings: string[]): void {
  if (!Array.isArray(config.lives)) return;
  const lives = config.lives;
  const notObjects: string[] = [];
  const missingName: string[] = [];
  const missingUrl: string[] = [];
  const invalidFields: string[] = [];

  lives.forEach((live, index) => {
    const where = `lives[${index}]`;
    if (!live || typeof live !== 'object' || Array.isArray(live)) {
      notObjects.push(where);
      return;
    }
    if (!live.name) missingName.push(where);
    const hasUrl = Boolean(live.url);
    const hasUrls = Array.isArray(live.urls) && live.urls.length > 0;
    if (!hasUrl && !hasUrls) missingUrl.push(where);
    if (live.url !== undefined && typeof live.url !== 'string') {
      invalidFields.push(`${where}.url`);
    }
    if (live.urls !== undefined) {
      if (!Array.isArray(live.urls)) invalidFields.push(`${where}.urls`);
      else {
        live.urls.forEach((item: unknown, urlIndex: number) => {
          if (typeof item === 'string') return;
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            invalidFields.push(`${where}.urls[${urlIndex}]`);
          } else {
            const entry = item as Record<string, unknown>;
            if (entry.url !== undefined && typeof entry.url !== 'string') {
              invalidFields.push(`${where}.urls[${urlIndex}].url`);
            }
          }
        });
      }
    }
    if (live.channels !== undefined && !Array.isArray(live.channels)) {
      invalidFields.push(`${where}.channels`);
    }
  });

  if (notObjects.length) {
    warnings.push(`有 ${notObjects.length} 个直播源不是对象${warningExamples(notObjects)}`);
  }
  if (missingName.length) {
    warnings.push(`有 ${missingName.length} 个直播源缺少 name${warningExamples(missingName)}`);
  }
  if (missingUrl.length) {
    warnings.push(`有 ${missingUrl.length} 个直播源缺少 url / urls${warningExamples(missingUrl)}`);
  }
  if (invalidFields.length) {
    warnings.push(
      `有 ${invalidFields.length} 处直播源字段类型不符合预期${warningExamples(invalidFields)}`,
    );
  }
}

function collectParseWarnings(config: Record<string, unknown>, warnings: string[]): void {
  if (!Array.isArray(config.parses)) return;
  const parses = config.parses;
  const notObjects: string[] = [];
  const missingFields: string[] = [];
  const invalidFields: string[] = [];
  parses.forEach((parse, index) => {
    const where = `parses[${index}]`;
    if (!parse || typeof parse !== 'object' || Array.isArray(parse)) {
      notObjects.push(where);
      return;
    }
    // 边界：解析器项已判定为非 null 非数组对象；base 直接读取 name/url/type。
    const record = parse as Record<string, unknown>;
    for (const field of ['name', 'url']) {
      if (!record[field]) missingFields.push(`${where}.${field}`);
    }
    if (
      record.type !== undefined &&
      typeof record.type !== 'number' &&
      typeof record.type !== 'string'
    ) {
      invalidFields.push(`${where}.type`);
    }
  });
  if (notObjects.length) {
    warnings.push(`有 ${notObjects.length} 个解析器不是对象${warningExamples(notObjects)}`);
  }
  if (missingFields.length) {
    warnings.push(
      `有 ${missingFields.length} 个解析器缺少 name / url${warningExamples(missingFields)}`,
    );
  }
  if (invalidFields.length) {
    warnings.push(
      `有 ${invalidFields.length} 处解析器字段类型不符合预期${warningExamples(invalidFields)}`,
    );
  }
}

export function collectTvboxWarnings(
  config: unknown,
  label = 'TVBox 配置',
  warnings: string[] = [],
): string[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return warnings;
  // 边界：config 已判定为非 null 非数组对象；base 直接读取 sites/lives/parses 与标量字段。
  const view = config as Record<string, unknown>;

  collectSiteWarnings(view, warnings);
  collectLiveWarnings(view, warnings);
  collectParseWarnings(view, warnings);

  const sites = Array.isArray(view.sites) ? view.sites : [];
  const lives = Array.isArray(view.lives) ? view.lives : [];
  if (Array.isArray(view.sites) && Array.isArray(view.lives) && !sites.length && !lives.length) {
    warnings.push(`${label} 的 sites 与 lives 都为空，客户端加载后不会显示任何内容`);
  }

  for (const field of ['spider', 'jar', 'logo', 'wallpaper']) {
    if (view[field] !== undefined && typeof view[field] !== 'string') {
      warnings.push(`${label} 的 ${field} 应为字符串`);
    }
  }

  return warnings;
}
