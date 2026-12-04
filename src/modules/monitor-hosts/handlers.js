import fs from 'node:fs';
import { HttpError } from '../../errors.js';
import { recordAuditLog } from '../../logs.js';
import { resolveClientIp } from '../../infra/client-ip.js';
import { AGENT_VERSION } from '../../shared/agent-version.js';
import { openAgentAsset } from './agent-assets.js';
import {
  DEFAULT_PING_TARGET,
  buildInstallCommands,
  buildShortInstallCommands,
  normalizeInstallBase,
} from './install-command.js';
import {
  INSTALL_LINK_TTL_MS,
  createInstallLinkRow,
  installLinkIdFromPath,
  redeemInstallLink,
} from './install-link.js';
import {
  attachmentHeader,
  buildInstallBootstrap,
  buildStandaloneAgentScript,
  normalizeAccessBase,
  safeHostFileBase,
} from './install-script.js';
import { createOfflinePackageStream, prepareOfflinePackage } from './offline-package.js';
import {
  installLinkLimiter,
  offlinePackageLimiter,
  scriptDownloadLimiter,
} from './rate-limiter.js';
import { processHostReport } from './report.js';
import {
  deleteHostRow,
  findHostRowById,
  insertHostRow,
  listHostRows,
  loadHostSeries,
  rotateHostRow,
  serializeHostTags,
  toHostItem,
  updateHostRow,
} from './store.js';
import { generateHostToken, hashHostToken, protectHostToken, revealHostToken } from './token.js';
import { normalizeHostCreate, normalizeHostUpdate } from './validation.js';

/*
 * 主机管理 handler 工厂（监控页 · 主机 tab）。
 *
 * 管理面全部 Cookie 会话（路由层 authRoute）；公开面只有上报端点与采集器产物下载。
 * 本模块不读取请求 Host/X-Forwarded-*：安装命令基地址只来自管理员显式提交的 body。
 * 审计只记录动作/字段名/到期标签摘要，完整 token 不进入审计、日志或列表响应。
 * handler 拆成多个小工厂，避免单函数超出门禁（≤60 行）。
 */

const SECRET_STORAGE_MESSAGE = '主机凭据存储不可用，请检查本地密钥后重试';

function round1(value) {
  return Math.round(value * 10) / 10;
}

function requireHostRow(params) {
  const id = Number(params?.[0]);
  const row = findHostRowById(id);
  if (!row) throw new HttpError(404, '主机不存在');
  return row;
}

function auditHostEvent(req, audit, action, row, detail) {
  audit(req, action, {
    targetType: 'host',
    targetId: row.id,
    targetName: row.name,
    detail,
  });
}

/** 单台主机视图（创建/编辑响应复用列表口径）。 */
function serializeHostRow(row, nowMs) {
  const entry = loadHostSeries([row.id], nowMs).get(row.id);
  return toHostItem(row, nowMs, entry);
}

