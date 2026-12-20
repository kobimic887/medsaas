import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url));
const mocks = ['context/auth', 'context/pyxisAdmin', 'hooks/useBranding', 'widgets/layout/dashboard-navbar', 'widgets/layout/footer'];
export default defineConfig({
  publicDir: false, envDir: false, plugins: [react()],
  resolve: { alias: {
    ...Object.fromEntries(mocks.map(key => ['@/' + key, here + 'sandbox.jsx'])),
    '@/routes': here + 'pages.jsx', '@': here + '../src',
  } },
  build: { outDir: 'stock-review/dist', assetsInlineLimit: 100000, cssCodeSplit: false,
    rolldownOptions: { input: here + 'main.jsx', output: { format: 'iife', entryFileNames: 'review.js', assetFileNames: '[name][extname]' } } },
});
