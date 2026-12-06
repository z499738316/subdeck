import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/*
 * 工作台挂在根路径；构建产物写回仓库根 public/，由 Node 静态服务直接提供。
 * 开发服务器代理 /api（并保留 /deck/api 兼容迁移期），页面仍由 Vite 提供。
 */
export default defineConfig({
  root: __dirname,
  base: '/',
  publicDir: 'public',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
      '/deck/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
      // 本地开发时公开链接（状态页/聚合订阅/MCP 等）由后端根路径提供；
      // 生产由 Nginx 反代，本地 Vite 需要显式转发，否则新窗口打开会 404。
      '/status-page': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/cc': { target: 'http://127.0.0.1:8787', changeOrigin: false },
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
    outDir: path.resolve(__dirname, '..', 'public'),
    emptyOutDir: true,
    sourcemap: false,
    assetsDir: 'assets',
    chunkSizeWarningLimit: 900,
  },
});