/** 汇总只统计在线主机：平均 CPU/内存取整，总速率只累加可计算值。 */
function summarizeHosts(hosts) {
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

function buildHostsResponse(nowMs = Date.now()) {
  const rows = listHostRows();
  const series = loadHostSeries(
    rows.map((row) => row.id),
    nowMs,
  );
  const hosts = rows.map((row) => toHostItem(row, nowMs, series.get(row.id)));
  return { hosts, summary: summarizeHosts(hosts), agentLatestVersion: AGENT_VERSION };
}

function protectTokenOr503(token) {
  try {
    return protectHostToken(token);
  } catch (error) {
    if (error?.code === 'SECRET_KEY_MISSING') throw new HttpError(503, error.message);
    throw new HttpError(503, SECRET_STORAGE_MESSAGE);
  }
}

function revealTokenOr503(row) {
  try {
    return revealHostToken(row);
  } catch (error) {
    if (error?.code === 'SECRET_KEY_MISSING') throw new HttpError(503, error.message);
    throw new HttpError(503, SECRET_STORAGE_MESSAGE);
  }
}

function createHostQueryHandlers({ sendJson }) {
  async function handleListHosts(req, res) {
    sendJson(res, 200, buildHostsResponse(Date.now()));
  }
  return { handleListHosts };
}

function createHostCreateHandlers({ sendJson, readJson, audit }) {
  async function handleCreateHost(req, res) {
    const input = normalizeHostCreate(await readJson(req));
    const tokenParts = protectTokenOr503(generateHostToken());
    const created = insertHostRow({ ...input, tokenParts });
    auditHostEvent(req, audit, 'host.create', created, {
      group: created.group_name,
      expiresAt: created.expires_at,
      tags: serializeHostTags(created),
    });
    sendJson(res, 201, { host: serializeHostRow(created, Date.now()) });
  }
  return { handleCreateHost };
}

function createHostUpdateHandlers({ sendJson, readJson, audit }) {
  async function handleUpdateHost(req, res, { params }) {
    const row = requireHostRow(params);
    const changes = normalizeHostUpdate(await readJson(req));
    const hasAutoUpdate = Object.hasOwn(changes, 'autoUpdate');
    const autoUpdate = hasAutoUpdate ? changes.autoUpdate : undefined;
    if (hasAutoUpdate) delete changes.autoUpdate;
    const fields = Object.keys(changes);
    if (fields.length) updateHostRow(row.id, changes);
    const autoUpdateChanged = hasAutoUpdate && autoUpdate !== (row.auto_update === 1);
    if (autoUpdateChanged) updateHostRow(row.id, { autoUpdate });
    const updated = findHostRowById(row.id);
    if (fields.length) {
      auditHostEvent(req, audit, 'host.update', updated, {
        fields,
        expiresAt: updated.expires_at,
        tags: serializeHostTags(updated),
      });
    }
    // 开关实际变化单独审计，detail 只含 enabled；同值重复保存不写。
    if (autoUpdateChanged) {
      auditHostEvent(req, audit, 'host.auto_update', updated, { enabled: autoUpdate });
    }
    sendJson(res, 200, { host: serializeHostRow(updated, Date.now()) });
  }

  async function handleDeleteHost(req, res, { params }) {
    const row = requireHostRow(params);
    const body = await readJson(req);
    const confirmName = typeof body?.confirmName === 'string' ? body.confirmName : '';
    if (confirmName !== row.name) throw new HttpError(400, '主机名称不匹配，未删除');
    deleteHostRow(row.id);
    auditHostEvent(req, audit, 'host.delete', row, {});
    sendJson(res, 200, { ok: true });
  }

  return { handleUpdateHost, handleDeleteHost };
}

function createHostRotateHandlers({ sendJson, audit }) {
  async function handleRotateHostToken(req, res, { params }) {
    const row = requireHostRow(params);
    const tokenParts = protectTokenOr503(generateHostToken());
    const lastRotatedAt = new Date().toISOString();
    rotateHostRow(row.id, tokenParts, lastRotatedAt);
    auditHostEvent(req, audit, 'host.rotate', row, { lastRotatedAt });
    sendJson(res, 200, { ok: true, lastRotatedAt });
  }

  async function handleViewHostToken(req, res, { params }) {
    const row = requireHostRow(params);
    const token = revealTokenOr503(row);
    auditHostEvent(req, audit, 'host.token.view', row, {});
    sendJson(res, 200, { token });
  }

  return { handleRotateHostToken, handleViewHostToken };
}

function createHostInstallHandlers({ sendJson, readJson, audit }) {
  async function handleHostInstallCommand(req, res, { params }) {
    const row = requireHostRow(params);
    const body = await readJson(req);
    const base = normalizeInstallBase(body?.base);
    const token = revealTokenOr503(row);
    const commands = buildInstallCommands({ base, token, version: AGENT_VERSION });
    auditHostEvent(req, audit, 'host.install_command', row, { version: commands.version });
    sendJson(res, 200, commands);
  }
  return { handleHostInstallCommand };
}

function rateLimited(limiter, req, res, sendText) {
  const limited = limiter.consume(resolveClientIp(req));
  if (limited.allowed) return false;
  sendText(res, 429, '请求过于频繁，请稍后重试', {
    'Retry-After': String(limited.retryAfterSec),
  });
  return true;
}

function rateLimitedJson(limiter, req, res, sendJson) {
  const limited = limiter.consume(resolveClientIp(req));
  if (limited.allowed) return false;
  sendJson(
    res,
    429,
    { error: { message: '请求过于频繁，请稍后重试' } },
    { 'Retry-After': String(limited.retryAfterSec) },
  );
  return true;
}

function readAccessBase(req) {
  const raw = req?.headers?.['x-subdeck-base'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
}

function loadInstallScriptText() {
  const asset = openAgentAsset(AGENT_VERSION, 'install.sh');
  if (!asset) throw new HttpError(503, '采集器安装脚本不可用，请确认产物已构建');
  try {
    return fs.readFileSync(asset.filePath, 'utf8');
  } catch {
    throw new HttpError(503, '采集器安装脚本不可用，请确认产物已构建');
  }
}

function binaryPathOr503(name) {
  const asset = openAgentAsset(AGENT_VERSION, name);
  if (!asset) throw new HttpError(503, `采集器产物 ${name} 不可用，请确认产物已构建`);
  return asset.filePath;
}

function generatedScriptFor(row, base, { offlinePackage = false } = {}) {
  return buildStandaloneAgentScript({
    base,
    token: revealTokenOr503(row),
    version: AGENT_VERSION,
    pingTarget: DEFAULT_PING_TARGET,
    installScript: loadInstallScriptText(),
    offlinePackage,
  });
}

function createHostInstallLinkCreateHandlers({ sendJson, readJson, audit }) {
  async function handleCreateHostInstallLink(req, res, { params }) {
    const row = requireHostRow(params);
    const body = await readJson(req);
    const base = normalizeAccessBase(body?.base);
    const token = revealTokenOr503(row);
    const { id, expiresAtMs } = createInstallLinkRow({
      hostId: row.id,
      tokenHash: hashHostToken(token),
      baseUrl: base,
    });
    const url = `${base}/i/${id}`;
    auditHostEvent(req, audit, 'host.install_link', row, {
      version: AGENT_VERSION,
      ttlSeconds: Math.round(INSTALL_LINK_TTL_MS / 1000),
    });
    sendJson(res, 200, {
      url,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ...buildShortInstallCommands(url),
      version: AGENT_VERSION,
    });
  }
  return { handleCreateHostInstallLink };
}

function createHostInstallLinkRedeemHandlers({ sendText }) {
  /**
   * 兑换审计：只记 result（成功时附 host 的 target_id）与 server time。
   * 直接走 recordAuditLog，不使用会自动填管理员/IP/UA 的 audit 包装；
   * 审计写失败由写入层吞掉，不改变公开响应。
   * not_found 不写：否则匿名扫描合法形态 id 会放大公开审计写入；
   * success/used/expired/token_mismatch 保留，仍有事后定位能力。
   */
  function auditRedeem(redeemed) {
    if (!redeemed.ok && redeemed.reason === 'not_found') return;
    recordAuditLog({
      action: 'host.install_link.redeem',
      targetType: 'host',
      targetId: redeemed.ok ? redeemed.hostId : null,
      targetName: '',
      detail: { result: redeemed.ok ? 'success' : redeemed.reason },
    });
  }

  function handleHostInstallLink(req, res, { pathname } = {}) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendText(res, 405, 'Method Not Allowed');
      return;
    }
    if (rateLimited(installLinkLimiter, req, res, sendText)) return;
    const id = installLinkIdFromPath(pathname);
    if (!id) {
      sendText(res, 404, 'Not Found');
      return;
    }
    // 兑换判定后立即写审计（成功在脚本生成之前），再生成响应。
    const redeemed = redeemInstallLink(id);
    auditRedeem(redeemed);
    if (!redeemed.ok) {
      sendText(res, 404, 'Not Found');
      return;
    }
    let script;
    try {
      script = buildInstallBootstrap({
        base: normalizeAccessBase(redeemed.baseUrl),
        token: revealTokenOr503(requireHostRow([redeemed.hostId])),
        version: AGENT_VERSION,
        pingTarget: DEFAULT_PING_TARGET,
      });
    } catch {
      sendText(res, 404, 'Not Found');
      return;
    }
    sendText(res, 200, script, { 'Content-Type': 'text/x-shellscript; charset=utf-8' });
  }
  return { handleHostInstallLink };
}

