import http from 'node:http';
import { getSubStoreApiUrl, getSubStoreFrontendUrl } from './substore.js';

/*
 * Sub-Store 反向代理。
 *
 * 主服务在同一个端口上同时提供登录页、工作台面板和改版 Sub-Store：
 *   /deck/*      ConfigDeck 工作台（登录页与内容面板）
 *   /api/*       Sub-Store 后端 API，登录后代理
 *   其余路径     改版 Sub-Store 前端，登录后代理
 */

const UPSTREAM_TIMEOUT = 120 * 1000;
const HTML_LIMIT = 8 * 1024 * 1024;

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const DROP_REQUEST_HEADERS = new Set([
  ...HOP_BY_HOP,
  'host',
  'cookie',
  'origin',
  'referer',
  'accept-encoding',
  'expect',
]);

const DROP_RESPONSE_HEADERS = new Set([
  ...HOP_BY_HOP,
  'set-cookie',
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'strict-transport-security',
  'x-powered-by',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-expose-headers',
]);

function requestProto(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (forwarded === 'https' || forwarded === 'http') return forwarded;
  if (req.socket.encrypted) return 'https';
  return 'http';
}

function requestHost(req) {
  const forwarded = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  return forwarded || String(req.headers.host || 'localhost').trim() || 'localhost';
}

