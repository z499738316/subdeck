/*
 * Local preview server for the custom Sub-Store frontend.
 *
 * Production uses ConfigDeck's authenticated embed proxy, so this file is only
 * a development convenience: it serves the built assets and proxies Sub-Store
 * API paths to the local backend.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.env.SUBSTORE_FRONTEND_DIST || path.join(here, 'dist'));
const port = Number(process.env.SUBSTORE_FRONTEND_PORT || 3102);
const host = process.env.SUBSTORE_FRONTEND_HOST || '127.0.0.1';
const apiBase = new URL(process.env.SUBSTORE_API_URL || 'http://127.0.0.1:3100');

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/download/') || pathname.startsWith('/share/');
}

function proxy(req, res) {
  const target = new URL(req.url, apiBase);
  const headers = { ...req.headers, host: target.host };
  const upstream = http.request(
    target,
    { method: req.method, headers },
    (response) => {
      res.writeHead(response.statusCode || 502, response.headers);
      response.pipe(res);
    }
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Sub-Store backend is not reachable');
  });
  req.pipe(upstream);
}

function sendFile(res, filePath, status = 200) {
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
  };
  if (fs.existsSync(`${filePath}.gz`) && /\bgzip\b/.test(String(res.req?.headers['accept-encoding'] || ''))) {
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Type'] = MIME[ext] || 'application/octet-stream';
    res.writeHead(status, headers);
    fs.createReadStream(`${filePath}.gz`).pipe(res);
    return;
  }
  res.writeHead(status, headers);
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (isApiPath(url.pathname)) {
    proxy(req, res);
    return;
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.resolve(root, `.${pathname}`);
  if (!filePath.startsWith(root + path.sep) && filePath !== root) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    sendFile(res, filePath);
    return;
  }
  const acceptsHtml = String(req.headers.accept || '').includes('text/html');
  if (acceptsHtml) {
    sendFile(res, path.join(root, 'index.html'), 200);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(port, host, () => {
  console.log(`[configdeck] custom Sub-Store frontend: http://${host}:${port}`);
});
