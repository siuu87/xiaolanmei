import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
    allowedHosts: true,
    watch: {
      // Windows 上其它编辑器/工具原子写会在 src 里留 `.xxx.tsx.<pid>.<uuid>.tmpdir`，
      // chokidar 去 watch 这些临时目录会 EBUSY 把整个 Vite 崩掉（2026-12-15 连续两次）。
      // 显式忽略临时目录，同时保留 Vite 默认的忽略项。
      ignored: [
        '**/.git/**',
        '**/node_modules/**',
        '**/test-results/**',
        '**/*.tmpdir',
        '**/*.tmpdir/**',
        '**/.*.tmpdir',
        '**/.*.tmpdir/**',
        '**/*.tmp',
      ],
    },
    proxy: {
      // 前端所有 /api 请求代理到后端，前端永不接触 API Key
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
});
