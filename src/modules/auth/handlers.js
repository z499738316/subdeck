import {
  isInitialized,
  initializeAdmin,
  createSession,
  destroySession,
  verifyAdminPassword,
  verifyAdminCredentials,
  getAdminUsername,
  isValidAdminUsername,
  setAdminUsername,
  setAdminPassword,
  beginLoginAttempt,
  finishLoginAttempt,
  abandonLoginAttempt,
  clearLoginFailures,
} from '../../auth.js';
import { getIcpNumber, getPoliceNumber } from '../../settings.js';
import { setupAudit, credentialsUpdateAudit } from '../../audit-detail.js';
import { HttpError } from '../../errors.js';
import { VERSION } from '../../infra/config.js';
import { clearSessionCookie, clientIp, getAuth, setSessionCookie } from './session.js';

/*
 * 登录态 handler 装配：HTTP 细节与审计由 app 注入，
 * 账号/密码与会话实现仍复用 src/auth.js，避免第二套凭据逻辑。
 */

async function handleSetup({ sendJson, readJson, audit }, req, res) {
  if (isInitialized()) throw new HttpError(409, '服务已初始化，请直接登录');
  const body = await readJson(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!isValidAdminUsername(username)) {
    throw new HttpError(400, '账号需要 3 到 32 个字符，且不能包含空格');
  }
  if (password.length < 6) {
    throw new HttpError(400, '密码至少需要 6 个字符');
  }
  if (password.length > 128) {
    throw new HttpError(400, '密码不能超过 128 个字符');
  }

  const created = await initializeAdmin(username, password);
  if (!created) throw new HttpError(409, '服务已初始化，请直接登录');

  const ip = clientIp(req);
  clearLoginFailures(ip);
  const token = createSession();
  setSessionCookie(req, res, token);
  audit(req, 'auth.setup', {
    targetType: 'auth',
    targetName: username,
    username,
    detail: setupAudit({ username }),
  });
  sendJson(res, 201, { ok: true, username });
}

async function handleLogin({ sendJson, readJson, audit }, req, res) {
  const body = await readJson(req);
  if (!isInitialized()) throw new HttpError(503, '服务尚未初始化');
  const ip = clientIp(req);
  if (!beginLoginAttempt(ip)) {
    throw new HttpError(429, '尝试次数过多，请 1 分钟后再试');
  }
  let ok;
  try {
    ok = await verifyAdminCredentials(body.username, body.password);
  } catch (err) {
    abandonLoginAttempt(ip);
    throw err;
  }
  finishLoginAttempt(ip, ok);
  if (!ok) {
    audit(req, 'auth.login_failed', {
      targetType: 'auth',
      targetName: String(body.username || '')
        .trim()
        .slice(0, 64),
      username: String(body.username || '')
        .trim()
        .slice(0, 64),
    });
    throw new HttpError(401, '账号或密码错误');
  }
  const token = createSession();
  setSessionCookie(req, res, token);
  audit(req, 'auth.login', { targetType: 'auth', targetName: getAdminUsername() });
  sendJson(res, 200, { ok: true });
}

async function handleLogout({ sendJson, audit }, req, res) {
  const { token } = getAuth(req);
  audit(req, 'auth.logout', { targetType: 'auth', targetName: getAdminUsername() });
  destroySession(token);
  clearSessionCookie(req, res);
  sendJson(res, 200, { ok: true });
}

async function handleMe({ sendJson }, req, res) {
  const { session } = getAuth(req);
  sendJson(res, 200, {
    authenticated: Boolean(session),
    initialized: isInitialized(),
    version: VERSION,
    // 备案信息是公开信息，登录页无需认证也能展示在页脚。
    icpNumber: getIcpNumber(),
    policeNumber: getPoliceNumber(),
    username: session ? getAdminUsername() : '',
  });
}

async function handleChangePassword({ sendJson, readJson, audit }, req, res) {
  const body = await readJson(req);
  const current = String(body.currentPassword || '');
  const next = String(body.newPassword || '');
  const username = body.username === undefined ? undefined : String(body.username).trim();
  if (!(await verifyAdminPassword(current))) {
    throw new HttpError(400, '当前密码不正确');
  }

  const previousUsername = getAdminUsername();
  const usernameChanged = username !== undefined && username !== previousUsername;
  const passwordChanged = Boolean(next);
  if (!usernameChanged && !passwordChanged) {
    throw new HttpError(400, '没有需要更新的内容');
  }
  if (usernameChanged && !isValidAdminUsername(username)) {
    throw new HttpError(400, '账号需要 3 到 32 个字符，且不能包含空格');
  }
  if (passwordChanged && next.length < 6) {
    throw new HttpError(400, '新密码至少需要 6 个字符');
  }

  if (usernameChanged) setAdminUsername(username);

  if (passwordChanged) {
    await setAdminPassword(next);
    audit(req, 'auth.credentials_update', {
      targetType: 'auth',
      targetName: getAdminUsername(),
      detail: credentialsUpdateAudit({
        oldUsername: previousUsername,
        newUsername: getAdminUsername(),
        passwordChanged: true,
      }),
    });
    clearSessionCookie(req, res);
    sendJson(res, 200, { ok: true, message: '密码已更新，请重新登录' });
    return;
  }

  audit(req, 'auth.credentials_update', {
    targetType: 'auth',
    targetName: getAdminUsername(),
    detail: credentialsUpdateAudit({
      oldUsername: previousUsername,
      newUsername: getAdminUsername(),
      passwordChanged: false,
    }),
  });
  sendJson(res, 200, { ok: true, message: '管理员账号已更新' });
}

export function createAuthHandlers(deps) {
  return {
    handleSetup: (req, res) => handleSetup(deps, req, res),
    handleLogin: (req, res) => handleLogin(deps, req, res),
    handleLogout: (req, res) => handleLogout(deps, req, res),
    handleMe: (req, res) => handleMe(deps, req, res),
    handleChangePassword: (req, res) => handleChangePassword(deps, req, res),
  };
}
