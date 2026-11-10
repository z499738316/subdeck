import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/*
 * 工作台固定挂在 /deck/；构建产物写回仓库根 public/，由 Node 静态服务直接提供。
 * 开发服务器只代理 /deck/api，页面仍由 Vite 提供。
 */
export default defineConfig({
  root: __dirname,
  base: '/deck/',
  publicDir: 'public',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/deck/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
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
