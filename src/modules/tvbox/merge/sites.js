/*
 * TVBox 站点预处理与合并（S4-11 自 src/tvbox.js 原样移出）。公开入口是
 * src/tvbox.js 经 CONFIG_DEPS 注入（buildTvboxConfig 的 finishConfig）；
 * 本目录不反向引用根文件。stableStringify 同时被 top-level.js 复用。
 */
function needsJar(site) {
  if (Number(site.type) === 3) return true;
  if (typeof site.api === 'string' && /^csp_/i.test(site.api.trim())) return true;
  if (typeof site.ext === 'string' && site.ext.includes('jar')) return true;
  return false;
}

function siteIdentity(site) {
  return stableStringify({
    key: site.key,
    api: site.api,
    type: site.type ?? null,
    ext: site.ext ?? null,
  });
}

function makeUniqueKey(original, sourceSlug, allOriginalKeys, usedKeys) {
  const base = String(original || 'site');
  const taken = (key) => allOriginalKeys.has(key) || usedKeys.has(key);
  let candidate = `${base}__${sourceSlug}`;
  let n = 2;
  while (taken(candidate)) {
    candidate = `${base}__${sourceSlug}_${n}`;
    n += 1;
  }
  return candidate;
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function fillMissing(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const current = target[key];
    if (current === undefined || current === null || current === '') {
      target[key] = structuredClone(value);
    }
  }
}

/* 返回归一化后的站点记录；返回 undefined 表示该行应跳过（原因累计进 counts）。 */
function prepareSiteEntry(raw, config, counts) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    counts.skipped += 1;
    return;
  }
  const site = structuredClone(raw);
  if (!site.key || typeof site.key !== 'string') {
    counts.missingKey += 1;
    return;
  }
  if (!site.api) {
    counts.missingApi += 1;
    return;
  }
  if (!site.name) site.name = site.key;

  const hadJar = Boolean(site.jar);
  if (!hadJar && needsJar(site)) {
    if (config.spider) {
      site.jar = config.spider;
      counts.jarInjected += 1;
    } else {
      counts.missingJar += 1;
    }
  }

  return { site, hadJar, jarInjected: !hadJar && Boolean(site.jar) };
}

function prepareSource(source, index, warnings) {
  const config = source.config;
  const rawSites = Array.isArray(config.sites) ? config.sites : [];
  const sites = [];
  const counts = { skipped: 0, missingKey: 0, missingApi: 0, jarInjected: 0, missingJar: 0 };

  for (const raw of rawSites) {
    const entry = prepareSiteEntry(raw, config, counts);
    if (!entry) continue;
    sites.push({
      site: entry.site,
      sourceName: source.name,
      sourceKind: source.kind,
      sourceIndex: index,
      sourceSlug: source.slug,
      jarInjected: entry.jarInjected,
      hadJar: entry.hadJar,
    });
  }

  if (counts.skipped) warnings.push(`${source.name}：${counts.skipped} 条线路格式无效，已跳过`);
  if (counts.missingKey)
    warnings.push(`${source.name}：${counts.missingKey} 条线路缺少 key，已跳过`);
  if (counts.missingApi)
    warnings.push(`${source.name}：${counts.missingApi} 条线路缺少 api，已跳过`);
  if (counts.missingJar) {
    warnings.push(`${source.name}：${counts.missingJar} 条线路需要 jar，但源中没有可用的 spider`);
  }

  return {
    ...source,
    sites,
    stats: {
      rawSites: rawSites.length,
      validSites: sites.length,
      skipped: counts.skipped,
      jarInjected: counts.jarInjected,
    },
  };
}

function mergeDuplicateSite(existing, incoming, stats) {
  stats.duplicatesMerged += 1;
  const target = existing.site;
  const source = incoming.site;

  if (!target.jar && source.jar) {
    target.jar = source.jar;
    existing.jarInjected = incoming.jarInjected;
    stats.jarFilledFromDuplicate += 1;
  } else if (target.jar && source.jar && target.jar !== source.jar) {
    if (existing.jarInjected && !incoming.jarInjected) {
      // 站点自带的 jar 比从全局 spider 注入的更精确，优先保留。
      target.jar = source.jar;
      existing.jarInjected = false;
      stats.jarPreferredFromDuplicate += 1;
    } else if (!existing.jarInjected && !incoming.jarInjected) {
      stats.jarConflicts += 1;
    }
  }

  fillMissing(target, source);
}

function mergeSiteRecord(item, byIdentity, usedKeys, allOriginalKeys, options, { stats, records }) {
  const site = item.site;
  const identity = siteIdentity(site);
  const existing = byIdentity.get(identity);

  if (existing && options.dedupe === 'smart') {
    mergeDuplicateSite(existing, item, stats);
    return;
  }

  if (usedKeys.has(site.key)) {
    const originalKey = site.key;
    const newKey = makeUniqueKey(originalKey, item.sourceSlug, allOriginalKeys, usedKeys);
    site.key = newKey;
    stats.keyCollisionsRenamed += 1;
    if (stats.renamed.length < 100) {
      stats.renamed.push({ from: originalKey, to: newKey, source: item.sourceName });
    }
  }

  if (existing && options.dedupe === 'keep') stats.duplicatesKept += 1;

  usedKeys.add(site.key);
  const record = { ...item, site };
  if (!byIdentity.has(identity)) byIdentity.set(identity, record);
  records.push(record);
}

function mergeSites(preparedSources, options, warnings) {
  const allOriginalKeys = new Set();
  for (const source of preparedSources) {
    for (const item of source.sites) allOriginalKeys.add(item.site.key);
  }

  const byIdentity = new Map();
  const usedKeys = new Set();
  const records = [];
  const stats = {
    input: 0,
    duplicatesMerged: 0,
    duplicatesKept: 0,
    keyCollisionsRenamed: 0,
    jarFilledFromDuplicate: 0,
    jarPreferredFromDuplicate: 0,
    jarConflicts: 0,
    renamed: [],
  };

  for (const source of preparedSources) {
    for (const item of source.sites) {
      stats.input += 1;
      mergeSiteRecord(item, byIdentity, usedKeys, allOriginalKeys, options, { stats, records });
    }
  }

  if (options.tagNames) {
    for (const record of records) {
      const suffix = ` · ${record.sourceName}`;
      if (record.site.name && !record.site.name.endsWith(suffix)) {
        record.site.name = `${record.site.name}${suffix}`;
      }
    }
  }

  const sitesWithoutJar = records.filter(
    (record) => needsJar(record.site) && !record.site.jar,
  ).length;
  if (sitesWithoutJar) {
    warnings.push(`合并后有 ${sitesWithoutJar} 条需要 jar 的线路没有 jar`);
  }

  return {
    sites: records.map((record) => record.site),
    stats: { ...stats, sitesWithoutJar },
  };
}

export { prepareSource, mergeSites };