function createHostInstallScriptHandlers({ sendJson, audit }) {
  function handleDownloadHostInstallScript(req, res, { params }) {
    if (rateLimitedJson(scriptDownloadLimiter, req, res, sendJson)) return;
    const row = requireHostRow(params);
    const content = generatedScriptFor(row, normalizeAccessBase(readAccessBase(req)));
    const filename = `subdeck-agent-${safeHostFileBase(row)}.sh`;
    auditHostEvent(req, audit, 'host.install_script', row, { version: AGENT_VERSION });
    res.writeHead(200, {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'Content-Disposition': attachmentHeader(filename),
      'Content-Length': Buffer.byteLength(content),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content);
  }
  return { handleDownloadHostInstallScript };
}

function createHostOfflinePackageHandlers({ sendJson, audit }) {
  async function handleDownloadHostOfflinePackage(req, res, { params }) {
    if (rateLimitedJson(offlinePackageLimiter, req, res, sendJson)) return;
    const row = requireHostRow(params);
    const installScript = generatedScriptFor(row, normalizeAccessBase(readAccessBase(req)), {
      offlinePackage: true,
    });
    const entries = await prepareOfflinePackage({
      installScript,
      binaryPaths: {
        'linux-amd64': binaryPathOr503('linux-amd64'),
        'linux-arm64': binaryPathOr503('linux-arm64'),
      },
    });
    const filename = `subdeck-agent-${safeHostFileBase(row)}-${AGENT_VERSION}.tar.gz`;
    auditHostEvent(req, audit, 'host.offline_package', row, { version: AGENT_VERSION });
    const stream = createOfflinePackageStream(entries);
    res.writeHead(200, {
      'Content-Type': 'application/gzip',
      'Content-Disposition': attachmentHeader(filename),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
  return { handleDownloadHostOfflinePackage };
}

function createHostReportHandlers({ sendJson, sendError, readJson }) {
  async function handleHostReport(req, res) {
    const result = await processHostReport(req, readJson);
    if (result.status === 401) {
      sendJson(res, 401, { error: { message: '主机凭据无效' } });
      return;
    }
    if (result.status === 429) {
      sendJson(
        res,
        429,
        { error: { message: result.message } },
        { 'Retry-After': String(Math.max(1, Math.ceil(result.retryAfterSec))) },
      );
      return;
    }
    if (result.status !== 200) {
      sendError(res, result.status, result.message);
      return;
    }
    sendJson(res, 200, result.upgrade ? { ok: true, upgrade: result.upgrade } : { ok: true });
  }

  function handleHostReportMethodNotAllowed(req, res) {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: { message: '仅支持 POST' } });
  }

  return { handleHostReport, handleHostReportMethodNotAllowed };
}

function createHostAssetHandlers({ sendText }) {
  function handleAgentAsset(req, res, { params }) {
    const asset = openAgentAsset(params?.[0], params?.[1]);
    if (!asset) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const headers = {
      'Content-Type': asset.contentType,
      'Content-Length': asset.size,
      'Cache-Control': asset.cacheControl,
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    const stream = fs.createReadStream(asset.filePath);
    stream.on('error', () => {
      try {
        res.destroy();
      } catch {
        /* 连接已断开 */
      }
    });
    stream.pipe(res);
  }
  return { handleAgentAsset };
}

export function createHostsHandlers(deps) {
  return {
    ...createHostQueryHandlers(deps),
    ...createHostCreateHandlers(deps),
    ...createHostUpdateHandlers(deps),
    ...createHostRotateHandlers(deps),
    ...createHostInstallHandlers(deps),
    ...createHostInstallLinkCreateHandlers(deps),
    ...createHostInstallLinkRedeemHandlers(deps),
    ...createHostInstallScriptHandlers(deps),
    ...createHostOfflinePackageHandlers(deps),
    ...createHostReportHandlers(deps),
    ...createHostAssetHandlers(deps),
  };
}
