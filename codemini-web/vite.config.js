import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

const apiPort = process.env.CODEMINI_API_PORT || '3210';

export default defineConfig({
  root: 'client',
  // Keep each dev server's optimized chunks separate from other Vite sessions.
  cacheDir: process.env.CODEMINI_API_PORT
    ? path.resolve(import.meta.dirname, 'node_modules/.vite', `dev-${apiPort}`)
    : undefined,
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': path.resolve(import.meta.dirname, 'client/src'),
      '@core': path.resolve(import.meta.dirname, '../src/core'),
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1300,
    rolldownOptions: {
      output: {
        codeSplitting: true
      }
    }
  },
  optimizeDeps: {
    include: ['@lottiefiles/dotlottie-react', 'react-arborist'],
  },
  server: {
    proxy: {
      '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false },
      '/auth': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false },
      '/login': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false }
    }
  }
});
