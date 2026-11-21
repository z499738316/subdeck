function channelState(input) {
  const state = input && typeof input === 'object' ? input : {};
  return {
    name: String(state.name || ''),
    type: String(state.type || ''),
    enabled: Boolean(state.enabled),
    events: Array.isArray(state.events) ? state.events.map((event) => String(event)) : [],
    allowPrivate: Boolean(state.allowPrivate),
    configAvailable: Boolean(state.configAvailable),
    targetMask: String(state.targetMask || ''),
    targetRaw: String(state.targetRaw || ''),
    headerName: String(state.headerName || ''),
    tokenRaw: String(state.tokenRaw || ''),
    headerValueRaw: String(state.headerValueRaw || ''),
    signingSecretRaw: String(state.signingSecretRaw || ''),
    ntfyTokenRaw: String(state.ntfyTokenRaw || ''),
    barkKeyRaw: String(state.barkKeyRaw || ''),
    gotifyTokenRaw: String(state.gotifyTokenRaw || ''),
  };
}

function pushChannelSecrets(changes, state, { snapshot = false } = {}, { pushSecret }) {
  const entries = [
    ['token', 'PushPlus Token', state.tokenRaw],
    ['headerValue', '鉴权头值', state.headerValueRaw],
    ['signingSecret', '签名密钥', state.signingSecretRaw],
    ['ntfyToken', 'ntfy Token', state.ntfyTokenRaw],
    ['barkKey', 'Bark device key', state.barkKeyRaw],
    ['gotifyToken', 'Gotify app token', state.gotifyTokenRaw],
  ];
  for (const [field, label, raw] of entries) {
    if (snapshot) {
      if (raw) pushSecret(changes, { field, label, change: 'set' });
    }
  }
}

function pushTargetChange(changes, before, after, { pushSecret }) {
  if (before.targetRaw === after.targetRaw && before.targetMask === after.targetMask) return;
  if (before.targetRaw && after.targetRaw && before.targetMask === after.targetMask) {
    pushSecret(changes, { field: 'target', label: '目标地址', change: 'updated' });
    return;
  }
  // 任一地址无法安全展示（有原值但没有掩码）时只记状态。
  if ((before.targetRaw && !before.targetMask) || (after.targetRaw && !after.targetMask)) {
    pushSecret(changes, { field: 'target', label: '目标地址', change: 'updated' });
    return;
  }
  changes.push({
    field: 'target',
    label: '目标地址',
    type: 'url',
    from: before.targetMask,
    to: after.targetMask,
  });
}

function pushChannelSecretChanges(changes, before, after, { pushSecret, secretStatus }) {
  pushSecret(changes, {
    field: 'headerValue',
    label: '鉴权头值',
    change: secretStatus(before.headerValueRaw, after.headerValueRaw),
  });
  pushSecret(changes, {
    field: 'token',
    label: 'PushPlus Token',
    change: secretStatus(before.tokenRaw, after.tokenRaw),
  });
  pushSecret(changes, {
    field: 'signingSecret',
    label: '签名密钥',
    change: secretStatus(before.signingSecretRaw, after.signingSecretRaw),
  });
  pushSecret(changes, {
    field: 'ntfyToken',
    label: 'ntfy Token',
    change: secretStatus(before.ntfyTokenRaw, after.ntfyTokenRaw),
  });
  pushSecret(changes, {
    field: 'barkKey',
    label: 'Bark device key',
    change: secretStatus(before.barkKeyRaw, after.barkKeyRaw),
  });
  pushSecret(changes, {
    field: 'gotifyToken',
    label: 'Gotify app token',
    change: secretStatus(before.gotifyTokenRaw, after.gotifyTokenRaw),
  });
}

