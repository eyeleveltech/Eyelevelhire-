import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// the API listens on 127.0.0.1 only; "localhost" can resolve to ::1 first on newer Node
const api = 'http://127.0.0.1:4000';

export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // keep the browser's Origin (http://localhost:5173): the API allows it in EXTRA_ORIGINS
      '/v1': { target: api, changeOrigin: false },
      '/eyelevel-logo.png': { target: api, changeOrigin: false },
    },
  },
});
