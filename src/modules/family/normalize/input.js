/*
 * family 服务输入归一化主体（S4-19 自 src/family.js 的
 * normalizeFamilyServiceInput 原样移出，按原顺序分段满足新函数 ≤60 行）。
 *
 * 分段顺序与 base 完全一致（无重排）：name → group → url（空/长度 → 协议 →
 * userinfo → 元数据）→ intervalSeconds → enabled/allowPrivate → 按原键序
 * 构造返回；错误累积顺序 name → group → url → interval 不变。
 *
 * 接线（prep §0.2）：FAMILY_* 公共常量与 normalizedHostname/isMetadataHost
 * 由根门面以冻结 deps 注入（根单主，本目录不复制常量、不反向 import
 * src/family.js）；hostOf 为本域私有 helper，随域迁入。
 */

function hostOf(url) {
  try {
    return new URL(String(url)).host || '';
  } catch {
    return '';
  }
}

function readName(deps, source, existing, errors, errorDetails) {
  const { FAMILY_NAME_MAX } = deps;
  const name = String(source.name ?? existing?.name ?? '').trim();
  if (!name) {
    errors.push('名称不能为空');
    errorDetails.push({ field: 'name', message: '名称不能为空' });
  } else if (name.length > FAMILY_NAME_MAX) {
    errors.push(`名称不能超过 ${FAMILY_NAME_MAX} 个字符`);
    errorDetails.push({ field: 'name', message: `名称不能超过 ${FAMILY_NAME_MAX} 个字符` });
  }
  return name;
}

function readGroup(deps, source, existing, errors, errorDetails) {
  const { FAMILY_GROUP_MAX } = deps;
  const group = String(source.group ?? existing?.group ?? '').trim();
  if (group.length > FAMILY_GROUP_MAX) {
    errors.push(`分组不能超过 ${FAMILY_GROUP_MAX} 个字符`);
    errorDetails.push({ field: 'group', message: `分组不能超过 ${FAMILY_GROUP_MAX} 个字符` });
  }
  return group;
}

function readUrl(deps, source, existing, errors, errorDetails) {
  const { FAMILY_URL_MAX, normalizedHostname, isMetadataHost } = deps;
  let url = existing?.url || '';
  if (source.url !== undefined) {
    url = typeof source.url === 'string' ? source.url.trim() : '';
  }
  if (!url && !existing) {
    errors.push('服务 URL 不能为空');
    errorDetails.push({ field: 'url', message: '服务 URL 不能为空' });
  } else if (url.length > FAMILY_URL_MAX) {
    errors.push(`服务 URL 不能超过 ${FAMILY_URL_MAX} 个字符`);
    errorDetails.push({ field: 'url', message: `服务 URL 不能超过 ${FAMILY_URL_MAX} 个字符` });
  } else if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push('服务 URL 只支持 http/https 地址');
        errorDetails.push({ field: 'url', message: '只支持 http/https 地址' });
      }
      if (parsed.username || parsed.password) {
        errors.push('服务 URL 不能包含账号密码');
        errorDetails.push({ field: 'url', message: '不能包含账号密码' });
      }
      if (isMetadataHost(normalizedHostname(parsed))) {
        errors.push('云元数据地址不允许探测');
        errorDetails.push({ field: 'url', message: '云元数据地址不允许探测' });
      }
    } catch {
      errors.push('服务 URL 不合法');
      errorDetails.push({ field: 'url', message: '服务 URL 不合法' });
    }
  }
  return url;
}

function readInterval(deps, source, existing, errors, errorDetails) {
  const { FAMILY_INTERVAL_MIN, FAMILY_INTERVAL_MAX, FAMILY_INTERVAL_DEFAULT } = deps;
  if (source.intervalSeconds === undefined) {
    return existing?.intervalSeconds ?? FAMILY_INTERVAL_DEFAULT;
  }
  const num = Number(source.intervalSeconds);
  if (!Number.isInteger(num) || num < FAMILY_INTERVAL_MIN || num > FAMILY_INTERVAL_MAX) {
    errors.push(`检查间隔需在 ${FAMILY_INTERVAL_MIN}–${FAMILY_INTERVAL_MAX} 秒之间`);
    errorDetails.push({
      field: 'intervalSeconds',
      message: `检查间隔需在 ${FAMILY_INTERVAL_MIN}–${FAMILY_INTERVAL_MAX} 秒之间`,
    });
    return FAMILY_INTERVAL_DEFAULT;
  }
  return num;
}

export function normalizeFamilyServiceInput(deps, input, existing) {
  const errors = [];
  const errorDetails = [];
  const source = input && typeof input === 'object' ? input : {};

  const name = readName(deps, source, existing, errors, errorDetails);
  const group = readGroup(deps, source, existing, errors, errorDetails);
  const url = readUrl(deps, source, existing, errors, errorDetails);
  const intervalSeconds = readInterval(deps, source, existing, errors, errorDetails);

  const enabled =
    source.enabled === undefined
      ? existing
        ? Boolean(existing.enabled)
        : true
      : Boolean(source.enabled);
  const allowPrivate =
    source.allowPrivate === undefined
      ? existing
        ? Boolean(existing.allowPrivate)
        : false
      : Boolean(source.allowPrivate);

  return {
    errors,
    errorDetails,
    value: {
      name,
      group,
      url,
      intervalSeconds,
      enabled,
      allowPrivate,
      host: url ? hostOf(url) : existing?.host || '',
    },
  };
}
