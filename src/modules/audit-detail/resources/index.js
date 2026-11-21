import { normalizeAiModelType } from '../../../shared/ai/protocol/index.js';
import { resourceState, versionContent, pushResourceCommonSnapshot } from './state.js';

function pushResourceCommonChanges(changes, before, after, stateDeps) {
  const { pushValue, pushLength } = stateDeps;
  pushValue(changes, { field: 'name', label: '名称', from: before.name, to: after.name });
  pushValue(changes, { field: 'slug', label: '公开路径', from: before.slug, to: after.slug });
  if (after.kind === 'rules') {
    pushValue(changes, {
      field: 'behavior',
      label: '规则行为',
      type: 'enum',
      from: before.behavior,
      to: after.behavior,
    });
    pushValue(changes, {
      field: 'format',
      label: '输出格式',
      type: 'enum',
      from: before.format,
      to: after.format,
    });
  }
  pushLength(changes, {
    field: 'description',
    label: '描述',
    from: before.descriptionLength,
    to: after.descriptionLength,
  });
  pushValue(changes, {
    field: 'interval',
    label: '更新间隔',
    type: 'number',
    from: before.interval,
    to: after.interval,
  });
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: before.enabled,
    to: after.enabled,
  });
  pushResourceSourceChanges(changes, before, after, stateDeps);
}

function pushResourceSourceChanges(changes, before, after, stateDeps) {
  const { pushValue, pushUrlChange, pushSecret, secretStatus } = stateDeps;
  pushUrlChange(changes, {
    field: 'sourceUrl',
    label: '来源地址',
    beforeRaw: before.sourceUrl,
    afterRaw: after.sourceUrl,
  });
  pushValue(changes, {
    field: 'sourceAutoUpdate',
    label: '自动更新来源',
    type: 'bool',
    from: before.sourceAutoUpdate,
    to: after.sourceAutoUpdate,
  });
  pushValue(changes, {
    field: 'sourceInterval',
    label: '来源更新间隔',
    type: 'number',
    from: before.sourceInterval,
    to: after.sourceInterval,
  });
  pushSecret(changes, {
    field: 'accessToken',
    label: '访问密钥',
    change: secretStatus(before.accessToken, after.accessToken),
  });
}

