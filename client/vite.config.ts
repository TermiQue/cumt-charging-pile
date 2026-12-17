import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2020',
    rollupOptions: {
      input: {
        main: new URL('./index.html', import.meta.url).pathname,
        admin: new URL('./admin/index.html', import.meta.url).pathname,
      },
      output: {
        manualChunks(id) {
          if (
            id.includes('node_modules/marked') ||
            id.includes('node_modules/dompurify') ||
            id.includes('github-markdown-css') ||
            id.includes('utils/markdownRenderer') ||
            id.includes('styles/markdown.css')
          ) {
            return 'markdown-vendor';
          }
          if (id.includes('node_modules')) {
            return 'vendor';
          }
          if (id.includes('campusMiniMap.nh.json')) {
            return 'campus-map-nh';
          }
          if (id.includes('campusMiniMap.wc.json')) {
            return 'campus-map-wc';
          }
          if (
            id.includes('src/admin/components/AlertBanner') ||
            id.includes('src/admin/components/KpiCard') ||
            id.includes('src/admin/components/SegmentedControl') ||
            id.includes('src/admin/components/useTransientNotice') ||
            id.includes('src/admin/components/AdminModal') ||
            id.includes('src/admin/components/adminUtils')
          ) {
            return 'admin-shared';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});
