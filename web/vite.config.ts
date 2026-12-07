import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { normalizeBasePath } from './src/lib/normalize-base';

/*
 * 默认挂在根路径；设置 VITE_BASE_PATH 可为子路径反向代理构建（如 /deck/）。
 * 构建产物写回仓库根 public/，由 Node 静态服务直接提供（反代剥离前缀）。
 * 开发服务器只代理 4.1 新路径（/deck、/cc、/i、/status-page 已移除），页面仍由 Vite 提供。
 */
export default defineConfig({
  root: import.meta.dirname,
  base: normalizeBasePath(process.env.VITE_BASE_PATH || '/'),
  publicDir: 'public',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
      // 本地开发时公开链接（状态页/AI 聚合/订阅等）由后端根路径提供；
      // 生产由 Nginx 反代，本地 Vite 需要显式转发，否则新窗口打开会 404。
      '/status': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/ai': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/sub': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/opml': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/raw': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/profile': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/rules': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/tvbox': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/booksource': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/mcp': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/health': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '..', 'public'),
    emptyOutDir: true,
    sourcemap: false,
    assetsDir: 'assets',
    chunkSizeWarningLimit: 900,
  },
});