function resourceCreateAudit(resource, { version = null } = {}, stateDeps) {
  const { buildAuditDetail, maskUrl, pushSecret, pushAiSnapshot } = stateDeps;
  const state = resourceState(resource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const changes = [];
  pushResourceCommonSnapshot(changes, state, 'to', { includeDescription: true });
  if (state.sourceUrl) {
    changes.push({
      field: 'sourceUrl',
      label: '来源地址',
      type: 'url',
      to: maskUrl(state.sourceUrl),
    });
  }
  changes.push({
    field: 'sourceAutoUpdate',
    label: '自动更新来源',
    type: 'bool',
    to: state.sourceAutoUpdate,
  });
  changes.push({
    field: 'sourceInterval',
    label: '来源更新间隔',
    type: 'number',
    to: state.sourceInterval,
  });
  if (state.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  pushAiSnapshot(changes, state.ai, 'to', { keyStatus: state.ai?.hasKey ? 'set' : '' });
  const content =
    state.kind === 'ai_model' ? null : versionContent(version, { bytes: state.contentBytes });
  return buildAuditDetail({
    snapshot: true,
    changes,
    content,
    extra: { kind: state.kind, source: state.sourceUrl ? 'remote' : 'manual' },
  });
}

function resourceUpdateAudit(beforeResource, afterResource, options, stateDeps) {
  const { version = null, aiKeyStatus = '', aiKeyChanged = false } = options;
  const { buildAuditDetail, pushAiChanges, pushBookSourceHeaderChanges } = stateDeps;
  const before = resourceState(beforeResource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const after = resourceState(afterResource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const changes = [];
  pushResourceCommonChanges(changes, before, after, stateDeps);
  if (after.kind === 'ai_model') {
    pushAiChanges(changes, before.ai, after.ai, { aiKeyStatus });
  }
  if (after.kind === 'legado_book_source' && before.content !== after.content) {
    pushBookSourceHeaderChanges(changes, before.content, after.content);
  }
  let content = null;
  if (after.kind !== 'ai_model' && before.content !== after.content) {
    content = versionContent(version, { bytes: after.contentBytes });
    if (!version) content.bytesDelta = after.contentBytes - before.contentBytes;
  }
  return buildAuditDetail({
    changes,
    content,
    extra: {
      kind: after.kind,
      sourceChanged: before.sourceUrl !== after.sourceUrl,
      aiKeyChanged: Boolean(aiKeyChanged),
    },
  });
}

function resourceDeleteAudit(resource, { versionMeta = null } = {}, stateDeps) {
  const { buildAuditDetail, maskUrl, pushSecret, pushAiSnapshot } = stateDeps;
  const state = resourceState(resource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const changes = [];
  pushResourceCommonSnapshot(changes, state, 'from');
  if (state.sourceUrl) {
    changes.push({
      field: 'sourceUrl',
      label: '来源地址',
      type: 'url',
      from: maskUrl(state.sourceUrl),
    });
  }
  if (state.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  pushAiSnapshot(changes, state.ai, 'from', { keyStatus: state.ai?.hasKey ? 'set' : '' });
  let content = null;
  if (state.kind !== 'ai_model') {
    content = { bytes: versionMeta?.contentBytes ?? state.contentBytes };
    if (versionMeta?.versionNo) content.versionNo = Number(versionMeta.versionNo);
    if (versionMeta?.contentHash) content.hash = String(versionMeta.contentHash);
  }
  return buildAuditDetail({ snapshot: true, changes, content, extra: { kind: state.kind } });
}

function resourceDuplicateAudit(created, source, { version = null } = {}, stateDeps) {
  const { buildAuditDetail, pushSecret, pushAiSnapshot } = stateDeps;
  const state = resourceState(created, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const sourceState = resourceState(source, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const changes = [];
  pushResourceCommonSnapshot(changes, state, 'to');
  changes.push({
    field: 'copiedFrom',
    label: '复制来源',
    type: 'text',
    to: `#${sourceState.id || 0} ${sourceState.name}`,
  });
  if (state.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'copied' });
  }
  pushAiSnapshot(changes, state.ai, 'to', { keyStatus: sourceState.ai?.hasKey ? 'copied' : '' });
  const content =
    state.kind === 'ai_model' ? null : versionContent(version, { bytes: state.contentBytes });
  return buildAuditDetail({
    snapshot: true,
    changes,
    content,
    extra: { kind: state.kind, copiedFrom: sourceState.id || 0 },
  });
}

function resourceImportAudit(result, { sourceUrl = '' } = {}, stateDeps) {
  const { buildAuditDetail, maskHost } = stateDeps;
  const changes = [];
  changes.push({ field: 'kind', label: '类型', type: 'enum', to: String(result?.kind || '') });
  if (result?.ruleType) {
    changes.push({
      field: 'ruleType',
      label: '规则子类型',
      type: 'enum',
      to: String(result.ruleType),
    });
  }
  const bytes = Number(result?.bytes) || 0;
  changes.push({ field: 'content.bytes', label: '内容大小', type: 'number', to: bytes });
  const sourceHost = maskHost(sourceUrl);
  if (sourceHost) {
    changes.push({ field: 'sourceHost', label: '来源主机', type: 'url', to: sourceHost });
  }
  return buildAuditDetail({
    changes,
    extra: {
      kind: result?.kind || '',
      ...(result?.ruleType ? { rule_type: result.ruleType } : {}),
      bytes,
    },
  });
}

function resourceRestoreAudit(beforeResource, afterResource, { version = null } = {}, stateDeps) {
  const { buildAuditDetail, pushValue, pushAiChanges } = stateDeps;
  const before = resourceState(beforeResource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const after = resourceState(afterResource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const changes = [];
  if (after.kind === 'rules') {
    pushValue(changes, {
      field: 'behavior',
      label: '规则行为',
      type: 'enum',
      from: before.behavior,
      to: after.behavior,
    });
    pushValue(changes, {
      field: 'format',
      label: '输出格式',
      type: 'enum',
      from: before.format,
      to: after.format,
    });
  }
  if (after.kind === 'ai_model') {
    // 恢复不会改动 AI Key；这里只比较安全的连接与计费字段。
    pushAiChanges(changes, before.ai, after.ai, { aiKeyStatus: '' });
  }
  const content =
    after.kind === 'ai_model' ? null : versionContent(version, { bytes: after.contentBytes });
  return buildAuditDetail({
    changes,
    content,
    extra: {
      targetVersionNo: version?.restoredFromVersionNo ?? null,
      newVersionNo: version?.versionNo ?? null,
    },
  });
}

function resourceSyncAudit(beforeResource, afterResource, { version = null } = {}, stateDeps) {
  const { buildAuditDetail, maskHost } = stateDeps;
  const before = resourceState(beforeResource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const after = resourceState(afterResource, {
    auditPlainObject: stateDeps.auditPlainObject,
    normalizeAiModelType,
  });
  const content =
    after.kind === 'ai_model'
      ? null
      : versionContent(version, {
          bytes: after.contentBytes,
          sourceHost: maskHost(before.sourceUrl),
        });
  return buildAuditDetail({ changes: [], content, extra: { kind: after.kind, changed: true } });
}

export function createResourceAudit(stateDeps) {
  return {
    resourceCreateAudit: (resource, options = {}) =>
      resourceCreateAudit(resource, options, stateDeps),
    resourceUpdateAudit: (
      before,
      after,
      { version = null, aiKeyStatus = '', aiKeyChanged = false } = {},
    ) => resourceUpdateAudit(before, after, { version, aiKeyStatus, aiKeyChanged }, stateDeps),
    resourceDeleteAudit: (resource, options = {}) =>
      resourceDeleteAudit(resource, options, stateDeps),
    resourceDuplicateAudit: (created, source, options = {}) =>
      resourceDuplicateAudit(created, source, options, stateDeps),
    resourceImportAudit: (result, options = {}) => resourceImportAudit(result, options, stateDeps),
    resourceRestoreAudit: (before, after, options = {}) =>
      resourceRestoreAudit(before, after, options, stateDeps),
    resourceSyncAudit: (before, after, options = {}) =>
      resourceSyncAudit(before, after, options, stateDeps),
  };
}
