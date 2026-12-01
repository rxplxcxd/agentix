import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [preact()],
  build: {
    outDir: 'dist', sourcemap: false, target: 'es2022', chunkSizeWarningLimit: 700,
    rollupOptions: { output: { manualChunks: (id) => (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase') ? 'firebase' : id.includes('highlight.js') ? 'highlight' : undefined) } },
  },
  server: { host: '127.0.0.1' },
});
