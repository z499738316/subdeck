import fs from 'node:fs';
import { HttpError } from '../../../infra/errors.js';
import { generateHostToken, hashHostToken } from '../../../shared/host-token.js';
import { validationFailed } from '../common/errors.js';
import {
  DEFAULT_PING_TARGET,
  buildInstallCommands,
  buildShortInstallCommands,
  normalizeInstallBase,
} from '../../monitor-hosts/install-command.js';
import {
  buildStandaloneAgentScript,
  normalizeAccessBase,
  safeHostFileBase,
} from '../../monitor-hosts/install-script.js';
import { prepareOfflinePackage } from '../../monitor-hosts/offline-package.js';
import { normalizeHostCreate, normalizeHostUpdate } from '../../monitor-hosts/validation.js';
import { createHostStore } from './store.js';
import { createHostTokenService } from './token.js';

/*
 * 3.0-B4 主机管理服务（纯规则 + 注入 db/crypto/clock/资产根）。
 *
 * - 视图严格白名单：不返回 token/cipher/hash/原始 last_sample_json；
 * - 创建/轮换/安装产物只在显式入口出现完整 token；
 * - 安装命令/脚本/离线包复用 monitor-hosts 的纯生成器，版本只来自服务端；
 * - 删除/轮换/重名/校验错误映射到 3.0 管理错误模型。
 */

function round1(value) {
  return Math.round(value * 10) / 10;
}

function asValidationError(error) {
  if (error instanceof HttpError && error.status === 400) {
    return validationFailed(error.message, 'body', error.message);
  }
  return error;
}

export function summarizeHosts(hosts) {
  const summary = {
    total: hosts.length,
    online: 0,
    offline: 0,
    pending: 0,
    avgCpu: null,
    avgMemory: null,
    netUp: null,
    netDown: null,
  };
  let cpuSum = 0;
  let cpuCount = 0;
  let memorySum = 0;
  let memoryCount = 0;
  let upSum = 0;
  let upCount = 0;
  let downSum = 0;
  let downCount = 0;
  for (const host of hosts) {
    if (host.status === 'offline') summary.offline += 1;
    else if (host.status === 'pending') summary.pending += 1;
    else summary.online += 1;
    if (host.status !== 'online') continue;
    if (host.last) {
      cpuSum += host.last.cpuPct;
      cpuCount += 1;
      if (host.last.memTotalBytes > 0) {
        memorySum += (host.last.memUsedBytes / host.last.memTotalBytes) * 100;
        memoryCount += 1;
      }
    }
    if (host.rateUp !== null) {
      upSum += host.rateUp;
      upCount += 1;
    }
    if (host.rateDown !== null) {
      downSum += host.rateDown;
      downCount += 1;
    }
  }
  summary.avgCpu = cpuCount ? Math.round(cpuSum / cpuCount) : null;
  summary.avgMemory = memoryCount ? Math.round(memorySum / memoryCount) : null;
  summary.netUp = upCount ? round1(upSum) : null;
  summary.netDown = downCount ? round1(downSum) : null;
  return summary;
}

function nowMs(state) {
  return Number(state.clock());
}

function requireRow(state, id) {
  const row = state.store.findHostRowById(Number(id));
  if (!row) throw new HttpError(404, '主机不存在', { code: 'not_found' });
  return row;
}

function viewOne(state, row) {
  const entry = state.store.loadHostSeries([row.id], nowMs(state)).get(row.id);
  return state.store.toHostItem(row, nowMs(state), entry);
}

function listHosts(state, { pageSize, offset }) {
  const rows = state.store.listHostRows();
  const now = nowMs(state);
  const series = state.store.loadHostSeries(
    rows.map((row) => row.id),
    now,
  );
  const allViews = rows.map((row) => state.store.toHostItem(row, now, series.get(row.id)));
  return {
    items: allViews.slice(offset, offset + pageSize),
    total: rows.length,
    summary: summarizeHosts(allViews),
    agentLatestVersion: state.agentVersion,
  };
}

function createHost(state, input) {
  let normalized;
  try {
    normalized = normalizeHostCreate(input);
  } catch (error) {
    throw asValidationError(error);
  }
  const parts = state.tokens.protect(generateHostToken());
  return viewOne(state, state.store.insertHostRow({ ...normalized, tokenParts: parts }));
}

function updateHost(state, id, input) {
  const row = requireRow(state, id);
  let changes;
  try {
    changes = normalizeHostUpdate(input);
  } catch (error) {
    throw asValidationError(error);
  }
  const hasAutoUpdate = Object.hasOwn(changes, 'autoUpdate');
  const autoUpdate = hasAutoUpdate ? changes.autoUpdate : undefined;
  if (hasAutoUpdate) delete changes.autoUpdate;
  const fields = Object.keys(changes);
  const autoUpdateChanged = hasAutoUpdate && autoUpdate !== (row.auto_update === 1);
  // 普通字段与 autoUpdate 合并为单条 UPDATE，避免两步写留下部分状态。
  const writeChanges = autoUpdateChanged ? { ...changes, autoUpdate } : changes;
  if (Object.keys(writeChanges).length) state.store.updateHostRow(row.id, writeChanges);
  const updated = state.store.findHostRowById(row.id);
  return {
    view: viewOne(state, updated),
    fields,
    autoUpdateChanged,
    autoUpdate,
    row: updated,
  };
}

