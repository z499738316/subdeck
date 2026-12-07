/*
 * 渠道输入归一化域（S4-15 自 src/notifications.js 原样移出）。
 *
 * 归一化顺序与 base 完全一致（无重排）：类型解析 → 名称 → 事件订阅 →
 * 启停 → 各渠道字段（feishu/pushplus/webhook/ntfy/bark/gotify）→
 * 配置不可用尾检 → { name, type, enabled, events, config }。
 * 为满足新函数 ≤60 行，按上述原顺序做无重排分段（01 AC-05 已冻结授权）：
 * readCommonChannelFields 只消费公共字段区间，applyChannelConfig 按 base 分支
 * 顺序分派到各渠道 applier；错误累积顺序与 value/config 键序不变。
 *
 * 无环接线：read* helper、BARK_LEVELS 与渠道默认常量为本目录私有/自有；
 * clampText / isSupportedType / isOfficialChannelHost / NOTIFICATION_EVENTS /
 * 保留头清单由根门面组装为冻结 deps 对象、作为 normalizeChannelFields 尾参传入；
 * 本目录不反向 import src/notifications.js，也不引用 delivery/。
 */
import {
  readBarkLevel,
  readChannelPriority,
  readEmailAddress,
  readEmailList,
  readFeishuUrl,
  readHttpUrl,
  readNtfyTags,
  readNtfyTopic,
  readOptionalSecret,
  readOptionalText,
  readPushplusToken,
  readSecretValue,
  readSmtpHost,
  readSmtpPort,
} from './readers.js';

export const NTFY_DEFAULT_SERVER = 'https://ntfy.sh';
export const BARK_DEFAULT_SERVER = 'https://api.day.app';
export const SIGNING_SECRET_MIN = 16;
export const SIGNING_SECRET_MAX = 256;
export const NEW_CHANNEL_TYPES = new Set(['ntfy', 'bark', 'gotify', 'email']);

function readCommonChannelFields(input, existing, type, converting, errors, deps) {
  const { NOTIFICATION_EVENTS, clampText } = deps;
  const name = clampText(input.name !== undefined ? input.name : existing?.name, 64);
  if (!name) errors.push('渠道名称不能为空');

  let events;
  if (input.events === undefined) {
    events = existing?.events || [...NOTIFICATION_EVENTS];
  } else if (Array.isArray(input.events)) {
    events = input.events.map(String).filter((item) => NOTIFICATION_EVENTS.includes(item));
  } else {
    errors.push('事件订阅必须是数组');
    events = [];
  }

  // 旧类型转换后默认停用，必须由用户显式启用。
  const enabled = converting
    ? false
    : input.enabled === undefined
      ? existing?.enabled !== false
      : Boolean(input.enabled);
  return { name, events, enabled };
}

function applyChannelConfig(input, type, oldConfig, errors, deps) {
  const config = { type };
  if (type === 'feishu') applyFeishuChannel(config, input, oldConfig, errors);
  else if (type === 'pushplus') applyPushplusChannel(config, input, oldConfig, errors);
  else if (type === 'webhook') applyWebhookChannel(config, input, oldConfig, errors, deps);
  else if (type === 'ntfy') applyNtfyChannel(config, input, oldConfig, errors);
  else if (type === 'bark') applyBarkChannel(config, input, oldConfig, errors);
  else if (type === 'gotify') applyGotifyChannel(config, input, oldConfig, errors);
  else if (type === 'email') applyEmailChannel(config, input, oldConfig, errors);
  return config;
}

function applyFeishuChannel(config, input, oldConfig, errors) {
  const urlBlank = input.url === undefined || String(input.url).trim() === '';
  const candidate = urlBlank ? (input.clearUrl ? '' : oldConfig?.url || '') : input.url;
  const result = readFeishuUrl(candidate);
  if (result.error) errors.push(result.error);
  else config.url = result.value;
}

function applyPushplusChannel(config, input, oldConfig, errors) {
  const result = readPushplusToken(input, oldConfig?.token, {
    clear: Boolean(input.clearToken),
  });
  if (result.error) errors.push(result.error);
  else if (!result.value) errors.push('PushPlus Token 不能为空');
  else config.token = result.value;
}

