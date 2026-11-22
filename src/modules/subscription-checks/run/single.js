import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { activeNames } from './state.js';

function manualLimitError(deps, name, now) {
  const at = deps.latestManualCheckAt(name);
  if (!at) return null;
  const remaining = deps.MANUAL_COOLDOWN_MS - (now - Date.parse(at));
  if (remaining <= 0) return null;
  return new HttpError(429, '该订阅 5 分钟内只能手动体检一次', {
    retryAfterSeconds: Math.ceil(remaining / 1000),
    nextAllowedAt: new Date(Date.parse(at) + deps.MANUAL_COOLDOWN_MS).toISOString(),
  });
}

function reserveSubscriptionRun(deps, name, trigger) {
  const key = String(name || '').trim();
  if (!key) throw new HttpError(400, '订阅名称不能为空');
  const now = Date.now();
  if (trigger === 'manual' || trigger === 'all') {
    const limited = manualLimitError(deps, key, now);
    if (limited) throw limited;
  }
  if (activeNames.has(key)) {
    throw new HttpError(409, `订阅「${key}」正在体检中，请稍后再试`);
  }
  // 先占位再 await，确保同一订阅的并发请求只有一次能进入探测。
  activeNames.add(key);
  return key;
}

async function readSubscriptionForRun(deps, key) {
  let subscription;
  try {
    const list = await deps.listSubscriptionDetails();
    subscription = list.find((item) => item.name === key) || null;
  } catch {
    throw new HttpError(503, '订阅引擎未就绪，无法发起体检');
  }
  if (!subscription) throw new HttpError(404, `订阅「${key}」不存在`);
  if (subscription.source === 'local') {
    throw new HttpError(400, '本地订阅没有上游地址，无需体检');
  }
  return subscription;
}

async function probeSubscription(deps, subscription, { allowPrivate, timeoutMs }) {
  const url = deps.firstUrlLine(subscription.url);
  const signature = deps.signatureOf(subscription);
  const probe = await deps.probeSubscriptionUrl(url, {
    ua: subscription.ua,
    allowPrivate: Boolean(allowPrivate),
    timeoutMs: Math.min(deps.PROBE_TIMEOUT_MS, Math.max(1, timeoutMs)),
  });
  return { url, signature, probe };
}

function persistProbeResult(deps, key, subscription, trigger, probed) {
  const { url, signature, probe } = probed;
  const noFlow = Boolean(subscription.noFlow);
  if (noFlow) {
    // noFlow：不解析 userinfo、不触发阈值，TTFB/可用性照常记录。
    probe.userinfo = deps.parseSubscriptionUserInfo('');
  }
  const id = deps.insertCheckRow({
    name: key,
    displayName: subscription.displayName || key,
    trigger,
    status: probe.status,
    httpStatus: probe.httpStatus,
    ttfbMs: probe.ttfbMs,
    errorKind: probe.kind,
    errorCode: probe.errorCode,
    host: probe.host || deps.hostOf(url),
    contentType: probe.contentType,
    userinfo: probe.userinfo,
    noFlow,
    signature,
  });
  const check = deps.rowToCheck(
    db.prepare('SELECT * FROM subscription_checks WHERE id = ?').get(id),
  );
  return { noFlow, check };
}

function notifyProbeResult(
  deps,
  key,
  subscription,
  probe,
  check,
  noFlow,
  skipNotify,
  notify,
  logger,
) {
  if (probe.status !== 'ok' || noFlow || skipNotify) return;
  try {
    notify(key, subscription.displayName || key, {
      ...check,
      status: 'ok',
      noFlow: false,
    });
  } catch (err) {
    // 通知入队失败不能影响体检结果；只记订阅名与去 URL 的错误信息，防路径 token 入日志。
    moduleLogger(deps.LOG_MODULE, logger).warn('订阅阈值提醒派发失败', {
      subscription: key,
      error: errText(err),
    });
  }
}

/**
 * 执行一次体检并落库。trigger: manual | all | auto。
 * 手动 5 分钟限频只对 manual/all 生效；自动不占用手动额度。
 */
export async function runSubscriptionCheckWithDeps(
  deps,
  name,
  {
    trigger = 'manual',
    timeoutMs = deps.PROBE_TIMEOUT_MS,
    skipNotify = false,
    // 仅测试注入（allowPrivate/notify/logger）；HTTP 入口永远使用默认值，不提供逐订阅放行。
    allowPrivate = false,
    notify = deps.notifyThreshold,
    logger = deps.notifyLogger,
  } = {},
) {
  const key = reserveSubscriptionRun(deps, name, trigger);
  try {
    const subscription = await readSubscriptionForRun(deps, key);
    const probed = await probeSubscription(deps, subscription, { allowPrivate, timeoutMs });
    const { noFlow, check } = persistProbeResult(deps, key, subscription, trigger, probed);
    notifyProbeResult(
      deps,
      key,
      subscription,
      probed.probe,
      check,
      noFlow,
      skipNotify,
      notify,
      logger,
    );
    return {
      ok: probed.probe.status === 'ok',
      check,
      notice: subscription.enabled === false ? '该订阅已停用，仅执行了手动体检' : '',
      multiAddress:
        String(subscription.url || '')
          .split(/\r?\n/)
          .filter((line) => line.trim()).length > 1,
    };
  } finally {
    activeNames.delete(key);
  }
}