function removeHost(state, id, confirmName) {
  const row = requireRow(state, id);
  if (confirmName !== row.name) {
    throw validationFailed('主机名称不匹配，未删除', 'query.confirmName', '主机名称不匹配');
  }
  state.store.deleteHostRow(row.id);
  return row;
}

function rotateHost(state, id) {
  const row = requireRow(state, id);
  const parts = state.tokens.protect(generateHostToken());
  const lastRotatedAt = new Date(nowMs(state)).toISOString();
  state.store.rotateHostRow(row.id, parts, lastRotatedAt);
  return { lastRotatedAt, row };
}

function revealHost(state, id) {
  const row = requireRow(state, id);
  return { token: state.tokens.reveal(row), row };
}

function normalizedBase(builder, raw) {
  try {
    return builder(raw);
  } catch (error) {
    throw asValidationError(error);
  }
}

function installCommandsFor(state, id, rawBase) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeInstallBase, rawBase);
  const commands = buildInstallCommands({
    base,
    token: state.tokens.reveal(row),
    version: state.agentVersion,
  });
  return { commands, row };
}

function installLinkFor(state, id, rawBase) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeAccessBase, rawBase);
  const token = state.tokens.reveal(row);
  const created = state.installLinkStore.createInstallLinkRow({
    hostId: row.id,
    tokenHash: hashHostToken(token),
    baseUrl: base,
  });
  const url = `${base}/install/${created.id}`;
  return {
    payload: {
      url,
      expiresAt: new Date(created.expiresAtMs).toISOString(),
      ...buildShortInstallCommands(url),
      version: state.agentVersion,
    },
    row,
    ttlSeconds: Math.round((created.expiresAtMs - nowMs(state)) / 1000),
  };
}

function readInstallScriptText(state) {
  const asset = state.agentAssets.open(state.agentVersion, 'install.sh');
  if (!asset) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  try {
    return fs.readFileSync(asset.filePath, 'utf8');
  } catch {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
}

function generatedScript(state, row, base, { offlinePackage = false } = {}) {
  return buildStandaloneAgentScript({
    base,
    token: state.tokens.reveal(row),
    version: state.agentVersion,
    pingTarget: DEFAULT_PING_TARGET,
    installScript: readInstallScriptText(state),
    offlinePackage,
  });
}

function installScriptFor(state, id, rawBase) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeAccessBase, rawBase);
  const content = generatedScript(state, row, base);
  return { content, filename: `subdeck-agent-${safeHostFileBase(row)}.sh`, row };
}

function binaryPathOr503(state, name) {
  const asset = state.agentAssets.open(state.agentVersion, name);
  if (!asset) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  return asset.filePath;
}

async function offlinePackageFor(state, id, rawBase) {
  const row = requireRow(state, id);
  const base = normalizedBase(normalizeAccessBase, rawBase);
  const installScript = generatedScript(state, row, base, { offlinePackage: true });
  const entries = await prepareOfflinePackage({
    installScript,
    binaryPaths: {
      'linux-amd64': binaryPathOr503(state, 'linux-amd64'),
      'linux-arm64': binaryPathOr503(state, 'linux-arm64'),
    },
  });
  return {
    entries,
    filename: `subdeck-agent-${safeHostFileBase(row)}-${state.agentVersion}.tar.gz`,
    row,
  };
}

/**
 * HEAD 只校验实体/基地址/三个产物文件可 stat，不生成脚本、不读取/哈希二进制；
 * 响应头与 GET 一致（Content-Type/Disposition/Cache-Control，无 Content-Length）。
 */
function offlinePackageHeadFor(state, id, rawBase) {
  const row = requireRow(state, id);
  normalizedBase(normalizeAccessBase, rawBase);
  for (const name of ['install.sh', 'linux-amd64', 'linux-arm64']) {
    if (!state.agentAssets.open(state.agentVersion, name)) {
      throw new HttpError(503, '服务不可用', { code: 'unavailable' });
    }
  }
  return {
    filename: `subdeck-agent-${safeHostFileBase(row)}-${state.agentVersion}.tar.gz`,
    row,
  };
}

export function createHostServices({
  db,
  crypto,
  clock = Date.now,
  agentVersion,
  agentAssets,
  installLinkStore,
}) {
  if (!db) throw new Error('createHostServices 需要 db');
  if (!crypto) throw new Error('createHostServices 需要 crypto');
  if (!agentVersion) throw new Error('createHostServices 需要 agentVersion');
  if (!agentAssets) throw new Error('createHostServices 需要 agentAssets');
  const store = createHostStore({ db });
  const tokens = createHostTokenService({ db, crypto });
  const state = { store, tokens, clock, agentVersion, agentAssets, installLinkStore };
  return {
    store,
    tokens,
    list: (query) => listHosts(state, query),
    get: (id) => viewOne(state, requireRow(state, id)),
    findRow: (id) => requireRow(state, id),
    create: (input) => createHost(state, input),
    update: (id, input) => updateHost(state, id, input),
    remove: (id, confirmName) => removeHost(state, id, confirmName),
    rotate: (id) => rotateHost(state, id),
    reveal: (id) => revealHost(state, id),
    installCommands: (id, base) => installCommandsFor(state, id, base),
    installLink: (id, base) => installLinkFor(state, id, base),
    installScript: (id, base) => installScriptFor(state, id, base),
    offlinePackage: (id, base) => offlinePackageFor(state, id, base),
    offlinePackageHead: (id, base) => offlinePackageHeadFor(state, id, base),
    summarizeHosts,
  };
}
