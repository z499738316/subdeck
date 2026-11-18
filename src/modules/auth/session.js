import { SESSION_COOKIE, SESSION_MAX_AGE, getSession } from '../../auth.js';
import { COOKIE_DOMAIN } from '../../infra/config.js';
import { resolveClientIp } from '../../infra/client-ip.js';

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function isSecure(req) {
  if (req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  return proto === 'https';
}

function cookieDomainPart() {
  if (!COOKIE_DOMAIN || !/^\.?[A-Za-z0-9.-]+$/.test(COOKIE_DOMAIN)) return '';
  return `Domain=${COOKIE_DOMAIN}`;
}

export function setSessionCookie(req, res, token) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    cookieDomainPart(),
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE}`,
  ].filter(Boolean);
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    cookieDomainPart(),
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ].filter(Boolean);
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function getAuth(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE] || '';
  return { token, session: getSession(token) };
}

export function clientIp(req) {
  return resolveClientIp(req);
}