function notificationCreateAudit(input, deps) {
  const { buildAuditDetail } = deps;
  const state = channelState(input);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', to: state.name });
  changes.push({ field: 'type', label: '类型', type: 'enum', to: state.type });
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', to: state.enabled });
  if (state.events.length) {
    changes.push({ field: 'events', label: '事件订阅', type: 'list', to: state.events });
  }
  changes.push({ field: 'allowPrivate', label: '允许内网', type: 'bool', to: state.allowPrivate });
  if (state.targetMask) {
    changes.push({ field: 'target', label: '目标地址', type: 'url', to: state.targetMask });
  }
  if (state.headerName) {
    changes.push({ field: 'headerName', label: '鉴权头名称', type: 'text', to: state.headerName });
  }
  pushChannelSecrets(changes, state, { snapshot: true }, deps);
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: {
      type: state.type,
      enabled: state.enabled,
      events: state.events,
      allowPrivate: state.allowPrivate,
      configAvailable: state.configAvailable,
    },
  });
}

function pushNotificationCommonChanges(changes, before, after, deps) {
  const { pushValue, listChange } = deps;
  pushValue(changes, { field: 'name', label: '名称', from: before.name, to: after.name });
  pushValue(changes, {
    field: 'type',
    label: '类型',
    type: 'enum',
    from: before.type,
    to: after.type,
  });
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: before.enabled,
    to: after.enabled,
  });
  listChange(changes, {
    field: 'events',
    label: '事件订阅',
    before: before.events,
    after: after.events,
  });
  pushValue(changes, {
    field: 'allowPrivate',
    label: '允许内网',
    type: 'bool',
    from: before.allowPrivate,
    to: after.allowPrivate,
  });
  pushValue(changes, {
    field: 'configAvailable',
    label: '配置可用',
    type: 'bool',
    from: before.configAvailable,
    to: after.configAvailable,
  });
  pushTargetChange(changes, before, after, deps);
  pushValue(changes, {
    field: 'headerName',
    label: '鉴权头名称',
    from: before.headerName,
    to: after.headerName,
  });
}

function notificationUpdateAudit(beforeInput, afterInput, deps) {
  const { buildAuditDetail } = deps;
  const before = channelState(beforeInput);
  const after = channelState(afterInput);
  const changes = [];
  pushNotificationCommonChanges(changes, before, after, deps);
  pushChannelSecretChanges(changes, before, after, deps);
  return buildAuditDetail({
    changes,
    extra: {
      type: after.type,
      enabled: after.enabled,
      events: after.events,
      allowPrivate: after.allowPrivate,
      configAvailable: after.configAvailable,
    },
  });
}

function notificationToggleAudit(beforeInput, afterInput, deps) {
  const { buildAuditDetail, pushValue } = deps;
  const before = channelState(beforeInput);
  const after = channelState(afterInput);
  const changes = [];
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: before.enabled,
    to: after.enabled,
  });
  return buildAuditDetail({ changes, extra: { type: after.type } });
}

function notificationDeleteAudit(input, deps) {
  const { buildAuditDetail } = deps;
  const state = channelState(input);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', from: state.name });
  changes.push({ field: 'type', label: '类型', type: 'enum', from: state.type });
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', from: state.enabled });
  if (state.events.length) {
    changes.push({ field: 'events', label: '事件订阅', type: 'list', from: state.events });
  }
  changes.push({
    field: 'allowPrivate',
    label: '允许内网',
    type: 'bool',
    from: state.allowPrivate,
  });
  if (state.targetMask) {
    changes.push({ field: 'target', label: '目标地址', type: 'url', from: state.targetMask });
  }
  if (state.headerName) {
    changes.push({
      field: 'headerName',
      label: '鉴权头名称',
      type: 'text',
      from: state.headerName,
    });
  }
  return buildAuditDetail({ snapshot: true, changes, extra: { type: state.type } });
}

export function createNotificationAudit(deps) {
  return {
    notificationCreateAudit: (input) => notificationCreateAudit(input, deps),
    notificationUpdateAudit: (before, after) => notificationUpdateAudit(before, after, deps),
    notificationToggleAudit: (before, after) => notificationToggleAudit(before, after, deps),
    notificationDeleteAudit: (input) => notificationDeleteAudit(input, deps),
  };
}