function applyWebhookChannel(config, input, oldConfig, errors, deps) {
  const { clampText, reservedWebhookHeaders } = deps;
  const urlInput = input.url;
  const urlBlank = urlInput === undefined || String(urlInput).trim() === '';
  const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : urlInput, {
    required: true,
  });
  if (urlResult.error) errors.push(urlResult.error);
  config.url = urlResult.value ? urlResult.value.replace(/\/+$/, '') : '';

  const headerName = clampText(
    input.headerName !== undefined ? input.headerName : oldConfig?.headerName,
    100,
  );
  if (headerName && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
    errors.push('鉴权头名称包含非法字符');
  }
  if (headerName && reservedWebhookHeaders.includes(headerName.toLowerCase())) {
    errors.push(
      '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp（不区分大小写）',
    );
  }
  config.headerName = headerName;
  config.headerValue = readOptionalSecret(input, 'headerValue', oldConfig?.headerValue, {
    clear: Boolean(input.clearHeaderValue),
  });

  // 签名密钥：留空保持原值；clearSigningSecret 显式清除；只对 webhook 生效。
  const signingRaw = typeof input.signingSecret === 'string' ? input.signingSecret.trim() : '';
  let signingSecret = oldConfig?.signingSecret || '';
  if (signingRaw) {
    if (signingRaw.length < SIGNING_SECRET_MIN || signingRaw.length > SIGNING_SECRET_MAX) {
      errors.push(`签名密钥需为 ${SIGNING_SECRET_MIN}–${SIGNING_SECRET_MAX} 个字符`);
    } else {
      signingSecret = signingRaw;
    }
  } else if (input.clearSigningSecret) {
    signingSecret = '';
  }
  if (signingSecret) config.signingSecret = signingSecret;
}

function applyNtfyChannel(config, input, oldConfig, errors) {
  const urlBlank = input.url === undefined || String(input.url).trim() === '';
  const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : input.url, {
    required: false,
    defaultValue: NTFY_DEFAULT_SERVER,
    forbidQuery: true,
  });
  if (urlResult.error) errors.push(urlResult.error);
  else config.url = urlResult.value;

  const topicResult = readNtfyTopic(input, oldConfig?.topic);
  if (topicResult.error) errors.push(topicResult.error);
  else config.topic = topicResult.value;

  const tokenResult = readSecretValue(input, 'token', oldConfig?.token, {
    clear: Boolean(input.clearToken),
    label: 'ntfy Token',
  });
  if (tokenResult.error) errors.push(tokenResult.error);
  else if (tokenResult.value) config.token = tokenResult.value;

  const priorityResult = readChannelPriority(input, oldConfig?.priority, {
    min: 1,
    max: 5,
    defaultValue: 3,
    label: 'ntfy 优先级',
  });
  if (priorityResult.error) errors.push(priorityResult.error);
  else config.priority = priorityResult.value;

  const tagsResult = readNtfyTags(input, oldConfig?.tags);
  if (tagsResult.error) errors.push(tagsResult.error);
  else config.tags = tagsResult.value;
}

function applyBarkChannel(config, input, oldConfig, errors) {
  const urlBlank = input.url === undefined || String(input.url).trim() === '';
  const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : input.url, {
    required: false,
    defaultValue: BARK_DEFAULT_SERVER,
    forbidQuery: true,
  });
  if (urlResult.error) errors.push(urlResult.error);
  else config.url = urlResult.value;

  const keyResult = readSecretValue(input, 'key', oldConfig?.key, {
    clear: Boolean(input.clearKey),
    label: 'Bark device key',
    min: 1,
    max: 256,
  });
  if (keyResult.error) errors.push(keyResult.error);
  else if (!keyResult.value) errors.push('Bark device key 不能为空');
  else config.key = keyResult.value;

  const groupResult = readOptionalText(input, 'group', oldConfig?.group, 64, 'Bark group');
  if (groupResult.error) errors.push(groupResult.error);
  else if (groupResult.value) config.group = groupResult.value;

  const soundResult = readOptionalText(input, 'sound', oldConfig?.sound, 64, 'Bark sound');
  if (soundResult.error) errors.push(soundResult.error);
  else if (soundResult.value) config.sound = soundResult.value;

  const levelResult = readBarkLevel(input, oldConfig?.level);
  if (levelResult.error) errors.push(levelResult.error);
  else config.level = levelResult.value;
}

