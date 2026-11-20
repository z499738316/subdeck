/*
 * TVBox 单仓配置的结构性警告收集（S4-11 自 src/tvbox.js 原样移出）。
 * 只返回 warning：这些字段缺失通常仍能被客户端加载，但会导致站点被覆盖、
 * 播放失败或显示为空白；保存与导入共用同一套规则，避免两处提示不一致。
 */
function warningExamples(values, limit = 5) {
  const shown = values.slice(0, limit);
  return shown.length
    ? `，例如 ${shown.join('、')}${values.length > shown.length ? ' 等' : ''}`
    : '';
}

function inspectSiteEntries(sites) {
  const notObjects = [];
  const missingKey = [];
  const missingName = [];
  const missingApi = [];
  const invalidFields = [];
  const keyFirstIndex = new Map();
  const duplicateKeys = new Map();

  sites.forEach((site, index) => {
    const where = `sites[${index}]`;
    if (!site || typeof site !== 'object' || Array.isArray(site)) {
      notObjects.push(where);
      return;
    }
    const key = typeof site.key === 'string' ? site.key.trim() : '';
    if (!key) missingKey.push(where);
    else if (keyFirstIndex.has(key)) {
      const first = keyFirstIndex.get(key);
      if (!duplicateKeys.has(key)) duplicateKeys.set(key, [first, index]);
      else duplicateKeys.get(key).push(index);
    } else {
      keyFirstIndex.set(key, index);
    }

    if (!site.name) missingName.push(where);
    if (!site.api) missingApi.push(where);
    if (site.api !== undefined && typeof site.api !== 'string') {
      invalidFields.push(`${where}.api`);
    }
    if (site.type !== undefined && typeof site.type !== 'number') {
      invalidFields.push(`${where}.type`);
    }
    if (
      site.ext !== undefined &&
      typeof site.ext !== 'string' &&
      (typeof site.ext !== 'object' || site.ext === null || Array.isArray(site.ext))
    ) {
      invalidFields.push(`${where}.ext`);
    }
    if (site.jar !== undefined && typeof site.jar !== 'string') {
      invalidFields.push(`${where}.jar`);
    }
    for (const flag of ['searchable', 'quickSearch', 'filterable', 'changeable']) {
      if (
        site[flag] !== undefined &&
        typeof site[flag] !== 'boolean' &&
        typeof site[flag] !== 'number'
      ) {
        invalidFields.push(`${where}.${flag}`);
      }
    }
  });

  return { notObjects, missingKey, missingName, missingApi, invalidFields, duplicateKeys };
}

function reportSiteIssues(issues, warnings) {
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

function collectSiteWarnings(config, warnings) {
  if (!Array.isArray(config.sites)) return;
  reportSiteIssues(inspectSiteEntries(config.sites), warnings);
}

function collectLiveWarnings(config, warnings) {
  if (!Array.isArray(config.lives)) return;
  const lives = config.lives;
  const notObjects = [];
  const missingName = [];
  const missingUrl = [];
  const invalidFields = [];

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
        live.urls.forEach((item, urlIndex) => {
          if (typeof item === 'string') return;
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            invalidFields.push(`${where}.urls[${urlIndex}]`);
          } else if (item.url !== undefined && typeof item.url !== 'string') {
            invalidFields.push(`${where}.urls[${urlIndex}].url`);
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

function collectParseWarnings(config, warnings) {
  if (!Array.isArray(config.parses)) return;
  const parses = config.parses;
  const notObjects = [];
  const missingFields = [];
  const invalidFields = [];
  parses.forEach((parse, index) => {
    const where = `parses[${index}]`;
    if (!parse || typeof parse !== 'object' || Array.isArray(parse)) {
      notObjects.push(where);
      return;
    }
    for (const field of ['name', 'url']) {
      if (!parse[field]) missingFields.push(`${where}.${field}`);
    }
    if (
      parse.type !== undefined &&
      typeof parse.type !== 'number' &&
      typeof parse.type !== 'string'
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

export function collectTvboxWarnings(config, label = 'TVBox 配置', warnings = []) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return warnings;

  collectSiteWarnings(config, warnings);
  collectLiveWarnings(config, warnings);
  collectParseWarnings(config, warnings);

  const sites = Array.isArray(config.sites) ? config.sites : [];
  const lives = Array.isArray(config.lives) ? config.lives : [];
  if (
    Array.isArray(config.sites) &&
    Array.isArray(config.lives) &&
    !sites.length &&
    !lives.length
  ) {
    warnings.push(`${label} 的 sites 与 lives 都为空，客户端加载后不会显示任何内容`);
  }

  for (const field of ['spider', 'jar', 'logo', 'wallpaper']) {
    if (config[field] !== undefined && typeof config[field] !== 'string') {
      warnings.push(`${label} 的 ${field} 应为字符串`);
    }
  }

  return warnings;
}