function currentOrigin(req) {
  return `${requestProto(req)}://${requestHost(req)}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export function isSubStoreApiPath(pathname) {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/download/') ||
    pathname.startsWith('/share/')
  );
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendErrorPage(res, status, message) {
  const body = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sub-Store 不可用</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#080b10;color:#e8eef7;font-family:ui-sans-serif,-apple-system,"Segoe UI","PingFang SC",sans-serif}.card{max-width:440px;padding:28px;border:1px solid rgba(255,107,129,.28);border-radius:16px;background:#111721;text-align:center}h1{margin:0 0 8px;font-size:18px}p{margin:0 0 20px;color:#8896a9;font-size:13px;line-height:1.7}a{display:inline-block;padding:9px 16px;border-radius:9px;background:#1b2636;color:#e8eef7;text-decoration:none;font-size:13px}</style></head>
<body><div class="card"><h1>无法连接 Sub-Store</h1><p>${escapeHtml(message)}</p><a href="javascript:location.reload()">重新加载</a></div></body>
</html>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/* ------------------------------------------------------------------ */
/* HTML 注入                                                           */
/* ------------------------------------------------------------------ */

const EMBED_THEME_STYLE = `<style id="configdeck-embed-theme">
  html[data-cd-theme="light"] {
    color-scheme: light;
    --primary-color: #478EF2;
    --primary-color-end: #496AF2;
    --second-color: #FA6419;
    --third-color: #0ED57D;
    --danger-color: #E56459;
    --succeed-color: #0ED57D;
    --icon-nav-bar-right: #606266;
    --unimportant-icon-color: #00000034;
    --status-bar-background-color: #F4F4F4BB;
    --background-color: #F4F4F4;
    --nav-bar-color: #F4F4F4BB;
    --tab-bar-color: #F4F4F4BB;
    --popup-color: #F4F4F4;
    --divider-color: #00000006;
    --card-color: #FAFAFA;
    --dialog-color: #F8F8F8;
    --switch-close-background-color: #00000012;
    --switch-active-background-color: #478EF2;
    --compare-item-background-color: #EEEEEE;
    --picker-mask-near-color: #F4F4F448;
    --picker-mask-far-color: #F4F4F4;
    --primary-text-color: #303133;
    --second-text-color: #606266;
    --comment-text-color: #909399;
    --lowest-text-color: #c0c4cc;
    --img-brightness: 0;
    --nav-bar-blur: 16px;
    --tab-bar-blur: 16px;
    --sticky-title-blur: 16px;
    --compare-tag-text-color: #707277;
    --compare-tag-background-color: #c0c4cc;
  }
  html[data-cd-theme="dark"] {
    color-scheme: dark;
    --primary-color: #478EF2;
    --primary-color-end: #496AF2;
    --second-color: #FA6419;
    --third-color: #0ED57D;
    --danger-color: #E56459;
    --succeed-color: #49bb88;
    --icon-nav-bar-right: #606266;
    --unimportant-icon-color: #FFFFFF34;
    --status-bar-background-color: #121212;
    --background-color: #121212;
    --nav-bar-color: #12121299;
    --tab-bar-color: #121212AA;
    --popup-color: #121212;
    --divider-color: #FFFFFF08;
    --card-color: #202020;
    --dialog-color: #202020;
    --switch-close-background-color: #FFFFFF14;
    --switch-active-background-color: #478EF2;
    --compare-item-background-color: #191919;
    --picker-mask-near-color: #12121248;
    --picker-mask-far-color: #121212;
    --primary-text-color: #FFFFFFEE;
    --second-text-color: #FFFFFFBB;
    --comment-text-color: #FFFFFF88;
    --lowest-text-color: #FFFFFF36;
    --img-brightness: 100;
    --nav-bar-blur: 16px;
    --tab-bar-blur: 16px;
    --sticky-title-blur: 16px;
    --compare-tag-text-color: #FFFFFF88;
    --compare-tag-background-color: #FFFFFF22;
  }
  html[data-cd-theme="light"] body {
    background-color: #F4F4F4;
    color: #303133;
  }
  html[data-cd-theme="dark"] body {
    background-color: #121212;
    color: #FFFFFFEE;
  }
</style>`;

const EMBED_SCRIPT = `<script id="configdeck-embed-bootstrap">(function(){
  var THEME_KEY = 'configdeck:embed-theme';
  function normalize(value) { return value === 'dark' || value === 'light' ? value : ''; }
  function apply(value) {
    var theme = normalize(value);
    if (!theme) return;
    document.documentElement.setAttribute('data-cd-theme', theme);
    try { sessionStorage.setItem(THEME_KEY, theme); } catch (e) {}
  }
  try {
    var requested = '';
    try { requested = new URLSearchParams(window.location.search).get('cd_theme') || ''; } catch (e) {}
    if (!normalize(requested)) {
      try { requested = sessionStorage.getItem(THEME_KEY) || ''; } catch (e) {}
    }
    apply(requested);
  } catch (e) {}
  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data) return;
    if (data.type === 'configdeck:theme') { apply(data.theme); return; }
    if (data.type === 'configdeck:refresh') {
      try { window.parent.postMessage({ type: 'configdeck:refresh-ack' }, '*'); } catch (e) {}
      try { window.location.reload(); } catch (e) {}
    }
  });
  try{var origin=window.location.origin;localStorage.setItem('hostAPI',JSON.stringify({current:'Sub-Store',apis:[{name:'Sub-Store',url:origin}]}));localStorage.setItem('backendConfigured','true');}catch(e){}try{if('serviceWorker' in navigator){navigator.serviceWorker.getRegistrations().then(function(regs){regs.forEach(function(reg){try{reg.unregister();}catch(e){}});}).catch(function(){});}}catch(e){}try{if('caches' in window){caches.keys().then(function(keys){keys.forEach(function(key){try{caches.delete(key);}catch(e){}});}).catch(function(){});}}catch(e){}
})();</script>`;

function stripServiceWorker(html) {
  return html
    .replace(
      /<script[^>]*id=["']vite-plugin-pwa:register-sw["'][^>]*>[\s\S]*?<\/script>/gi,
      ''
    )
    .replace(
      /<script[^>]*src=["'][^"']*registerSW\.js[^"']*["'][^>]*>\s*<\/script>/gi,
      ''
    )
    .replace(/<link[^>]*rel=["']manifest["'][^>]*>/gi, '');
}

function normalizeEmbedTheme(value) {
  return value === 'light' || value === 'dark' ? value : '';
}

function injectEmbedScript(html, theme = '') {
  const cleaned = stripServiceWorker(html);
  const htmlTag = theme ? `<html data-cd-theme="${theme}"` : '<html';
  const withTheme = cleaned.replace(/<html(\s|>)/i, (match, tail) => `${htmlTag}${tail === '>' ? '>' : ' '}`);
  const assets = `${EMBED_THEME_STYLE}${EMBED_SCRIPT}`;
  if (/<head[^>]*>/i.test(withTheme)) {
    return withTheme.replace(/<head([^>]*)>/i, (match) => `${match}${assets}`);
  }
  return assets + withTheme;
}

/* ------------------------------------------------------------------ */
/* 反向代理                                                            */
/* ------------------------------------------------------------------ */

function buildRequestHeaders(req, target, isApi, wantsHtml) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (DROP_REQUEST_HEADERS.has(key)) continue;
    if (isApi || wantsHtml) {
      if (key === 'if-none-match' || key === 'if-modified-since') continue;
    }
    if (value !== undefined) headers[key] = value;
  }
  headers.host = target.host;
  headers['accept-encoding'] = 'identity';
  headers['x-forwarded-for'] = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
  headers['x-forwarded-proto'] = requestProto(req);
  headers['x-forwarded-host'] = requestHost(req);
  return headers;
}

function buildResponseHeaders(up, isApi, wantsHtml) {
  const headers = {};
  for (const [key, value] of Object.entries(up.headers || {})) {
    if (DROP_RESPONSE_HEADERS.has(key)) continue;
    headers[key] = value;
  }
  if (isApi) headers['cache-control'] = 'no-store';
  if (wantsHtml) {
    headers['content-type'] = 'text/html; charset=utf-8';
    headers['cache-control'] = 'no-store';
    delete headers.etag;
    delete headers['content-length'];
  }
  return headers;
}

function rewriteLocation(location, req) {
  try {
    const parsed = new URL(location, currentOrigin(req));
    const allowed = new Set([
      new URL(getSubStoreFrontendUrl()).origin,
      new URL(getSubStoreApiUrl()).origin,
    ]);
    if (allowed.has(parsed.origin)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    /* 保持原值 */
  }
  return location;
}

function proxyRequest(req, res, targetBase, url, isApi, theme = '') {
  let base;
  try {
    base = new URL(targetBase);
  } catch {
    sendErrorPage(res, 502, 'Sub-Store 地址配置不正确');
    return;
  }

  let target;
  try {
    target = new URL(`${url.pathname}${url.search}`, base.origin);
  } catch {
    sendErrorPage(res, 400, '请求地址不正确');
    return;
  }
  if (target.origin !== base.origin) {
    sendErrorPage(res, 400, '请求地址不正确');
    return;
  }

  const wantsHtml =
    !isApi && String(req.headers.accept || '').toLowerCase().includes('text/html');
  const headers = buildRequestHeaders(req, target, isApi, wantsHtml);

  let upstream;
  try {
    upstream = http.request(
      target,
      {
        method: req.method,
        headers,
      },
      (up) => {
        const status = up.statusCode || 502;
        const contentType = String(up.headers['content-type'] || '').toLowerCase();
        const html = wantsHtml && contentType.includes('text/html') && req.method !== 'HEAD';
        const responseHeaders = buildResponseHeaders(up, isApi, html);

        if (up.headers.location) {
          responseHeaders.location = rewriteLocation(up.headers.location, req);
        }

        if (html) {
          const chunks = [];
          let size = 0;
          let failed = false;
          up.on('data', (chunk) => {
            if (failed) return;
            size += chunk.length;
            if (size > HTML_LIMIT) {
              failed = true;
              up.destroy();
              if (!res.headersSent) sendErrorPage(res, 502, 'Sub-Store 页面过大');
              else res.destroy();
              return;
            }
            chunks.push(chunk);
          });
          up.on('end', () => {
            if (failed || res.headersSent) return;
            try {
              const body = Buffer.from(
                injectEmbedScript(Buffer.concat(chunks).toString('utf8'), theme),
                'utf8'
              );
              responseHeaders['content-length'] = body.length;
              res.writeHead(status, responseHeaders);
              res.end(body);
            } catch {
              sendErrorPage(res, 502, 'Sub-Store 页面处理失败');
            }
          });
          up.on('error', () => {
            if (failed || res.headersSent) return;
            failed = true;
            sendErrorPage(res, 502, 'Sub-Store 响应中断');
          });
          return;
        }

        res.writeHead(status, responseHeaders);
        if (req.method === 'HEAD') {
          up.resume();
          res.end();
          return;
        }
        up.pipe(res);
        up.on('error', () => {
          if (!res.writableEnded) res.destroy();
        });
      }
    );
  } catch {
    sendErrorPage(res, 502, '无法连接 Sub-Store');
    return;
  }

  upstream.setTimeout(UPSTREAM_TIMEOUT, () => {
    upstream.destroy(new Error('upstream timeout'));
  });
  upstream.on('error', (err) => {
    if (res.headersSent) {
      if (!res.writableEnded) res.destroy();
      return;
    }
    if (isApi) {
      sendJson(res, 502, {
        status: 'failed',
        error: { message: `无法连接 Sub-Store：${err.message}` },
      });
    } else {
      sendErrorPage(res, 502, `无法连接 Sub-Store：${err.message}`);
    }
  });

  req.on('aborted', () => upstream.destroy());
  res.on('close', () => {
    if (!res.writableEnded) upstream.destroy();
  });

  if (req.method === 'GET' || req.method === 'HEAD') {
    upstream.end();
  } else {
    req.pipe(upstream);
  }
}

export function proxySubStoreRequest(req, res, url, options = {}) {
  const isApi = isSubStoreApiPath(url.pathname);
  const targetBase = isApi ? getSubStoreApiUrl() : getSubStoreFrontendUrl();
  const theme = normalizeEmbedTheme(url.searchParams.get('cd_theme'));
  proxyRequest(req, res, targetBase, url, isApi, theme);
}