function applyEmailChannel(config, input, oldConfig, errors) {
  const hostResult = readSmtpHost(input.host !== undefined ? input.host : oldConfig?.host);
  if (hostResult.error) errors.push(hostResult.error);
  else config.host = hostResult.value;

  const portResult = readSmtpPort(input.port, oldConfig?.port);
  if (portResult.error) errors.push(portResult.error);
  else config.port = portResult.value;

  config.secure = input.secure === undefined ? oldConfig?.secure === true : Boolean(input.secure);
  config.allowInsecureAuth =
    input.allowInsecureAuth === undefined
      ? oldConfig?.allowInsecureAuth === true
      : Boolean(input.allowInsecureAuth);

  const usernameResult = readOptionalText(
    input,
    'username',
    oldConfig?.username,
    256,
    'SMTP 用户名',
  );
  if (usernameResult.error) errors.push(usernameResult.error);
  else if (usernameResult.value) {
    // eslint-disable-next-line no-control-regex -- 拒绝 SMTP 用户名中的控制字符
    if (/[\u0000-\u001f\u007f]/.test(usernameResult.value)) {
      errors.push('SMTP 用户名不能包含控制字符');
    } else {
      config.username = usernameResult.value;
    }
  }

  const passwordResult = readSecretValue(input, 'password', oldConfig?.password, {
    clear: Boolean(input.clearPassword),
    label: 'SMTP 密码',
    max: 512,
  });
  if (passwordResult.error) errors.push(passwordResult.error);
  else if (passwordResult.value) config.password = passwordResult.value;

  const fromResult = readEmailAddress(
    input.from !== undefined ? input.from : oldConfig?.from,
    '发件人',
  );
  if (fromResult.error) errors.push(fromResult.error);
  else config.from = fromResult.value;

  const toResult = readEmailList(input.to !== undefined ? input.to : oldConfig?.to);
  if (toResult.error) errors.push(toResult.error);
  else config.to = toResult.value;

  if (config.password && !config.username) errors.push('填写 SMTP 密码时必须填写用户名');
}

function applyGotifyChannel(config, input, oldConfig, errors) {
  const urlBlank = input.url === undefined || String(input.url).trim() === '';
  const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : input.url, {
    required: true,
    forbidQuery: true,
  });
  if (urlResult.error) errors.push(urlResult.error);
  else config.url = urlResult.value;

  const tokenResult = readSecretValue(input, 'token', oldConfig?.token, {
    clear: Boolean(input.clearToken),
    label: 'Gotify app token',
  });
  if (tokenResult.error) errors.push(tokenResult.error);
  else if (!tokenResult.value) errors.push('Gotify app token 不能为空');
  else config.token = tokenResult.value;

  const priorityResult = readChannelPriority(input, oldConfig?.priority, {
    min: 0,
    max: 10,
    defaultValue: 5,
    label: 'Gotify 优先级',
  });
  if (priorityResult.error) errors.push(priorityResult.error);
  else config.priority = priorityResult.value;
}

/**
 * 校验并归一化渠道输入。existing 为解密后的旧配置；类型切换时不继承旧字段。
 * 返回 { errors, value }，value 是可直接加密保存的配置对象。
 * S4-15：实现按原字段顺序无重排分段移入本目录；公共入口签名由根门面保持。
 */
export function normalizeChannelFields(input, existing, deps) {
  const { isSupportedType } = deps;
  const errors = [];
  const existingType = existing?.type || '';
  // 旧类型没有可沿用的类型：未显式传 type 时不能把旧 key 当作新类型，
  // 必须让用户明确选择，转换流程才不会误报「类型已下线」。
  const fallbackType = existing && isSupportedType(existingType) ? existingType : '';
  const type = String(input.type === undefined ? fallbackType : (input.type ?? '')).trim();
  if (!type) {
    errors.push(
      existing && !isSupportedType(existing.type) ? '请选择新的渠道类型' : '请选择通知渠道类型',
    );
    return { errors, value: null };
  }
  if (!isSupportedType(type)) {
    errors.push('该通知渠道类型已下线');
    return { errors, value: null };
  }
  const sameType = type === existingType;
  const oldConfig = sameType ? existing?.config || null : null;
  const unavailable = sameType && existing && !existing.config;
  const converting = Boolean(existing && !isSupportedType(existing.type));

  const commonFields = readCommonChannelFields(input, existing, type, converting, errors, deps);
  const { name, events, enabled } = commonFields;

  const config = applyChannelConfig(input, type, oldConfig, errors, deps);

  if (
    unavailable &&
    !config.url &&
    !config.token &&
    !config.headerValue &&
    !config.key &&
    !config.host
  ) {
    errors.push('已保存的配置不可用，请重新填写');
  }
  return { errors, value: { name, type, enabled, events, config } };
}
