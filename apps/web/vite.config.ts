import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 3000 },
  // SuperDoc uses top-level await and loads its workers by relative path.
  build: { target: 'esnext' },
  optimizeDeps: { exclude: ['superdoc'], esbuildOptions: { target: 'esnext' } },
});
